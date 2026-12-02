import { shallowEqual } from 'fast-equals';
import { select } from 'typed-redux-saga';

type AppStoreMockOptions = {
  state?: unknown | (() => unknown);
  dispatch?: (...args: any[]) => unknown;
  /**
   * When true, `emitState()` re-notifies a readable only if its selected value
   * is no longer shallow-equal to the last value it delivered, mirroring the
   * Themis selector stream's `skipDuplicates(shallowEqual)`. Use it when a
   * test must prove a component anchors on the right selector: the default
   * re-notify-everything mode masks a missing reactivity dependency.
   */
  dedupeEmits?: boolean;
};
type StoreReadableStateSource = {
  state?: unknown;
  getReadableState?: () => { subscribe: (listener: (state: any) => void) => () => void };
};

const resolveState = (state: AppStoreMockOptions['state']) =>
  typeof state === 'function' ? (state as () => unknown)() : (state ?? {});

// Mirror the real Themis selector runtime, which unwraps svelte-store args
// (readReadableArg) before calling the selector function with plain values.
const isReadable = (arg: unknown): arg is { subscribe: (l: (v: unknown) => void) => unknown } =>
  !!arg &&
  typeof arg === 'object' &&
  'subscribe' in arg &&
  typeof (arg as { subscribe: unknown }).subscribe === 'function';

const readReadableArg = (arg: unknown): unknown => {
  if (!isReadable(arg)) return arg;
  let value: unknown;
  const unsubscribe = arg.subscribe((v) => {
    value = v;
  });
  if (typeof unsubscribe === 'function') unsubscribe();
  return value;
};

export const createStoreMockModule = <TStore extends object>(appStore: TStore) => ({
  appStore,
  store: appStore,
});

export const createAppStoreMock = ({
  state,
  dispatch,
  dedupeEmits = false,
}: AppStoreMockOptions = {}) => {
  // Live subscribers to the mock's readables; `emitState()` re-notifies them
  // all so tests can simulate a store-state change after mutating the state
  // source (e.g. clearing a seeded slice).
  const listeners = new Set<() => void>();
  // Like the real selector, a readable re-selects when a readable arg changes.
  const readable = <T>(getter: () => T, args: unknown[] = []) => ({
    subscribe: (listener: (value: T) => void) => {
      let last = getter();
      listener(last);
      const notify = () => {
        const next = getter();
        if (dedupeEmits && shallowEqual(last, next)) return;
        last = next;
        listener(next);
      };
      listeners.add(notify);
      const argUnsubscribes = args.filter(isReadable).map((arg) => {
        let initial = true;
        const unsubscribe = arg.subscribe(() => {
          if (!initial) notify();
        });
        initial = false;
        return unsubscribe;
      });
      return () => {
        listeners.delete(notify);
        for (const unsubscribe of argUnsubscribes) {
          if (typeof unsubscribe === 'function') unsubscribe();
        }
      };
    },
  });
  const appStore = {
    get state() {
      return resolveState(state);
    },
    dispatch: (action: any) => {
      const result = dispatch ? dispatch(action) : action;
      // The public Store returns the original request promise, not the raw
      // Redux dispatch result. The supplied handler still owns settlement.
      return action?.asyncActionType ? action.promise : result;
    },
    emitState: () => {
      for (const notify of [...listeners]) notify();
    },
    getReadableState: () => readable(() => appStore.state),
    createSelector: (selectorFunc: (state: any, ...args: any[]) => any) => {
      const selector = Object.assign(
        (...args: any[]) =>
          readable(() => selectorFunc(appStore.state, ...args.map(readReadableArg)), args),
        {
          select: selectorFunc,
          // Like the real selector: a saga `select` over the saga runtime's state.
          effect: (...args: any[]) => select(selectorFunc, ...args),
          withStore:
            (storeSource: StoreReadableStateSource) =>
            (...args: any[]) =>
              readable(
                () =>
                  selectorFunc(storeSource.state ?? appStore.state, ...args.map(readReadableArg)),
                args,
              ),
        },
      );

      return selector;
    },
  };

  return appStore;
};

export const createAppStoreMockModule = (options?: AppStoreMockOptions) =>
  createStoreMockModule(createAppStoreMock(options));
