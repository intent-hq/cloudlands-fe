import { call, put, select, takeEvery, type SagaGenerator } from 'typed-redux-saga';
import { isDockRenderer, openDockMessageTarget } from '$features/hud/dock-navigation';
import { clearClickedFileLink, startFileLinkLoading } from '$features/navigation/pending-file-link';

import { ChangeStage, type TrackedChange } from '$features/file-tracking/types';
import { listGitRoots, type GitRootRow } from '$features/git-roots/git-roots-service';
import { gitClient } from '$features/git/git.client';
import { appClient } from '$lib/client';
import { backendRequest } from '$lib/client/live/backend-transport';
import {
  downloadAttachment,
  getAttachmentInfo,
  type AttachmentInfo,
} from '$lib/components/chat/input/context-api';
import { createLogger } from '$lib/utils/client-logger';
import { isPlainFolderWorkspace } from '$lib/utils/plain-folder-workspace';
import { isBinaryExtension } from '$shared/binary-file-extensions';
import { m } from '$shared/paraglide/messages.js';
import type { CommitInfo, GitStatus, Workspace, WorkspaceId } from '$shared/types';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { parseFilePathLineSuffix } from '$shared/utils/link-helpers';
import type { WorkspaceWindowTarget } from '$shared/workspace-window-target';
import { getItem } from '@themislib/themis/utils/collections/collection-utils';
import type { StoreState } from '../../../types';
import { selectSecondaryRootGitRoots } from '../../git/git-selectors';
import { selectGitRoots } from '../../git-roots/git-roots-selectors';
import {
  openTab,
  openTabInAdjacentOrSplit,
  openTabInRightmostColumnRequested,
} from '../../panel-layout/panel-layout-slice';
import { selectFocusedPanelId } from '../../panel-layout/panel-layout-selectors';
import type { PanelTab } from '../../panel-layout/panel-layout-types';
import { showSidebarTabRequested } from '../../sidebar-nav/sidebar-nav-slice';
import { selectCanUseWorkspaceBrowser } from '../../workspace/workspace-selectors';
import { selectNoteById } from '../../workspace-notes/workspace-notes-selectors';
import {
  buildBranchDiffTarget,
  findSecondaryRootWorkingChange,
  findWorkingTreeChange,
  matchSecondaryGitRoot,
  normalizeWorkspaceFilePath,
  type BranchNumstatEntry,
  type ResolvedDiffTarget,
} from '../utils/resolve-changed-file';
import {
  chatChangesDedupId,
  openWorkspaceActivityChanges,
  openWorkspaceAttachment,
  openWorkspaceBrowser,
  openWorkspaceChatChanges,
  openWorkspaceCodeReview,
  openWorkspaceCommitChangeset,
  openWorkspaceDiff,
  openWorkspaceFile,
  openWorkspaceLocalChanges,
  openWorkspaceNote,
} from '../workspace-navigation-slice';

const logger = createLogger('WorkspaceNavigationTabSaga');

function* openWorkspaceTab(
  workspaceId: string,
  tab: Omit<PanelTab, 'id'>,
  adjacent: boolean,
  sourcePanelId?: string,
  allowDuplicate?: boolean,
): SagaGenerator<void> {
  if (isDockRenderer() && tab.type === 'file' && tab.filePath) {
    const data = tab.data;
    const target: WorkspaceWindowTarget = {
      type: 'file',
      filePath: tab.filePath,
      ...(typeof data?.line === 'number' ? { line: data.line } : {}),
      ...(typeof data?.gitRootId === 'string' ? { gitRootId: data.gitRootId } : {}),
      ...(typeof data?.gitRootPath === 'string' ? { gitRootPath: data.gitRootPath } : {}),
      ...(typeof data?.assetId === 'string' ? { assetId: data.assetId } : {}),
      ...(typeof data?.assetName === 'string' ? { assetName: data.assetName } : {}),
      ...(typeof data?.skillName === 'string' ? { skillName: data.skillName } : {}),
    };
    yield* call(openDockMessageTarget, workspaceId, undefined, target);
    return;
  }
  if (isDockRenderer() && tab.type === 'note' && tab.noteId) {
    const target: WorkspaceWindowTarget = {
      type: 'note',
      noteId: tab.noteId,
    };
    yield* call(openDockMessageTarget, workspaceId, undefined, target);
    return;
  }
  if (adjacent) {
    yield* put(
      openTabInAdjacentOrSplit(workspaceId, tab, sourcePanelId, {
        force: true,
        ...(allowDuplicate ? { allowDuplicate } : {}),
      }),
    );
    return;
  }
  if (sourcePanelId) {
    // A click inside a pane opens after that pane and returns to it on close,
    // so closing a file opened from an agent shows that agent again (intent#11692).
    yield* put(
      openTab(
        workspaceId,
        tab,
        sourcePanelId,
        undefined,
        true,
        undefined,
        undefined,
        undefined,
        true,
      ),
    );
    return;
  }
  const targetPanelId = (yield* selectFocusedPanelId.effect(workspaceId)) ?? undefined;
  yield* put(
    targetPanelId
      ? openTab(workspaceId, tab, targetPanelId, undefined, true)
      : openTabInRightmostColumnRequested(workspaceId, tab, { force: true }),
  );
}

function commitTitle(commitHash: string, commitMessage?: string): string {
  const shortHash = commitHash.substring(0, 7);
  if (!commitMessage) return m.layout_navigation_commit_title({ hash: shortHash });
  const message =
    commitMessage.length > 20 ? `${commitMessage.substring(0, 20)}...` : commitMessage;
  return `${shortHash}: ${message}`;
}

function* openCommit(action: ReturnType<typeof openWorkspaceCommitChangeset>): SagaGenerator<void> {
  const [workspaceId, commitHash, commitMessage, options] = action.payload;
  if (!workspaceId || !commitHash) return;
  yield* openWorkspaceTab(
    workspaceId,
    {
      type: 'changes',
      title: commitTitle(commitHash, commitMessage),
      workspaceId,
      closable: true,
      data: {
        commitHash,
        ...(commitMessage ? { commitMessage } : {}),
        ...(options?.gitRootId ? { gitRootId: options.gitRootId } : {}),
      },
    },
    options?.openInAdjacentPanel ?? false,
    options?.sourcePanelId,
  );
}

function* resolveChangedFileDiff(
  workspaceId: string,
  rawPath: string,
): SagaGenerator<ResolvedDiffTarget | null> {
  if (workspaceId === CHIEF_WORKSPACE_ID || isBinaryExtension(rawPath)) return null;

  const state = (yield* select()) as Partial<StoreState> | undefined;
  const workspaces = state?.workspace?.workspaces;
  const workspace: Workspace | undefined = workspaces
    ? getItem(workspaces, workspaceId as Workspace['id'])
    : undefined;
  const wsChanges = state?.changes?.byWorkspaceId?.[workspaceId];
  if ((!workspace && !wsChanges) || isPlainFolderWorkspace(workspace)) return null;

  const workspaceRoot =
    workspace?.worktreePath || workspace?.repositoryPath || workspace?.path || null;
  let gitRoots: GitRootRow[] = [];
  if (state?.gitRoots?.byWorkspaceId?.[workspaceId]) {
    gitRoots = yield* selectGitRoots.effect(workspaceId);
  } else {
    try {
      gitRoots = yield* call(listGitRoots, workspaceId);
    } catch (error) {
      logger.debug('Git roots lookup failed for file link', { workspaceId, error });
    }
  }
  const secondaryMatch = matchSecondaryGitRoot(rawPath, workspaceRoot, gitRoots);
  if (secondaryMatch) {
    try {
      const statusResult = yield* call(
        [gitClient, gitClient.getStatus],
        workspaceId as WorkspaceId,
        { gitRootId: secondaryMatch.root.id },
      );
      if (statusResult?.ok) {
        const working = findSecondaryRootWorkingChange(
          secondaryMatch.root,
          secondaryMatch.relativePath,
          secondaryMatch.absolutePath,
          statusResult.data.files,
        );
        if (working) return working;
      }
    } catch (error) {
      logger.debug('Secondary root status lookup failed for file link', {
        workspaceId,
        gitRootId: secondaryMatch.root.id,
        error,
      });
    }

    const boundary = secondaryMatch.root.registeredCommitSha;
    if (!boundary) return null;

    const secondaryRoots = state?.git
      ? yield* selectSecondaryRootGitRoots.effect(workspaceId)
      : undefined;
    const secondaryGit = secondaryRoots?.[secondaryMatch.root.id];

    const commits: CommitInfo[] = [];
    let historyLoaded = false;
    try {
      const pageSize = 100;
      const maxPages = 5;
      let nextToken: string | undefined;
      for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
        const page = yield* call(
          [gitClient, gitClient.getHistory],
          workspaceId as WorkspaceId,
          pageSize,
          { gitRootId: secondaryMatch.root.id, ...(nextToken ? { nextToken } : {}) },
        );
        if (!page?.ok) break;
        historyLoaded = true;
        const seen = new Set(commits.map((commit) => commit.hash));
        for (const commit of page.data.items) {
          if (!seen.has(commit.hash)) {
            seen.add(commit.hash);
            commits.push(commit);
          }
        }
        if (commits.some((commit) => commit.hash === boundary) || !page.data.nextToken) break;
        nextToken = page.data.nextToken;
      }
    } catch (error) {
      logger.debug('Secondary root history lookup failed for file link', {
        workspaceId,
        gitRootId: secondaryMatch.root.id,
        error,
      });
    }

    const candidateCommits = historyLoaded ? commits : (secondaryGit?.commits ?? []);
    const boundaryIndex = candidateCommits.findIndex((commit) => commit.hash === boundary);
    if (boundaryIndex <= 0) return null;

    const scopedCommits = candidateCommits.slice(0, boundaryIndex);
    for (const commit of scopedCommits) {
      const cachedFiles = secondaryGit?.commitFiles?.[commit.hash];
      if (cachedFiles) {
        const matched = cachedFiles.find(
          (entry) => normalizeWorkspaceFilePath(entry.path) === secondaryMatch.relativePath,
        );
        if (matched) {
          return {
            filePath: secondaryMatch.absolutePath,
            gitRootId: secondaryMatch.root.id,
            gitRootPath: secondaryMatch.root.path,
            change: {
              id: `commit-${commit.hash}-${secondaryMatch.relativePath}`,
              file: secondaryMatch.absolutePath,
              relativePath: secondaryMatch.relativePath,
              status: 'modified',
              stage: ChangeStage.Committed,
              commitHash: commit.hash,
              stats: { additions: matched.additions ?? 0, deletions: matched.deletions ?? 0 },
              attribution: { timestamp: Date.parse(commit.date) || Date.now() },
            },
          };
        }
        continue;
      }

      try {
        const detail = yield* call(
          [appClient.git, appClient.git.commitDetails],
          workspaceId,
          commit.hash,
          { gitRootId: secondaryMatch.root.id },
        );
        if (!detail) continue;
        const matchedDetail = detail.fileDetails.find(
          (entry) => normalizeWorkspaceFilePath(entry.path) === secondaryMatch.relativePath,
        );
        const matchedPath =
          matchedDetail !== undefined ||
          detail.files.some(
            (entry) => normalizeWorkspaceFilePath(entry) === secondaryMatch.relativePath,
          );
        if (matchedPath) {
          return {
            filePath: secondaryMatch.absolutePath,
            gitRootId: secondaryMatch.root.id,
            gitRootPath: secondaryMatch.root.path,
            change: {
              id: `commit-${commit.hash}-${secondaryMatch.relativePath}`,
              file: secondaryMatch.absolutePath,
              relativePath: secondaryMatch.relativePath,
              status: 'modified',
              stage: ChangeStage.Committed,
              commitHash: commit.hash,
              stats: {
                additions: matchedDetail?.additions ?? 0,
                deletions: matchedDetail?.deletions ?? 0,
              },
              attribution: { timestamp: Date.parse(commit.date) || Date.now() },
            },
          };
        }
      } catch (error) {
        logger.debug('Secondary root commit details lookup failed for file link', {
          workspaceId,
          gitRootId: secondaryMatch.root.id,
          commitHash: commit.hash,
          error,
        });
      }
    }
    return null;
  }

  const relativePath = normalizeWorkspaceFilePath(rawPath, workspaceRoot);
  if (!relativePath) return null;

  const trackedChanges = wsChanges?.changes ?? [];

  let liveStatus: GitStatus | null = null;
  try {
    liveStatus = yield* call([appClient.git, appClient.git.status], workspaceId);
  } catch (error) {
    logger.debug('Working-tree git status lookup failed for file link', { workspaceId, error });
  }

  const workingChange = findWorkingTreeChange(
    relativePath,
    liveStatus ? liveStatus.files : null,
    trackedChanges,
  );
  if (workingChange) {
    return {
      change: workingChange,
      filePath: relativePath,
    };
  }

  const baseRef = workspace?.baseRef || undefined;
  let baseCommitSha = workspace?.baseCommitSha || wsChanges?.boundarySha || undefined;
  if (!baseRef && !baseCommitSha) {
    try {
      const envelope = yield* call([appClient.git, appClient.git.commitsWithBoundary], workspaceId);
      baseCommitSha = envelope?.boundarySha || undefined;
    } catch (error) {
      logger.debug('Boundary lookup failed for file link', { workspaceId, error });
    }
  }

  if (baseRef || baseCommitSha) {
    try {
      const numstat = yield* call(backendRequest<BranchNumstatEntry[]>, 'git.numstat', {
        workspaceId,
        ...(baseRef ? { baseRef } : {}),
        ...(baseCommitSha ? { baseCommitSha } : {}),
        targetRef: 'HEAD',
        paths: [relativePath],
      });
      const branchTarget = buildBranchDiffTarget(
        relativePath,
        Array.isArray(numstat) ? numstat : [],
        { baseRef, baseCommitSha },
      );
      if (branchTarget) return branchTarget;
    } catch (error) {
      logger.debug('Branch numstat lookup failed for file link', { workspaceId, error });
    }
  }

  return null;
}

function* openFile(action: ReturnType<typeof openWorkspaceFile>): SagaGenerator<void> {
  const [workspaceId, filePath, options] = action.payload;
  if (!workspaceId || !filePath) return;
  const parsed = options?.filePathIsLiteral
    ? { path: filePath, line: undefined }
    : parseFilePathLineSuffix(filePath);
  const line = options?.line !== undefined ? options.line : parsed.line;

  if (
    options?.preferDiffIfChanged &&
    !options.gitRootId &&
    !options.assetId &&
    !options.skillName &&
    line === undefined &&
    !isDockRenderer()
  ) {
    const stopLoading = startFileLinkLoading(workspaceId, parsed.path);
    try {
      const resolvedDiff = yield* call(resolveChangedFileDiff, workspaceId, parsed.path);
      if (resolvedDiff) {
        yield* put(showSidebarTabRequested(workspaceId, 'changes'));
        yield* put(
          openWorkspaceDiff(workspaceId, resolvedDiff.change, {
            changeId: resolvedDiff.change.id,
            filePath: resolvedDiff.filePath,
            forceUpdate: true,
            openInAdjacentPanel: options.openInAdjacentPanel ?? false,
            sourcePanelId: options.sourcePanelId,
            ...(resolvedDiff.branchBaseRef ? { branchBaseRef: resolvedDiff.branchBaseRef } : {}),
            ...(resolvedDiff.branchBaseCommitSha
              ? { branchBaseCommitSha: resolvedDiff.branchBaseCommitSha }
              : {}),
            ...(resolvedDiff.gitRootId ? { gitRootId: resolvedDiff.gitRootId } : {}),
            ...(resolvedDiff.gitRootPath ? { gitRootPath: resolvedDiff.gitRootPath } : {}),
          }),
        );
        return;
      }
    } finally {
      stopLoading();
    }
  } else {
    clearClickedFileLink(workspaceId, parsed.path);
  }

  yield* openWorkspaceTab(
    workspaceId,
    {
      type: 'file',
      title:
        options?.assetName ||
        options?.skillName ||
        parsed.path.split('/').pop() ||
        m.layout_tabTypes_file_title(),
      filePath: parsed.path,
      workspaceId,
      closable: true,
      ...(line !== undefined || options?.gitRootId || options?.assetId || options?.skillName
        ? {
            data: {
              ...(line !== undefined ? { line, jumpTimestamp: Date.now() } : {}),
              ...(options?.gitRootId
                ? { gitRootId: options.gitRootId, gitRootPath: options.gitRootPath }
                : {}),
              ...(options?.assetId
                ? {
                    assetId: options.assetId,
                    ...(options.assetName ? { assetName: options.assetName } : {}),
                  }
                : {}),
              ...(options?.skillName ? { skillName: options.skillName } : {}),
            },
          }
        : {}),
    },
    options?.openInAdjacentPanel ?? false,
    options?.sourcePanelId,
  );
}

function* openNote(action: ReturnType<typeof openWorkspaceNote>): SagaGenerator<void> {
  const [workspaceId, noteId, options] = action.payload;
  if (!workspaceId || !noteId) return;
  const note = yield* selectNoteById.effect(workspaceId, noteId);
  yield* openWorkspaceTab(
    workspaceId,
    {
      type: 'note',
      title: note?.title || noteId,
      noteId,
      workspaceId,
      closable: true,
    },
    options?.openInAdjacentPanel ?? false,
    options?.sourcePanelId,
    options?.openInNewAdjacentPanel ?? false,
  );
}

function* openDiff(action: ReturnType<typeof openWorkspaceDiff>): SagaGenerator<void> {
  const [workspaceId, change, options] = action.payload;
  if (!workspaceId) return;
  const filePath = options?.filePath || change?.file || change?.relativePath;
  if (!filePath) return;
  yield* openWorkspaceTab(
    workspaceId,
    {
      type: 'diff',
      title: filePath.split('/').pop() || m.layout_tabTypes_diff_title(),
      diffPath: filePath,
      workspaceId,
      closable: true,
      data: {
        change: change as TrackedChange,
        ...(options?.branchBaseRef ? { branchBaseRef: options.branchBaseRef } : {}),
        ...(options?.branchBaseCommitSha
          ? { branchBaseCommitSha: options.branchBaseCommitSha }
          : {}),
        ...(options?.gitRootId ? { gitRootId: options.gitRootId } : {}),
        ...(options?.gitRootPath ? { gitRootPath: options.gitRootPath } : {}),
      },
    },
    options?.openInAdjacentPanel ?? false,
    options?.sourcePanelId,
  );
}

function* openBrowser(action: ReturnType<typeof openWorkspaceBrowser>): SagaGenerator<void> {
  const [workspaceId, url, besidePanelId] = action.payload;
  if (!workspaceId || !url) return;
  // Every entry point funnels here. A collaborator may open browser tabs only
  // when the daemon advertises `guestBrowserTabs: 1`; otherwise the request is
  // dropped rather than refused later.
  if (!(yield* selectCanUseWorkspaceBrowser.effect(workspaceId))) {
    logger.debug(`Browser tabs are owner-only for ${workspaceId}; ignoring open`);
    return;
  }
  yield* openWorkspaceTab(
    workspaceId,
    {
      type: 'browser',
      title: m.layout_tabTypes_browser_title(),
      browserUrl: url,
      workspaceId,
      closable: true,
    },
    !!besidePanelId,
    besidePanelId,
    !!besidePanelId && url === 'about:blank',
  );
}

function* openLocalChanges(
  action: ReturnType<typeof openWorkspaceLocalChanges>,
): SagaGenerator<void> {
  const [workspaceId, options] = action.payload;
  if (!workspaceId) return;
  yield* openWorkspaceTab(
    workspaceId,
    {
      type: 'local-changes',
      title: m.layout_presetExecutor_allChanges_title(),
      workspaceId,
      closable: true,
      data: { gitRootId: options?.gitRootId },
    },
    false,
  );
}

function* openChatChanges(
  action: ReturnType<typeof openWorkspaceChatChanges>,
): SagaGenerator<void> {
  const [workspaceId, changes, title, options] = action.payload;
  if (!workspaceId || !changes?.length) return;
  const tabTitle = title || m.layout_tabTypes_chatChanges_title();
  const messageId = chatChangesDedupId(options);
  yield* openWorkspaceTab(
    workspaceId,
    {
      type: 'chat-changes',
      title: tabTitle,
      workspaceId,
      closable: true,
      data: {
        changes,
        title: tabTitle,
        messageId,
        ...(options?.isAggregate !== undefined ? { isAggregate: options.isAggregate } : {}),
        ...(options?.agentId ? { agentId: options.agentId } : {}),
        ...(options?.turnNumber !== undefined ? { turnNumber: options.turnNumber } : {}),
      },
    },
    false,
    options?.sourcePanelId,
  );
}

function* openActivityChanges(
  action: ReturnType<typeof openWorkspaceActivityChanges>,
): SagaGenerator<void> {
  const [workspaceId, event] = action.payload;
  if (!workspaceId || !event) return;
  yield* openWorkspaceTab(
    workspaceId,
    {
      type: 'activity-changes',
      title: m.layout_tabTypes_activityChanges_title(),
      workspaceId,
      closable: true,
      data: { event },
    },
    false,
  );
}

function* openCodeReview(action: ReturnType<typeof openWorkspaceCodeReview>): SagaGenerator<void> {
  const [workspaceId, review] = action.payload;
  if (!workspaceId) return;
  yield* openWorkspaceTab(
    workspaceId,
    {
      type: 'code-review',
      title: m.layout_tabTypes_codeReview_title(),
      workspaceId,
      closable: true,
      data: { ...review },
    },
    false,
  );
}

// Attachment-reference chip click: resolve the registry row by attachmentId
// (`file.getAttachmentInfo`, PROTOCOL §5.9) and open the stored
// workspace-relative path in a file tab — except binary/non-editor types
// (zip, images, archives…), which prompt a native save dialog instead of a
// broken editor tab (monorepo#2458). A missing file (deleted from disk
// out-of-band) or a failed lookup surfaces a toast — never a crash.
function* openAttachment(action: ReturnType<typeof openWorkspaceAttachment>): SagaGenerator<void> {
  const [workspaceId, attachmentId, fileName] = action.payload;
  if (!workspaceId || !attachmentId) return;
  try {
    const info: AttachmentInfo = yield* call(getAttachmentInfo, { attachmentId, workspaceId });
    if (!info.exists) {
      const { notify } = yield* call(() => import('$lib/components/patterns/notify'));
      notify.error(m.chat_chatMessage_attachmentMissing_error({ name: info.fileName }));
      return;
    }
    if (isBinaryExtension(info.fileName) || isBinaryExtension(info.path)) {
      // Own the error surface here so a thrown IPC/bridge failure shows the
      // download-failed toast, not the outer "failed to open" one.
      try {
        const result = yield* call(downloadAttachment, workspaceId, info.path, info.fileName);
        const { notify } = yield* call(() => import('$lib/components/patterns/notify'));
        if (result.success && result.data?.filePath) {
          notify.success(
            m.chat_chatMessage_attachmentDownloaded_toast({
              name: info.fileName,
              filePath: result.data.filePath,
            }),
          );
        } else if (!result.canceled) {
          notify.error(
            result.error?.message ||
              m.chat_chatMessage_attachmentDownloadFailed_error({ name: info.fileName }),
          );
        }
      } catch (error) {
        logger.error('Failed to download attachment', { attachmentId, error });
        const { notify } = yield* call(() => import('$lib/components/patterns/notify'));
        notify.error(m.chat_chatMessage_attachmentDownloadFailed_error({ name: info.fileName }));
      }
      return;
    }
    yield* put(openWorkspaceFile(workspaceId, info.path));
  } catch (error) {
    logger.error('Failed to resolve attachment', { attachmentId, error });
    const { notify } = yield* call(() => import('$lib/components/patterns/notify'));
    notify.error(m.chat_chatMessage_attachmentOpenFailed_error({ name: fileName }));
  }
}

export function* workspaceNavigationTabSaga(): SagaGenerator<void> {
  yield* takeEvery(openWorkspaceActivityChanges, openActivityChanges);
  yield* takeEvery(openWorkspaceBrowser, openBrowser);
  yield* takeEvery(openWorkspaceChatChanges, openChatChanges);
  yield* takeEvery(openWorkspaceCodeReview, openCodeReview);
  yield* takeEvery(openWorkspaceCommitChangeset, openCommit);
  yield* takeEvery(openWorkspaceFile, openFile);
  yield* takeEvery(openWorkspaceLocalChanges, openLocalChanges);
  yield* takeEvery(openWorkspaceNote, openNote);
  yield* takeEvery(openWorkspaceDiff, openDiff);
  yield* takeEvery(openWorkspaceAttachment, openAttachment);
}
