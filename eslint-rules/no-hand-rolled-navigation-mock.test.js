// @vitest-environment node
import path from 'node:path';
import { ESLint, RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';
import rule from './no-hand-rolled-navigation-mock.js';

const root = process.cwd();
const ruleId = 'intent/no-hand-rolled-navigation-mock';
const filename = path.resolve('src/lib/components/probe/probe.test.ts');
const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module', parser: tsParser },
});
const error = (line) => ({ messageId: 'handRolled', line });

describe('no-hand-rolled-navigation-mock guidance', () => {
  it('points at the shared mock, the spread and the incident', () => {
    const message = rule.meta.messages.handRolled;
    expect(message).toContain('src/__mocks__/$app/navigation.ts');
    expect(message).toContain('importOriginal');
    expect(message).toContain('cloudlands-fe#5234');
  });
});

describe('no-hand-rolled-navigation-mock in the repo config', () => {
  const eslint = new ESLint({
    cwd: root,
    ruleFilter: ({ ruleId: id }) => id === ruleId,
    cache: false,
  });
  const handRolled = `import { vi } from 'vitest';
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
`;
  const lint = async (file) => {
    const [result] = await eslint.lintText(handRolled, { filePath: path.join(root, file) });
    return result.messages.filter((message) => message.ruleId === ruleId);
  };

  it('rejects a full replacement in unit tests and test helpers', async () => {
    for (const file of [
      'src/features/home/fixture-navigation.test.ts',
      'src/lib/components/modals/__tests__/fixture-navigation.test.ts',
      'src/lib/components/modals/__tests__/fixture-navigation.fixture.ts',
      'src/test/fixture-navigation-helper.ts',
      'tests/unit/fixture-navigation.test.ts',
    ]) {
      expect(await lint(file), file).toHaveLength(1);
    }
  });

  it('leaves production source alone', async () => {
    expect(await lint('src/features/home/fixture-navigation.ts')).toEqual([]);
  });
});

tester.run('no-hand-rolled-navigation-mock', rule, {
  valid: [
    {
      name: 'the shared mock spread under a goto override',
      filename,
      code: `
vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  goto: mocks.goto,
}));`,
    },
    {
      name: 'a block body with a differently named helper',
      filename,
      code: `
vi.mock('$app/navigation', async (original) => {
  const { landingNavigation } = await import('$store/renderer/utils/test-helpers/landing-navigation');
  return { ...(await original()), goto: landingNavigation(mocks.goto) };
});`,
    },
    {
      name: 'the shared mock as is, through importOriginal or vi.importActual',
      filename,
      code: `
vi.mock('$app/navigation', (importOriginal) => importOriginal());
vi.doMock('$app/navigation', async () => ({
  ...(await vi.importActual('$app/navigation')),
  replaceState: vi.fn(),
}));`,
    },
    {
      name: 'automock and spy mode',
      filename,
      code: `
vi.mock('$app/navigation');
vi.mock('$app/navigation', { spy: true });`,
    },
    {
      name: 'a suffixed path and the import() form',
      filename,
      code: `
vi.mock('$app/navigation.js', async (importOriginal) => ({ ...(await importOriginal()), goto: vi.fn() }));
vi.mock(import('$app/navigation'), async (importOriginal) => ({ ...(await importOriginal()) }));`,
    },
    {
      name: 'a reasoned disable',
      filename,
      code: `
// eslint-disable-next-line rule-to-test/no-hand-rolled-navigation-mock -- checks a missing export
vi.mock('$app/navigation', () => ({}));`,
    },
    {
      name: 'other $app modules',
      filename,
      code: `
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/') } }));
vi.mock('$app/stores', () => ({ page: { subscribe: () => () => {} } }));
vi.mock('$lib/utils/navigation.client', () => ({ navigateToRoute: vi.fn() }));`,
    },
  ],
  invalid: [
    {
      name: 'the cloudlands-fe#5234 replacement that lacked beforeNavigate',
      filename,
      code: `
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));`,
      output: `
vi.mock('$app/navigation', async (importOriginal) => ({ ...(await importOriginal<typeof import('$app/navigation')>()), goto: vi.fn() }));`,
      errors: [error(2)],
    },
    {
      name: 'a block body returning only its own helpers',
      filename,
      code: `
vi.mock('$app/navigation', async () => {
  const { landingNavigation } = await import('$store/renderer/utils/test-helpers/landing-navigation');
  return { goto: landingNavigation(mocks.goto) };
});`,
      output: `
vi.mock('$app/navigation', async (importOriginal) => {
  const { landingNavigation } = await import('$store/renderer/utils/test-helpers/landing-navigation');
  return { ...(await importOriginal<typeof import('$app/navigation')>()), goto: landingNavigation(mocks.goto) };
});`,
      errors: [error(2)],
    },
    {
      name: 'vi.doMock and a template literal path',
      filename,
      code: `
vi.doMock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock(\`$app/navigation\`, () => ({ goto: vi.fn() }));`,
      output: `
vi.doMock('$app/navigation', async (importOriginal) => ({ ...(await importOriginal<typeof import('$app/navigation')>()), goto: vi.fn() }));
vi.mock(\`$app/navigation\`, async (importOriginal) => ({ ...(await importOriginal<typeof import('$app/navigation')>()), goto: vi.fn() }));`,
      errors: [error(2), error(3)],
    },
    {
      name: 'importOriginal read but not spread',
      filename,
      code: `
vi.mock('$app/navigation', async (importOriginal) => {
  const { goto } = await importOriginal();
  return { goto };
});`,
      output: `
vi.mock('$app/navigation', async (importOriginal) => {
  const { goto } = await importOriginal();
  return { ...(await importOriginal<typeof import('$app/navigation')>()), goto };
});`,
      errors: [error(2)],
    },
    {
      name: 'another module spread in place of the shared mock',
      filename,
      code: `
vi.mock('$app/navigation', async () => ({
  ...(await vi.importActual('$app/state')),
  goto: vi.fn(),
}));`,
      output: `
vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  ...(await vi.importActual('$app/state')),
  goto: vi.fn(),
}));`,
      errors: [error(2)],
    },
    {
      name: 'the shared mock spread after an override, which it then replaces',
      filename,
      code: `
vi.mock('$app/navigation', async (importOriginal) => ({
  goto: mocks.goto,
  ...(await importOriginal()),
}));`,
      output: `
vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  goto: mocks.goto,
  ...(await importOriginal()),
}));`,
      errors: [error(2)],
    },
    {
      name: 'suffixed and import() paths with a full replacement',
      filename,
      code: `
vi.mock('$app/navigation.ts', () => ({ goto: vi.fn() }));
vi.mock(import('$app/navigation'), () => ({ goto: vi.fn() }));`,
      output: `
vi.mock('$app/navigation.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('$app/navigation')>()), goto: vi.fn() }));
vi.mock(import('$app/navigation'), async (importOriginal) => ({ ...(await importOriginal<typeof import('$app/navigation')>()), goto: vi.fn() }));`,
      errors: [error(2), error(3)],
    },
    {
      name: 'a named factory the rule cannot read',
      filename,
      code: `
const navigation = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => navigation);`,
      output: null,
      errors: [error(3)],
    },
  ],
});
