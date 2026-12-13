import { call, put, type SagaGenerator } from 'typed-redux-saga';

import { initialAgentPlacement } from '$features/remote-machines/start-on';
import type { ContextItem } from '$lib/components/chat/input/context-api';
import { buildContextLinks } from '$lib/components/workspace/initializer/context-links';
import {
  hasStagedFileItems,
  heldImageBlocks,
} from '$lib/components/workspace/initializer/staged-attachments';
import {
  abortPreparedCreateAttachments,
  prepareWorkspaceCreateAttachments,
} from '$lib/components/workspace/initializer/prepare-create-attachments';
import { shouldPullSourceRepositoryBeforeCreate } from '$lib/components/workspace/initializer/workspace-create-pull-policy';
import { buildPlainFolderCreateRequest } from '$lib/components/workspace/initializer/plain-folder-create';
import { resolveSubmitModelAndProvider } from '$lib/utils/effective-model-resolution';
import {
  parseGitHubUrl,
  validateBranchName,
  validateInitialPrompt,
  validateRepoPath,
} from '$lib/utils/workspace-validation';
import { commitOnboardingDefaultModel } from '$features/onboarding/utils/commit-onboarding-default-model';
import {
  extractLinearIssue,
  extractSentryIssue,
  parseContextMentions,
  parseFileMentions,
  type ContextReference,
} from '$features/onboarding/utils/parse-context-references';
import { resolveOnboardingModel } from '$features/onboarding/utils/resolve-onboarding-model';
import {
  REPO_CONFIG_SCRIPT_NAME,
  resolveSetupScriptParam,
} from '$features/setup-scripts/repo-config';
import { createAgentTypeId } from '$shared/types/agent.types';
import { m } from '$shared/paraglide/messages.js';
import { store as appStore } from '../../../store';
import { selectActiveProviderId } from '../../provider-settings/provider-settings-selectors';
import {
  selectWorkspaceCreateAtomicSupported,
  selectWorkspaceLineageSupported,
} from '../../principal/principal-selectors';
import {
  selectEffectiveBehaviorPrompt,
  selectSpecialists,
} from '../../specialists/specialists-selectors';
import type {
  CompactWorkspaceInitializationSubmission,
  OnboardingWorkspaceInitializationSubmission,
  WorkspaceInitializationOutcome,
  WorkspaceInitializationPrepared,
  WorkspaceInitializationRequest,
  WorkspaceInitializationResume,
  WorkspaceInitializationResumeInput,
  WorkspaceInitializationSetupScriptRecord,
  WorkspaceInitializationStagedItem,
  WorkspaceInitializationStaleBase,
} from '../workspace-initializer-types';

type Json = NonNullable<WorkspaceInitializationRequest['heldMessage']>['contextReferences'][number];

export interface PreparedWorkspaceInitialization {
  request: WorkspaceInitializationRequest;
  prepared: WorkspaceInitializationPrepared;
}

const isImageItem = (item: WorkspaceInitializationStagedItem) =>
  Boolean(item.imageData && item.imageMimeType);

function folderReferences(items: WorkspaceInitializationStagedItem[]): Json[] {
  return items
    .filter((item) => item.type === 'folder' && item.path)
    .map((item) => ({ type: 'file', path: item.path as string, title: item.label }));
}

function compactContextContent(
  mention: CompactWorkspaceInitializationSubmission['contextMentions'][number],
  metadata: Record<string, any>,
): string {
  const parts: string[] = [];
  parts.push(`[${mention.identifier}] ${mention.title}`);
  if (mention.url) parts.push(`URL: ${mention.url}`);
  if (mention.description) parts.push(`\nDescription:\n${mention.description}`);
  if (metadata.state) parts.push(`Status: ${metadata.state}`);
  if (metadata.teamName) parts.push(`Team: ${metadata.teamName}`);
  if (metadata.priority !== undefined) {
    // i18n-ignore (agent-facing context content, kept in English)
    const priorityLabels = ['No priority', 'Urgent', 'High', 'Medium', 'Low'];
    parts.push(`Priority: ${priorityLabels[metadata.priority] || metadata.priority}`);
  }
  if (metadata.assignee) parts.push(`Assignee: ${metadata.assignee}`);
  return parts.join('\n');
}

function setupScriptRecord(
  submission:
    CompactWorkspaceInitializationSubmission | OnboardingWorkspaceInitializationSubmission,
  repoPath: string | null,
  githubUrl: string | undefined,
  fallbackName: string,
  repoConfigIdentity: string | null = repoPath,
): WorkspaceInitializationSetupScriptRecord | undefined {
  const { setupScript, setupScriptName, setupScriptNameSource } = submission;
  if (!repoPath || !setupScript.trim()) return undefined;
  const isUneditedRepoConfigScript =
    setupScriptNameSource === 'repo-config' &&
    setupScriptName === REPO_CONFIG_SCRIPT_NAME &&
    submission.repoConfigScriptRepo === repoConfigIdentity &&
    setupScript.trim() === (submission.repoConfigScript ?? '').trim();
  if (isUneditedRepoConfigScript) return undefined;
  return {
    repoPath,
    githubUrl,
    name: setupScriptName || fallbackName,
    content: setupScript,
    nameSource: setupScriptName ? setupScriptNameSource : 'named',
  };
}

function compactCompletionFormState(
  s: CompactWorkspaceInitializationSubmission,
): NonNullable<WorkspaceInitializationRequest['completion']>['compactFormState'] {
  // A plain-folder selection resets like a remote one: it is not a repository to
  // reopen. The folder itself is remembered as `lastSelectedRepo` instead.
  const remote = s.repoType === 'remote' || (s.repoType === 'local' && !!s.plainFolder);
  const repoPath = remote ? '' : s.repoPath;
  const repoType = remote ? 'local' : s.repoType;
  const scope = remote ? '' : s.scope;
  return {
    repositoryCheckoutDraft: s.repoType === 'gitlab' ? s.repositoryCheckoutDraft : undefined,
    ...s.agent,
    skipIsolation: s.skipIsolation,
    remoteSetup: null,
    repoPath,
    repoType,
    githubUrl: remote ? '' : s.githubUrl,
    branch: remote ? '' : s.branch,
    isNewRepo: false,
    isValidPath: remote ? false : s.isNewRepo ? true : s.isValidPath,
    scope,
    scopeRepoPath: scope ? repoPath : undefined,
  };
}

/** Request retained after a post-create failure; a retry resumes it instead of re-creating. */
export function buildWorkspaceInitializationResume(
  id: string,
  request: WorkspaceInitializationRequest,
  outcome: Pick<
    WorkspaceInitializationOutcome,
    'workspaceId' | 'agentId' | 'workspacePath' | 'stagedItems' | 'retryImageBlocks'
  > & { workspaceId: string; install?: boolean },
): WorkspaceInitializationResume {
  return {
    id,
    request: {
      ...request,
      createRequest: undefined,
      pull: undefined,
      setupScriptRecord: undefined,
      resume: {
        workspaceId: outcome.workspaceId,
        agentId: outcome.agentId,
        workspacePath: outcome.workspacePath,
        ...(outcome.install ? { install: true } : {}),
      },
      stagedItems: outcome.stagedItems ?? request.stagedItems,
      heldMessage: request.heldMessage
        ? {
            ...request.heldMessage,
            imageBlocks: outcome.retryImageBlocks ?? request.heldMessage.imageBlocks,
          }
        : undefined,
    },
  };
}

/** Resume request carrying the pills as they stand at retry. */
export function buildWorkspaceInitializationRetry(
  resume: WorkspaceInitializationResume,
  input: WorkspaceInitializationResumeInput,
): WorkspaceInitializationRequest {
  return {
    ...resume.request,
    admission: input.admission,
    stagedItems: input.stagedItems,
    heldMessage: resume.request.heldMessage
      ? {
          ...resume.request.heldMessage,
          imageBlocks: heldImageBlocks(input.stagedItems as ContextItem[]),
        }
      : undefined,
  };
}

export function* prepareCompactWorkspaceInitialization(
  s: CompactWorkspaceInitializationSubmission,
  isCurrent: () => boolean,
): SagaGenerator<PreparedWorkspaceInitialization | null> {
  // A plain folder (Labs) is local only and never carries git options.
  const plainFolder =
    s.repoType === 'local' && !s.repositoryCheckout ? (s.plainFolder ?? null) : null;
  const repositoryCheckout = s.repositoryCheckout;
  // No worktree on a local folder works in place: a branch is optional there
  // (a plain non-git folder has none), but one that is given is still checked.
  const branchOptional = (s.skipIsolation && s.repoType === 'local' && !s.branch) || !!plainFolder;
  if (!repositoryCheckout && !s.isNewRepo && s.repoType !== 'remote' && !branchOptional) {
    const branchValidation = validateBranchName(s.branch);
    if (!branchValidation.valid) throw new Error(branchValidation.error);
  }
  const promptValidation = validateInitialPrompt(s.prompt);
  if (!promptValidation.valid) throw new Error(promptValidation.error);

  // GitHub picks validate the URL; remote paths live on the remote server.
  if (s.repoType === 'github' && s.githubUrl) {
    const repoValidation = yield* call(validateRepoPath, s.githubUrl, false);
    if (!isCurrent()) return null;
    if (!repoValidation.valid) throw new Error(repoValidation.error);
  } else if (plainFolder) {
    // An existing folder is used as-is; a new one may not exist yet.
    const repoValidation = yield* call(
      validateRepoPath,
      s.repoPath,
      plainFolder === 'new',
      plainFolder === 'existing',
    );
    if (!isCurrent()) return null;
    if (!repoValidation.valid) throw new Error(repoValidation.error);
  } else if (!repositoryCheckout && s.repoType !== 'remote') {
    // No worktree on a local folder works in place, so a plain (non-git)
    // folder is fine and is never initialized as a repo.
    const repoValidation = yield* call(
      validateRepoPath,
      s.repoPath,
      s.isNewRepo,
      Boolean(s.skipIsolation && s.repoType === 'local'),
    );
    if (!isCurrent()) return null;
    if (!repoValidation.valid) throw new Error(repoValidation.error);
  }

  // A PR mention checks out the PR head as `branch` and diffs against its target (PROTOCOL §5.1).
  const prBranchActive = !repositoryCheckout && !!s.selectedPRBranch && !s.isNewRepo;
  const baseBranch = repositoryCheckout?.branch ?? (s.isNewRepo ? 'main' : s.branch);
  const remoteSetup = !repositoryCheckout && s.remoteSetup ? s.remoteSetup : null;
  const environmentConfig = remoteSetup
    ? {
        type: 'remote' as const,
        ssh: {
          host: remoteSetup.host,
          port: remoteSetup.port || 22,
          user: remoteSetup.username,
          password: remoteSetup.password,
          key_path: remoteSetup.keyPath,
          use_agent: remoteSetup.useAgent,
          transport: remoteSetup.transport,
          ws_url: remoteSetup.wsUrl,
        },
        workspace_path: remoteSetup.workspacePath,
      }
    : undefined;

  const state = appStore.state;
  const { selectedSpecialist, selectedModel, modelWasOverridden, selectedReasoningEffort } =
    s.agent;
  let agentName: string = m.workspace_fileChanges_agent_label();
  let specialistId: string | undefined;
  if (selectedSpecialist) {
    const specialist = selectSpecialists.select(state).find((sp) => sp.id === selectedSpecialist);
    agentName = specialist?.name ?? m.workspace_fileChanges_agent_label();
    specialistId = selectedSpecialist;
  }

  const contextReferences: Json[] = remoteSetup ? [remoteSetup as unknown as Json] : [];
  if (s.checkoutContextUrl)
    contextReferences.push({
      type: 'url',
      provider: 'gitlab',
      url: s.checkoutContextUrl,
      title: s.checkoutContextUrl,
      content: s.checkoutContextUrl,
    });
  for (const mention of s.contextMentions) {
    let parsedMetadata: Record<string, any> = {};
    if (mention.metadata) {
      try {
        parsedMetadata = JSON.parse(mention.metadata);
      } catch {
        // Ignore parse errors
      }
    }
    contextReferences.push({
      type: mention.itemType,
      provider: mention.provider,
      identifier: mention.identifier,
      title: mention.title,
      url: mention.url,
      content: compactContextContent(mention, parsedMetadata),
      metadata: parsedMetadata,
    } as Json);
  }
  contextReferences.push(...(parseFileMentions(s.fileMentions) as unknown as Json[]));
  contextReferences.push(...s.runtimeReferences);
  contextReferences.push(...folderReferences(s.stagedItems));

  const imageBlocks = s.stagedItems.filter(isImageItem).map((item) => ({
    type: 'image' as const,
    data: item.imageData as string,
    mimeType: item.imageMimeType as string,
    ...(item.placementFileName ? { placementFileName: item.placementFileName } : {}),
  }));

  const resolvedBehaviorPrompt = selectedSpecialist
    ? selectEffectiveBehaviorPrompt.select(state, selectedSpecialist)
    : undefined;
  // Model resolution is daemon-owned (PROTOCOL §5.11): submit `model` only for an explicit pick.
  const { model: resolvedModel, provider: submitProvider } = resolveSubmitModelAndProvider(
    modelWasOverridden && selectedModel ? selectedModel : undefined,
    s.agent.selectedProvider ?? '',
  );
  if (s.repoConfigUnavailable && !plainFolder)
    throw new Error(m.workspace_setupScript_configUnavailable_description());
  const atomicCreate = selectWorkspaceCreateAtomicSupported.select(state);
  const createAttachments = atomicCreate
    ? yield* call(prepareWorkspaceCreateAttachments, s.stagedItems as ContextItem[], isCurrent)
    : [];
  if (atomicCreate && !isCurrent()) {
    yield* call(abortPreparedCreateAttachments, createAttachments);
    return null;
  }

  // On older daemons without `workspaceCreateAtomic: 1`, staged files and images
  // hold the first message until post-create placement (create → place → send).
  const hasStagedFiles =
    !atomicCreate && (hasStagedFileItems(s.stagedItems as ContextItem[]) || imageBlocks.length > 0);
  const prompt = s.prompt.trim();
  const startOnPlacement = initialAgentPlacement(s.agent.startOnMachineId, {
    cloudEntries: state.cloudMachines?.entries === true,
    providerOf: (id) => state.cloudMachines?.providers[id]?.provider,
  });
  const initialAgent = {
    // General uses the daemon placeholder so naming does not depend on UI locale.
    ...(specialistId !== undefined ? { name: agentName } : {}),
    nameExplicitlySet: false,
    rememberSpecialist: true,
    model: resolvedModel,
    ...(selectedReasoningEffort !== undefined ? { reasoningEffort: selectedReasoningEffort } : {}),
    specialist: specialistId,
    behaviorPrompt: resolvedBehaviorPrompt,
    prompt: hasStagedFiles ? undefined : prompt || undefined,
    agentType: createAgentTypeId('workspace'),
    provider: submitProvider,
    // Start On: a runner, or the host picked explicitly ({ target: "local" }); no choice is omitted.
    ...(startOnPlacement ? { placement: startOnPlacement } : {}),
    contextReferences:
      !hasStagedFiles && contextReferences.length > 0 ? contextReferences : undefined,
    imageBlocks:
      !atomicCreate && !hasStagedFiles && imageBlocks.length > 0 ? imageBlocks : undefined,
    ...(atomicCreate && createAttachments.length > 0 ? { attachments: createAttachments } : {}),
    metadata: {
      source: 'compact-initializer',
      isInitialAgent: true,
      specialist: specialistId ?? undefined,
      provider: submitProvider,
      workMode: s.agent.isTeamMode ? 'team' : 'single',
      createdAt: new Date().toISOString(),
    },
  };

  // Import a session: with `workspaceCreateAtomic: 1` the daemon imports the
  // session, places attachments and sends the first prompt inside `workspace.create`;
  // on older daemons the saga imports after create and sends any held message.
  const importSession = s.importSession ?? null;
  const atomicImportSession =
    atomicCreate && importSession
      ? {
          provider: importSession.provider,
          sessionId: importSession.sessionId,
          ...(importSession.title.trim() ? { name: importSession.title.trim() } : {}),
          ...(prompt ? { prompt } : {}),
          ...(contextReferences.length > 0 ? { contextReferences } : {}),
          ...(createAttachments.length > 0 ? { attachments: createAttachments } : {}),
        }
      : undefined;
  const importHeldMessage =
    !atomicCreate && importSession && (prompt || hasStagedFiles || contextReferences.length > 0);
  const wantPullBeforeCreate =
    !plainFolder &&
    shouldPullSourceRepositoryBeforeCreate({
      branchBehind: s.branchBehind,
      isLocalRepository: s.repoType === 'local',
      isNewRepository: s.isNewRepo,
      skipIsolation: s.skipIsolation,
      pullEnabled: s.pullEnabled,
    });
  const selectedPrNumber =
    !plainFolder && !repositoryCheckout && s.selectedPrNumber ? s.selectedPrNumber : undefined;
  const isGithubPick = s.repoType === 'github' && !!s.githubUrl;
  // The shown script runs as-is, except the unedited repo-config script (PROTOCOL §5.1).
  const setupScriptParam = resolveSetupScriptParam({
    setupScript: s.setupScript,
    setupScriptName: s.setupScriptName,
    setupScriptNameSource: s.setupScriptNameSource,
    explicitChoice: s.setupScriptExplicit || (s.repoType === 'gitlab' && s.repoConfigError),
    repoPath: s.setupScriptProbeKey,
    repoConfigScript: s.repoConfigScript,
    repoConfigScriptRepo: s.repoConfigScriptRepo,
  });
  const requestContextLinks = buildContextLinks(
    s.contextMentions,
    s.checkoutContextUrl && repositoryCheckout && s.checkoutInstanceBaseUrl
      ? {
          url: s.checkoutContextUrl,
          instanceBaseUrl: s.checkoutInstanceBaseUrl,
          projectPath: repositoryCheckout.projectPath,
        }
      : undefined,
  );
  // Workspace lineage: an older daemon would ignore the option, so send it only when supported.
  const parentWorkspaceId =
    s.parentWorkspaceId?.trim() && selectWorkspaceLineageSupported.select(appStore.state)
      ? s.parentWorkspaceId
      : undefined;
  const baseCreateRequest = plainFolder
    ? buildPlainFolderCreateRequest({
        title: s.prefillTitle || '',
        repositoryPath: s.repoPath,
        contextLinks: requestContextLinks,
        ...(atomicImportSession
          ? { importSession: atomicImportSession }
          : importSession
            ? {}
            : { initialAgent }),
      })
    : {
        title: s.prefillTitle || '',
        ...(repositoryCheckout
          ? { repositoryCheckout }
          : {
              repositoryPath: isGithubPick
                ? undefined
                : String(remoteSetup?.workspacePath || s.repoPath),
              githubUrl: s.repoType === 'github' && s.githubUrl ? s.githubUrl : undefined,
              // In place, the row names the folder's own branch (its current
              // one, or main for a new repository), never a generated one.
              branch: prBranchActive
                ? s.selectedPRBranch
                : s.skipIsolation && s.repoType === 'local' && baseBranch
                  ? String(baseBranch)
                  : undefined,
              baseRef: prBranchActive
                ? s.selectedPRTargetBranch || undefined
                : s.skipIsolation && !baseBranch
                  ? undefined
                  : String(baseBranch),
              environmentConfig,
              isNewRepo: Boolean(s.isNewRepo),
              skipIsolation: s.skipIsolation || undefined,
              ...(atomicCreate && wantPullBeforeCreate ? { pullSourceBranch: true } : {}),
            }),
        ...(atomicCreate && selectedPrNumber ? { prNumber: selectedPrNumber } : {}),
        contextLinks: requestContextLinks,
        setupScript: setupScriptParam,
        scope: s.scope || undefined,
        ...(atomicImportSession
          ? { importSession: atomicImportSession }
          : importSession
            ? {}
            : { initialAgent }),
      };
  const createRequest = parentWorkspaceId
    ? { ...baseCreateRequest, parentWorkspaceId }
    : baseCreateRequest;
  const ghInfo = isGithubPick ? parseGitHubUrl(s.githubUrl) : null;
  const request: WorkspaceInitializationRequest = {
    entrypoint: 'compact',
    admission: s.admission,
    createRequest: createRequest as WorkspaceInitializationRequest['createRequest'],
    pull:
      !atomicCreate && wantPullBeforeCreate
        ? { repositoryPath: s.repoPath, branch: s.branch }
        : undefined,
    agentTitle: importSession?.title.trim() || agentName,
    stagedItems: s.stagedItems,
    heldMessage:
      hasStagedFiles || importHeldMessage
        ? { content: prompt, imageBlocks, contextReferences }
        : undefined,
    deliverHeldMessageInBackground: true,
    ...(!atomicCreate && importSession
      ? {
          importSession: {
            provider: importSession.provider,
            sessionId: importSession.sessionId,
            ...(importSession.title.trim() ? { name: importSession.title.trim() } : {}),
          },
        }
      : {}),
    ...(atomicImportSession && importSession
      ? { importSessionProvider: importSession.provider }
      : {}),
    lastSubmittedAgent:
      s.rememberStartOn === undefined
        ? s.agent
        : { ...s.agent, startOnMachineId: s.rememberStartOn },
    rememberAgentRepoKey: s.rememberAgentRepoKey,
    rememberBranch:
      !plainFolder &&
      !repositoryCheckout &&
      s.formPersistence &&
      s.repoPath &&
      baseBranch &&
      !s.isNewRepo
        ? { repoPath: s.repoPath, branch: baseBranch }
        : undefined,
    // A plain folder never carries PR context, even one picked before switching.
    selectedPrNumber: !atomicCreate ? selectedPrNumber : undefined,
    recentGitHubRepository: ghInfo
      ? {
          repository: `${ghInfo.owner}/${ghInfo.repo}`,
          name: ghInfo.repo,
          owner: ghInfo.owner,
          githubUrl: `https://github.com/${ghInfo.owner}/${ghInfo.repo}`,
        }
      : undefined,
    setupScriptRecord: plainFolder
      ? undefined
      : setupScriptRecord(
          s,
          s.setupScriptRepoKey,
          s.repoType === 'github' ? s.githubUrl : undefined,
          m.workspace_setupScriptEditor_customScript_name(),
          s.setupScriptProbeKey,
        ),
    completion: {
      draft: s.draft,
      compactFormState: compactCompletionFormState(s),
      // A newly created repository now exists, so the next form opens it as an existing repo.
      // A plain folder (made with New or picked) now exists too: the next form
      // re-checks it and reopens it as an existing plain folder.
      lastSelectedRepo:
        plainFolder && s.formPersistence && s.repoPath
          ? { path: s.repoPath, type: 'local', isValidPath: true, plainFolder: true }
          : s.formPersistence && s.repoPath && (s.repoType === 'local' || s.repoType === 'github')
            ? {
                path: s.repoPath,
                type: s.repoType,
                ...(s.githubUrl ? { githubUrl: s.githubUrl } : {}),
                isValidPath: s.isNewRepo ? true : s.isValidPath,
                ...(s.scope ? { scope: s.scope } : {}),
              }
            : undefined,
    },
  };
  return { request, prepared: { pull: Boolean(request.pull) } };
}

export function* prepareOnboardingWorkspaceInitialization(
  s: OnboardingWorkspaceInitializationSubmission,
  isCurrent: () => boolean,
): SagaGenerator<PreparedWorkspaceInitialization | null> {
  const reduxState = appStore.state;
  const { provider, model, behaviorPrompt, specialistId, specialistName } = yield* call(
    resolveOnboardingModel,
    reduxState,
    s.modelWasOverridden && s.selectedModel
      ? { model: s.selectedModel, provider: s.selectedProvider }
      : undefined,
  );
  if (!isCurrent()) return null;
  const agentName = specialistName ?? m.workspace_fileChanges_agent_label();
  if (!s.modelWasOverridden) {
    const commits: Parameters<Parameters<typeof commitOnboardingDefaultModel>[0]['dispatch']>[0][] =
      [];
    commitOnboardingDefaultModel({
      provider,
      effectiveDefaultModel:
        s.defaultModelPreview?.provider === provider ? s.defaultModelPreview.model : undefined,
      activeProviderId: selectActiveProviderId.select(reduxState) ?? '',
      dispatch: (action) => commits.push(action),
    });
    for (const action of commits) yield* put(action);
  }
  const { project, treatAsNewRepo, effectiveBranch, prompt } = s;
  const fileItems = s.stagedItems.filter((item) => !isImageItem(item));
  const contextReferences: ContextReference[] = [
    ...parseContextMentions(s.contextMentions),
    ...parseFileMentions(s.fileMentions),
    ...(s.runtimeReferences as unknown as ContextReference[]),
    ...(folderReferences(fileItems) as unknown as ContextReference[]),
  ];
  const imageBlocks = heldImageBlocks(s.stagedItems as ContextItem[]);
  const setupScriptParam = resolveSetupScriptParam({
    setupScript: s.setupScript,
    setupScriptName: s.setupScriptName,
    setupScriptNameSource: s.setupScriptNameSource,
    repoPath: project.repoPath,
    repoConfigScript: s.repoConfigScript,
    repoConfigScriptRepo: s.repoConfigScriptRepo,
  });
  const isGithubPick = project.type === 'github' && !!project.githubUrl;
  // A plain folder (Labs) never comes from the GitHub tab and never carries git options.
  const plainFolder = project.type !== 'github' ? (s.plainFolder ?? null) : null;
  if (plainFolder) {
    const repoValidation = yield* call(
      validateRepoPath,
      project.repoPath,
      plainFolder === 'new',
      plainFolder === 'existing',
    );
    if (!isCurrent()) return null;
    if (!repoValidation.valid) throw new Error(repoValidation.error);
  }
  const atomicCreate = selectWorkspaceCreateAtomicSupported.select(reduxState);
  const createAttachments = atomicCreate
    ? yield* call(prepareWorkspaceCreateAttachments, s.stagedItems as ContextItem[], isCurrent)
    : [];
  if (atomicCreate && !isCurrent()) {
    yield* call(abortPreparedCreateAttachments, createAttachments);
    return null;
  }
  const hasStagedFiles =
    !atomicCreate && (hasStagedFileItems(fileItems as ContextItem[]) || imageBlocks.length > 0);
  // Import a session (Sessions tab): with `workspaceCreateAtomic: 1` the daemon
  // imports the session and sends the prompt inside `workspace.create`; on older
  // daemons the saga imports after create.
  const importSession = project.type === 'local' ? (s.importSession ?? null) : null;
  const importTitle = importSession?.title.trim() ?? '';
  const atomicImportSession =
    atomicCreate && importSession
      ? {
          provider: importSession.provider,
          sessionId: importSession.sessionId,
          ...(importTitle ? { name: importTitle } : {}),
          ...(prompt ? { prompt } : {}),
          ...(contextReferences.length > 0
            ? { contextReferences: contextReferences as unknown as Json[] }
            : {}),
          ...(createAttachments.length > 0 ? { attachments: createAttachments } : {}),
        }
      : undefined;
  const wantPullBeforeCreate =
    !plainFolder &&
    shouldPullSourceRepositoryBeforeCreate({
      branchBehind: s.branchBehind,
      isLocalRepository: project.type === 'local',
      isNewRepository: treatAsNewRepo,
      skipIsolation: s.skipIsolation,
      pullEnabled: s.pullEnabled,
    });
  const selectedPrNumber = plainFolder ? undefined : (s.selectedPrNumber ?? undefined);
  const initialAgent: NonNullable<WorkspaceInitializationRequest['createRequest']>['initialAgent'] =
    {
      // A placeholder like the new-workspace form's, so the agent names itself;
      // General uses the daemon placeholder so naming does not depend on UI locale.
      ...(specialistName !== undefined ? { name: agentName } : {}),
      nameExplicitlySet: false,
      model,
      prompt: hasStagedFiles ? undefined : prompt,
      agentType: createAgentTypeId('workspace'),
      specialist: specialistId ?? undefined,
      behaviorPrompt,
      provider,
      contextReferences:
        !hasStagedFiles && contextReferences.length > 0 ? contextReferences : undefined,
      imageBlocks:
        !atomicCreate && !hasStagedFiles && imageBlocks.length > 0 ? imageBlocks : undefined,
      ...(atomicCreate && createAttachments.length > 0 ? { attachments: createAttachments } : {}),
      metadata: {
        source: 'onboarding',
        isInitialAgent: true,
        specialist: specialistId ?? undefined,
      },
    };
  const request: WorkspaceInitializationRequest = {
    entrypoint: 'onboarding',
    admission: s.admission,
    pull:
      !atomicCreate && wantPullBeforeCreate
        ? { repositoryPath: project.repoPath, branch: project.branch }
        : undefined,
    createRequest: plainFolder
      ? buildPlainFolderCreateRequest({
          title: '',
          repositoryPath: project.repoPath,
          contextLinks: buildContextLinks(s.contextMentions),
          linearIssue: extractLinearIssue(contextReferences),
          sentryIssue: extractSentryIssue(contextReferences),
          ...(atomicImportSession
            ? { importSession: atomicImportSession }
            : importSession
              ? {}
              : { initialAgent }),
        })
      : ({
          title: '',
          repositoryPath: isGithubPick ? undefined : project.repoPath,
          githubUrl: project.githubUrl,
          baseRef: treatAsNewRepo ? 'main' : effectiveBranch,
          // In place, the row names the folder's own branch (see compact).
          ...(s.skipIsolation && project.type !== 'github'
            ? { branch: treatAsNewRepo ? 'main' : effectiveBranch || undefined }
            : {}),
          isNewRepo: treatAsNewRepo,
          skipIsolation: s.skipIsolation || undefined,
          ...(atomicCreate && wantPullBeforeCreate ? { pullSourceBranch: true } : {}),
          ...(atomicCreate && selectedPrNumber ? { prNumber: selectedPrNumber } : {}),
          scope: project.scope || undefined,
          setupScript: setupScriptParam,
          contextLinks: buildContextLinks(s.contextMentions),
          linearIssue: extractLinearIssue(contextReferences),
          sentryIssue: extractSentryIssue(contextReferences),
          ...(atomicImportSession
            ? { importSession: atomicImportSession }
            : importSession
              ? {}
              : { initialAgent }),
        } as WorkspaceInitializationRequest['createRequest']),
    agentTitle: importTitle || agentName,
    stagedItems: s.stagedItems,
    heldMessage:
      hasStagedFiles || (!atomicCreate && importSession && (prompt || contextReferences.length > 0))
        ? {
            content: prompt,
            imageBlocks,
            contextReferences: contextReferences as unknown as Json[],
          }
        : undefined,
    ...(!atomicCreate && importSession
      ? {
          importSession: {
            provider: importSession.provider,
            sessionId: importSession.sessionId,
            ...(importTitle ? { name: importTitle } : {}),
          },
        }
      : {}),
    ...(atomicImportSession && importSession
      ? { importSessionProvider: importSession.provider }
      : {}),
    lastSubmittedAgent: {
      selectedSpecialist: specialistId,
      isTeamMode: false,
      selectedModel: s.selectedModel,
      modelWasOverridden: s.modelWasOverridden,
      selectedReasoningEffort: undefined,
      selectedProvider: s.selectedProvider,
    },
    rememberBranch:
      !plainFolder && !treatAsNewRepo && project.repoPath && effectiveBranch.trim()
        ? { repoPath: project.repoPath, branch: effectiveBranch }
        : undefined,
    selectedPrNumber: !atomicCreate ? selectedPrNumber : undefined,
    setupScriptRecord: plainFolder
      ? undefined
      : setupScriptRecord(
          s,
          project.repoPath,
          project.type === 'github' ? project.githubUrl : undefined,
          m.onboarding_page_customScript_label(),
        ),
    completion: { draft: s.draft, onboarding: true },
  };
  return {
    request,
    prepared: { pull: Boolean(request.pull), specialistId, specialistName },
  };
}

/**
 * Continue from last-fetched (PROTOCOL §9.2): the same create, sent with
 * `skipBaseRefresh: true`, which also arms the may-be-out-of-date toast.
 */
export function withContinueFromLastFetched(
  prepared: PreparedWorkspaceInitialization,
  staleBase: WorkspaceInitializationStaleBase | undefined,
): PreparedWorkspaceInitialization {
  if (!staleBase || !prepared.request.createRequest) return prepared;
  return {
    ...prepared,
    request: {
      ...prepared.request,
      createRequest: { ...prepared.request.createRequest, skipBaseRefresh: true },
      staleBase,
    },
  };
}
