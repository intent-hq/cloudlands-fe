// @vitest-environment node
// The ratchet lints every file in the rule's eslint.config.js scope.
// @verify-changed-triggers: src/**/*.{js,ts}, tests/**/*.{js,ts}, eslint.config.js,
//   eslint-rules/lib/complete-module-mock-rule.js,
//   eslint-rules/lib/complete-module-mock-ratchet.js,
//   eslint-rules/baselines/no-hand-rolled-slice-mock/**
import fs from 'node:fs';
import path from 'node:path';
import { ESLint, RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';
import { describeCompleteModuleMockRatchet } from './lib/complete-module-mock-ratchet.js';
import rule from './no-hand-rolled-slice-mock.js';

const root = process.cwd();
const ruleId = 'intent/no-hand-rolled-slice-mock';
const sourceRelative = 'src/features/layout/tab-types/__tests__/probe.test.ts';
const filename = path.resolve(sourceRelative);
const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module', parser: tsParser },
});
const error = (line) => ({ messageId: 'handRolled', line });
const WORKSPACE = '$store/renderer/slices/workspace/workspace-slice';
const LAYOUT = '$store/renderer/slices/app-layout/app-layout-slice';
const real = (module, param = 'importOriginal') =>
  `...(await ${param}<typeof import('${module}')>())`;

describe('no-hand-rolled-slice-mock guidance', () => {
  it('points at the spread and the incident', () => {
    const message = rule.meta.messages.handRolled;
    expect(message).toContain('importOriginal');
    expect(message).toContain('removeWorkspaceEntity');
    expect(message).toContain('cloudlands-fe#5292');
  });
});

describe('no-hand-rolled-slice-mock in the repo config', () => {
  describeCompleteModuleMockRatchet({
    ruleName: 'no-hand-rolled-slice-mock',
    probeCode: `import { vi } from 'vitest';
vi.mock('${WORKSPACE}', () => ({ workspaceSelected: vi.fn() }));
`,
  });

  it('covers every store slice module, not one fixed path', async () => {
    const eslint = new ESLint({
      cwd: root,
      ruleFilter: ({ ruleId: id }) => id === ruleId,
      cache: false,
    });
    const modules = fs
      .readdirSync(path.join(root, 'src/store/renderer/slices'), { recursive: true })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => /-slice\.ts$/.test(file))
      .map((file) => `$store/renderer/slices/${file.replace(/\.ts$/, '')}`);
    expect(modules.length).toBeGreaterThan(50);
    const filePath = path.join(root, 'src/features/layout/tab-types/fixture-mock.test.ts');
    const code = modules.map((module) => `vi.mock('${module}', () => ({}));`).join('\n');
    const [result] = await eslint.lintText(code, { filePath });
    const reported = result.messages.filter((message) => message.ruleId === ruleId);
    expect(reported).toHaveLength(modules.length);
  });
});

tester.run('no-hand-rolled-slice-mock', rule, {
  valid: [
    {
      name: 'the real module spread under an action override',
      filename,
      code: `
vi.mock('${WORKSPACE}', async (importOriginal) => ({
  ...(await importOriginal<typeof import('${WORKSPACE}')>()),
  workspaceSelected: mocks.workspaceSelected,
}));
vi.doMock('${LAYOUT}', async () => ({
  ...(await vi.importActual('${LAYOUT}')),
  openPanel: vi.fn(),
}));`,
    },
    {
      name: 'automock and spy mode',
      filename,
      code: `
vi.mock('${WORKSPACE}');
vi.mock('${LAYOUT}', { spy: true });`,
    },
    {
      name: 'baselined factories up to the count',
      filename,
      options: [{ baseline: { [sourceRelative]: 2 } }],
      code: `
vi.mock('${WORKSPACE}', () => ({ workspaceSelected: vi.fn() }));
vi.doMock('${LAYOUT}', () => ({ openPanel: vi.fn() }));`,
    },
    {
      name: 'modules that are not slice modules',
      filename,
      code: `
vi.mock('$store/renderer/slices/workspace/workspace-selectors', () => ({}));
vi.mock('$store/renderer/slices/workspace/workspace-slice-utils', () => ({}));
vi.mock('$store/renderer/store', () => ({}));
vi.mock('$lib/components/layout/panel-slice', () => ({}));`,
    },
  ],
  invalid: [
    {
      name: 'the #5292 workspace-slice replacement that lacked removeWorkspaceEntity',
      filename,
      code: `
vi.mock('${WORKSPACE}', () => ({ workspaceSelected: vi.fn() }));`,
      output: `
vi.mock('${WORKSPACE}', async (importOriginal) => ({ ${real(WORKSPACE)}, workspaceSelected: vi.fn() }));`,
      errors: [error(2)],
    },
    {
      name: 'a multi-line factory keeps the first override and its comment in place',
      filename,
      code: `
vi.mock('${LAYOUT}', () => ({
  // Opened by the test.
  openPanel: vi.fn(),
}));`,
      output: `
vi.mock('${LAYOUT}', async (importOriginal) => ({
  ${real(LAYOUT)},
  // Opened by the test.
  openPanel: vi.fn(),
}));`,
      errors: [error(2)],
    },
    {
      name: 'a block-bodied factory that returns object literals',
      filename,
      code: `
vi.mock('${WORKSPACE}', (load) => {
  const workspaceSelected = vi.fn();
  return { workspaceSelected };
});`,
      output: `
vi.mock('${WORKSPACE}', async (load) => {
  const workspaceSelected = vi.fn();
  return { ${real(WORKSPACE, 'load')}, workspaceSelected };
});`,
      errors: [error(2)],
    },
    {
      name: 'a hoisted object the rule cannot read',
      filename,
      code: `
const slice = vi.hoisted(() => ({ workspaceSelected: vi.fn() }));
vi.mock('${WORKSPACE}', () => slice);`,
      output: null,
      errors: [error(3)],
    },
    {
      name: 'a nested slice, vi.doMock and a relative path',
      filename: path.resolve('src/store/renderer/slices/workspace/__tests__/probe.test.ts'),
      code: `
vi.mock('$store/renderer/slices/agent/session/agent-session-slice', () => ({}));
vi.doMock('../workspace-slice', () => ({ workspaceSelected: vi.fn() }));`,
      output: `
vi.mock('$store/renderer/slices/agent/session/agent-session-slice', async (importOriginal) => ({ ${real('$store/renderer/slices/agent/session/agent-session-slice')} }));
vi.doMock('../workspace-slice', async (importOriginal) => ({ ${real('../workspace-slice')}, workspaceSelected: vi.fn() }));`,
      errors: [error(2), error(3)],
    },
    {
      name: 'the real module spread after an override, which it then replaces',
      filename,
      code: `
vi.mock('${WORKSPACE}', async (importOriginal) => ({
  workspaceSelected: vi.fn(),
  ...(await importOriginal()),
}));`,
      output: null,
      errors: [error(2)],
    },
    {
      name: 'factories beyond the baselined count',
      filename,
      options: [{ baseline: { [sourceRelative]: 1 } }],
      code: `
vi.mock('${WORKSPACE}', () => ({ workspaceSelected: vi.fn() }));
vi.mock('${LAYOUT}', () => ({ openPanel: vi.fn() }));`,
      output: `
vi.mock('${WORKSPACE}', () => ({ workspaceSelected: vi.fn() }));
vi.mock('${LAYOUT}', async (importOriginal) => ({ ${real(LAYOUT)}, openPanel: vi.fn() }));`,
      errors: [error(3)],
    },
  ],
});
