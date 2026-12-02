// @vitest-environment node
// The ratchet lints every file in the rule's eslint.config.js scope.
// @verify-changed-triggers: src/**/*.{js,ts}, tests/**/*.{js,ts}, eslint.config.js,
//   eslint-rules/lib/complete-module-mock-rule.js,
//   eslint-rules/baselines/no-hand-rolled-selectors-mock/**
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ESLint, RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';
import {
  baselineCounts,
  findBaselineGrowth,
  lintRuleFromRepoConfig,
  loadBaseline,
  readComparisonBaseline,
} from './lib/baseline-ratchet.js';
import rule from './no-hand-rolled-selectors-mock.js';

const root = process.cwd();
const ruleName = 'no-hand-rolled-selectors-mock';
// `eslint-rules/baselines/no-hand-rolled-selectors-mock/<test file>.json`, each holding
// `{ "count": N }`; lower it as factories spread the real module, delete it at zero.
const baselineTree = loadBaseline({ cwd: root, rules: [ruleName] });
const baseline = baselineCounts(baselineTree[ruleName]) ?? {};
const ruleId = `intent/${ruleName}`;

const sourceRelative = 'src/features/layout/tab-types/__tests__/probe.test.ts';
const filename = path.resolve(sourceRelative);
const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module', parser: tsParser },
});
const error = (line) => ({ messageId: 'handRolled', line });
const PREFERENCES = '$store/renderer/slices/user-preferences/user-preferences-selectors';
const WORKSPACE = '$store/renderer/slices/workspace/workspace-selectors';
const MODEL = '$store/renderer/slices/model/model-selectors';
const real = (module, param = 'importOriginal') =>
  `...(await ${param}<typeof import('${module}')>())`;

describe('no-hand-rolled-selectors-mock guidance', () => {
  it('points at the spread, the store-fake helper and the incidents', () => {
    const message = rule.meta.messages.handRolled;
    expect(message).toContain('importOriginal');
    expect(message).toContain('withSelectorRuntime');
    expect(message).toContain('cloudlands-fe#5258');
  });
});

describe('no-hand-rolled-selectors-mock in the repo config', () => {
  const eslint = new ESLint({
    cwd: root,
    ruleFilter: ({ ruleId: id }) => id === ruleId,
    cache: false,
  });
  const lint = async (file, module = WORKSPACE) => {
    const code = `import { vi } from 'vitest';
vi.mock('${module}', () => ({ selectX: vi.fn() }));
`;
    const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
    return result.messages.filter((message) => message.ruleId === ruleId);
  };

  it('rejects a new full replacement in unit tests and test helpers', async () => {
    for (const file of [
      'src/features/layout/tab-types/fixture-selectors.test.ts',
      'src/features/layout/tab-types/__tests__/fixture-selectors.test.ts',
      'src/lib/components/chat/__tests__/fixture-selectors.fixture.ts',
      'src/test/fixture-selectors-helper.ts',
      'tests/unit/fixture-selectors.test.ts',
    ]) {
      expect(await lint(file), file).toHaveLength(1);
    }
  });

  it('covers every store selector module, not one fixed path', async () => {
    const modules = fs
      .readdirSync(path.join(root, 'src/store/renderer/slices'), { recursive: true })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => /-selectors\.ts$/.test(file))
      .map((file) => `$store/renderer/slices/${file.replace(/\.ts$/, '')}`);
    expect(modules.length).toBeGreaterThan(100);
    const file = 'src/features/layout/tab-types/fixture-selectors.test.ts';
    const missed = [];
    for (const module of modules) {
      if ((await lint(file, module)).length !== 1) missed.push(module);
    }
    expect(missed).toEqual([]);
  });

  it('leaves production source alone', async () => {
    expect(await lint('src/features/layout/tab-types/fixture-selectors.ts')).toEqual([]);
  });
});

describe('no-hand-rolled-selectors-mock baseline ratchet', () => {
  it('maps existing package-relative test files to counted entries only', () => {
    for (const exception of baselineTree[ruleName] ?? []) {
      expect(exception.files, 'every entry must carry a count').toBeUndefined();
    }
    for (const file of Object.keys(baseline)) {
      expect(file, `${file} should be a package-relative source file`).toMatch(
        /^(src|tests)\/[^\\]*\.(js|ts)$/,
      );
      expect(fs.existsSync(path.join(root, file)), `${file} no longer exists`).toBe(true);
    }
  });

  it('never grows a count against the comparison revision', () => {
    const comparison = readComparisonBaseline({ cwd: root, rules: [ruleName] });
    // A revision whose eslint.config.js does not enable the rule enforced nothing, so
    // the initial baseline may be established against it; afterwards counts only shrink.
    const comparisonConfig = execFileSync('git', ['show', `${comparison.ref}:eslint.config.js`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const newRules = comparisonConfig.includes(`'${ruleId}'`) ? [] : [ruleName];
    expect(
      findBaselineGrowth(comparison.baseline, baselineTree, { newRules }),
      `per-file counts may only shrink relative to ${comparison.ref}`,
    ).toEqual({});
  });

  // Lints every file the real `eslint.config.js` lints (same rule entry, same global
  // ignores), so this ratchet and `pnpm lint` cannot disagree on scope.
  it('matches today’s hand-written selector factories exactly: no stale count, no new one', async () => {
    const { [ruleId]: current } = await lintRuleFromRepoConfig({ cwd: root, ruleIds: ruleId });

    const stale = Object.fromEntries(
      Object.entries(baseline)
        .filter(([file, count]) => (current[file] ?? 0) < count)
        .map(([file, count]) => [file, { baseline: count, current: current[file] ?? 0 }]),
    );
    expect(stale, 'lower or remove these baseline counts; the factories were migrated').toEqual({});
    const grown = Object.fromEntries(
      Object.entries(current)
        .filter(([file, count]) => count > (baseline[file] ?? 0))
        .map(([file, count]) => [file, { baseline: baseline[file] ?? 0, current: count }]),
    );
    expect(
      grown,
      'new hand-written selector factories; spread await importOriginal() instead of raising the baseline',
    ).toEqual({});
  }, 240_000);
});

tester.run('no-hand-rolled-selectors-mock', rule, {
  valid: [
    {
      name: 'the real module spread under a selector override',
      filename,
      code: `
vi.mock('${PREFERENCES}', async (importOriginal) => ({
  ...(await importOriginal<typeof import('${PREFERENCES}')>()),
  selectAgentFontStyle: mocks.fontStyle,
}));
vi.mock('${WORKSPACE}', async (importOriginal) => ({
  ...(await importOriginal()),
  selectActiveWorkspace: mocks.workspace,
}));`,
    },
    {
      name: 'a block body with a differently named parameter',
      filename,
      code: `
vi.mock('${MODEL}', async (original) => {
  const { readable } = await import('svelte/store');
  return { ...(await original()), selectModels: readable([]) };
});`,
    },
    {
      name: 'the real module as is, through importOriginal or vi.importActual of the same module',
      filename,
      code: `
vi.mock('${PREFERENCES}', (importOriginal) => importOriginal());
vi.doMock('${WORKSPACE}', async () => ({
  ...(await vi.importActual('${WORKSPACE}')),
  selectActiveWorkspace: vi.fn(),
}));`,
    },
    {
      name: 'vi.importActual through the package-relative path',
      filename,
      code: `
vi.doMock('${PREFERENCES}', async () => ({
  ...(await vi.importActual('../../../../store/renderer/slices/user-preferences/user-preferences-selectors')),
}));`,
    },
    {
      name: 'the ChatPanel scaffold helpers and factories, which return the real module',
      filename,
      code: `
vi.mock('${PREFERENCES}', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withReal(importOriginal, {
    selectChatAuroraEnabled: false,
  }),
);
vi.doMock('${WORKSPACE}', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {}),
);
vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).agentSessionSelectors(importOriginal),
);`,
    },
    {
      name: 'automock and spy mode',
      filename,
      code: `
vi.mock('${WORKSPACE}');
vi.mock('${MODEL}', { spy: true });`,
    },
    {
      name: 'a reasoned disable does not use up the allowance',
      filename,
      options: [{ baseline: { [sourceRelative]: 1 } }],
      code: `
// eslint-disable-next-line rule-to-test/no-hand-rolled-selectors-mock -- checks a missing export
vi.mock('${PREFERENCES}', () => ({}));
vi.mock('${WORKSPACE}', () => ({ selectActiveWorkspace: vi.fn() }));`,
    },
    {
      name: 'baselined factories up to the count, across modules',
      filename,
      options: [{ baseline: { [sourceRelative]: 2 } }],
      code: `
vi.mock('${WORKSPACE}', () => ({ selectActiveWorkspace: vi.fn() }));
vi.doMock('${MODEL}', () => ({ selectModels: vi.fn() }));`,
    },
    {
      name: 'modules that are not slice selector modules',
      filename,
      code: `
vi.mock('$store/renderer/slices/user-preferences/user-preferences-slice', () => ({ SYSTEM_DEFAULT_FONT: 'x' }));
vi.mock('$store/renderer/store', () => ({ store: {} }));
vi.mock('$store/renderer/slices/workspace/workspace-selectors-utils', () => ({}));
vi.mock('$lib/components/settings/settings-selectors', () => ({}));`,
    },
  ],
  invalid: [
    {
      name: 'the cloudlands-fe#5258 replacement that lacked selectCollapseIntermediateOutput',
      filename,
      code: `
vi.mock('${PREFERENCES}', () => ({
  selectAgentFontStyle: { subscribe: vi.fn() },
}));`,
      output: `
vi.mock('${PREFERENCES}', async (importOriginal) => ({
  ${real(PREFERENCES)},
  selectAgentFontStyle: { subscribe: vi.fn() },
}));`,
      errors: [error(2)],
    },
    {
      name: 'any slice selector module, including a nested one',
      filename,
      code: `
vi.mock('${WORKSPACE}', () => ({ selectActiveWorkspace: vi.fn() }));
vi.mock('${MODEL}', () => ({ selectModels: vi.fn() }));
vi.mock('$store/renderer/slices/agent/session/agent-session-selectors', () => ({}));`,
      output: `
vi.mock('${WORKSPACE}', async (importOriginal) => ({ ${real(WORKSPACE)}, selectActiveWorkspace: vi.fn() }));
vi.mock('${MODEL}', async (importOriginal) => ({ ${real(MODEL)}, selectModels: vi.fn() }));
vi.mock('$store/renderer/slices/agent/session/agent-session-selectors', async (importOriginal) => ({ ${real('$store/renderer/slices/agent/session/agent-session-selectors')} }));`,
      errors: [error(2), error(3), error(4)],
    },
    {
      name: 'vi.doMock, a template literal and a suffixed path',
      filename,
      code: `
vi.doMock('${PREFERENCES}', () => ({ selectLocale: vi.fn() }));
vi.mock(\`${WORKSPACE}\`, () => ({ selectActiveWorkspace: vi.fn() }));
vi.mock('${MODEL}.ts', () => ({ selectModels: vi.fn() }));`,
      output: `
vi.doMock('${PREFERENCES}', async (importOriginal) => ({ ${real(PREFERENCES)}, selectLocale: vi.fn() }));
vi.mock(\`${WORKSPACE}\`, async (importOriginal) => ({ ${real(WORKSPACE)}, selectActiveWorkspace: vi.fn() }));
vi.mock('${MODEL}.ts', async (importOriginal) => ({ ${real(MODEL)}, selectModels: vi.fn() }));`,
      errors: [error(2), error(3), error(4)],
    },
    {
      name: 'a relative path and the import() form',
      filename: path.resolve('src/store/renderer/slices/workspace/__tests__/probe.test.ts'),
      code: `
vi.mock('../workspace-selectors', () => ({ selectActiveWorkspace: vi.fn() }));
vi.mock(import('${MODEL}'), () => ({ selectModels: vi.fn() }));`,
      output: `
vi.mock('../workspace-selectors', async (importOriginal) => ({ ${real('../workspace-selectors')}, selectActiveWorkspace: vi.fn() }));
vi.mock(import('${MODEL}'), async (importOriginal) => ({ ${real(MODEL)}, selectModels: vi.fn() }));`,
      errors: [error(2), error(3)],
    },
    {
      name: 'importOriginal read but not spread',
      filename,
      code: `
vi.mock('${WORKSPACE}', async (importOriginal) => {
  const { selectActiveWorkspace } = await importOriginal();
  return { selectActiveWorkspace };
});`,
      output: `
vi.mock('${WORKSPACE}', async (importOriginal) => {
  const { selectActiveWorkspace } = await importOriginal();
  return { ${real(WORKSPACE)}, selectActiveWorkspace };
});`,
      errors: [error(2)],
    },
    {
      name: 'another selector module spread in place of the mocked one',
      filename,
      code: `
vi.mock('${PREFERENCES}', async () => ({
  ...(await vi.importActual('${MODEL}')),
  selectLocale: vi.fn(),
}));`,
      output: `
vi.mock('${PREFERENCES}', async (importOriginal) => ({
  ${real(PREFERENCES)},
  ...(await vi.importActual('${MODEL}')),
  selectLocale: vi.fn(),
}));`,
      errors: [error(2)],
    },
    {
      name: 'the real module spread after an override, which it then replaces',
      filename,
      code: `
vi.mock('${WORKSPACE}', async (importOriginal) => ({
  selectActiveWorkspace: mocks.workspace,
  ...(await importOriginal()),
}));`,
      output: `
vi.mock('${WORKSPACE}', async (importOriginal) => ({
  ${real(WORKSPACE)},
  selectActiveWorkspace: mocks.workspace,
  ...(await importOriginal()),
}));`,
      errors: [error(2)],
    },
    {
      name: 'a hoisted object the rule cannot read',
      filename,
      code: `
const selectors = vi.hoisted(() => ({ selectLocale: vi.fn() }));
vi.mock('${PREFERENCES}', () => selectors);`,
      output: null,
      errors: [error(3)],
    },
    {
      name: 'factories beyond the baselined count, in source order',
      filename,
      options: [{ baseline: { [sourceRelative]: 1 } }],
      code: `
vi.mock('${WORKSPACE}', () => ({ selectActiveWorkspace: vi.fn() }));
vi.mock('${PREFERENCES}', () => ({ selectLocale: vi.fn() }));`,
      output: `
vi.mock('${WORKSPACE}', () => ({ selectActiveWorkspace: vi.fn() }));
vi.mock('${PREFERENCES}', async (importOriginal) => ({ ${real(PREFERENCES)}, selectLocale: vi.fn() }));`,
      errors: [error(3)],
    },
    {
      name: 'a baseline for another file does not apply',
      filename,
      options: [{ baseline: { 'src/features/layout/tab-types/__tests__/other.test.ts': 3 } }],
      code: `
vi.mock('${WORKSPACE}', () => ({ selectActiveWorkspace: vi.fn() }));`,
      output: `
vi.mock('${WORKSPACE}', async (importOriginal) => ({ ${real(WORKSPACE)}, selectActiveWorkspace: vi.fn() }));`,
      errors: [error(2)],
    },
    {
      name: 'fix: every own return of a block body, not a nested function’s',
      filename,
      code: `
vi.mock('${MODEL}', () => {
  const make = () => ({ id: 'm' });
  if (mocks.empty) {
    return {};
  }
  return { selectModels: readable([make()]) };
});`,
      output: `
vi.mock('${MODEL}', async (importOriginal) => {
  const make = () => ({ id: 'm' });
  if (mocks.empty) {
    return { ${real(MODEL)} };
  }
  return { ${real(MODEL)}, selectModels: readable([make()]) };
});`,
      errors: [error(2)],
    },
    {
      name: 'fix: keeps a differently named parameter and unwraps a type assertion',
      filename,
      code: `
vi.mock('${MODEL}', (original) => ({ selectModels: vi.fn() }) as never);
vi.mock('${WORKSPACE}', original => ({ selectActiveWorkspace: vi.fn() }));`,
      output: `
vi.mock('${MODEL}', async (original) => ({ ${real(MODEL, 'original')}, selectModels: vi.fn() }) as never);
vi.mock('${WORKSPACE}', async original => ({ ${real(WORKSPACE, 'original')}, selectActiveWorkspace: vi.fn() }));`,
      errors: [error(2), error(3)],
    },
    {
      name: 'fix: no type argument in a JavaScript test',
      filename: path.resolve('src/features/layout/tab-types/__tests__/probe.test.js'),
      code: `
vi.mock('${WORKSPACE}', () => ({ selectActiveWorkspace: vi.fn() }));`,
      output: `
vi.mock('${WORKSPACE}', async (importOriginal) => ({ ...(await importOriginal()), selectActiveWorkspace: vi.fn() }));`,
      errors: [error(2)],
    },
    {
      name: 'fix: an async factory without a parameter, a comment-only object, a leading comment',
      filename,
      code: `
vi.mock('${MODEL}', async () => ({ selectModels: vi.fn() }));
vi.mock('${WORKSPACE}', () => ({ /* nothing yet */ }));
vi.mock('${PREFERENCES}', () => ({
  // Why the locale is fixed.
  selectLocale: vi.fn(),
}));`,
      output: `
vi.mock('${MODEL}', async (importOriginal) => ({ ${real(MODEL)}, selectModels: vi.fn() }));
vi.mock('${WORKSPACE}', async (importOriginal) => ({ ${real(WORKSPACE)}, /* nothing yet */ }));
vi.mock('${PREFERENCES}', async (importOriginal) => ({
  ${real(PREFERENCES)},
  // Why the locale is fixed.
  selectLocale: vi.fn(),
}));`,
      errors: [error(2), error(3), error(4)],
    },
    {
      name: 'no fix: the factory declares the spread name, or carries TypeScript types',
      filename,
      code: `
vi.mock('${MODEL}', () => {
  const importOriginal = 1;
  return { selectModels: importOriginal };
});
vi.mock('${WORKSPACE}', () => {
  if (mocks.x) {
    const importOriginal = 2;
    return { selectActiveWorkspace: importOriginal };
  }
  return {};
});
vi.mock('${PREFERENCES}', (orig) => {
  if (mocks.x) {
    const orig = 2;
    return { selectLocale: orig };
  }
  return {};
});
vi.doMock('${MODEL}', (): Record<string, unknown> => ({ selectModels: vi.fn() }));
vi.doMock('${WORKSPACE}', (orig: () => Promise<object>) => ({ selectActiveWorkspace: vi.fn() }));`,
      output: null,
      errors: [error(2), error(6), error(13), error(20), error(21)],
    },
    {
      name: 'no fix: a non-object return, a function expression, a named factory, a shadowed importOriginal',
      filename,
      code: `
vi.mock('${MODEL}', () => {
  if (mocks.real) return mocks.module;
  return { selectModels: vi.fn() };
});
vi.mock('${WORKSPACE}', function () {
  return { selectActiveWorkspace: vi.fn() };
});
const factory = () => ({ selectLocale: vi.fn() });
vi.mock('${PREFERENCES}', factory);
vi.doMock('${PREFERENCES}', () => ({ selectLocale: importOriginal }));
vi.doMock('${MODEL}', ({ importOriginal }) => ({ selectModels: vi.fn() }));
vi.doMock('${WORKSPACE}', () => {
  mocks.touch();
});`,
      output: null,
      errors: [error(2), error(6), error(10), error(11), error(12), error(13)],
    },
  ],
});
