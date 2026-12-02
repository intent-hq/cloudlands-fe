import { createCompleteModuleMockRule } from './lib/complete-module-mock-rule.js';

/**
 * Rejects a `vi.mock` / `vi.doMock` factory for
 * `$store/renderer/slices/user-preferences/user-preferences-selectors` that replaces the
 * real module instead of spreading it:
 *
 *   vi.mock('$store/renderer/slices/user-preferences/user-preferences-selectors', () => ({
 *     selectAgentFontStyle: ...,
 *   }));
 *
 * A full replacement lists only the selectors its test needed on the day it was written.
 * When cloudlands-fe#5258 added selectCollapseIntermediateOutput, 28 tests in two
 * unrelated files failed with "No selectCollapseIntermediateOutput export is defined on
 * the mock". Spread `await importOriginal()` first, before the test's own overrides.
 * The ChatPanel scaffold's `withReal` / `withRealSelectors` (src/lib/components/chat/
 * __tests__/mocks/chat-panel-render-scaffold.ts) spread it too, so they are allowed, as
 * are automock and `{ spy: true }`. No baseline: every test spreads the module.
 */
export default createCompleteModuleMockRule({
  ruleName: 'no-hand-rolled-user-preferences-selectors-mock',
  description: 'Require user-preferences-selectors vi.mock factories to spread the real module',
  message:
    'Do not replace the whole user-preferences-selectors module: it misses the next ' +
    'setting selector a component imports (cloudlands-fe#5258 broke 28 tests on ' +
    'selectCollapseIntermediateOutput). Spread the real module first, before your ' +
    'overrides: vi.mock(<path>, async (importOriginal) => ({ ...(await importOriginal' +
    "<typeof import('$store/renderer/slices/user-preferences/user-preferences-selectors')>()), " +
    'selectX: ... })).',
  target: 'src/store/renderer/slices/user-preferences/user-preferences-selectors',
  completeFactories: ['withReal', 'withRealSelectors'],
});
