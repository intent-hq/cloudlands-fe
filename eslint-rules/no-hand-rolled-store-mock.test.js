// @vitest-environment node
// The ratchet lints every file in the rule's eslint.config.js scope.
// @verify-changed-triggers: src/**/*.{js,ts}, tests/**/*.{js,ts}, eslint.config.js,
//   eslint-rules/lib/complete-module-mock-rule.js,
//   eslint-rules/lib/complete-module-mock-ratchet.js,
//   eslint-rules/baselines/no-hand-rolled-store-mock/**
import path from 'node:path';
import { RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';
import { describeCompleteModuleMockRatchet } from './lib/complete-module-mock-ratchet.js';
import rule from './no-hand-rolled-store-mock.js';

const sourceRelative = 'src/features/layout/tab-types/__tests__/probe.test.ts';
const filename = path.resolve(sourceRelative);
const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module', parser: tsParser },
});
const error = (line) => ({ messageId: 'handRolled', line });
const STORE = '$store/renderer/store';
const HELPER = '$store/renderer/utils/test-helpers/store-mock';
const RUNTIME = '$store/renderer/utils/test-helpers/selector-runtime';

describe('no-hand-rolled-store-mock guidance', () => {
  it('points at both shared helpers and the incident', () => {
    const message = rule.meta.messages.handRolled;
    expect(message).toContain('createAppStoreMockModule');
    expect(message).toContain('withSelectorRuntime');
    expect(message).toContain('cloudlands-fe#5292');
  });
});

describe('no-hand-rolled-store-mock in the repo config', () => {
  describeCompleteModuleMockRatchet({
    ruleName: 'no-hand-rolled-store-mock',
    probeCode: `import { vi } from 'vitest';
vi.mock('${STORE}', () => ({ store: { dispatch: vi.fn() } }));
`,
  });
});

tester.run('no-hand-rolled-store-mock', rule, {
  valid: [
    {
      name: 'the shared module mock, imported inside the factory',
      filename,
      code: `
vi.mock('${STORE}', async () => {
  const { createAppStoreMockModule } = await import('${HELPER}');
  return createAppStoreMockModule({ state: () => mocks.state, dispatch: mocks.dispatch });
});
vi.doMock('${STORE}', async () =>
  (await import('${HELPER}')).createAppStoreMockModule({ state: {} }),
);`,
    },
    {
      name: 'the shared module mock aliased, patched and spread under extra exports',
      filename,
      code: `
vi.mock('${STORE}', async () => {
  const { createAppStoreMockModule } = await import('${HELPER}');
  const mod = createAppStoreMockModule({ state: () => mocks.state });
  mod.store.createSelector = wrap(mod.store.createSelector);
  return mod;
});
vi.doMock('../../../../store/renderer/store', async () => {
  const mod = (await import('${HELPER}')).createAppStoreMockModule();
  return { ...mod, initAppStore: vi.fn() };
});`,
    },
    {
      name: 'createStoreMockModule around a shared store or a wrapped fake',
      filename,
      code: `
vi.mock('${STORE}', async () => {
  const { createAppStoreMock, createStoreMockModule } = await import('${HELPER}');
  return createStoreMockModule(createAppStoreMock({ state: () => mocks.state }));
});
vi.doMock('${STORE}', async () => {
  const { createStoreMockModule } = await import('${HELPER}');
  const { withSelectorRuntime } = await import('${RUNTIME}');
  const store = withSelectorRuntime({ state: {}, dispatch: vi.fn() });
  return createStoreMockModule(store);
});`,
    },
    {
      name: 'a store export set to a shared store, by value or getter',
      filename,
      code: `
vi.mock('${STORE}', async () => ({
  store: (await import('${RUNTIME}')).withSelectorRuntime({ dispatch: mocks.dispatch }),
}));
vi.doMock('${STORE}', async () => {
  const { createAppStoreMock } = await import('${HELPER}');
  return {
    get store() {
      return createAppStoreMock({ state: () => mocks.state });
    },
  };
});`,
    },
    {
      name: 'the ChatPanel scaffold store and the real module',
      filename,
      code: `
vi.mock('${STORE}', async () =>
  (await import('./mocks/chat-panel-render-scaffold')).chatPanelAppStoreModule(),
);
vi.doMock('${STORE}', async (importOriginal) => ({ ...(await importOriginal()) }));`,
    },
    {
      name: 'a shared store read off a complete module or the connections harness',
      filename,
      code: `
vi.mock('${STORE}', async () => {
  const mod = (await import('${HELPER}')).createAppStoreMockModule();
  return { store: mod.store };
});
vi.doMock('${STORE}', async () => {
  const { createConnectionsHarness } = await import('./connections.test-helpers');
  const harness = createConnectionsHarness();
  return { store: harness.store };
});`,
    },
    {
      name: 'a shared store with Object.assign extras, a setter, and a harmless later spread',
      filename,
      code: `
vi.mock('${STORE}', async () => {
  const { createAppStoreMock } = await import('${HELPER}');
  return { store: Object.assign(createAppStoreMock(), { extra: vi.fn() }) };
});
vi.doMock('${STORE}', async () => {
  const { createAppStoreMock } = await import('${HELPER}');
  const shared = createAppStoreMock();
  return {
    get store() {
      return shared;
    },
    set store(value) {},
    ...{ initAppStore: vi.fn() },
  };
});`,
    },
    {
      name: 'automock and spy mode',
      filename,
      code: `
vi.mock('${STORE}');
vi.doMock('${STORE}', { spy: true });`,
    },
    {
      name: 'baselined factories up to the count',
      filename,
      options: [{ baseline: { [sourceRelative]: 1 } }],
      code: `
vi.mock('${STORE}', () => ({ store: { dispatch: vi.fn() } }));`,
    },
    {
      name: 'other store modules',
      filename,
      code: `
vi.mock('$store/renderer/store-helpers', () => ({}));
vi.mock('$store/renderer/store-types', () => ({}));`,
    },
  ],
  invalid: [
    {
      name: 'a hand-written store, the #5292 shape without createSelector',
      filename,
      code: `
vi.mock('${STORE}', () => ({ store: { dispatch: mocks.dispatch, state: {} } }));`,
      errors: [error(2)],
    },
    {
      name: 'a hand-written getter, a relative path and vi.doMock',
      filename: path.resolve('src/store/renderer/__tests__/probe.test.ts'),
      code: `
vi.mock('../store', () => ({
  store: {
    get state() {
      return mocks.state;
    },
  },
}));
vi.doMock('${STORE}.ts', () => ({ store: {} }));`,
      errors: [error(2), error(9)],
    },
    {
      name: 'configured-store, which store re-exports',
      filename,
      code: `
vi.mock('$store/renderer/configured-store', () => ({ store: { dispatch: vi.fn() } }));`,
      errors: [error(2)],
    },
    {
      name: 'a local function that merely shares a scaffold-like name',
      filename,
      code: `
function appStore() {
  return { store: { dispatch: vi.fn() } };
}
vi.mock('${STORE}', () => appStore());`,
      errors: [error(5)],
    },
    {
      name: 'a later spread that replaces the shared store',
      filename,
      code: `
vi.mock('${STORE}', async () => {
  const { createAppStoreMock } = await import('${HELPER}');
  return { store: createAppStoreMock(), ...{ store: { dispatch: vi.fn() } } };
});
vi.doMock('${STORE}', async () => ({
  ...(await import('${HELPER}')).createAppStoreMockModule(),
  ...mocks.overrides,
}));`,
      errors: [error(2), error(6)],
    },
    {
      name: 'a .store read off something the rule cannot vouch for',
      filename,
      code: `
vi.mock('${STORE}', async () => {
  const fake = { store: { dispatch: vi.fn() } };
  return { store: fake.store };
});`,
      errors: [error(2)],
    },
    {
      name: 'createStoreMockModule around a hand-written store',
      filename,
      code: `
vi.mock('${STORE}', async () => {
  const { createStoreMockModule } = await import('${HELPER}');
  const mockStore = { createSelector: vi.fn(), dispatch: vi.fn() };
  return createStoreMockModule(mockStore);
});`,
      errors: [error(2)],
    },
    {
      name: 'a shared module whose store is replaced by a hand-written one',
      filename,
      code: `
vi.mock('${STORE}', async () => ({
  ...(await import('${HELPER}')).createAppStoreMockModule(),
  store: { dispatch: vi.fn() },
}));`,
      errors: [error(2)],
    },
    {
      name: 'a module without a store, or with the shared store returned as the module',
      filename,
      code: `
vi.mock('${STORE}', () => ({ initAppStore: vi.fn() }));
vi.doMock('${STORE}', async () => (await import('${HELPER}')).createAppStoreMock());`,
      errors: [error(2), error(3)],
    },
    {
      name: 'a getter that can run off its end',
      filename,
      code: `
vi.mock('${STORE}', async () => {
  const { createAppStoreMock } = await import('${HELPER}');
  return {
    get store() {
      if (mocks.ready) return createAppStoreMock();
    },
  };
});`,
      errors: [error(2)],
    },
    {
      name: 'a hoisted store the rule cannot read',
      filename,
      code: `
const mocks = vi.hoisted(() => ({ store: { dispatch: vi.fn() } }));
vi.mock('${STORE}', () => ({ store: mocks.store }));`,
      errors: [error(3)],
    },
    {
      name: 'factories beyond the baselined count',
      filename,
      options: [{ baseline: { [sourceRelative]: 1 } }],
      code: `
vi.mock('${STORE}', () => ({ store: {} }));
vi.doMock('${STORE}', () => ({ store: {} }));`,
      errors: [error(3)],
    },
  ],
});
