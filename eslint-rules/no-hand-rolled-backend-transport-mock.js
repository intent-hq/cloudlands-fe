import { createCompleteModuleMockRule } from './lib/complete-module-mock-rule.js';

/**
 * Rejects a hand-written `vi.mock` / `vi.doMock` factory for
 * `$lib/client/live/backend-transport`:
 *
 *   vi.mock('$lib/client/live/backend-transport', () => ({ backendRequest: vi.fn() }));
 *
 * A hand-written factory lists only the exports its test needed on the day it was
 * written. When cloudlands-fe#5090 moved capability reads to the new `readBackendHello`,
 * 19 such factories broke (197 tests) and fixing them took three extra rounds of the
 * local check.
 *
 * Allowed factories return a complete module:
 *
 * - `createBackendTransportFake(overrides)` from src/test/mocks/backend-transport-fake.ts;
 * - `mockBackendTransportModule` from src/test/mocks/backend-transport.mock.ts;
 * - the real module, through the factory's `importOriginal` or `vi.importActual`;
 * - an object whose first property spreads one of these, before its own overrides.
 *
 * `eslint --fix` passes the object an arrow factory returns to
 * `createBackendTransportFake`, so every export the test does not drive gets the fake's
 * default. It never spreads the real transport, which would let a test reach the daemon.
 *
 * See eslint-rules/lib/complete-module-mock-rule.js for how values are followed and for
 * the `baseline` ratchet. Counts may only shrink
 * (eslint-rules/no-hand-rolled-backend-transport-mock.test.js).
 */
export default createCompleteModuleMockRule({
  ruleName: 'no-hand-rolled-backend-transport-mock',
  description:
    'Require the shared backend-transport fake instead of a hand-written vi.mock factory',
  message:
    'Do not hand-write a backend-transport mock: it misses the next transport export and ' +
    'breaks with it (cloudlands-fe#5090 broke 19 files). Return ' +
    'createBackendTransportFake({ ...only the exports you drive }) from ' +
    'src/test/mocks/backend-transport-fake.ts, or mockBackendTransportModule from ' +
    'src/test/mocks/backend-transport.mock.ts for a scripted daemon.',
  target: 'src/lib/client/live/backend-transport',
  autofix: {
    module: 'src/test/mocks/backend-transport-fake',
    factory: 'createBackendTransportFake',
  },
  completeFactories: ['createBackendTransportFake'],
  completeNames: ['mockBackendTransportModule'],
});
