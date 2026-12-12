// @vitest-environment node
// The ratchet lints every file in the rule's eslint.config.js scope.
// @verify-changed-triggers: src/**/*.{js,ts}, tests/**/*.{js,ts}, eslint.config.js,
//   eslint-rules/lib/complete-module-mock-ratchet.js,
//   eslint-rules/baselines/no-bare-selector-mock/**
import fs from 'node:fs';
import path from 'node:path';
import { ESLint, RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';
import { describeCompleteModuleMockRatchet } from './lib/complete-module-mock-ratchet.js';
import rule from './no-bare-selector-mock.js';

const root = process.cwd();
// `eslint-rules/baselines/no-bare-selector-mock/<test file>.json`, each holding
// `{ "count": N }`; lower it as overrides migrate to `createMockSelector`, delete it at zero.
const ruleName = 'no-bare-selector-mock';
const ruleId = `intent/${ruleName}`;

const sourceRelative = 'src/features/layout/tab-types/__tests__/probe.test.ts';
const filename = path.resolve(sourceRelative);
const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module', parser: tsParser },
});
const error = (line, name) => ({ messageId: 'bareSelector', line, data: { name } });

const PROVIDERS = '$store/renderer/slices/provider-settings/provider-settings-selectors';
const WORKSPACE = '$store/renderer/slices/workspace/workspace-selectors';
const CLOUD_MACHINES = '$features/cloud-machines/cloud-machines-selectors';

describe('no-bare-selector-mock guidance', () => {
  it('points at createMockSelector, .select and the incident', () => {
    const message = rule.meta.messages.bareSelector;
    expect(message).toContain('createMockSelector');
    expect(message).toContain('.select');
    expect(message).toContain('cloudlands-fe#5741');
  });
});

describe('no-bare-selector-mock in the repo config', () => {
  const eslint = new ESLint({
    cwd: root,
    ruleFilter: ({ ruleId: id }) => id === ruleId,
    cache: false,
  });
  const lint = async (file, module = WORKSPACE) => {
    const code = `import { vi } from 'vitest';
vi.mock('${module}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectX: () => ({ subscribe: () => () => {} }),
}));
`;
    const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
    return result.messages.filter((message) => message.ruleId === ruleId);
  };

  it('covers every slice and feature store selector module', async () => {
    const sliceModules = fs
      .readdirSync(path.join(root, 'src/store/renderer/slices'), { recursive: true })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => /-selectors\.ts$/.test(file))
      .map((file) => `$store/renderer/slices/${file.replace(/\.ts$/, '')}`);
    const featureModules = fs
      .readdirSync(path.join(root, 'src/features'), { recursive: true })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => /-selectors\.ts$/.test(file))
      .map((file) => `$features/${file.replace(/\.ts$/, '')}`);
    expect(sliceModules.length).toBeGreaterThan(100);
    expect(featureModules.length).toBeGreaterThan(5);
    const file = 'src/features/layout/tab-types/fixture-selectors.test.ts';
    const missed = [];
    for (const module of [...sliceModules, ...featureModules]) {
      if ((await lint(file, module)).length !== 1) missed.push(module);
    }
    expect(missed).toEqual([]);
  });
});

describe('no-bare-selector-mock baseline ratchet', () => {
  describeCompleteModuleMockRatchet({
    ruleName,
    probeCode: `import { vi } from 'vitest';
vi.mock('${WORKSPACE}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectX: () => ({ subscribe: () => () => {} }),
}));
`,
  });
});

tester.run('no-bare-selector-mock', rule, {
  valid: [
    {
      name: 'createMockSelector helper calls (static, readable, factory, custom select)',
      filename,
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => {
  const { createMockSelector } = await import('$store/renderer/utils/test-helpers/selector-runtime');
  return {
    ...(await importOriginal()),
    selectActiveProviderId: createMockSelector('auggie'),
    selectEnabledProviders: createMockSelector({ auggie: true }),
    selectModelFetchProviderIds: createMockSelector(() => mocks.ids$),
    selectAvailableEnabledProviderIds: createMockSelector([], { select: () => [] }),
  };
});`,
    },
    {
      name: 'Object.assign attaching .select (property, method, or getter) or forwarding unknown object',
      filename,
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectEnabledProviders: Object.assign(() => mocks.readable({}), { select: vi.fn(() => ({})) }),
  selectActiveProviderId: Object.assign(() => mocks.readable('auggie'), { select() { return 'auggie'; } }),
  selectCustom: Object.assign(vi.fn(), extraMethods),
}));`,
    },
    {
      name: 'store.createSelector and shared/local selector helper calls',
      filename,
      code: `
vi.mock('${WORKSPACE}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectActiveWorkspace: store.createSelector(() => null),
  selectWorkspaceById: mocks.selector(() => undefined),
  selectAllWorkspaces: readableSelector([]),
}));`,
    },
    {
      name: 'local function/spy alias that attaches .select before export',
      filename,
      code: `
const selectEnabledProviders = vi.fn(() => mocks.readable({}));
selectEnabledProviders.select = vi.fn(() => ({}));
const selectActiveProviderId = () => mocks.readable('auggie');
Object.assign(selectActiveProviderId, { select: () => 'auggie' });
const selectOther = () => mocks.readable(false);
Object.defineProperty(selectOther, 'select', { value: () => false });
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectEnabledProviders,
  selectActiveProviderId,
  selectOther,
}));`,
    },
    {
      name: 'forwarded selector references and .select-only stubs',
      filename,
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectEnabledProviders: otherModule.selectEnabledProviders,
  selectActiveProviderId: { select: () => 'auggie' },
}));`,
    },
    {
      name: 'ChatPanel scaffold withReal (wraps constant values automatically)',
      filename,
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withReal(importOriginal, {
    selectEnabledProviders: {},
  }),
);`,
    },
    {
      name: 'non-selector helpers in a selector module',
      filename,
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  filterModalPickableSpecialists: (items) => items,
  selectionMode: () => 'default',
  getHelper: vi.fn(),
}));`,
    },
    {
      name: 'non-selector modules, automock and spy mode',
      filename,
      code: `
vi.mock('$store/renderer/slices/provider-settings/provider-settings-slice', () => ({
  selectEnabledProviders: () => ({}),
}));
vi.mock('${WORKSPACE}');
vi.mock('${PROVIDERS}', { spy: true });`,
    },
    {
      name: 'baselined overrides up to the allowance across multiple mocks',
      filename,
      options: [{ baseline: { [sourceRelative]: 2 } }],
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectEnabledProviders: () => mocks.readable({}),
}));
vi.doMock('${WORKSPACE}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectActiveWorkspace: vi.fn(),
}));`,
    },
    {
      name: 'a reasoned disable does not use up the baseline allowance',
      filename,
      options: [{ baseline: { [sourceRelative]: 1 } }],
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  // eslint-disable-next-line rule-to-test/no-bare-selector-mock -- deliberate stream-only test
  selectEnabledProviders: () => mocks.readable({}),
  selectActiveProviderId: () => mocks.readable('auggie'),
}));`,
    },
  ],
  invalid: [
    {
      name: 'bare arrow function, function expression and method shorthand',
      filename,
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectEnabledProviders: () => mocks.readable({}),
  selectActiveProviderId: function () { return mocks.readable('auggie'); },
  selectModelFetchProviderIds() { return mocks.readable([]); },
}));`,
      errors: [
        error(4, 'selectEnabledProviders'),
        error(5, 'selectActiveProviderId'),
        error(6, 'selectModelFetchProviderIds'),
      ],
    },
    {
      name: 'bare vi.fn(), vitest.fn() and chained mockReturnValue/mockImplementation',
      filename,
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectEnabledProviders: vi.fn(() => mocks.readable({})),
  selectActiveProviderId: vitest.fn(),
  selectModelFetchProviderIds: vi.fn().mockReturnValue(mocks.readable([])),
  selectAvailableEnabledProviderIds: vi.fn().mockImplementation(() => mocks.readable([])),
}));`,
      errors: [
        error(4, 'selectEnabledProviders'),
        error(5, 'selectActiveProviderId'),
        error(6, 'selectModelFetchProviderIds'),
        error(7, 'selectAvailableEnabledProviderIds'),
      ],
    },
    {
      name: 'Object.assign on a bare function without a select property',
      filename,
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectEnabledProviders: Object.assign(() => mocks.readable({}), { effect: vi.fn() }),
}));`,
      errors: [error(4, 'selectEnabledProviders')],
    },
    {
      name: 'local const and function declaration aliases without .select attached',
      filename,
      code: `
const selectEnabledProviders = () => mocks.readable({});
const activeMock = vi.fn(() => mocks.readable('auggie'));
function fetchIdsMock() { return mocks.readable([]); }
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectEnabledProviders,
  selectActiveProviderId: activeMock,
  selectModelFetchProviderIds: fetchIdsMock,
}));`,
      errors: [
        error(7, 'selectEnabledProviders'),
        error(8, 'selectActiveProviderId'),
        error(9, 'selectModelFetchProviderIds'),
      ],
    },
    {
      name: 'TypeScript-wrapped bare function, computed literal key, feature selector and relative path',
      filename: path.resolve('src/store/renderer/slices/workspace/__tests__/probe.test.ts'),
      code: `
vi.mock('${CLOUD_MACHINES}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectCloudMachinesVisible: (() => mocks.readable(true)) as unknown as any,
}));
vi.doMock('../workspace-selectors.ts', async (importOriginal) => ({
  ...(await importOriginal()),
  ['selectActiveWorkspace']: () => mocks.readable(null),
}));
vi.mock(import(\`${PROVIDERS}\`), async (importOriginal) => ({
  ...(await importOriginal()),
  selectEnabledProviders: () => mocks.readable({}),
}));`,
      errors: [
        error(4, 'selectCloudMachinesVisible'),
        error(8, 'selectActiveWorkspace'),
        error(12, 'selectEnabledProviders'),
      ],
    },
    {
      name: 'block-bodied factory with multiple returns, withRealSelectors and Object.assign module return',
      filename,
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => {
  const helper = () => ({ selectIgnoredNested: () => null });
  if (mocks.alt) {
    return { ...(await importOriginal()), selectEnabledProviders: () => mocks.readable({ a: true }) };
  }
  return Object.assign(await importOriginal(), { selectActiveProviderId: () => mocks.readable('a') });
});
vi.mock('${WORKSPACE}', async (importOriginal) =>
  withRealSelectors(importOriginal, {
    selectActiveWorkspace: () => mocks.readable(null),
  }),
);`,
      errors: [
        error(5, 'selectEnabledProviders'),
        error(7, 'selectActiveProviderId'),
        error(11, 'selectActiveWorkspace'),
      ],
    },
    {
      name: 'overrides beyond the baselined count, in source order',
      filename,
      options: [{ baseline: { [sourceRelative]: 1 } }],
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectActiveProviderId: () => mocks.readable('auggie'),
  selectEnabledProviders: () => mocks.readable({}),
}));`,
      errors: [error(5, 'selectEnabledProviders')],
    },
    {
      name: 'a baseline for another file does not apply',
      filename,
      options: [{ baseline: { 'src/features/layout/tab-types/__tests__/other.test.ts': 5 } }],
      code: `
vi.mock('${PROVIDERS}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectEnabledProviders: () => mocks.readable({}),
}));`,
      errors: [error(4, 'selectEnabledProviders')],
    },
  ],
});
