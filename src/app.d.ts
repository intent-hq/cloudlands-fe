// See https://kit.svelte.dev/docs/types#app
// for information about these interfaces

// Extend Svelte HTML types with standard attributes not yet in the typings
declare module 'svelte/elements' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface HTMLAttributes<T> {
    autocorrect?: 'on' | 'off' | string;
  }
}

declare global {
  namespace App {
    interface PageState {
      /** Correlates a presence follow with its route-derived tab projection only. */
      presenceFollowRequestId?: string;
    }
  }

  const __DEV_GIT_BRANCH__: string;

  const __APP_VERSION__: string;

  interface Window {
    intent?: {
      reduxContext?:
        | import('./store/renderer/types').ReduxStoreContext
        | import('./store/renderer/types').ReduxStoreContext[];
      enableReduxLogging?: () => void;
      disableReduxLogging?: () => void;
      debug?: {
        toggleReduxLogs?: () => void;
        toggleStateReferenceChecks?: () => void;
        toggleStructuredCloneChecks?: () => void;
      };
    };
    isStorybook?: boolean;
    electronAPI: {
      /** Preload decoding support; never the renderer's or daemon's receipt. */
      reviewMonitoring?: number;
      /** Main accepts pre-encoded `paramsJson` strings on `backend:request` / `backend:subscribe`. */
      paramsJson?: number;
      invoke: (channel: string, ...args: any[]) => Promise<any>;
      send: (channel: string, ...args: any[]) => void;
      // Returns a unique listener ID for use with offById()
      on: (channel: string, callback: (...args: any[]) => void) => string;
      // DEPRECATED: Use offById() instead - off() doesn't work reliably with context isolation
      off: (channel: string, callback: (...args: any[]) => void) => void;
      // Remove listener by ID - reliable with Electron's context isolation
      offById: (channel: string, listenerId: string) => void;
      once: (channel: string, callback: (...args: any[]) => void) => void;
      removeAllListeners: (channel: string) => void;
      // Diagnostics: live listener registrations per channel (absent in web/mock builds)
      getIpcListenerCounts?: () => Record<string, number>;
      // Optional structured log sender used by ClientLogger
      sendLog?: (log: {
        level: 'debug' | 'info' | 'warn' | 'error';
        name: string;
        message: string;
        data?: any;
        timestamp: string;
      }) => void;
      /** Host path of a dropped or natively picked File ('' when it has none). */
      getPathForFile?: (file: File) => string;
      /** Intent OS: native file choosers do not work, use the in-app picker. */
      preferInAppPicker?: boolean;
      intentOs?: boolean;
      platform: string;
      arch: string;
      versions: {
        node: string;
        chrome: string;
        electron: string;
      };
      // Dev instance info - for running multiple concurrent dev servers
      devInstance: string | null;
      devPort: string | null;
    };
  }
}

export {};
