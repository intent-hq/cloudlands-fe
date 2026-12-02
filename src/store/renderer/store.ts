import type { Store } from '@themislib/themis/svelte-store';

import {
  REDUX_DEBUG_LS_KEY,
  REDUX_DEBUG_LS_KEY_STATE_REFS_KEY,
  REDUX_DEBUG_LS_KEY_STRUCTURED_CLONE_KEY,
} from './constants';
import type { PreloadedStoreState, ReduxStoreContext } from './types';
import { safeLocalStorage } from '$lib/utils/safe-storage';
import { clearRendererStoreBridge, initRendererStoreBridge } from './renderer-store-bridge';
import { withPageBrowserHost } from './slices/connections/connections-browser-host';

export { store } from './configured-store';

type StoreDebugIntent = {
  reduxContext?: ReduxStoreContext | ReduxStoreContext[];
  debug?: {
    toggleReduxLogs?: () => void;
    toggleStateReferenceChecks?: () => void;
    toggleStructuredCloneChecks?: () => void;
  };
  enableReduxLogging?: () => void;
  disableReduxLogging?: () => void;
};

type StoreDebugWindow = Window &
  typeof globalThis & {
    intent?: StoreDebugIntent;
    isStorybook?: boolean;
  };

const cleanUpWindow = (context: ReduxStoreContext) => {
  if (typeof window === 'undefined') {
    return;
  }

  const debugWindow = window as StoreDebugWindow;

  if (!debugWindow.intent?.reduxContext) {
    return;
  }

  if (debugWindow.intent.reduxContext === context) {
    debugWindow.intent.reduxContext = undefined;
  }
  if (Array.isArray(debugWindow.intent.reduxContext)) {
    debugWindow.intent.reduxContext = debugWindow.intent.reduxContext.filter((existingContext) => {
      return existingContext !== context;
    });
  }
};

const exposeStoreContextDebug = (storeContext: ReduxStoreContext) => {
  if (typeof window === 'undefined') {
    return;
  }

  const debugWindow = window as StoreDebugWindow;

  debugWindow.intent = debugWindow.intent || {};

  if (debugWindow.intent.reduxContext === storeContext) {
    console.log('Context is exposed already');
  } else if (!debugWindow.intent.reduxContext) {
    debugWindow.intent.reduxContext = storeContext;
  } else {
    const list: ReduxStoreContext[] = [];
    const contexts = list.concat(debugWindow.intent.reduxContext).concat(storeContext);
    debugWindow.intent.reduxContext = contexts;
    // A nested lifecycle (a preview inside the app root) re-enters the same Store, where
    // Store.init() is a no-op; only a different Store instance is a second store.
    if (contexts.some((context) => context.store !== storeContext.store)) {
      const log = debugWindow.isStorybook ? console.log : console.error;
      log('Multiple Redux stores initialized:', contexts);
    }
  }

  if (!debugWindow.intent.debug) {
    debugWindow.intent.debug = {};
  }

  const parseStoredBoolean = (value: string | null): boolean | undefined => {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return undefined;
  };

  const toggleBooleanLsKey = (key: string) => {
    const currentValue = parseStoredBoolean(safeLocalStorage.getItem(key)) ?? false;
    safeLocalStorage.setItem(key, String(!currentValue));
  };

  const togglePresenceLsKey = (key: string) => {
    if (safeLocalStorage.getItem(key)) {
      safeLocalStorage.removeItem(key);
    } else {
      safeLocalStorage.setItem(key, 'true');
    }
  };

  const logReduxLoggingReloadMessage = () => {
    console.log('Redux logging preference updated. Reload to take effect.');
  };

  debugWindow.intent.enableReduxLogging = () => {
    safeLocalStorage.setItem(REDUX_DEBUG_LS_KEY, 'true');
    logReduxLoggingReloadMessage();
  };

  debugWindow.intent.disableReduxLogging = () => {
    safeLocalStorage.setItem(REDUX_DEBUG_LS_KEY, 'false');
    logReduxLoggingReloadMessage();
  };

  debugWindow.intent.debug.toggleReduxLogs = () => {
    toggleBooleanLsKey(REDUX_DEBUG_LS_KEY);
    logReduxLoggingReloadMessage();
  };

  debugWindow.intent.debug.toggleStateReferenceChecks = () => {
    togglePresenceLsKey(REDUX_DEBUG_LS_KEY_STATE_REFS_KEY);
  };

  debugWindow.intent.debug.toggleStructuredCloneChecks = () => {
    togglePresenceLsKey(REDUX_DEBUG_LS_KEY_STRUCTURED_CLONE_KEY);
  };
};

export const initAppStore = (
  store: Store<any, any>,
  loadedState?: PreloadedStoreState,
): ReduxStoreContext => {
  const disposeConfiguredStore = store.init(withPageBrowserHost(loadedState));

  const storeContext: ReduxStoreContext = {
    store,
    dispose: () => {
      cleanUpWindow(storeContext);
      try {
        disposeConfiguredStore();
      } finally {
        clearRendererStoreBridge(store);
      }
    },
  };

  exposeStoreContextDebug(storeContext);

  // Populate the renderer store bridge so that services reachable from the
  // main process (e.g. stream-manager.ts) can access dispatch/state without a
  // static import of this module (which would chain to Svelte store runtime).
  initRendererStoreBridge(store);

  return storeContext;
};
