import { createCompleteModuleMockRule } from './lib/complete-module-mock-rule.js';

// Every slice module under the store, at any depth.
const SLICE_MODULE = /^src\/store\/renderer\/slices\/.+-slice$/;

/**
 * Rejects a `vi.mock` / `vi.doMock` factory for any store slice module
 * (`src/store/renderer/slices/<slice>/<name>-slice`) that replaces the real module
 * instead of spreading it:
 *
 *   vi.mock('$store/renderer/slices/workspace/workspace-slice', () => ({
 *     workspaceSelected: vi.fn(),
 *   }));
 *
 * A full replacement lists only the actions its test needed on the day it was written,
 * so the next export the code under test (or a real selector module) imports breaks it:
 * 17 workspace-slice fakes lacked removeWorkspaceEntity in cloudlands-fe#5292.
 *
 * Allowed: spread `await importOriginal()` (or `vi.importActual` of the same module)
 * first, before the test's own overrides; automock and `{ spy: true }`.
 *
 * See eslint-rules/lib/complete-module-mock-rule.js for how values are followed and for
 * the `baseline` ratchet. Counts may only shrink
 * (eslint-rules/no-hand-rolled-slice-mock.test.js).
 */
export default createCompleteModuleMockRule({
  ruleName: 'no-hand-rolled-slice-mock',
  description: 'Require store slice vi.mock factories to spread the real module',
  message:
    'Do not replace a whole store slice module: it misses the next export the code under ' +
    'test imports (cloudlands-fe#5292 found 17 workspace-slice fakes without ' +
    'removeWorkspaceEntity). Spread the real module first, before your overrides: ' +
    'vi.mock(<path>, async (importOriginal) => ({ ...(await ' +
    "importOriginal<typeof import('<path>')>()), someAction: ... })).",
  target: SLICE_MODULE,
  autofix: true,
});
