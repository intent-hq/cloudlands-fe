/**
 * Machine Rail Slice
 *
 * A read-through view of the window's machine rail, which the main process
 * owns: the machines this window stays connected to and the one it shows. The
 * renderer dispatches intent (select, add, remove, turn the rail on or off);
 * the saga calls main, and main's reply or push is the only thing that changes
 * this state.
 */

import { createAction, createAsyncAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import type { FrameRailPopupCommand, MachineRailState } from '$shared/types/machine-rail';

interface MachineRailPopupEvent {
  seq: number;
  command: FrameRailPopupCommand;
}

export type MachineRailSliceState = MachineRailState & {
  popupEvent: MachineRailPopupEvent | null;
};

const initialState: MachineRailSliceState = {
  enabled: false,
  machineIds: [],
  selectedId: '',
  shownId: '',
  pendingId: '',
  degradedIds: [],
  popupEvent: null,
};

/** State from `machine-rail:get-state`, a request reply, or a `machine-rail:changed` push. */
export const machineRailStateReceived = createAction<[state: MachineRailState]>(
  'machineRail/stateReceived',
);

/** Popup or tooltip command relayed from the standalone frame rail via main. */
export const machineRailPopupCommandReceived = createAction<[command: FrameRailPopupCommand]>(
  'machineRail/popupCommandReceived',
);

export const selectRailMachineRequested = createAction<[id: string]>('machineRail/selectRequested');
export const addRailMachineRequested = createAction<[id: string]>('machineRail/addRequested');
export const removeRailMachineRequested = createAction<[id: string]>('machineRail/removeRequested');
/** A new rail order, from a drag or the keyboard. */
export const reorderRailMachinesRequested = createAction<[machineIds: string[]]>(
  'machineRail/reorderRequested',
);
export const setCustomViewsRequested = createAction<[enabled: boolean]>(
  'machineRail/setCustomViewsRequested',
);
export const setMachineRailEnabledRequested = createAction<[enabled: boolean]>(
  'machineRail/setEnabledRequested',
);

export const machineRailReducer = createReducer<MachineRailSliceState>(initialState);
machineRailReducer.with(machineRailStateReceived, (state, { payload: [next] }) => ({
  ...state,
  enabled: next.enabled,
  customViews: next.customViews,
  viewId: next.viewId,
  installedViews: next.installedViews,
  bench: next.bench,
  machineIds: [...next.machineIds],
  selectedId: next.selectedId,
  shownId: next.shownId,
  pendingId: next.pendingId,
  degradedIds: [...next.degradedIds],
}));
machineRailReducer.with(machineRailPopupCommandReceived, (state, { payload: [command] }) => ({
  ...state,
  popupEvent: { seq: (state.popupEvent?.seq ?? 0) + 1, command },
}));

export const benchReportRequested = createAction<
  [report: import('$shared/types/bench').BenchRendererReport]
>('machineRail/benchReportRequested');
export const benchRenameRequested = createAction<
  [id: string, workspaceId: string, title: string, source: string]
>('machineRail/benchRenameRequested');

/**
 * Show the local machine's Assistant in this window and send `text` to its
 * current thread. `ok` is true once that chat owns the message (sent, queued,
 * or shown there with its own retry); false means that it was not sent.
 */
export const localAssistantMessageRequested = createAsyncAction<
  [message: { text: string }],
  { ok: boolean }
>('machineRail/localAssistantMessage', 'machineRail/localAssistantMessageRequested');

export const benchLabelRequested = createAction<
  [id: string, workspaceId: string, label: string | null]
>('machineRail/benchLabelRequested');
