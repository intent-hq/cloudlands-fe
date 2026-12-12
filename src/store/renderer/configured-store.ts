import { Store } from '@themislib/themis/svelte-store';
import type {
  StoreMiddleware,
  StoreSelector,
  StoreSelectorCallback,
  StoreStateFromReducers,
} from '@themislib/themis/types';
import { readable, type Readable } from 'svelte/store';

import { safeLocalStorage } from '$lib/utils/safe-storage';
import { REDUX_DEBUG_LS_KEY } from './constants';
import { middleware } from './middleware';
import { reducers } from './reducer';

type RendererStateMap = StoreStateFromReducers<typeof reducers>;
type RendererBaseStore = Store<RendererStateMap, typeof reducers>;
type RendererBoundState = ReturnType<RendererBaseStore['getStoreStateSnapshot']>;

/** A selector callback; `never` is the type its extra parameters get from context. */
type SelectorCallback<R = unknown> = (state: RendererBoundState, ...args: never[]) => R;

/** The parameters a selector callback declares after `state`. */
type SelectorArgs<F> = F extends (state: never, ...args: infer ARGS) => unknown ? ARGS : never;

function isPlaywrightCtEnvironment(): boolean {
  // Playwright CT bundle: playwright/index.ts sets this flag before calling
  // store.init() outside Svelte component initialization (monorepo#2224).
  return (
    typeof window !== 'undefined' &&
    (window as { __PLAYWRIGHT_CT_STORE_BOOTSTRAP__?: boolean })
      .__PLAYWRIGHT_CT_STORE_BOOTSTRAP__ === true
  );
}

function isUnitTestEnvironment(): boolean {
  return (
    typeof process !== 'undefined' &&
    process.env.NODE_ENV === 'test' &&
    !isPlaywrightCtEnvironment()
  );
}

function isTestEnvironment(): boolean {
  return isUnitTestEnvironment() || isPlaywrightCtEnvironment();
}

function isReduxActionLoggingEnabled(): boolean {
  const { value, hadError } = safeLocalStorage.getItemWithStatus(REDUX_DEBUG_LS_KEY);
  return !hadError && value === 'true';
}

class RendererStore extends Store<RendererStateMap, typeof reducers> {
  /**
   * Takes the selector arguments from the callback's own type. Themis types the callback
   * as `(state, ...args: ARGS)`, so a parameter with no annotation got the still-unknown
   * `ARGS[n]` and callers could pass any value for it (cloudlands-fe#5685). Here the extra
   * parameters are `never` in context: a named one with a default takes the default's type.
   * One with no default stays `never`, and a destructured one fails to compile even with a
   * default, so both need an annotation.
   */
  createSelector<F extends SelectorCallback, R = unknown>(
    selectorFunc: F & SelectorCallback<R>,
  ): StoreSelector<R, SelectorArgs<F>, RendererBoundState, RendererBaseStore>;
  /** `createSelector<ARGS, R>(...)`: the type arguments declare the selector arguments. */
  createSelector<ARGS extends unknown[] = [], R = unknown>(
    selectorFunc: StoreSelectorCallback<R, ARGS, RendererBoundState>,
  ): StoreSelector<R, ARGS, RendererBoundState, RendererBaseStore>;
  createSelector<ARGS extends unknown[], R>(
    selectorFunc: StoreSelectorCallback<R, ARGS, RendererBoundState>,
  ): StoreSelector<R, ARGS, RendererBoundState, RendererBaseStore> {
    return super.createSelector(selectorFunc);
  }

  getReadableState(): Readable<RendererBoundState> {
    return readable(this.state, (set) => {
      set(this.state);
      const storeContext = (this as any).storeContext;
      if (!storeContext?.store) return () => undefined;
      return storeContext.store.subscribe(() => set(storeContext.store.getState()));
    });
  }

  dispose(): void {
    try {
      super.dispose();
    } finally {
      delete (this as any).dispatch;
    }
  }

  init(initialState?: Parameters<Store<RendererStateMap, typeof reducers>['init']>[0]) {
    if (isUnitTestEnvironment() && (this as any).storeContext) {
      this.dispose();
    }

    const previousContext = (this as any).storeContext;
    const dispose = super.init(initialState);
    const createdContext = (this as any).storeContext;
    const ownsContext = createdContext !== undefined && createdContext !== previousContext;

    if (ownsContext) {
      Object.defineProperty(this, 'dispatch', {
        configurable: true,
        value: super.dispatch,
      });
    }

    return () => {
      if (!ownsContext || (this as any).storeContext !== createdContext) {
        return;
      }
      try {
        dispose();
      } finally {
        delete (this as any).dispatch;
      }
    };
  }

  protected getExistingStoreContext(): any {
    const instanceContext = (this as any).storeContext;
    if (instanceContext) return instanceContext;

    try {
      return super.getExistingStoreContext();
    } catch (error) {
      if (isTestEnvironment() && error instanceof Error) {
        if (error.message.includes('Store context accessed outside component initialization')) {
          return undefined;
        }
      }
      throw error;
    }
  }
}

export const store = new RendererStore(reducers, middleware as unknown as StoreMiddleware[], {
  logReduxActions: isReduxActionLoggingEnabled(),
});
