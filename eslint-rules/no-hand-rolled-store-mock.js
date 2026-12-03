import { createCompleteModuleMockRule } from './lib/complete-module-mock-rule.js';

// The public store module and configured-store, the module it re-exports `store` from.
const STORE_MODULE = /^src\/store\/renderer\/(configured-)?store$/;

/**
 * Rejects a `vi.mock` / `vi.doMock` factory for `$store/renderer/store` (or
 * `configured-store`) whose `store` is a hand-written object:
 *
 *   vi.mock('$store/renderer/store', () => ({ store: { dispatch: vi.fn() } }));
 *
 * A hand-written store has only the members its test needed on the day it was written,
 * so a real selector module the code under test loads finds no `createSelector`
 * (7 such fakes surfaced in cloudlands-fe#5292).
 *
 * Allowed: `createAppStoreMockModule(...)`, `createStoreMockModule(<complete store>)`, or
 * an object whose `store` (value or getter) is `createAppStoreMock(...)` or
 * `withSelectorRuntime(<fake>)` (src/store/renderer/utils/test-helpers/store-mock.ts,
 * selector-runtime.ts), with `Object.assign` extras or read as `.store` off a complete module
 * or `createConnectionsHarness(...)`; the ChatPanel scaffold's `chatPanelAppStoreModule()`;
 * the real module through `importOriginal`; automock and `{ spy: true }`.
 *
 * See eslint-rules/lib/complete-module-mock-rule.js for how values are followed and for
 * the `baseline` ratchet. Counts may only shrink
 * (eslint-rules/no-hand-rolled-store-mock.test.js).
 */
export default createCompleteModuleMockRule({
  ruleName: 'no-hand-rolled-store-mock',
  description:
    'Require $store/renderer/store vi.mock factories to build the store with the shared mock',
  message:
    'Do not hand-write the app store: it misses the next store member the code under test ' +
    'uses (cloudlands-fe#5292 found 7 fake stores without createSelector). Build it with ' +
    'createAppStoreMockModule / createAppStoreMock from ' +
    'src/store/renderer/utils/test-helpers/store-mock.ts, or wrap your fake in ' +
    'withSelectorRuntime from src/store/renderer/utils/test-helpers/selector-runtime.ts: ' +
    "vi.mock('$store/renderer/store', async () => (await " +
    "import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({ " +
    'state: () => mocks.state, dispatch: mocks.dispatch })).',
  target: STORE_MODULE,
  completeFactories: ['createAppStoreMockModule', 'chatPanelAppStoreModule'],
  completeProperties: { store: ['createAppStoreMock', 'withSelectorRuntime'] },
  moduleBuilders: { createStoreMockModule: ['store'] },
  propertyOwners: ['createConnectionsHarness'],
});
