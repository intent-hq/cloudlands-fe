import { call, fork, put, takeEvery, type SagaGenerator } from 'typed-redux-saga';
import { selectLayoutIdsShowingTerminal } from '../../panel-layout/panel-layout-selectors';
import { terminalTabsRemoved } from '../../panel-layout/panel-layout-slice';

import {
  DEFAULT_TERMINAL_OVERLAY_HEIGHT,
  isValidTerminalOverlayHeight,
} from '$shared/utils/terminal-overlay-height';
import {
  getLocalStorageItem,
  getLocalStorageJSON,
  setLocalStorageJSON,
} from '../../../utils/safe-local-storage-saga';
import {
  selectHydratedWorkspacePlacements,
  selectTerminalOverlayHeight,
  selectWorkspaceTerminalState,
} from '../terminals-selectors';
import {
  CUSTOM_NAMES_STORAGE_KEY,
  STORAGE_KEY,
  WORKSPACE_STATE_STORAGE_KEY,
  addTerminal,
  closeTerminalOverlay,
  emptyWorkspaceState,
  getTerminalName,
  hydrateHeight,
  hydratePlacements,
  loadWorkspaceTerminals,
  openTerminalOverlay,
  removeTerminal,
  renameTerminal,
  saveTerminalMetadata,
  selectScript,
  selectTerminal,
  setTerminalOverlayHeight,
  setTerminalPlacement,
  toggleTerminalOverlay,
  type PersistedWorkspaceState,
  type TerminalMetadata,
  type TerminalPlacement,
} from '../terminals-slice';

const LEGACY_CUSTOM_NAMES_BUCKET = '__legacy__';
const TERMINAL_METADATA_STORAGE_PREFIX = 'terminal-metadata-';
const MAX_TERMINAL_METADATA_ENTRIES = 10;

type StoredCustomNames = Record<string, Record<string, string>>;
type WorkspaceStateAction =
  | ReturnType<typeof openTerminalOverlay>
  | ReturnType<typeof closeTerminalOverlay>
  | ReturnType<typeof toggleTerminalOverlay>
  | ReturnType<typeof selectTerminal>
  | ReturnType<typeof selectScript>
  | ReturnType<typeof addTerminal>
  | ReturnType<typeof setTerminalPlacement>;

const internallyHydratedLoads = new WeakSet<object>();

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === 'string')
  );
}

function isStoredCustomNames(value: unknown): value is StoredCustomNames {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every(isStringRecord)
  );
}

function isTerminalMetadata(value: unknown, workspaceId: string): value is TerminalMetadata {
  const metadata = value as TerminalMetadata;
  return (
    !!metadata &&
    typeof metadata === 'object' &&
    typeof metadata.terminalId === 'string' &&
    metadata.workspaceId === workspaceId &&
    typeof metadata.createdAt === 'string' &&
    (metadata.title === undefined || typeof metadata.title === 'string')
  );
}

function pruneEmptyCustomNameBuckets(all: StoredCustomNames): StoredCustomNames {
  return Object.fromEntries(
    Object.entries(all).filter(([, names]) => Object.keys(names).length > 0),
  );
}

function metadataStorageKey(workspaceId: string): string {
  return `${TERMINAL_METADATA_STORAGE_PREFIX}${workspaceId}`;
}

function* loadAllCustomNames(): SagaGenerator<StoredCustomNames> {
  const parsed = yield* call(getLocalStorageJSON<unknown>, CUSTOM_NAMES_STORAGE_KEY);
  if (parsed === undefined) return {};
  if (isStoredCustomNames(parsed)) return parsed;
  if (!isStringRecord(parsed)) return {};

  const migrated = { [LEGACY_CUSTOM_NAMES_BUCKET]: parsed };
  yield* call(setLocalStorageJSON, CUSTOM_NAMES_STORAGE_KEY, {
    [LEGACY_CUSTOM_NAMES_BUCKET]: { ...parsed },
  });
  return migrated;
}

function* persistCustomName(
  workspaceId: string,
  terminalId: string,
  customName: string | undefined,
): SagaGenerator<void> {
  const all = yield* call(loadAllCustomNames);
  delete all[LEGACY_CUSTOM_NAMES_BUCKET]?.[terminalId];
  all[workspaceId] ??= {};
  if (customName) all[workspaceId][terminalId] = customName;
  else delete all[workspaceId][terminalId];
  yield* call(setLocalStorageJSON, CUSTOM_NAMES_STORAGE_KEY, pruneEmptyCustomNameBuckets(all));
}

function* loadTerminalMetadata(workspaceId: string): SagaGenerator<TerminalMetadata[]> {
  const key = metadataStorageKey(workspaceId);
  const stored = yield* call(getLocalStorageJSON<unknown>, key);
  if (!Array.isArray(stored)) return [];

  const metadata = stored.filter((entry) => isTerminalMetadata(entry, workspaceId));
  if (metadata.length !== stored.length) yield* call(setLocalStorageJSON, key, metadata);
  return metadata;
}

function* loadWorkspaceStates(): SagaGenerator<Record<string, PersistedWorkspaceState>> {
  return (
    (yield* call(
      getLocalStorageJSON<Record<string, PersistedWorkspaceState>>,
      WORKSPACE_STATE_STORAGE_KEY,
    )) ?? {}
  );
}

function isTerminalPlacement(value: unknown): value is TerminalPlacement {
  return value === 'overlay' || value === 'panel';
}

function readStoredPlacements(
  state: PersistedWorkspaceState | undefined,
): Record<string, TerminalPlacement> | undefined {
  const stored = state?.placements;
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return undefined;
  const placements = Object.fromEntries(
    Object.entries(stored).filter(([, placement]) => isTerminalPlacement(placement)),
  );
  return Object.keys(placements).length > 0 ? placements : undefined;
}

function* persistWorkspaceState(workspaceId: string): SagaGenerator<void> {
  const workspaceState = yield* selectWorkspaceTerminalState.effect(workspaceId);
  if (workspaceState === emptyWorkspaceState) return;

  // Until the workspace's first load consumes them, stored placements are
  // carried forward so an early write cannot clobber them.
  const hydrated = yield* selectHydratedWorkspacePlacements.effect(workspaceId);
  const states = yield* call(loadWorkspaceStates);
  const height = states[workspaceId]?.height;
  states[workspaceId] = {
    isOpen: workspaceState.isOpen,
    activeTerminalId: workspaceState.activeTerminalId,
    placements: hydrated
      ? { ...hydrated, ...workspaceState.placements }
      : workspaceState.placements,
    ...(height !== undefined ? { height } : {}),
  };
  yield* call(setLocalStorageJSON, WORKSPACE_STATE_STORAGE_KEY, states);
}

/**
 * Heights persist independently of the loaded-workspace guard above: the
 * resize handle only renders for a mounted overlay, and the root overlay is
 * never hydrated through `loadWorkspaceTerminals`, so the height is merged
 * into whatever entry storage already holds instead of overwriting it.
 */
function* persistWorkspaceHeight(workspaceId: string): SagaGenerator<void> {
  const height = yield* selectTerminalOverlayHeight.effect(workspaceId);
  const states = yield* call(loadWorkspaceStates);
  states[workspaceId] = {
    ...(states[workspaceId] ?? { isOpen: false, activeTerminalId: null }),
    height,
  };
  yield* call(setLocalStorageJSON, WORKSPACE_STATE_STORAGE_KEY, states);
}

function* hydrateTerminalHeightWorker(): SagaGenerator<void> {
  const stored = yield* call(getLocalStorageItem, STORAGE_KEY);
  const parsed = stored ? Number.parseInt(stored, 10) : Number.NaN;
  const fallback = Number.isNaN(parsed) ? DEFAULT_TERMINAL_OVERLAY_HEIGHT : parsed;

  const states = yield* call(loadWorkspaceStates);
  const workspaceHeights: Record<string, number> = {};
  for (const [workspaceId, state] of Object.entries(states)) {
    const height = state?.height;
    if (typeof height === 'number' && isValidTerminalOverlayHeight(height)) {
      workspaceHeights[workspaceId] = height;
    }
  }
  yield* put(hydrateHeight(fallback, workspaceHeights));
}

/**
 * Placements hydrate at boot rather than through `loadWorkspaceTerminals`:
 * the production load always carries the daemon envelope (`savedState` null),
 * which skips the per-load storage read.
 */
function* hydrateWorkspacePlacementsWorker(): SagaGenerator<void> {
  const states = yield* call(loadWorkspaceStates);
  const workspacePlacements: Record<string, Record<string, TerminalPlacement>> = {};
  for (const [workspaceId, state] of Object.entries(states)) {
    const placements = readStoredPlacements(state);
    if (placements) workspacePlacements[workspaceId] = placements;
  }
  yield* put(hydratePlacements(workspacePlacements));
}

function* persistTerminalHeightWorker(
  action: ReturnType<typeof setTerminalOverlayHeight>,
): SagaGenerator<void> {
  const [workspaceId, height] = action.payload;
  if (!Number.isFinite(height)) return;
  yield* call(persistWorkspaceHeight, workspaceId);
}

function* persistTerminalNameWorker(
  action: ReturnType<typeof renameTerminal>,
): SagaGenerator<void> {
  const [workspaceId, terminalId, name] = action.payload;
  yield* call(persistCustomName, workspaceId, terminalId, name.trim() || undefined);
}

function* persistTerminalMetadataWorker(
  action: ReturnType<typeof saveTerminalMetadata>,
): SagaGenerator<void> {
  const [workspaceId, terminalId, title, createdAt] = action.payload;
  const existing = yield* call(loadTerminalMetadata, workspaceId);
  const index = existing.findIndex((metadata) => metadata.terminalId === terminalId);
  const current = index >= 0 ? existing[index] : undefined;
  const next: TerminalMetadata = {
    terminalId,
    workspaceId,
    createdAt: current?.createdAt ?? createdAt ?? '',
    title: title || current?.title || getTerminalName(terminalId),
  };
  const metadata =
    index >= 0
      ? existing.map((entry, entryIndex) => (entryIndex === index ? next : entry))
      : [...existing, next];
  yield* call(
    setLocalStorageJSON,
    metadataStorageKey(workspaceId),
    metadata.slice(-MAX_TERMINAL_METADATA_ENTRIES),
  );
}

function* removeTerminalPersistenceWorker(
  action: ReturnType<typeof removeTerminal>,
): SagaGenerator<void> {
  const [workspaceId, terminalId] = action.payload;
  // A removed terminal loses its tabs in every layout, including undo and reopen history.
  for (const layoutId of yield* selectLayoutIdsShowingTerminal.effect(terminalId)) {
    yield* put(terminalTabsRemoved(layoutId, terminalId));
  }
  const all = yield* call(loadAllCustomNames);
  delete all[LEGACY_CUSTOM_NAMES_BUCKET]?.[terminalId];
  delete all[workspaceId]?.[terminalId];
  yield* call(setLocalStorageJSON, CUSTOM_NAMES_STORAGE_KEY, pruneEmptyCustomNameBuckets(all));

  const metadata = yield* call(loadTerminalMetadata, workspaceId);
  yield* call(
    setLocalStorageJSON,
    metadataStorageKey(workspaceId),
    metadata.filter((entry) => entry.terminalId !== terminalId),
  );
  yield* call(persistWorkspaceState, workspaceId);
}

function* persistTerminalWorkspaceStateWorker(action: WorkspaceStateAction): SagaGenerator<void> {
  yield* call(persistWorkspaceState, action.payload[0]);
}

function* hydrateAndPersistLoadedTerminalsWorker(
  action: ReturnType<typeof loadWorkspaceTerminals>,
): SagaGenerator<void> {
  if (internallyHydratedLoads.has(action)) {
    internallyHydratedLoads.delete(action);
    return;
  }

  const [workspaceId, terminals, savedState] = action.payload;
  if (savedState !== undefined) {
    yield* call(persistWorkspaceState, workspaceId);
    return;
  }

  const states = yield* call(loadWorkspaceStates);
  const hydratedAction = loadWorkspaceTerminals(
    workspaceId,
    terminals,
    states[workspaceId] || null,
  );
  internallyHydratedLoads.add(hydratedAction);
  yield* put(hydratedAction);
}

function* watchTerminalPersistence(): SagaGenerator<void> {
  yield* takeEvery(setTerminalOverlayHeight, persistTerminalHeightWorker);
  yield* takeEvery(renameTerminal, persistTerminalNameWorker);
  yield* takeEvery(saveTerminalMetadata, persistTerminalMetadataWorker);
  yield* takeEvery(removeTerminal, removeTerminalPersistenceWorker);
  yield* takeEvery(
    [
      openTerminalOverlay,
      closeTerminalOverlay,
      toggleTerminalOverlay,
      selectTerminal,
      selectScript,
      addTerminal,
      setTerminalPlacement,
    ],
    persistTerminalWorkspaceStateWorker,
  );
  yield* takeEvery(loadWorkspaceTerminals, hydrateAndPersistLoadedTerminalsWorker);
}

/** Unregistered until the S20 middleware cutover. */
export function* terminalPersistenceSaga(): SagaGenerator<void> {
  yield* call(hydrateTerminalHeightWorker);
  yield* call(hydrateWorkspacePlacementsWorker);
  yield* fork(watchTerminalPersistence);
}
