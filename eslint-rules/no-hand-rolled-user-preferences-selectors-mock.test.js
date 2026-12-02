// @vitest-environment node
import path from 'node:path';
import { ESLint, RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';
import rule from './no-hand-rolled-user-preferences-selectors-mock.js';

const root = process.cwd();
const ruleId = 'intent/no-hand-rolled-user-preferences-selectors-mock';
const filename = path.resolve('src/features/layout/tab-types/__tests__/probe.test.ts');
const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module', parser: tsParser },
});
const error = (line) => ({ messageId: 'handRolled', line });
const SELECTORS = '$store/renderer/slices/user-preferences/user-preferences-selectors';

describe('no-hand-rolled-user-preferences-selectors-mock guidance', () => {
  it('points at the spread and the incident', () => {
    const message = rule.meta.messages.handRolled;
    expect(message).toContain('importOriginal');
    expect(message).toContain('cloudlands-fe#5258');
  });
});

describe('no-hand-rolled-user-preferences-selectors-mock in the repo config', () => {
  const eslint = new ESLint({
    cwd: root,
    ruleFilter: ({ ruleId: id }) => id === ruleId,
    cache: false,
  });
  const handRolled = `import { vi } from 'vitest';
vi.mock('${SELECTORS}', () => ({ selectAgentFontStyle: { subscribe: vi.fn() } }));
`;
  const lint = async (file) => {
    const [result] = await eslint.lintText(handRolled, { filePath: path.join(root, file) });
    return result.messages.filter((message) => message.ruleId === ruleId);
  };

  it('rejects a full replacement in unit tests and test helpers', async () => {
    for (const file of [
      'src/features/layout/tab-types/fixture-settings.test.ts',
      'src/features/layout/tab-types/__tests__/fixture-settings.test.ts',
      'src/lib/components/chat/__tests__/fixture-settings.fixture.ts',
      'src/test/fixture-settings-helper.ts',
      'tests/unit/fixture-settings.test.ts',
    ]) {
      expect(await lint(file), file).toHaveLength(1);
    }
  });

  it('leaves production source alone', async () => {
    expect(await lint('src/features/layout/tab-types/fixture-settings.ts')).toEqual([]);
  });
});

tester.run('no-hand-rolled-user-preferences-selectors-mock', rule, {
  valid: [
    {
      name: 'the real module spread under a selector override',
      filename,
      code: `
vi.mock('${SELECTORS}', async (importOriginal) => ({
  ...(await importOriginal<typeof import('${SELECTORS}')>()),
  selectAgentFontStyle: mocks.fontStyle,
}));`,
    },
    {
      name: 'a block body with a differently named parameter',
      filename,
      code: `
vi.mock('${SELECTORS}', async (original) => {
  const { readable } = await import('svelte/store');
  return { ...(await original()), selectAgentFontStyle: readable('sans') };
});`,
    },
    {
      name: 'the real module as is, through importOriginal or vi.importActual',
      filename,
      code: `
vi.mock('${SELECTORS}', (importOriginal) => importOriginal());
vi.doMock('${SELECTORS}', async () => ({
  ...(await vi.importActual('${SELECTORS}')),
  selectLocale: vi.fn(),
}));`,
    },
    {
      name: 'vi.importActual through the package-relative path',
      filename,
      code: `
vi.doMock('${SELECTORS}', async () => ({
  ...(await vi.importActual('../../../../store/renderer/slices/user-preferences/user-preferences-selectors')),
}));`,
    },
    {
      name: 'the ChatPanel scaffold helpers, which spread the real module',
      filename,
      code: `
vi.mock('${SELECTORS}', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withReal(importOriginal, {
    selectChatAuroraEnabled: false,
  }),
);
vi.doMock('${SELECTORS}', async (importOriginal) =>
  (await import('./mocks/chat-panel-render-scaffold')).withRealSelectors(importOriginal, {}),
);`,
    },
    {
      name: 'automock and spy mode',
      filename,
      code: `
vi.mock('${SELECTORS}');
vi.mock('${SELECTORS}', { spy: true });`,
    },
    {
      name: 'a reasoned disable',
      filename,
      code: `
// eslint-disable-next-line rule-to-test/no-hand-rolled-user-preferences-selectors-mock -- checks a missing export
vi.mock('${SELECTORS}', () => ({}));`,
    },
    {
      name: 'other settings modules',
      filename,
      code: `
vi.mock('$store/renderer/slices/user-preferences/user-preferences-slice', () => ({ SYSTEM_DEFAULT_FONT: 'x' }));
vi.mock('$store/renderer/slices/model/model-selectors', () => ({ selectModels: vi.fn() }));`,
    },
  ],
  invalid: [
    {
      name: 'the cloudlands-fe#5258 replacement that lacked selectCollapseIntermediateOutput',
      filename,
      code: `
vi.mock('${SELECTORS}', () => ({
  selectAgentFontStyle: { subscribe: vi.fn() },
}));`,
      errors: [error(2)],
    },
    {
      name: 'vi.doMock, a template literal and a suffixed path',
      filename,
      code: `
vi.doMock('${SELECTORS}', () => ({ selectLocale: vi.fn() }));
vi.mock(\`${SELECTORS}\`, () => ({ selectLocale: vi.fn() }));
vi.mock('${SELECTORS}.ts', () => ({ selectLocale: vi.fn() }));`,
      errors: [error(2), error(3), error(4)],
    },
    {
      name: 'a relative path and the import() form',
      filename: path.resolve(
        'src/store/renderer/slices/user-preferences/__tests__/probe.test.ts',
      ),
      code: `
vi.mock('../user-preferences-selectors', () => ({ selectLocale: vi.fn() }));
vi.mock(import('${SELECTORS}'), () => ({ selectLocale: vi.fn() }));`,
      errors: [error(2), error(3)],
    },
    {
      name: 'importOriginal read but not spread',
      filename,
      code: `
vi.mock('${SELECTORS}', async (importOriginal) => {
  const { selectLocale } = await importOriginal();
  return { selectLocale };
});`,
      errors: [error(2)],
    },
    {
      name: 'another module spread in place of the real one',
      filename,
      code: `
vi.mock('${SELECTORS}', async () => ({
  ...(await vi.importActual('$store/renderer/slices/model/model-selectors')),
  selectLocale: vi.fn(),
}));`,
      errors: [error(2)],
    },
    {
      name: 'the real module spread after an override, which it then replaces',
      filename,
      code: `
vi.mock('${SELECTORS}', async (importOriginal) => ({
  selectLocale: mocks.locale,
  ...(await importOriginal()),
}));`,
      errors: [error(2)],
    },
    {
      name: 'a hoisted object the rule cannot read',
      filename,
      code: `
const selectors = vi.hoisted(() => ({ selectLocale: vi.fn() }));
vi.mock('${SELECTORS}', () => selectors);`,
      errors: [error(3)],
    },
  ],
});
