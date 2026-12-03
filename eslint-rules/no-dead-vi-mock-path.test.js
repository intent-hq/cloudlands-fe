// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ESLint, RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { afterAll, describe, expect, it } from 'vitest';
import rule from './no-dead-vi-mock-path.js';

const root = process.cwd();
const ruleId = 'intent/no-dead-vi-mock-path';

// Relative specifiers resolve against the test file, so they get a throwaway tree.
const fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'no-dead-vi-mock-path-'));
for (const file of [
  'feature/service.ts',
  'feature/store.svelte.ts',
  'feature/Widget.svelte',
  'feature/legacy.js',
  'feature/data.json',
  'feature/barrel/index.ts',
  'feature/__tests__/sibling.ts',
]) {
  fs.mkdirSync(path.dirname(path.join(fixtures, file)), { recursive: true });
  fs.writeFileSync(path.join(fixtures, file), '');
}
fs.mkdirSync(path.join(fixtures, 'feature/empty-dir'), { recursive: true });
const filename = path.join(fixtures, 'feature/__tests__/probe.test.ts');
afterAll(() => fs.rmSync(fixtures, { recursive: true, force: true }));

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module', parser: tsParser },
});
const dead = (method, specifier) => ({ messageId: 'deadPath', data: { method, specifier } });

describe('no-dead-vi-mock-path guidance', () => {
  it('names the incident and both fixes', () => {
    const message = rule.meta.messages.deadPath;
    expect(message).toContain('cloudlands-fe#5298');
    expect(message).toContain('Delete');
    expect(message).toContain('new location');
  });
});

describe('no-dead-vi-mock-path in the repo config', () => {
  const eslint = new ESLint({
    cwd: root,
    ruleFilter: ({ ruleId: id }) => id === ruleId,
    cache: false,
  });
  const code = `import { vi } from 'vitest';
vi.mock('$store/renderer/middlewares/daemon-health-service', () => ({}));
`;
  const lint = async (file) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
    return result.messages.filter((message) => message.ruleId === ruleId);
  };

  it('checks unit tests and test helpers', async () => {
    for (const file of [
      'src/features/home/fixture-dead-mock.test.ts',
      'src/lib/components/__tests__/fixture-dead-mock.ts',
      'src/test/fixture-dead-mock-helper.ts',
      'tests/unit/fixture-dead-mock.test.ts',
    ]) {
      expect(await lint(file), file).toHaveLength(1);
    }
  });

  it('leaves production source alone', async () => {
    expect(await lint('src/features/home/fixture-dead-mock.ts')).toEqual([]);
  });
});

tester.run('no-dead-vi-mock-path', rule, {
  valid: [
    { name: 'an extensionless .ts module', filename, code: "vi.mock('../service');" },
    {
      name: 'an explicit extension',
      filename,
      code: "vi.mock('../service.ts', () => ({}));",
    },
    {
      name: 'a .js specifier backed by a .ts file',
      filename,
      code: "vi.mock('../service.js', () => ({}));",
    },
    { name: 'a .js file', filename, code: "vi.mock('../legacy');" },
    { name: 'a rune module', filename, code: "vi.mock('../store.svelte');" },
    { name: 'a Svelte component', filename, code: "vi.mock('../Widget.svelte');" },
    { name: 'a JSON file', filename, code: "vi.mock('../data.json');" },
    { name: 'a directory index', filename, code: "vi.mock('../barrel');" },
    { name: 'a sibling', filename, code: "vi.doMock('./sibling', () => ({}));" },
    { name: 'a query suffix', filename, code: "vi.mock('../Widget.svelte?raw');" },
    {
      name: 'an import() specifier',
      filename,
      code: "vi.mock(import('../service'), () => ({}));",
    },
    { name: '$lib', filename, code: "vi.mock('$lib/electron-bridge');" },
    { name: '$lib rune module', filename, code: "vi.mock('$lib/logging/logger.svelte');" },
    { name: '$lib directory index', filename, code: "vi.mock('$lib/motion');" },
    { name: '$shared directory index', filename, code: "vi.mock('$shared/ipc');" },
    {
      name: 'generated paraglide messages',
      filename,
      code: "vi.mock('$shared/paraglide/messages.js');",
    },
    {
      name: 'the generated build config, relative',
      filename: path.join(root, 'src/main/probe.test.ts'),
      code: "vi.doMock('./build-config.generated.js');",
    },
    { name: 'a bare package', filename, code: "vi.mock('svelte-sonner');" },
    { name: 'the $app mocks', filename, code: "vi.mock('$app/navigation');" },
    { name: 'a node builtin', filename, code: "vi.mock('node:fs');" },
    { name: 'a computed specifier', filename, code: 'vi.mock(`../${name}`);' },
    { name: 'a variable specifier', filename, code: 'vi.mock(modulePath);' },
    { name: 'another object', filename, code: "jest.mock('../gone');" },
    { name: 'vi.importActual is not a mock', filename, code: "vi.importActual('../gone');" },
  ],
  invalid: [
    {
      name: 'a deleted relative module',
      filename,
      code: "vi.mock('../../workspace/workspace.service', () => ({}));",
      errors: [dead('mock', '../../workspace/workspace.service')],
    },
    {
      name: 'a deleted $store module',
      filename,
      code: "vi.mock('$store/renderer/middlewares/daemon-health-service', () => ({}));",
      errors: [dead('mock', '$store/renderer/middlewares/daemon-health-service')],
    },
    {
      name: 'a moved $store module',
      filename,
      code: "vi.mock('$store/renderers/additional-agents.store.svelte');",
      errors: [dead('mock', '$store/renderers/additional-agents.store.svelte')],
    },
    {
      name: 'a deleted $lib module',
      filename,
      code: "vi.doMock('$lib/no-such-module', () => ({}));",
      errors: [dead('doMock', '$lib/no-such-module')],
    },
    {
      name: 'a deleted $features module',
      filename,
      code: "vi.mock('$features/no-such-feature/service');",
      errors: [dead('mock', '$features/no-such-feature/service')],
    },
    {
      name: 'an unmock of a deleted module',
      filename,
      code: "vi.unmock('../gone');",
      errors: [dead('unmock', '../gone')],
    },
    {
      name: 'a missing file next to generated output',
      filename: path.join(root, 'src/main/probe.test.ts'),
      code: "vi.mock('./build-config.generated-old');",
      errors: [dead('mock', './build-config.generated-old')],
    },
    {
      name: 'a directory with no index',
      filename,
      code: "vi.mock('../empty-dir');",
      errors: [dead('mock', '../empty-dir')],
    },
    {
      name: 'the wrong extension',
      filename,
      code: "vi.mock('../Widget.ts');",
      errors: [dead('mock', '../Widget.ts')],
    },
    {
      name: 'a Svelte component without its extension',
      filename,
      code: "vi.mock('../Widget');",
      errors: [dead('mock', '../Widget')],
    },
    {
      name: 'a rune module without its .svelte suffix',
      filename,
      code: "vi.mock('../store');",
      errors: [dead('mock', '../store')],
    },
    {
      name: 'an import() specifier',
      filename,
      code: "vi.mock(import('../gone'), () => ({}));",
      errors: [dead('mock', '../gone')],
    },
    {
      name: 'vitest.mock and a template literal',
      filename,
      code: 'vitest.mock(`../gone`);',
      errors: [dead('mock', '../gone')],
    },
    {
      name: 'every dead mock in the file',
      filename,
      code: "vi.mock('../service');\nvi.mock('../gone-a');\nvi.mock('../gone-b');",
      errors: [dead('mock', '../gone-a'), dead('mock', '../gone-b')],
    },
  ],
});
