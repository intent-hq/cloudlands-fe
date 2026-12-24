/**
 * Storage Settings Slice
 *
 * Manages daemon-global disk space monitoring, consumption-rate history,
 * prioritized reclaimable directories, and cleanup actions (PROTOCOL §5.61).
 */

import { createAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import type { StorageStatusResponse } from '$lib/client/app-client';

export type StorageRangeHours = 6 | 24 | 168 | 720;

export type StorageState = {
  rangeHours: StorageRangeHours;
  category: string;
  loading: boolean;
  scanning: boolean;
  runningCleanup: boolean;
  deletingIds: string[];
  error: string | null;
  status: StorageStatusResponse | null;
};

const initialState: StorageState = {
  rangeHours: 24,
  category: 'all',
  loading: false,
  scanning: false,
  runningCleanup: false,
  deletingIds: [],
  error: null,
  status: null,
};

export const storagePageOpened = createAction<[]>('storage/pageOpened');
export const storagePageClosed = createAction<[]>('storage/pageClosed');
export const storageStatusRequested =
  createAction<[rangeHours?: StorageRangeHours, category?: string]>('storage/statusRequested');
export const storageRangeChanged =
  createAction<[rangeHours: StorageRangeHours]>('storage/rangeChanged');
export const storageCategoryChanged = createAction<[category: string]>('storage/categoryChanged');
export const storageScanRequested = createAction<[force?: boolean]>('storage/scanRequested');
export const storageDeleteRequested = createAction<[itemIds: string[]]>('storage/deleteRequested');
export const storageRunCleanupRequested = createAction<
  [options?: { includeArchivedWorkspaces?: boolean }]
>('storage/runCleanupRequested');

export const storageStatusLoaded =
  createAction<[rangeHours: StorageRangeHours, category: string, status: StorageStatusResponse]>(
    'storage/statusLoaded',
  );
export const storageStatusFailed = createAction<[error: string]>('storage/statusFailed');
export const storageScanSettled = createAction<[scanning: boolean]>('storage/scanSettled');
export const storageDeleteSettled = createAction<[itemIds: string[]]>('storage/deleteSettled');
export const storageCleanupSettled = createAction<[]>('storage/cleanupSettled');

export const storageReducer = createReducer<StorageState>(initialState);

storageReducer.with(storageStatusRequested, (state, { payload: [rangeHours, category] }) => ({
  ...state,
  rangeHours: rangeHours ?? state.rangeHours,
  category: category ?? state.category,
  loading: state.status === null,
  error: null,
}));

storageReducer.with(storageRangeChanged, (state, { payload: [rangeHours] }) => ({
  ...state,
  rangeHours,
  loading: true,
  error: null,
}));

storageReducer.with(storageCategoryChanged, (state, { payload: [category] }) => ({
  ...state,
  category,
  error: null,
}));

storageReducer.with(storageScanRequested, (state) => ({
  ...state,
  scanning: true,
  error: null,
}));

storageReducer.with(storageScanSettled, (state, { payload: [scanning] }) => ({
  ...state,
  scanning,
}));

storageReducer.with(storageDeleteRequested, (state, { payload: [itemIds] }) => ({
  ...state,
  deletingIds: Array.from(new Set([...state.deletingIds, ...itemIds])),
  error: null,
}));

storageReducer.with(storageDeleteSettled, (state, { payload: [itemIds] }) => {
  const done = new Set(itemIds);
  return {
    ...state,
    deletingIds: state.deletingIds.filter((id) => !done.has(id)),
  };
});

storageReducer.with(storageRunCleanupRequested, (state) => ({
  ...state,
  runningCleanup: true,
  error: null,
}));

storageReducer.with(storageCleanupSettled, (state) => ({
  ...state,
  runningCleanup: false,
}));

storageReducer.with(storageStatusLoaded, (state, { payload: [rangeHours, category, status] }) => {
  if (rangeHours !== state.rangeHours || category !== state.category) return state;
  return {
    ...state,
    loading: false,
    scanning: status.inventory.scanning,
    error: null,
    status,
  };
});

storageReducer.with(storageStatusFailed, (state, { payload: [error] }) => ({
  ...state,
  loading: false,
  scanning: false,
  error,
}));
