import { createCompleteModuleMockRule } from './lib/complete-module-mock-rule.js';

// Every selector module under a store slice, at any depth.
const SELECTOR_MODULE = /^src\/store\/renderer\/slices\/.+-selectors$/;

/**
 * Rejects a `vi.mock` / `vi.doMock` factory for any store selector module
 * (`src/store/renderer/slices/<slice>/<name>-selectors`) that replaces the real module
 * instead of spreading it:
 *
 *   vi.mock('$store/renderer/slices/workspace/workspace-selectors', () => ({
 *     selectActiveWorkspace: ...,
 *   }));
 *
 * A full replacement lists only the selectors its test needed on the day it was written,
 * so the next selector the code under test imports breaks it. Fixed one module at a time
 * five times: ChatPanel (cloudlands-fe#3313, #3550, #4129), navigation (#5256, 27
 * failures) and user preferences (#5281, 28 failures from #5258).
 *
 * Allowed: spread `await importOriginal()` (or `vi.importActual` of the same module)
 * first, before the test's own overrides; the ChatPanel scaffold's `withReal`,
 * `withRealSelectors` and `*Selectors(importOriginal)` factories
 * (src/lib/components/chat/__tests__/mocks/chat-panel-render-scaffold.ts); automock and
 * `{ spy: true }`. A test that fakes `$store/renderer/store` can wrap the fake in
 * `withSelectorRuntime` (src/store/renderer/utils/test-helpers/selector-runtime.ts) so
 * the real selector module loads.
 *
 * `eslint --fix` adds the spread to an arrow factory that returns object literals; to
 * convert a baselined file, delete its baseline entry first so the factories are reported.
 *
 * See eslint-rules/lib/complete-module-mock-rule.js for how values are followed and for
 * the `baseline` ratchet. Counts may only shrink
 * (eslint-rules/no-hand-rolled-selectors-mock.test.js).
 */
export default createCompleteModuleMockRule({
  ruleName: 'no-hand-rolled-selectors-mock',
  description: 'Require store selector vi.mock factories to spread the real module',
  message:
    'Do not replace a whole store selector module: it misses the next selector the code ' +
    'under test imports (cloudlands-fe#5258 broke 28 tests, #5234 broke 27). Spread the ' +
    'real module first, before your overrides: vi.mock(<path>, async (importOriginal) => ' +
    "({ ...(await importOriginal<typeof import('<path>')>()), selectX: ... })). If the " +
    'real module cannot load against a faked $store/renderer/store, wrap that fake in ' +
    'withSelectorRuntime from src/store/renderer/utils/test-helpers/selector-runtime.ts.',
  target: SELECTOR_MODULE,
  autofix: true,
  completeFactories: [
    'withReal',
    'withRealSelectors',
    'agentSessionSelectors',
    'chatStateSelectors',
    'agentQueueSelectors',
    'unreadTrackingSelectors',
    'transientUiSelectors',
    'providerCatalogSelectors',
  ],
});
