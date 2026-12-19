/**
 * Storage Settings Selectors
 */

import { store } from '../../store';

export const selectStorageStatus = store.createSelector((state) => state.storage.status);
export const selectStorageRangeHours = store.createSelector((state) => state.storage.rangeHours);
export const selectStorageCategory = store.createSelector((state) => state.storage.category);
export const selectStorageLoading = store.createSelector((state) => state.storage.loading);
export const selectStorageScanning = store.createSelector((state) => state.storage.scanning);
export const selectStorageRunningCleanup = store.createSelector(
  (state) => state.storage.runningCleanup,
);
export const selectStorageDeletingIds = store.createSelector((state) => state.storage.deletingIds);
export const selectStorageError = store.createSelector((state) => state.storage.error);
