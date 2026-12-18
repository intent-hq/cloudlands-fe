/**
 * Deep-links saga — the renderer half of `intent://` link delivery.
 *
 * The main process queues each renderer-bound action for its target window
 * (`src/features/deeplink/main/pending-deep-links.ts`) and nudges the window
 * over the `deep-link` channel. This saga drains its window's queue through
 * `deep-link:consume-pending` once on start (cold start / a just-opened
 * window) and again on every nudge, handling actions one at a time so two
 * links for the same folder cannot race into two workspaces.
 *
 * - `open?path=` (the `intent` CLI): open the workspace working in that folder,
 *   or open New Space on the folder with no worktree (`skipIsolation`) chosen.
 * - `open?id=`: open that workspace.
 * - `create` / `clone`: open the New Space form prefilled from the link. The
 *   link never creates a workspace by itself (`autoCreate` is ignored).
 * - `settings?beta=`: switch the update channel; `settings` alone opens Settings.
 * - `node-link` (queued by main for a node's `intent://pair` link, pending id
 *   only): Settings → Machines and the "make available" prompt.
 * - `node-invite` (queued by main for an `intent://node` link, pending id and
 *   name only): Settings → Machines, the prompt, then the backend claims it.
 */

import { handleNotificationNavigate } from '$features/notifications/notification-navigation';
import { call, delay, put, race, take, type SagaGenerator } from 'typed-redux-saga';

import { notify } from '$lib/components/patterns/notify';
import { invoke, isElectron } from '$lib/electron-bridge';
import { createLogger } from '$lib/utils/client-logger';
import { viewInstallRepository } from '$shared/view-install-link';
import { navigateToRoute } from '$lib/utils/navigation.client';
import { showWorkspaceSaga } from '$lib/utils/show-workspace';
import { DEEP_LINK_CHANNELS } from '$shared/ipc/channels';
import { m } from '$shared/paraglide/messages.js';
import type { Workspace } from '$shared/types';
import { SWITCH_TO_SETTINGS_TAB } from '$shared/types/connections';
import { createElectronChannel } from '../../../utils/ipc-channel';
import { selectPrincipalActionContext } from '../../principal/principal-selectors';
import {
  hostMembershipChanged,
  principalContextChanged,
  principalIdentityChanged,
  principalReceived,
} from '../../principal/principal-slice';
import { selectShowCreateModal } from '../../sidebar-nav/sidebar-nav-selectors';
import { setShowCreateModal } from '../../sidebar-nav/sidebar-nav-slice';
import { selectUpdateChannel } from '../../user-preferences/user-preferences-selectors';
import { setUpdateChannel } from '../../user-preferences/user-preferences-slice';
import { workspaceClient } from '../../workspace/utils/workspace.client';
import type { DeepLinkActionPayload } from '../deep-links-types';
import { DESKTOP_ONLY_DEEP_LINK_TYPES } from '$shared/deep-link-action-types';
import {
  nodeConnectionOpened,
  nodeInviteReceived,
  nodeLinkReceived,
} from '$features/nodes/nodes-slice';
import {
  WORKSPACE_PREFILL_KEY,
  buildCreatePrefill,
  findWorkspaceForFolder,
  folderTitle,
  normalizeFolderPath,
} from '../utils/deep-link-workspace';

const logger = createLogger('DeepLinksSaga');
let running = false;

function errorDetail(error: unknown): string | undefined {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;
}

function* listWorkspaces(): SagaGenerator<Workspace[]> {
  const result = yield* call([workspaceClient, workspaceClient.list]);
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

function* showWorkspace(workspaceId: string): SagaGenerator<void> {
  yield* call(showWorkspaceSaga, workspaceId);
}

function* openFolder(rawPath: string, alias?: string): SagaGenerator<void> {
  const folder = normalizeFolderPath(rawPath);
  try {
    const existing = findWorkspaceForFolder(yield* call(listWorkspaces), [folder, alias ?? '']);
    if (existing) {
      yield* call(showWorkspace, existing.id);
      return;
    }
    // A new folder never gets a workspace without a click: any web page can
    // send this link. Open New Space on the folder with no worktree instead.
    yield* call(openNewSpaceForm, {
      repoPath: folder,
      skipIsolation: true,
      title: folderTitle(folder),
    });
  } catch (error) {
    logger.warn('Failed to open folder from deep link', { folder, error });
    yield* call(notify.error, m.deeplink_links_openFolderFailed_error({ folder }), {
      description: errorDetail(error),
    });
  }
}

function* openWorkspaceById(workspaceId: string, agentId?: string): SagaGenerator<void> {
  try {
    const workspaces = yield* call(listWorkspaces);
    if (!workspaces.some((workspace) => workspace.id === workspaceId)) {
      yield* call(notify.error, m.deeplink_links_workspaceNotFound_error());
      return;
    }
    if (agentId) yield* call(showWorkspaceSaga, workspaceId, { query: { agent: agentId } });
    else yield* call(showWorkspace, workspaceId);
  } catch (error) {
    logger.warn('Failed to open workspace from deep link', { workspaceId, error });
    yield* call(notify.error, m.deeplink_links_workspaceNotFound_error(), {
      description: errorDetail(error),
    });
  }
}

function* openNewSpaceForm(prefill: Record<string, unknown>): SagaGenerator<void> {
  yield* call(() => sessionStorage.setItem(WORKSPACE_PREFILL_KEY, JSON.stringify(prefill)));
  // The New Space modal applies the prefill when it opens; if it is already
  // open, close it for a beat so the new link's prefill is applied instead of
  // lingering in sessionStorage until the next open.
  if (yield* selectShowCreateModal.effect()) {
    yield* put(setShowCreateModal(false));
    yield* delay(50);
  }
  yield* put(setShowCreateModal(true));
}

function* openCreateForm(params: Record<string, string>): SagaGenerator<void> {
  yield* call(openNewSpaceForm, buildCreatePrefill(params));
}

function* switchUpdateChannel(beta: string): SagaGenerator<void> {
  const target = beta === 'true' ? 'beta' : beta === 'false' ? 'stable' : null;
  if (!target) {
    yield* call(notify.error, m.deeplink_links_unsupported_error());
    return;
  }
  // A link — which any page can send — only toggles between stable and beta.
  // It never overrides an alpha or `disabled` choice made in Settings.
  const current = yield* selectUpdateChannel.effect();
  if (current !== 'stable' && current !== 'beta') {
    yield* call(notify.info, m.deeplink_links_channelUnchanged_message());
    return;
  }
  // The update-channel saga persists the preference and main checks the new
  // feed on switch (with its own "Checking…" feedback), so dispatching is all.
  if (current !== target) yield* put(setUpdateChannel(target));
  yield* call(
    notify.success,
    target === 'beta'
      ? m.deeplink_links_betaChannel_message()
      : m.deeplink_links_stableChannel_message(),
  );
}

export function* handleDeepLinkAction(action: DeepLinkActionPayload): SagaGenerator<void> {
  const params = action.params ?? {};
  switch (action.type) {
    case 'open':
      if (params.path) return yield* call(openFolder, params.path, params.alias);
      if (params.id) return yield* call(openWorkspaceById, params.id, params.agentId);
      break;
    case 'create':
      if (params.repo || params.githubUrl || params.prompt) {
        return yield* call(openCreateForm, params);
      }
      break;
    case 'clone':
      if (params.repo)
        return yield* call(openCreateForm, { ...params, githubUrl: params.repo, repo: '' });
      yield* call(notify.error, m.deeplink_links_cloneMissingRepo_error());
      return;
    case 'settings':
      if (params.installView && viewInstallRepository(params.installView)) {
        return yield* call(
          navigateToRoute,
          '/settings?tab=advanced&installView=' +
            encodeURIComponent(params.installView) +
            '#install-view',
        );
      }
      if (params.beta !== undefined) return yield* call(switchUpdateChannel, params.beta);
      // "Switch to" in Settings → Machines opens the same tab on the host it shows.
      if (params.tab === SWITCH_TO_SETTINGS_TAB)
        return yield* call(navigateToRoute, `/settings?tab=${SWITCH_TO_SETTINGS_TAB}`);
      return yield* call(navigateToRoute, '/settings');
    case 'node-link':
      if (params.connectionId) {
        yield* put(nodeConnectionOpened(params.connectionId, params.added === 'true'));
        return;
      }
      if (params.pendingId) {
        yield* put(
          nodeLinkReceived({
            pendingId: params.pendingId,
            label: params.label ?? '',
            existingId: params.existingId || null,
          }),
        );
        return;
      }
      break;
    case 'node-invite':
      if (params.pendingId) {
        yield* put(nodeInviteReceived({ pendingId: params.pendingId, label: params.label ?? '' }));
        return;
      }
      break;
    case 'notification':
      // A notification click queued by main while this renderer was starting.
      if (params.workspaceId) {
        return yield* call(handleNotificationNavigate, {
          workspaceId: params.workspaceId,
          ...(params.chief === 'true' ? { chief: true } : {}),
          ...(params.agentId ? { agentId: params.agentId } : {}),
          ...(params.tabId ? { tabId: params.tabId } : {}),
        });
      }
      break;
  }
  logger.warn('Unsupported deep link', { type: action.type, keys: Object.keys(params) });
  yield* call(notify.error, m.deeplink_links_unsupported_error());
}

function isActionPayload(value: unknown): value is DeepLinkActionPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as DeepLinkActionPayload).type === 'string' &&
    typeof (value as DeepLinkActionPayload).params === 'object'
  );
}

// The saga re-drains every second while links are held, so a failure that
// repeats is logged once until a read succeeds again.
let consumeFailureLogged = false;

function warnConsumeFailure(message: string, context: Record<string, unknown>): void {
  if (consumeFailureLogged) return;
  consumeFailureLogged = true;
  logger.warn(message, context);
}

/**
 * Take this window's queued actions from main and handle them in order.
 * Returns how many are still queued, or -1 when the queue could not be read.
 */
function* consumeAndHandle(types?: readonly string[]): SagaGenerator<number> {
  let result: { actions?: unknown; remaining?: unknown; error?: unknown } | undefined;
  try {
    result = yield* call(
      invoke<{ actions?: unknown; remaining?: unknown; error?: unknown }>,
      DEEP_LINK_CHANNELS.CONSUME_PENDING,
      types ? { types: [...types] } : {},
    );
  } catch (error) {
    warnConsumeFailure('Failed to consume pending deep links', { error });
    return -1;
  }
  if (!Array.isArray(result?.actions)) {
    warnConsumeFailure('Main sent a pending deep links reply without actions', {
      types,
      error: result?.error,
    });
    return -1;
  }
  consumeFailureLogged = false;
  const actions = result.actions;
  for (const action of actions) {
    if (!isActionPayload(action)) continue;
    try {
      yield* call(handleDeepLinkAction, action);
    } catch (error) {
      logger.warn('Deep link handler failed', { type: action.type, error });
    }
  }
  return typeof result?.remaining === 'number' ? result.remaining : 0;
}

/**
 * Drain this window's queue. Desktop-only `settings` links are handled right
 * away. Everything else needs the daemon to have admitted this window's
 * principal (`captureMutation` rejects workspace mutations before that, so a
 * link consumed during startup would be lost); until then it stays queued in
 * main. Returns how many actions are still waiting there.
 */
export function* drainPendingDeepLinks(): SagaGenerator<number> {
  // A failed desktop-only read (-1) must not hold back the rest of the queue.
  const remaining = yield* call(consumeAndHandle, DESKTOP_ONLY_DEEP_LINK_TYPES);
  if (remaining === 0) return 0;
  if (!(yield* selectPrincipalActionContext.effect())) return Math.max(remaining, 1);
  return Math.max(yield* call(consumeAndHandle), 0);
}

function* watchNudges(): SagaGenerator<void> {
  // Register the listener before the first drain: a nudge sent between the
  // drain and the subscription would otherwise be missed until the next one.
  const channel = createElectronChannel<{ pending: true }>('deep-link', {
    bufferPolicy: {
      kind: 'sliding',
      limit: 1,
      rationale: 'A nudge only says "drain the queue"; one pending nudge covers any number.',
    },
  });
  try {
    while (true) {
      const waiting = yield* call(drainPendingDeepLinks);
      if (waiting === 0) {
        yield* take(channel);
        continue;
      }
      // Links are held until admission: retry on a nudge, a principal read or
      // context change, or a periodic re-check (a connection-side change can
      // land without a principal action).
      yield* race({
        nudge: take(channel),
        changed: take([
          principalContextChanged,
          principalReceived,
          hostMembershipChanged,
          principalIdentityChanged,
        ]),
        recheck: delay(1000),
      });
    }
  } finally {
    channel.close();
  }
}

export function* deepLinksSaga(): SagaGenerator<void> {
  if (!isElectron() || running) return;
  running = true;
  try {
    yield* call(watchNudges);
  } finally {
    running = false;
  }
}
