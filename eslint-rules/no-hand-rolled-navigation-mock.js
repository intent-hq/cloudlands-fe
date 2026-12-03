import { createCompleteModuleMockRule } from './lib/complete-module-mock-rule.js';

/**
 * Rejects a `vi.mock` / `vi.doMock` factory for `$app/navigation` that replaces the
 * shared mock instead of spreading it:
 *
 *   vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
 *
 * vitest.config.ts aliases `$app` to src/__mocks__/$app, so `importOriginal()` returns
 * the shared mock. A full replacement lists only the helpers its test needed on the day
 * it was written: when NewSpaceModal started calling `beforeNavigate`
 * (cloudlands-fe#5234), 27 tests in one unrelated file failed with "beforeNavigate is not
 * exported". Spread `await importOriginal()` first, before the test's own overrides. Automock
 * and `{ spy: true }` are allowed. No baseline: every test spreads the shared mock.
 * `eslint --fix` adds the spread to an arrow factory that returns object literals.
 */
export default createCompleteModuleMockRule({
  ruleName: 'no-hand-rolled-navigation-mock',
  description: 'Require $app/navigation vi.mock factories to spread the shared mock',
  message:
    'Do not replace the whole $app/navigation mock: it misses the next navigation helper ' +
    'a component imports (cloudlands-fe#5234 broke 27 tests on beforeNavigate). Spread ' +
    'the shared mock from src/__mocks__/$app/navigation.ts first, before your overrides: ' +
    "vi.mock('$app/navigation', async (importOriginal) => ({ " +
    "...(await importOriginal<typeof import('$app/navigation')>()), goto: ... })).",
  target: '$app/navigation',
  autofix: true,
});
