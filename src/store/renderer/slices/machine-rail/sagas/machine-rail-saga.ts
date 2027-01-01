import { approvedWebView } from '$features/desktop-views/web-bench';
import { syncAppShell } from '$features/desktop-views/app-shell';
/**
 * Machine Rail Saga
 *
 * Mirrors the window's machine rail from main into the slice (first read plus
 * every `machine-rail:changed` push) and sends rail requests to main. Main
 * owns the list, the selection and the per-machine renderers; nothing is
 * decided here.
 */

import { takeLatestFromSelector, type SelectorChannelPayload } from '@themislib/themis/saga';
import { buffers, eventChannel, type EventChannel } from 'redux-saga';
import { call, fork, put, select, take, takeEvery, takeLatest } from 'typed-redux-saga';

import { selectCurrentConnectionId } from '$store/renderer/slices/connections/connections-selectors';
import {
  benchReportRequested,
  benchLabelRequested,
  benchRenameRequested,
  localAssistantMessageRequested,
} from '../machine-rail-slice';
import { deliverBenchCommand } from '$features/bench/bench-bridge';
import { deliverLocalAssistantMessage } from '$features/bench/local-assistant-message';
import type { BenchFrameCommand, LocalAssistantMessage } from '$shared/types/bench';
import { startSplashGate } from '$features/backend/splash-gate';
import { notify } from '$lib/components/patterns/notify';
import { createLogger } from '$lib/utils/client-logger';
import { setInstalledViews } from '$shared/desktop-views';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import { m } from '$shared/paraglide/messages.js';
import { getLocale } from '$shared/paraglide/runtime.js';
import {
  MACHINE_HIDDEN_ATTRIBUTE,
  MACHINE_RAIL_MAX_SCRIMS,
  MACHINE_RAIL_CHANGED_EVENT,
  MACHINE_RAIL_POPUP_COMMAND_EVENT,
  MACHINE_RAIL_TOAST_EVENT,
  type FrameRailPopupCommand,
  type MachineRailBackdrop,
  type MachineRailHealthParams,
  type MachineRailState,
  type MachineRailToastEvent,
} from '$shared/types/machine-rail';
import { formatConnectionLabel, formatLocalMachineLabel } from '$lib/utils/connection-label';
import { prefersReducedMotion } from '$lib/utils/reduced-motion';
import { onWindowScrimChange, windowScrimColors } from '$lib/utils/window-scrim';
import { selectConnectionRecoveryTarget } from '../../connections/connections-selectors';
import { selectDaemonHealth } from '../../daemon-health/daemon-health-selectors';
import type { DaemonHealth } from '../../daemon-health/daemon-health-types';
import {
  selectBenchView,
  selectIsRailMachineShown,
  selectMachineRailEnabled,
  selectMachineRailShown,
  selectRailBackdropInputs,
  type RailBackdropInputs,
} from '../machine-rail-selectors';
import {
  addRailMachineRequested,
  machineRailPopupCommandReceived,
  machineRailStateReceived,
  removeRailMachineRequested,
  reorderRailMachinesRequested,
  selectRailMachineRequested,
  setCustomViewsRequested,
  setMachineRailEnabledRequested,
} from '../machine-rail-slice';

const logger = createLogger('MachineRailSaga');
const MACHINE_RAIL = IPC_CHANNELS.MACHINE_RAIL;

/** Root attribute while the rail is on: the frame page paints the shell backdrop. */
const MACHINE_RAIL_ATTRIBUTE = 'data-machine-rail';
/** Root attribute while the rail takes space at the window's left edge. */
const MACHINE_RAIL_SHOWN_ATTRIBUTE = 'data-machine-rail-shown';

function getApi(): Window['electronAPI'] | undefined {
  return typeof window !== 'undefined' ? window.electronAPI : undefined;
}

function createChangedChannel(): EventChannel<MachineRailState> {
  return eventChannel<MachineRailState>((emit) => {
    const api = getApi();
    if (!api?.on) return () => {};
    const listenerId = api.on(MACHINE_RAIL_CHANGED_EVENT, (payload: MachineRailState) =>
      emit(payload),
    );
    return () => api.offById(MACHINE_RAIL_CHANGED_EVENT, listenerId);
  }, buffers.sliding<MachineRailState>(1));
}

function requireApi(): NonNullable<Window['electronAPI']> {
  const api = getApi();
  if (!api) throw new Error('electronAPI is not available');
  return api;
}

/** One function per request, each naming its channel, so the wire surface stays auditable. */
const railRequests = {
  getState: async () => (await requireApi().invoke(MACHINE_RAIL.GET_STATE, {})) as MachineRailState,
  select: async (id: string) =>
    (await requireApi().invoke(MACHINE_RAIL.SELECT, { id })) as MachineRailState,
  add: async (id: string) =>
    (await requireApi().invoke(MACHINE_RAIL.ADD, { id })) as MachineRailState,
  remove: async (id: string) =>
    (await requireApi().invoke(MACHINE_RAIL.REMOVE, { id })) as MachineRailState,
  reorder: async (machineIds: string[]) =>
    (await requireApi().invoke(MACHINE_RAIL.REORDER, { machineIds })) as MachineRailState,
  setCustomViews: async (enabled: boolean) =>
    (await requireApi().invoke(MACHINE_RAIL.SET_CUSTOM_VIEWS, { enabled })) as MachineRailState,
  setEnabled: async (enabled: boolean) =>
    (await requireApi().invoke(MACHINE_RAIL.SET_ENABLED, { enabled })) as MachineRailState,
};

// A selector can resolve the new view synchronously when the action lands.
function* publishRailState(state: MachineRailState) {
  setInstalledViews(state.customViews ? (state.installedViews ?? []) : []);
  syncAppShell(state);
  yield* put(machineRailStateReceived(state));
}

function* request(send: () => Promise<MachineRailState>) {
  try {
    const state = yield* call(send);
    yield* publishRailState(state);
  } catch (error) {
    logger.warn('machine rail request failed', error);
    yield* call(notify.error, m.machineRail_requestFailed_error());
  }
}

function toggleRootAttribute(name: string, active: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.toggleAttribute(name, active);
}

/**
 * A window's menus follow the workspace of the renderer it shows, so a
 * renderer reports its route again each time it becomes the shown one, and
 * main rebuilds the menus for it.
 */
async function reportShownWorkspace(): Promise<void> {
  const api = getApi();
  if (!api || typeof window === 'undefined') return;
  const match = window.location.pathname.match(/^\/workspace\/([^/?]+)/);
  const workspaceId = match && match[1] !== 'new' ? match[1] : undefined;
  await api
    .invoke(IPC_CHANNELS.WINDOW.SET_IN_WORKSPACE, { inWorkspace: !!workspaceId, workspaceId })
    .catch(() => {});
}

/**
 * Tell main this renderer has painted since it became the selected one. Main
 * keeps the previous machine up until then, so a switch has no blank frame.
 */
async function reportPainted(): Promise<void> {
  const api = getApi();
  if (!api || typeof requestAnimationFrame === 'undefined') return;
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  await api.invoke(MACHINE_RAIL.SHOWN, {}).catch(() => {});
}

function* shownWorker({ payload: shown }: SelectorChannelPayload<boolean>) {
  yield* call(toggleRootAttribute, MACHINE_HIDDEN_ATTRIBUTE, !shown);
  if (
    !shown ||
    (!(yield* select(selectMachineRailEnabled.select)) && !(yield* select(selectBenchView.select)))
  )
    return;
  yield* call(reportShownWorkspace);
  yield* call(reportPainted);
}

/** The probe the backdrop colours are resolved from (styled in app.css). */
const BACKDROP_PROBE_CLASS = 'machine-rail-backdrop-probe';

const VALID_THEME_VAR_NAME = /^--[a-zA-Z0-9-]+$/;
const VALID_THEME_VAR_VALUE = /^[\w\s().,%#/'"-]*$/;
const MAX_THEME_VARS = 128;

function readInlineThemeCssVars(): Record<string, string> {
  const vars: Record<string, string> = {};
  const style = document.documentElement.style;
  let count = 0;
  for (let i = 0; i < style.length && count < MAX_THEME_VARS; i++) {
    const name = style.item(i);
    if (name.length < 3 || name.length > 64 || !VALID_THEME_VAR_NAME.test(name)) continue;
    const value = style.getPropertyValue(name).trim();
    if (
      !value ||
      value.length > 256 ||
      !VALID_THEME_VAR_VALUE.test(value) ||
      /\burl\s*\(/i.test(value)
    ) {
      continue;
    }
    vars[name] = value;
    count += 1;
  }
  return vars;
}

/**
 * This renderer's backdrop and theme tokens, read once the theme for this
 * frame has been applied to the page.
 */
async function resolveBackdrop(inputs: RailBackdropInputs): Promise<MachineRailBackdrop | null> {
  if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined') return null;
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  const probe = document.createElement('div');
  probe.className = BACKDROP_PROBE_CLASS;
  if (inputs.opaque) probe.dataset.shellOpaque = '';
  document.body.append(probe);
  const background = getComputedStyle(probe).backgroundColor;
  probe.remove();
  const scrims = windowScrimColors().filter(Boolean).slice(-MACHINE_RAIL_MAX_SCRIMS);
  const themeMode = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  const themeCssVars = readInlineThemeCssVars();
  let locale: string | undefined;
  try {
    locale = getLocale();
  } catch {
    locale = undefined;
  }
  return {
    background,
    tint: inputs.tint,
    reducedMotion: prefersReducedMotion(),
    ...(scrims.length > 0 ? { scrims } : {}),
    themeMode,
    ...(Object.keys(themeCssVars).length > 0 ? { themeCssVars } : {}),
    ...(locale ? { locale } : {}),
  };
}

/**
 * Report this machine's shell backdrop, which the frame page paints under the
 * machine's view while it is shown (the rail strips each page's own shell
 * background so the tint can cross-fade between machines).
 */
function* reportBackdrop(inputs: RailBackdropInputs) {
  if (!inputs.enabled) return;
  const backdrop = yield* call(resolveBackdrop, inputs);
  if (!backdrop) return;
  yield* call(() =>
    requireApi()
      .invoke(MACHINE_RAIL.BACKDROP, backdrop)
      .catch(() => {}),
  );
}

function* backdropWorker({ payload: inputs }: SelectorChannelPayload<RailBackdropInputs>) {
  yield* reportBackdrop(inputs);
}

function createScrimChannel(): EventChannel<true> {
  return eventChannel<true>(
    (emit) => onWindowScrimChange(() => emit(true)),
    buffers.sliding<true>(1),
  );
}

/**
 * Report the backdrop again each time a modal scrim opens or closes over this
 * page, so the frame page dims the rail with the rest of the window.
 */
function* scrimWorker() {
  yield* reportBackdrop(yield* select(selectRailBackdropInputs.select));
}

/** Report this renderer's machine health, so every rail can mark a degraded machine. */
function* healthWorker({ payload: health }: SelectorChannelPayload<DaemonHealth>) {
  const params: MachineRailHealthParams = { degraded: health === 'degraded' };
  yield* call(() =>
    requireApi()
      .invoke(MACHINE_RAIL.HEALTH, params)
      .catch(() => {}),
  );
}

function* enabledWorker({ payload: enabled }: SelectorChannelPayload<boolean>) {
  yield* call(toggleRootAttribute, MACHINE_RAIL_ATTRIBUTE, enabled);
}

function* railShownWorker({ payload: shown }: SelectorChannelPayload<boolean>) {
  yield* call(toggleRootAttribute, MACHINE_RAIL_SHOWN_ATTRIBUTE, shown);
}

/**
 * Resolves once startup is over: the backend answered, a connection attempt
 * failed (the page then shows its usual cannot-connect dialog), or the splash
 * budget ran out.
 */
function waitForStartup(): Promise<void> {
  return new Promise((resolve) => {
    startSplashGate(resolve, { settleOnConnectFailure: true });
  });
}

/**
 * Tell main this renderer has started, so a machine the user is waiting for
 * can replace the one on screen. Its rail item spins until then, in place of
 * this renderer's startup splash, which is dropped here so it cannot fade out
 * over the page once shown.
 */
function* reportReady() {
  yield* call(waitForStartup);
  if (!(yield* select(selectIsRailMachineShown.select)) && typeof document !== 'undefined') {
    document.getElementById('splash')?.remove();
  }
  yield* call(() =>
    requireApi()
      .invoke(MACHINE_RAIL.READY, {})
      .catch(() => {}),
  );
}

function createToastChannel(): EventChannel<MachineRailToastEvent> {
  return eventChannel<MachineRailToastEvent>((emit) => {
    const api = getApi();
    if (!api?.on) return () => {};
    const listenerId = api.on(MACHINE_RAIL_TOAST_EVENT, (payload: MachineRailToastEvent) =>
      emit(payload),
    );
    return () => api.offById(MACHINE_RAIL_TOAST_EVENT, listenerId);
  }, buffers.expanding<MachineRailToastEvent>());
}

/** Marks a forwarded toast; a numbered variant of it identifies which one was activated. */
const FORWARDED_TOAST_CLASS = 'machine-rail-toast';

/**
 * Activations of forwarded toasts: a click or Enter anywhere on the toast
 * except its own buttons (the close button keeps its meaning).
 */
function createToastActivationChannel(): EventChannel<number> {
  return eventChannel<number>((emit) => {
    if (typeof document === 'undefined') return () => {};
    const onActivate = (event: Event): void => {
      if (event instanceof KeyboardEvent && event.key !== 'Enter') return;
      const target = event.target instanceof Element ? event.target : null;
      const toast = target?.closest(`.${FORWARDED_TOAST_CLASS}`);
      if (!toast || target?.closest('button')) return;
      for (const name of toast.classList) {
        const serial = Number(name.slice(FORWARDED_TOAST_CLASS.length + 1));
        if (name.startsWith(`${FORWARDED_TOAST_CLASS}-`) && Number.isInteger(serial)) emit(serial);
      }
    };
    document.addEventListener('click', onActivate);
    document.addEventListener('keydown', onActivate);
    return () => {
      document.removeEventListener('click', onActivate);
      document.removeEventListener('keydown', onActivate);
    };
  }, buffers.sliding<number>(1));
}

/**
 * Show a toast another machine raised while it was not shown, named after
 * that machine. Activating the toast switches the window to that machine.
 */
function* showForwardedToasts(channel: EventChannel<MachineRailToastEvent>) {
  const shown = new Map<number, { machineId: string; toastId: string | number }>();
  let nextSerial = 1;
  yield* fork(function* () {
    const activations = createToastActivationChannel();
    try {
      while (true) {
        const serial = yield* take(activations);
        const entry = shown.get(serial);
        if (!entry) continue;
        shown.delete(serial);
        yield* call(notify.dismiss, entry.toastId);
        yield* put(selectRailMachineRequested(entry.machineId));
      }
    } finally {
      activations.close();
    }
  });
  while (true) {
    const toast = yield* take(channel);
    const { connection } = yield* select(selectConnectionRecoveryTarget.select, toast.machineId);
    const machine = !connection
      ? toast.machineId
      : connection.isLocal
        ? formatLocalMachineLabel(connection)
        : formatConnectionLabel(connection);
    const serial = nextSerial++;
    const toastId = yield* call(
      notify[toast.kind],
      m.machineRail_toast_message({ machine, message: toast.message }),
      {
        ...(toast.description ? { description: toast.description } : {}),
        class: `cursor-pointer ${FORWARDED_TOAST_CLASS} ${FORWARDED_TOAST_CLASS}-${serial}`,
      },
    );
    shown.set(serial, { machineId: toast.machineId, toastId });
  }
}

function createPopupCommandChannel(): EventChannel<FrameRailPopupCommand> {
  return eventChannel<FrameRailPopupCommand>((emit) => {
    const api = getApi();
    if (!api?.on) return () => {};
    const listenerId = api.on(MACHINE_RAIL_POPUP_COMMAND_EVENT, (payload: FrameRailPopupCommand) =>
      emit(payload),
    );
    return () => api.offById(MACHINE_RAIL_POPUP_COMMAND_EVENT, listenerId);
  }, buffers.expanding<FrameRailPopupCommand>());
}

function* mirrorPopupCommands(channel: EventChannel<FrameRailPopupCommand>) {
  while (true) {
    const command = yield* take(channel);
    yield* put(machineRailPopupCommandReceived(command));
  }
}

function* mirrorPushes(channel: EventChannel<MachineRailState>) {
  while (true) {
    const state = yield* take(channel);
    yield* publishRailState(state);
  }
}

async function sendToLocalAssistant(text: string): Promise<{ ok: boolean }> {
  const result = (await getApi()?.invoke(IPC_CHANNELS.MACHINE_RAIL.SEND_LOCAL_ASSISTANT, {
    text,
  })) as { ok?: boolean } | undefined;
  return { ok: result?.ok === true };
}

function createLocalAssistantChannel(): EventChannel<LocalAssistantMessage> {
  return eventChannel<LocalAssistantMessage>((emit) => {
    const api = getApi();
    if (!api?.on) return () => {};
    const name = IPC_CHANNELS.MACHINE_RAIL.LOCAL_ASSISTANT_MESSAGE;
    const id = api.on(name, (message: LocalAssistantMessage) => emit(message));
    return () => api.offById(name, id);
  }, buffers.expanding<LocalAssistantMessage>());
}

function* answerLocalAssistantMessage({ requestId, text, deadline }: LocalAssistantMessage) {
  let ok = false;
  try {
    ok = yield* call(deliverLocalAssistantMessage, { text, deadline });
  } catch (error) {
    logger.warn('Local Assistant message failed', error);
  }
  try {
    yield* call(async () =>
      getApi()?.invoke(IPC_CHANNELS.MACHINE_RAIL.LOCAL_ASSISTANT_RESULT, { requestId, ok }),
    );
  } catch {
    /* The frame may have closed. */
  }
}

/** Apart from the rail, which only the desktop app has: every host settles the request. */
export function* localAssistantRequestSaga() {
  yield* takeEvery(localAssistantMessageRequested, function* (action) {
    try {
      yield* put(action.success(yield* call(sendToLocalAssistant, action.payload[0].text)));
    } catch (error) {
      logger.warn('Local Assistant request failed', error);
      yield* put(action.success({ ok: false }));
    }
  });
}

export function* machineRailSaga() {
  const webView = approvedWebView();
  if (webView) {
    yield* publishRailState({
      enabled: false,
      machineIds: [],
      selectedId: '',
      shownId: '',
      pendingId: '',
      degradedIds: [],
      customViews: true,
      viewId: webView.id === 'intent-bench' ? 'bench' : webView.id,
      bench: true,
      installedViews: [webView],
    });
    return;
  }
  // The rail needs main-owned views: it exists in the desktop app only.
  if (!getApi()?.on) return;

  yield* takeEvery(benchRenameRequested, function* ({ payload: [id, workspaceId, title, source] }) {
    if (source !== (yield* select(selectCurrentConnectionId.select))) return;
    try {
      const saved = yield* call(async () =>
        getApi()?.invoke(IPC_CHANNELS.CONNECTIONS.BENCH_RENAME, { id, workspaceId, title }),
      );
      if (!saved) throw new Error('Workspace rename failed');
    } catch {
      notify.error(m.workspace_client_updateFailed_error());
    }
  });
  const commands = eventChannel<BenchFrameCommand>((emit) => {
    const api = getApi();
    if (!api?.on) return () => {};
    const channel = IPC_CHANNELS.MACHINE_RAIL.BENCH_COMMAND;
    const id = api.on(channel, (command: BenchFrameCommand) => emit(command));
    return () => api.offById(channel, id);
  }, buffers.expanding<BenchFrameCommand>());
  yield* fork(function* () {
    try {
      while (true) {
        void deliverBenchCommand(yield* take(commands)).catch((error) =>
          logger.warn('Bench sidebar navigation failed', error),
        );
      }
    } finally {
      commands.close();
    }
  });
  yield* takeEvery(createLocalAssistantChannel(), answerLocalAssistantMessage);
  yield* takeEvery(benchReportRequested, function* ({ payload: [report] }) {
    try {
      yield* call(async () => getApi()?.invoke(IPC_CHANNELS.MACHINE_RAIL.BENCH_REPORT, report));
    } catch {
      /* The frame may have closed. */
    }
  });
  yield* takeEvery(benchLabelRequested, function* ({ payload: [id, workspaceId, label] }) {
    try {
      const saved = yield* call(async () =>
        getApi()?.invoke(IPC_CHANNELS.CONNECTIONS.BENCH_SET_LABEL, { id, workspaceId, label }),
      );
      if (!saved) throw new Error('Label update failed');
    } catch {
      notify.error(m.workspace_client_updateFailed_error());
    }
  });
  yield* takeLatestFromSelector(selectIsRailMachineShown, shownWorker);
  yield* takeLatestFromSelector(selectRailBackdropInputs, backdropWorker);
  yield* takeLatest(createScrimChannel(), scrimWorker);
  yield* takeLatestFromSelector(selectMachineRailEnabled, enabledWorker);
  yield* takeLatestFromSelector(selectMachineRailShown, railShownWorker);
  yield* takeLatestFromSelector(selectDaemonHealth, healthWorker);
  yield* takeEvery(selectRailMachineRequested, function* ({ payload: [id] }) {
    yield* request(() => railRequests.select(id));
  });
  yield* takeEvery(addRailMachineRequested, function* ({ payload: [id] }) {
    yield* request(() => railRequests.add(id));
  });
  yield* takeEvery(removeRailMachineRequested, function* ({ payload: [id] }) {
    yield* request(() => railRequests.remove(id));
  });
  yield* takeEvery(reorderRailMachinesRequested, function* ({ payload: [machineIds] }) {
    yield* request(() => railRequests.reorder(machineIds));
  });
  yield* takeEvery(setCustomViewsRequested, function* ({ payload: [enabled] }) {
    yield* request(() => railRequests.setCustomViews(enabled));
  });
  yield* takeEvery(setMachineRailEnabledRequested, function* ({ payload: [enabled] }) {
    yield* request(() => railRequests.setEnabled(enabled));
  });

  // Subscribe before the first read so a push in between is not lost.
  const channel = createChangedChannel();
  yield* fork(mirrorPushes, channel);
  yield* fork(mirrorPopupCommands, createPopupCommandChannel());
  yield* fork(showForwardedToasts, createToastChannel());
  yield* fork(reportReady);
  try {
    const state = yield* call(railRequests.getState);
    yield* publishRailState(state);
  } catch (error) {
    logger.warn('machine rail state read failed', error);
  }
}
