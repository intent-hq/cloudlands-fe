<script lang="ts">
  /**
   * File Tab Type Component
   *
   * Renders a file editor with auto-save, diff indicators, and header actions.
   */

  import { editableText, fileSnapshot } from '$features/file/utils/file-content';
  import type { TabTypeComponentProps } from './registry';
  import {
    changesConsumerMounted,
    changesConsumerUnmounted,
  } from '$store/renderer/slices/changes/changes-slice';
  import { getPanelHeaderContext } from '$lib/components/layout/panel-system/panel-header-context.svelte';
  import { updateFileTabPath } from '$store/renderer/slices/panel-layout/panel-layout-slice';

  import {
    selectFileContent,
    selectFileContentEntry,
    selectFileError,
    selectFileErrorInfo,
    selectFileIsBinary,
    selectFileIsDirty,
    selectFileLastUpdated,
    selectFileLoading,
    selectFileNotFoundCandidates,
    selectFileSaving,
  } from '$store/renderer/slices/files/files-selectors';
  import {
    loadFileContentRequested,
    removeFileContentEntry,
    saveFileContentRequested,
    updateFileContent,
    deleteFileWithUndoRequested,
  } from '$store/renderer/slices/files/files-slice';
  import { selectFileTrackingChanges } from '$store/renderer/slices/changes/changes-selectors';
  import type { TrackedChange } from '$features/file-tracking/types';
  import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
  import {
    downloadWorkspaceAsset,
    downloadWorkspaceFile,
  } from '$features/file/services/download-workspace-file';
  import { fileContentKey } from '$features/file/utils/file-content-key';
  import {
    HTML_FILE_PREVIEW_SANDBOX,
    HTML_FILE_PREVIEW_SHELL,
    requestHtmlFilePreview,
  } from '$features/file/utils/html-file-preview';
  import { workspaceRelativeFilePath } from '$features/file/utils/workspace-file-path';
  import { notify } from '$lib/components/patterns/notify';
  import { gitReadRequested, releaseGitRead } from '$store/renderer/slices/git/git-slice';
  import { selectGitRead } from '$store/renderer/slices/git/git-selectors';
  import { backendRequest } from '$lib/client/live/backend-transport';
  import { resolveFileBySuffix } from '$lib/services/files/resolve-file-by-suffix';
  import { LineType } from '$shared/types';
  import { getLanguageFromPath } from '$lib/utils/file-utils';
  import { isAbsolutePath, isAbsolutePathOutsideRoot, isTildePath } from '$lib/utils/path-utils';
  import { parseHunksToLineChanges, type LineChange } from '$lib/utils/line-change-decorations';
  import CodeEditor from '$lib/components/editor/CodeEditor.svelte';
  import MarkdownViewer from '$lib/components/markdown/MarkdownViewer.svelte';
  import { selectPdfPreview } from '$store/renderer/slices/pdf-preview/pdf-preview-selectors';
  import {
    pdfPreviewRequested,
    pdfPreviewReleased,
  } from '$store/renderer/slices/pdf-preview/pdf-preview-slice';
  import PdfViewer from '$features/file/components/PdfViewer.svelte';
  import FileViewer from '$lib/components/editor/FileViewer.svelte';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import { Button } from '$lib/components/ui/button';
  import * as Menu from '$lib/components/ui/menu';
  import ViewSettingsDropdown from '../components/ViewSettingsDropdown.svelte';
  import {
    selectLineWrapping,
    selectDiffIndicators,
  } from '$store/renderer/slices/ui-layout/ui-layout-selectors';
  import {
    toggleLineWrapping,
    toggleDiffIndicators,
  } from '$store/renderer/slices/ui-layout/ui-layout-slice';

  import { openWorkspaceDiff } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { untrack } from 'svelte';
  import { faDownload, faFloppyDisk, faPencil, faTrash } from '@fortawesome/free-solid-svg-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { writable } from 'svelte/store';
  import { store as appStore } from '$store/renderer/store';
  import { getEffectiveShortcut } from '$lib/utils/effective-shortcuts';
  import { matchesShortcut, type ShortcutId } from '$lib/utils/shortcut-bindings';
  import { classifyFileReadError, fileReadErrorLabel } from './file-read-error';
  import { getHomePanelContext } from '$features/workspace-home/home-panel-context';
  import { homeErrorView, homeUnavailableError } from '$features/workspace-home/workspace-home';
  import { selectWorkspaceHomeView } from '$features/workspace-home/workspace-home-selectors';
  import WorkspaceHomePanelNotice from '$features/workspace-home/components/WorkspaceHomePanelNotice.svelte';

  const lineWrapping = selectLineWrapping();
  const diffIndicators = selectDiffIndicators();
  let { tab, workspaceId, isActive, isPanelFocused }: TabTypeComponentProps = $props();

  $effect(() => {
    const wsId = workspaceId;
    if (!isActive || !wsId || gitRootId || externalText) return;
    appStore.dispatch(changesConsumerMounted(wsId, 'files'));
    return () => appStore.dispatch(changesConsumerUnmounted(wsId, 'files'));
  });

  const gitRootId = $derived(
    typeof tab.data?.gitRootId === 'string' ? tab.data.gitRootId : undefined,
  );
  const gitRootPath = $derived(
    typeof tab.data?.gitRootPath === 'string' ? tab.data.gitRootPath : undefined,
  );
  const assetId = $derived(typeof tab.data?.assetId === 'string' ? tab.data.assetId : undefined);
  const tabAssetName = $derived(
    typeof tab.data?.assetName === 'string' ? tab.data.assetName : undefined,
  );
  const skillName = $derived(
    typeof tab.data?.skillName === 'string' ? tab.data.skillName : undefined,
  );
  // Text the daemon serves outside `file.*`: a saved asset or a listed skill.
  const externalText = $derived(!!assetId || !!skillName);
  const isReadOnly = $derived(!!gitRootId || externalText);
  const contentKey = $derived(
    tab.filePath ? fileContentKey(tab.filePath, gitRootId) : tab.filePath,
  );

  // svelte-ignore state_referenced_locally
  const filePathStore = writable<string | null | undefined>(contentKey);
  $effect(() => {
    filePathStore.set(contentKey);
  });

  // svelte-ignore state_referenced_locally
  const fileContentStore = selectFileContent(workspaceId, filePathStore);
  // svelte-ignore state_referenced_locally
  const fileLoadingStore = selectFileLoading(workspaceId, filePathStore);
  // svelte-ignore state_referenced_locally
  const fileSavingStore = selectFileSaving(workspaceId, filePathStore);
  // svelte-ignore state_referenced_locally
  const fileErrorStore = selectFileError(workspaceId, filePathStore);
  // svelte-ignore state_referenced_locally
  const fileErrorInfoStore = selectFileErrorInfo(workspaceId, filePathStore);
  // svelte-ignore state_referenced_locally
  const homeView$ = selectWorkspaceHomeView(workspaceId);
  // svelte-ignore state_referenced_locally
  const fileNotFoundCandidatesStore = selectFileNotFoundCandidates(workspaceId, filePathStore);
  // svelte-ignore state_referenced_locally
  const isFileBinaryStore = selectFileIsBinary(workspaceId, filePathStore);
  // svelte-ignore state_referenced_locally
  const isFileDirtyStore = selectFileIsDirty(workspaceId, filePathStore);
  // svelte-ignore state_referenced_locally
  const fileLastUpdatedStore = selectFileLastUpdated(workspaceId, filePathStore);

  // svelte-ignore state_referenced_locally
  const ftChanges$ = selectFileTrackingChanges(workspaceId);
  const headerContext = getPanelHeaderContext();
  const rootMediaViewId = crypto.randomUUID();
  const rootMediaPreview = selectPdfPreview(rootMediaViewId);
  const gutterConsumerId = `file-gutter:${crypto.randomUUID()}`;
  // svelte-ignore state_referenced_locally
  const gutterRead$ = selectGitRead(workspaceId, gutterConsumerId);

  // svelte-ignore state_referenced_locally
  const workspace = selectWorkspaceById(workspaceId);
  const repoPath = $derived(
    $workspace?.worktreePath || $workspace?.repositoryPath || $workspace?.path || null,
  );

  const MAX_ASSET_TEXT_PREVIEW_BYTES = 5 * 1024 * 1024;
  const ASSET_CHUNK_BYTES = 1024 * 1024;
  let assetLoading = $state(false);
  let assetError = $state<string | null>(null);
  let assetTextContent = $state<string | null>(null);
  let assetIsBinary = $state(false);
  let assetOriginalName = $state<string | null>(null);
  function sanitizeDownloadName(raw: string, fallbackId?: string): string {
    const cleaned = raw
      .replace(/[/\\]+/g, '-')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .trim();
    if (!cleaned || cleaned === '.' || cleaned === '..') {
      return fallbackId || 'artifact';
    }
    if (fallbackId) {
      const extMatch = /\.([A-Za-z0-9]{1,12})$/.exec(fallbackId);
      if (extMatch) {
        const expectedExt = `.${extMatch[1]}`;
        if (!cleaned.toLowerCase().endsWith(expectedExt.toLowerCase())) {
          return `${cleaned}${expectedExt}`;
        }
      }
    }
    return cleaned;
  }

  const assetDisplayName = $derived(
    assetOriginalName || tabAssetName || assetId || tab.filePath || '',
  );
  const assetDownloadName = $derived(
    assetOriginalName
      ? sanitizeDownloadName(assetOriginalName, assetId)
      : sanitizeDownloadName(tabAssetName || assetId || tab.filePath || 'artifact', assetId),
  );

  function isTextPreviewableMime(mime?: string): boolean {
    if (!mime) return true;
    const normalized = mime.toLowerCase();
    return (
      normalized.startsWith('text/') ||
      normalized === 'application/json' ||
      normalized === 'application/xml' ||
      normalized === 'image/svg+xml'
    );
  }

  const fileContent = $derived(externalText ? assetTextContent : $fileContentStore);
  // Workspace homes: once the file loaded, the home gate never remounts this
  // editor to retry, so its undo history and selection survive a disconnect.
  const homePanel = getHomePanelContext();
  $effect(() => {
    if (fileContent !== null && fileContent !== undefined) homePanel?.markContentLoaded();
  });
  const fileLoading = $derived(externalText ? assetLoading : $fileLoadingStore);
  const fileSaving = $derived($fileSavingStore);
  const fileError = $derived(externalText ? assetError : $fileErrorStore);
  const fileErrorKind = $derived(fileError ? classifyFileReadError(fileError) : 'generic');
  // A read that failed because the home is away shows that reason. While the
  // home is attached, such a read runs again once per attached period: it may
  // have failed before a reattach, or arrived late from a dropped link.
  const fileHomeError = $derived(
    !externalText && fileError ? homeUnavailableError($fileErrorInfoStore) : null,
  );
  let homeReadRetry = $state(0);
  let retriedWhileAttached = false;
  $effect(() => {
    const view = $homeView$;
    if (!view || view.unavailable) {
      retriedWhileAttached = false;
      return;
    }
    if (fileHomeError && !retriedWhileAttached) {
      retriedWhileAttached = true;
      untrack(() => homeReadRetry++);
    }
  });
  // Suffix-resolution candidates recorded by the read saga on a not-found
  // error (see files-read-saga); capped for display in the error panel.
  const MAX_NOT_FOUND_CANDIDATES = 5;
  const fileNotFoundCandidates = $derived(
    ($fileNotFoundCandidatesStore ?? []).slice(0, MAX_NOT_FOUND_CANDIDATES),
  );
  const isFileBinary = $derived(externalText ? assetIsBinary : $isFileBinaryStore);
  const isFileDirty = $derived($isFileDirtyStore);
  const fileLastUpdated = $derived($fileLastUpdatedStore);
  const saveStatusLabel = $derived(
    fileSaving
      ? m.ui_saveIndicator_saving_tooltip()
      : isFileDirty
        ? m.ui_saveIndicator_autoSaving_tooltip()
        : m.ui_saveIndicator_saved_tooltip(),
  );

  type EditorShortcutAction = 'undo' | 'redo' | 'copy' | 'select-all' | 'toggle-task-list';
  let codeEditorRef = $state<{
    focus: () => boolean;
    runShortcut: (action: Exclude<EditorShortcutAction, 'toggle-task-list'>) => boolean;
  } | null>(null);
  let fileLineChanges = $state<LineChange[]>([]);
  let resolvedWorkspaceMediaPath = $state<string | null>(null);

  // Jump to line from tab data (e.g., when opening from reference block)
  let jumpToLine = $state<{ line?: number; column?: number } | undefined>(undefined);

  // Track the last processed timestamp to detect new navigation requests
  let lastJumpTimestamp = $state<number | undefined>(undefined);
  let previewEnabled = $state(true);
  let openedHtmlSourcePath = $state<string | null>(null);

  // Extract line from tab.data when tab changes
  // Uses jumpTimestamp to detect changes even when navigating to the same line
  $effect(() => {
    const line = tab.data?.line as number | undefined;
    const timestamp = tab.data?.jumpTimestamp as number | undefined;
    if (!line || (timestamp !== undefined && timestamp === lastJumpTimestamp)) return;

    lastJumpTimestamp = timestamp;
    jumpToLine = { line };
    previewEnabled = false;
  });

  // Computed values
  // Registered-root tabs use the selected root for confinement; the daemon validates ownership.
  // Ordinary absolute paths outside the workspace root (e.g. a chat chip pointing at
  // /Users/dev/.claude/...) are not readable through the daemon's contained
  // file.* surface — render a dedicated warning instead of attempting the read.
  // Tilde paths join the same bucket: the renderer cannot expand `~` (no Node
  // APIs, see `expandPath`), so a read would be doomed regardless of location.
  const rootRelativePath = $derived(
    gitRootId ? workspaceRelativeFilePath(tab.filePath, gitRootPath) : null,
  );
  const isOutsideWorkspace = $derived(
    externalText
      ? false
      : gitRootId
        ? !rootRelativePath
        : !!(
            tab.filePath &&
            (isTildePath(tab.filePath) ||
              (repoPath && isAbsolutePathOutsideRoot(tab.filePath, repoPath)))
          ),
  );
  const fileAbsolutePath = $derived(
    tab.filePath && repoPath
      ? isAbsolutePath(tab.filePath)
        ? tab.filePath
        : `${repoPath}/${tab.filePath}`
      : null,
  );
  const isPdfPath = $derived(!!tab.filePath && /\.pdf$/i.test(tab.filePath));
  const isAllowlistedMediaPath = $derived(
    !!tab.filePath && /\.(?:png|jpe?g|gif|webp|mp4|webm)$/i.test(tab.filePath),
  );
  const workspaceFilePath = $derived(
    workspaceId && /^[A-Za-z0-9._-]+$/.test(workspaceId)
      ? workspaceRelativeFilePath(tab.filePath, repoPath)
      : null,
  );
  // Relative Markdown images resolve next to the file, like GitHub. Scoped roots are
  // excluded: workspace-file:// URLs serve only the primary checkout.
  const markdownMediaBase = $derived(
    !gitRootId && workspaceFilePath
      ? workspaceFilePath.split('/').slice(0, -1).join('/')
      : undefined,
  );
  const workspaceMediaPath = $derived(
    isPdfPath || isAllowlistedMediaPath ? workspaceFilePath : null,
  );
  // Reuse the bounded preview Blob lease; scoped images/videos never use workspace-file URLs.
  const rootMediaMime = $derived(
    gitRootId && isAllowlistedMediaPath
      ? (
          {
            png: 'image/png',
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            gif: 'image/gif',
            webp: 'image/webp',
            mp4: 'video/mp4',
            webm: 'video/webm',
          } as Record<string, string>
        )[tab.filePath?.split('.').pop()?.toLowerCase() ?? '']
      : undefined,
  );
  $effect(() => {
    if (!isActive || !gitRootId || !rootRelativePath || !rootMediaMime) return;
    const requestId = crypto.randomUUID();
    appStore.dispatch(
      pdfPreviewRequested(rootMediaViewId, requestId, workspaceId, rootRelativePath, {
        gitRootId,
        mimeType: rootMediaMime,
      }),
    );
    return () => appStore.dispatch(pdfPreviewReleased(rootMediaViewId, requestId));
  });
  let downloading = $state(false);
  const downloadReady = $derived(
    !!workspaceFilePath &&
      !fileLoading &&
      (!isAllowlistedMediaPath || resolvedWorkspaceMediaPath === workspaceFilePath),
  );
  const workspaceAssetMediaUrl = $derived(
    assetId && workspaceId && isAllowlistedMediaPath
      ? `workspace-asset://${workspaceId}/${encodeURIComponent(assetId)}`
      : null,
  );
  const workspaceMediaUrl = $derived(
    workspaceAssetMediaUrl ??
      (resolvedWorkspaceMediaPath && workspaceId
        ? `workspace-file://${workspaceId}/${resolvedWorkspaceMediaPath
            .split('/')
            .map(encodeURIComponent)
            .join('/')}`
        : null),
  );
  const fileLanguage = $derived(tab.filePath ? getLanguageFromPath(tab.filePath) : 'plaintext');
  const isMarkdownFile = $derived(fileLanguage === 'markdown');
  const isHtmlFile = $derived(/\.html?$/i.test(tab.filePath ?? ''));
  let htmlPreview = $state.raw<{ source: string; document: string | null; channel: string }>();
  let htmlPreviewFrame = $state<HTMLIFrameElement>();
  const htmlPreviewIsCurrent = $derived(htmlPreview?.source === fileContent);
  const hasPreview = $derived(
    isMarkdownFile || (isHtmlFile && !(htmlPreviewIsCurrent && htmlPreview?.document === null)),
  );
  const isPreviewing = $derived(hasPreview && previewEnabled);

  $effect(() => {
    if (!isActive || !isHtmlFile || !isPreviewing || isFileBinary || fileError) return;
    const source = fileContent;
    if (source === null || htmlPreviewIsCurrent) return;
    return requestHtmlFilePreview(source, (document) => {
      htmlPreview = { source, document, channel: crypto.randomUUID() };
      if (document === null) previewEnabled = false;
    });
  });

  $effect(() => {
    if (isHtmlFile && !isPreviewing && tab.filePath) openedHtmlSourcePath = tab.filePath;
  });

  // The shell has its own policy; a srcdoc frame would inherit the app's.
  $effect(() => {
    const preview = htmlPreview;
    if (!preview?.document) return;
    const onMessage = (event: MessageEvent) => {
      const frame = htmlPreviewFrame?.contentWindow;
      if (!frame || event.source !== frame || event.origin !== 'null') return;
      const data: unknown = event.data;
      if (
        !data ||
        typeof data !== 'object' ||
        !('channel' in data) ||
        data.channel !== preview.channel ||
        !('type' in data) ||
        data.type !== 'bootstrap'
      )
        return;
      frame.postMessage(
        { channel: preview.channel, type: 'initialize', documentHtml: preview.document },
        '*',
      );
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });

  $effect(() => {
    if (!isHtmlFile || !isPreviewing || !isActive || !isPanelFocused) return;
    function goToSourceLine(event: Event) {
      const line = (event as CustomEvent<{ line: number }>).detail?.line;
      if (!line) return;
      jumpToLine = { line };
      previewEnabled = false;
    }
    window.addEventListener('workspace:go-to-line', goToSourceLine);
    return () => window.removeEventListener('workspace:go-to-line', goToSourceLine);
  });

  // Media cannot use the UTF-8 file.read fallback. Confirm the exact contained
  // path first, then use the existing bounded ignored-artifact resolver. Hold
  // rendering until this completes so an incorrect workspace-file URL is not
  // committed before a unique candidate can retarget the owning tab.
  $effect(() => {
    if (!isActive || isPdfPath || gitRootId || externalText) return;
    const requestedPath = workspaceMediaPath;
    const sourceFilePath = tab.filePath;
    const wsId = workspaceId;
    const tabId = tab.id;
    resolvedWorkspaceMediaPath = null;
    if (!requestedPath || !sourceFilePath || !wsId) return;

    let cancelled = false;
    const isCurrent = () =>
      !cancelled && workspaceId === wsId && tab.id === tabId && tab.filePath === sourceFilePath;

    void (async () => {
      let exactFile = false;
      try {
        const stat = await backendRequest<{ isFile?: boolean }>('file.stat', {
          workspaceId: wsId,
          path: requestedPath,
        });
        exactFile = stat?.isFile === true;
      } catch {
        // A missing exact path is the expected entry into suffix recovery.
      }
      if (!isCurrent()) return;
      if (exactFile) {
        resolvedWorkspaceMediaPath = requestedPath;
        return;
      }
      if (!/\.(?:png|jpe?g|gif|webp|mp4|webm)$/i.test(requestedPath)) {
        resolvedWorkspaceMediaPath = requestedPath;
        return;
      }

      const { candidates, truncated } = await resolveFileBySuffix(wsId, requestedPath);
      if (!isCurrent()) return;
      if (!truncated && candidates.length === 1) {
        appStore.dispatch(updateFileTabPath(wsId, sourceFilePath, candidates[0], tabId));
        return;
      }

      // Missing, ambiguous, and truncated results remain on the requested path;
      // the binary protocol will report absence without falling back to file.read.
      resolvedWorkspaceMediaPath = requestedPath;
    })();

    return () => {
      cancelled = true;
    };
  });

  // Find tracked changes for the file
  function matchesPath(c: TrackedChange, path: string): boolean {
    if (c.file === path || c.relativePath === path) return true;
    if (c.relativePath && path.endsWith('/' + c.relativePath)) return true;
    if (c.file && path.endsWith('/' + c.file)) return true;
    if (c.relativePath && c.relativePath.endsWith('/' + path)) return true;
    if (c.file && c.file.endsWith('/' + path)) return true;
    return false;
  }

  const fileChange = $derived.by(() => {
    if (isReadOnly || !tab.filePath) return null;
    return $ftChanges$.find((c) => matchesPath(c, tab.filePath!)) ?? null;
  });
  const fileHasChanges = $derived(!!fileChange);

  // Auto-save is debounced inside filesWriteSaga (keyed by ws::path).
  // Flush any pending save when the file/workspace changes or the tab unmounts
  // so an in-flight edit is never lost.
  $effect(() => {
    if (isReadOnly) return;
    const wsId = workspaceId;
    const filePath = tab.filePath;
    const rootPath = repoPath;
    return () => {
      if (!wsId || !filePath) return;
      const entry = selectFileContentEntry.select(appStore.state, wsId, filePath);
      if (entry?.kind !== 'editable-text') return;
      const content = editableText(entry.localContent);
      const dirty = selectFileIsDirty.select(appStore.state, wsId, filePath);
      const absolutePath = isAbsolutePath(filePath)
        ? filePath
        : rootPath
          ? `${rootPath}/${filePath}`
          : null;
      if (dirty && absolutePath) {
        appStore.dispatch(saveFileContentRequested(wsId, filePath, absolutePath, content));
      }
    };
  });

  // A listed skill outside the workspace: `skill.read` returns its text by name.
  $effect(() => {
    const name = skillName;
    const wsId = workspaceId;
    if (!name || !wsId || !isActive) return;
    assetTextContent = null;
    assetError = null;
    assetLoading = true;
    let cancelled = false;
    void (async () => {
      try {
        const result = await backendRequest<{ content: string }>('skill.read', {
          workspaceId: wsId,
          name,
        });
        if (!cancelled) assetTextContent = result.content;
      } catch (err) {
        if (!cancelled) assetError = err instanceof Error ? err.message : String(err);
      } finally {
        if (!cancelled) assetLoading = false;
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  // Load saved workspace asset metadata (all asset types) and text/binary
  // content (non-PDF, non-media assets) via note.readAssetChunk.
  $effect(() => {
    const id = assetId;
    const wsId = workspaceId;
    if (skillName) return;
    assetTextContent = null;
    assetIsBinary = false;
    assetError = null;
    assetOriginalName = null;
    assetLoading = false;
    if (!id || !wsId || !isActive) return;

    let cancelled = false;
    if (isPdfPath || isAllowlistedMediaPath) {
      void (async () => {
        try {
          const head = await backendRequest<{ originalName?: string }>('note.readAssetChunk', {
            workspaceId: wsId,
            asset: id,
            offset: 0,
            length: 1,
          });
          if (!cancelled && typeof head?.originalName === 'string' && head.originalName.trim()) {
            assetOriginalName = head.originalName.trim();
          }
        } catch {
          // Metadata lookup is best-effort for PDF/media download naming.
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    assetLoading = true;
    void (async () => {
      try {
        let offset = 0;
        let total = 0;
        let bytes: Uint8Array | undefined;
        do {
          const chunk = await backendRequest<{
            content: string;
            bytesRead: number;
            size: number;
            mimeType?: string;
            originalName?: string;
          }>('note.readAssetChunk', {
            workspaceId: wsId,
            asset: id,
            offset,
            length: ASSET_CHUNK_BYTES,
          });
          if (cancelled) return;
          if (
            !Number.isInteger(chunk?.size) ||
            chunk.size < 0 ||
            !Number.isInteger(chunk?.bytesRead) ||
            chunk.bytesRead < 0 ||
            typeof chunk?.content !== 'string'
          ) {
            throw new Error('Invalid asset chunk response');
          }
          if (offset === 0) {
            if (typeof chunk.originalName === 'string' && chunk.originalName.trim()) {
              assetOriginalName = chunk.originalName.trim();
            }
            total = chunk.size;
            if (total > MAX_ASSET_TEXT_PREVIEW_BYTES || !isTextPreviewableMime(chunk.mimeType)) {
              assetIsBinary = true;
              return;
            }
            bytes = new Uint8Array(total);
          } else if (chunk.size !== total) {
            throw new Error('Asset size changed while reading');
          }
          const decoded = atob(chunk.content);
          if (decoded.length !== chunk.bytesRead || offset + decoded.length > total) {
            throw new Error('Asset chunk length mismatch');
          }
          for (let i = 0; i < decoded.length; i++) {
            const code = decoded.charCodeAt(i);
            if (code === 0) {
              assetIsBinary = true;
              return;
            }
            bytes![offset + i] = code;
          }
          offset += chunk.bytesRead;
          if (chunk.bytesRead === 0 && offset < total) {
            throw new Error('Unexpected end of asset stream');
          }
        } while (offset < total);
        if (cancelled) return;
        try {
          assetTextContent = new TextDecoder('utf-8', { fatal: true }).decode(
            bytes ?? new Uint8Array(0),
          );
        } catch {
          assetIsBinary = true;
        }
      } catch (err) {
        if (!cancelled) {
          assetError = err instanceof Error ? err.message : String(err);
        }
      } finally {
        if (!cancelled) assetLoading = false;
      }
    })();

    return () => {
      cancelled = true;
    };
  });

  // Load file when path changes (never for out-of-workspace paths — the
  // daemon rejects them, so no file.read is dispatched for that state)
  $effect(() => {
    const filePath = tab.filePath;
    const absolutePath = fileAbsolutePath;
    const wsId = workspaceId;
    void homeReadRetry;
    if (!isActive || externalText) return;

    // `file.read` is scoped by workspaceId and accepts a repository-relative
    // path. Do not block the read while the workspace entity/root hydrates —
    // doing so leaves activity-opened tabs stuck at "Preparing to load file".
    // The effect runs again with the resolved absolute path once hydration lands.
    const waitingForAbsoluteRoot =
      !gitRootId && !!filePath && isAbsolutePath(filePath) && !repoPath;
    if (
      filePath &&
      wsId &&
      !isOutsideWorkspace &&
      !isAllowlistedMediaPath &&
      !isPdfPath &&
      !waitingForAbsoluteRoot
    ) {
      if (gitRootId && rootRelativePath && contentKey) {
        appStore.dispatch(
          loadFileContentRequested(wsId, contentKey, absolutePath ?? filePath, {
            gitRoot: { id: gitRootId, relativePath: rootRelativePath },
          }),
        );
      } else {
        appStore.dispatch(loadFileContentRequested(wsId, filePath, absolutePath ?? filePath));
      }
    }
  });

  function getFileContentForEditor(): string {
    return fileContent ?? '';
  }

  function setFileContentFromEditor(content: string) {
    if (isReadOnly || isFileBinary || !tab.filePath || !workspaceId || !fileAbsolutePath) return;
    // Optimistic local update + debounced file.write through the seam.
    appStore.dispatch(updateFileContent(workspaceId, tab.filePath, editableText(content)));
  }

  function saveFileContent() {
    if (
      isReadOnly ||
      isFileBinary ||
      !tab.filePath ||
      !fileAbsolutePath ||
      fileContent === null ||
      fileSaving
    )
      return;
    const entry = selectFileContentEntry.select(appStore.state, workspaceId, tab.filePath);
    if (entry?.kind !== 'editable-text') return;
    appStore.dispatch(
      saveFileContentRequested(
        workspaceId,
        tab.filePath,
        fileAbsolutePath,
        editableText(entry.localContent),
      ),
    );
  }

  // Retarget this tab to a suffix-resolution candidate (mirrors the read
  // saga's unique-match flow): drop the stale not-found entry, then update
  // the tab path — the load effect re-issues the read against it. Scoped to
  // this tab's id so other tabs open on the same path resolve independently.
  function openNotFoundCandidate(candidate: string) {
    const currentPath = tab.filePath;
    if (!currentPath || !workspaceId) return;
    appStore.dispatch(removeFileContentEntry(workspaceId, currentPath));
    appStore.dispatch(updateFileTabPath(workspaceId, currentPath, candidate, tab.id));
  }

  // Fetch line changes for diff indicators
  $effect(() => {
    const filePath = tab.filePath;
    const change = fileChange;
    if (!filePath || !change) {
      fileLineChanges = [];
      return;
    }
    if (!isActive) return;
    const wsId = workspaceId;
    const requestId = crypto.randomUUID();
    appStore.dispatch(
      gitReadRequested(wsId, gutterConsumerId, requestId, {
        kind: 'diffs',
        path: filePath,
        staged: change.stage === 'staged',
      }),
    );
    return () => {
      appStore.dispatch(releaseGitRead(wsId, gutterConsumerId, requestId));
    };
  });

  $effect(() => {
    const read = $gutterRead$;
    const chunks = read?.result?.kind === 'diffs' ? read.result.chunks : [];
    const fileChunk = chunks.find((chunk) => chunk.file === tab.filePath) ?? chunks[0];
    fileLineChanges = fileChunk
      ? parseHunksToLineChanges(
          fileChunk.chunks.map((chunk) => ({
            oldStart: chunk.oldStart,
            oldLines: chunk.oldLines,
            newStart: chunk.newStart,
            newLines: chunk.newLines,
            lines: chunk.lines.map(
              (line) =>
                (line.type === LineType.Addition
                  ? '+'
                  : line.type === LineType.Deletion
                    ? '-'
                    : ' ') + line.content,
            ),
          })),
        )
      : [];
  });

  function handleKeyDown(e: KeyboardEvent) {
    const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);
    const matches = (id: ShortcutId) => matchesShortcut(e, getEffectiveShortcut(id), isMac);
    if (matches('editor.save')) {
      e.preventDefault();
      if (isFileDirty && !fileSaving) saveFileContent();
      return;
    }
    const action = matches('editor.undo')
      ? 'undo'
      : matches('editor.redo')
        ? 'redo'
        : matches('editor.toggle-task-list')
          ? 'toggle-task-list'
          : matches('editor.copy')
            ? 'copy'
            : matches('editor.select-all')
              ? 'select-all'
              : null;
    if (!action) return;
    if (isReadOnly && action !== 'copy' && action !== 'select-all') return;
    const handled = action !== 'toggle-task-list' && codeEditorRef?.runShortcut(action);
    if (handled) e.preventDefault();
  }

  function handleGoToChanges(e?: MouseEvent) {
    if (!tab.filePath || !fileChange) return;
    const openInAdjacentPanel = e?.metaKey || e?.ctrlKey || false;
    const panelElement = (e?.target as HTMLElement | null)?.closest('[data-panel-id]');
    const sourcePanelId = panelElement?.getAttribute('data-panel-id') ?? undefined;
    appStore.dispatch(
      openWorkspaceDiff(workspaceId, fileChange, {
        filePath: tab.filePath,
        changeId: fileChange.id,
        openInAdjacentPanel,
        sourcePanelId,
      }),
    );
  }

  async function handleDownloadFile() {
    if (assetId) {
      if (!workspaceId || downloading) return;
      downloading = true;
      try {
        const result = await downloadWorkspaceAsset(workspaceId, assetId, assetDownloadName);
        if (!result?.success && !result?.canceled) {
          notify.error(result?.error?.message || m.layout_fileTab_downloadFailed_error());
        }
      } catch {
        notify.error(m.layout_fileTab_downloadFailed_error());
      } finally {
        downloading = false;
      }
      return;
    }
    const path = workspaceFilePath;
    if (isReadOnly || !path || !workspaceId || !downloadReady || downloading) return;
    downloading = true;
    try {
      const result = await downloadWorkspaceFile(workspaceId, path, repoPath);
      if (!result?.success && !result?.canceled) {
        notify.error(result?.error?.message || m.layout_fileTab_downloadFailed_error());
      }
    } catch {
      notify.error(m.layout_fileTab_downloadFailed_error());
    } finally {
      downloading = false;
    }
  }

  function handleDeleteFile() {
    const absolutePath = fileAbsolutePath;
    if (isReadOnly || !tab.filePath || !workspaceId || !absolutePath) return;
    const snapshot = fileSnapshot(
      selectFileContentEntry.select(appStore.state, workspaceId, tab.filePath),
    );
    if (!snapshot) {
      notify.error(
        m.ui_reversibleActions_failed_error({
          message: m.fileExplorer_tree_undoUnavailable_error(),
        }),
      );
      return;
    }
    appStore.dispatch(
      deleteFileWithUndoRequested(workspaceId, tab.filePath, {
        absolutePath,
        tabId: tab.id,
        snapshot,
      }),
    );
  }

  // Register header state and actions
  $effect(() => {
    if (!headerContext || !isActive) return;
    const headerState = {
      isDirty: !isReadOnly && isFileDirty,
      isSaving: !isReadOnly && fileSaving,
    };
    untrack(() => {
      headerContext.registerActions({ display: fileDisplayActions, actions: fileActions });
      headerContext.registerState(headerState);
    });
  });
</script>

<svelte:window onkeydown={(event) => isActive && handleKeyDown(event)} />

{#snippet sourceEditor(visible: boolean)}
  <CodeEditor
    bind:this={codeEditorRef}
    bind:value={getFileContentForEditor, setFileContentFromEditor}
    language={fileLanguage}
    readOnly={isReadOnly}
    fileName={tab.filePath}
    {workspaceId}
    filePath={tab.filePath}
    lineWrapping={$lineWrapping}
    lineChanges={$diffIndicators ? fileLineChanges : []}
    jumpTo={jumpToLine}
    externalContentVersion={fileLastUpdated}
    isPanelFocused={visible && isPanelFocused}
  />
{/snippet}

{#snippet fileDisplayActions()}
  <!-- Save/edit affordances are hidden for out-of-workspace paths -->
  {#if !isOutsideWorkspace && !isReadOnly && !isFileBinary}
    <Menu.CommandItem icon={faFloppyDisk} label={saveStatusLabel} disabled />
  {/if}
  {#if tab.filePath && !isOutsideWorkspace && !isFileBinary}
    <ViewSettingsDropdown
      embedded
      showFold={false}
      showSplit={false}
      showPreview={hasPreview}
      previewLabel={isHtmlFile ? m.ui_viewSettings_htmlPreview_label() : undefined}
      {previewEnabled}
      onTogglePreview={() => (previewEnabled = !previewEnabled)}
      showWrap={!isPreviewing}
      wrapEnabled={$lineWrapping}
      onToggleWrap={() => appStore.dispatch(toggleLineWrapping())}
      showDiff={!isReadOnly && !isPreviewing}
      diffEnabled={$diffIndicators}
      onToggleDiff={() => appStore.dispatch(toggleDiffIndicators())}
    />
  {/if}
{/snippet}

{#snippet fileActions()}
  {#if assetId}
    <Menu.CommandItem
      icon={faDownload}
      label={m.layout_fileTab_downloadFile_label()}
      onclick={handleDownloadFile}
      disabled={downloading}
    />
  {:else if tab.filePath && !isOutsideWorkspace && !isReadOnly}
    {#if fileHasChanges}
      <Menu.CommandItem
        icon={faPencil}
        label={m.layout_fileTab_goToChanges_tooltip()}
        onclick={handleGoToChanges}
      />
    {/if}
    {#if workspaceFilePath}
      <Menu.CommandItem
        icon={faDownload}
        label={m.layout_fileTab_downloadFile_label()}
        onclick={handleDownloadFile}
        disabled={!downloadReady || downloading}
      />
    {/if}
    <Menu.CommandItem
      icon={faTrash}
      label={m.layout_fileTab_deleteFile_tooltip()}
      onclick={handleDeleteFile}
      destructive
    />
  {/if}
{/snippet}

{#if tab.filePath}
  {#key tab.filePath}
    {#if isOutsideWorkspace}
      <div class="flex flex-col items-center justify-center h-full text-subtle gap-2">
        <p>{m.layout_fileTab_outsideWorkspace_label()}</p>
        <p class="text-xs">{tab.filePath}</p>
      </div>
    {:else if assetId && isPdfPath}
      {#if isActive}<PdfViewer
          {workspaceId}
          filePath={assetId}
          {assetId}
          fileName={assetDownloadName}
        />{/if}
    {:else if gitRootId && isPdfPath && rootRelativePath}
      {#if isActive}<PdfViewer {workspaceId} filePath={rootRelativePath} {gitRootId} />{/if}
    {:else if gitRootId && isAllowlistedMediaPath}
      {#if $rootMediaPreview?.error}
        <div class="flex h-full items-center justify-center p-4 text-subtle">
          <p role="alert">{m.layout_fileTab_errorLoading_label()}</p>
        </div>
      {:else if $rootMediaPreview?.url}
        <FileViewer
          filePath={tab.filePath}
          sourceUrl={$rootMediaPreview.url}
          allowDownload={false}
        />
      {:else}
        <div class="flex h-full items-center justify-center text-subtle">
          <p>{m.layout_fileTab_preparing_label()}</p>
        </div>
      {/if}
    {:else if isPdfPath && workspaceMediaPath}
      {#if isActive}
        <PdfViewer {workspaceId} filePath={workspaceMediaPath} />
      {/if}
    {:else if isPdfPath}
      <div class="flex h-full items-center justify-center p-4 text-subtle">
        <p role="alert">{m.file_pdf_load_error()}</p>
      </div>
    {:else if workspaceMediaUrl}
      <FileViewer
        filePath={assetId ? tab.filePath : (resolvedWorkspaceMediaPath ?? tab.filePath)}
        sourceUrl={workspaceMediaUrl}
        onDownload={handleDownloadFile}
        allowDownload={assetId ? !downloading : !isReadOnly && downloadReady}
        {downloading}
      />
    {:else if isAllowlistedMediaPath}
      <div class="flex items-center justify-center h-full text-subtle">
        <p>{m.layout_fileTab_preparing_label()}</p>
      </div>
    {:else if fileLoading && (!isHtmlFile || fileContent === null)}
      <div class="flex flex-col h-full">
        <div class="flex-1 p-4 space-y-2">
          {#each [...Array(20).keys()] as i (i)}
            <div class="flex items-center gap-3">
              <Skeleton class="h-3 w-8 shrink-0" />
              <Skeleton class="h-3" style="width: {30 + Math.random() * 60}%" />
            </div>
          {/each}
        </div>
      </div>
    {:else if fileHomeError}
      <WorkspaceHomePanelNotice view={homeErrorView(fileHomeError)} />
    {:else if fileError}
      <div class="flex flex-col items-center justify-center h-full text-subtle gap-2">
        <p class="text-danger" role="alert">{fileReadErrorLabel(fileErrorKind)}</p>
        <p class="text-xs font-mono">{tab.filePath}</p>
        {#if fileErrorKind === 'generic'}
          <p class="text-xs">{fileError}</p>
        {/if}
        {#if fileNotFoundCandidates.length > 0}
          <p class="text-xs mt-2">{m.layout_fileTab_didYouMean_label()}</p>
          <ul class="flex flex-col items-center gap-1">
            {#each fileNotFoundCandidates as candidate (candidate)}
              <li>
                <Button
                  variant="link"
                  size="compact"
                  class="h-auto p-0 font-mono text-xs"
                  onclick={() => openNotFoundCandidate(candidate)}
                >
                  {candidate}
                </Button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {:else if isFileBinary}
      <div class="flex flex-col items-center justify-center h-full text-subtle gap-3 p-4">
        <p>{m.editor_fileViewer_binary_label()}</p>
        <p class="text-xs break-all">{assetId ? assetDisplayName : tab.filePath}</p>
        {#if assetId || (!isReadOnly && workspaceFilePath)}
          <Button
            variant="secondary"
            size="sm"
            onclick={handleDownloadFile}
            disabled={assetId ? downloading : !downloadReady || downloading}
          >
            {m.layout_fileTab_downloadFile_label()}
          </Button>
        {/if}
      </div>
    {:else if fileContent !== null}
      {@const isSvgFile = tab.filePath?.toLowerCase().endsWith('.svg')}
      {#if isSvgFile}
        <FileViewer
          filePath={tab.filePath || ''}
          {fileContent}
          language={fileLanguage}
          isBinary={isFileBinary}
          onDownload={handleDownloadFile}
          allowDownload={assetId ? !downloading : !isReadOnly && downloadReady}
          {downloading}
        />
      {:else if isMarkdownFile && isPreviewing}
        <div class="h-full overflow-auto p-4">
          <MarkdownViewer
            content={fileContent}
            {workspaceId}
            relativeMediaBase={markdownMediaBase}
            renderRichFencesAsCode
            renderDiagrams
          />
        </div>
      {:else if isHtmlFile}
        <div class="relative size-full">
          {#if !isPreviewing || openedHtmlSourcePath === tab.filePath}
            <div class="size-full" class:invisible={isPreviewing} inert={isPreviewing}>
              {@render sourceEditor(!isPreviewing)}
            </div>
          {/if}
          {#if isPreviewing && htmlPreviewIsCurrent && htmlPreview?.document != null}
            {#key htmlPreview.channel}
              <iframe
                bind:this={htmlPreviewFrame}
                title={m.ui_viewSettings_htmlPreview_label()}
                sandbox={HTML_FILE_PREVIEW_SANDBOX}
                referrerpolicy="no-referrer"
                src={`${HTML_FILE_PREVIEW_SHELL}#${htmlPreview.channel}`}
                class="absolute inset-0 block size-full border-0 bg-background"
              ></iframe>
            {/key}
          {/if}
          {#if isPreviewing && !htmlPreviewIsCurrent}
            <div
              class="absolute inset-0 flex items-center justify-center text-subtle"
              role="status"
            >
              {m.layout_fileTab_preparing_label()}
            </div>
          {/if}
        </div>
      {:else}
        {@render sourceEditor(true)}
      {/if}
    {:else}
      <div class="flex items-center justify-center h-full text-subtle">
        <p>{m.layout_fileTab_preparing_label()}</p>
      </div>
    {/if}
  {/key}
{/if}
