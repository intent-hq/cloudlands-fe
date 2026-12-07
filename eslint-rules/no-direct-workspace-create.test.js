// @vitest-environment node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, RuleTester } from 'eslint';
import svelteParser from 'svelte-eslint-parser';
import typescriptParser from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';
import rule from './no-direct-workspace-create.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const tsFile = path.resolve(root, 'src/features/probe/probe-create.ts');
const svelteFile = path.resolve(root, 'src/features/probe/ProbeCreate.svelte');

const tester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    parser: typescriptParser,
  },
});

const svelte = (script) => ({
  code: `<script lang="ts">\n${script}\n</script>\n<div></div>\n`,
  filename: svelteFile,
  languageOptions: { parser: svelteParser, parserOptions: { parser: typescriptParser } },
});

const error = (target, line = 1) => ({
  messageId: 'directWorkspaceCreate',
  data: { target },
  line,
});

describe('no-direct-workspace-create guidance', () => {
  it('names the shared saga and the incident', () => {
    const message = rule.meta.messages.directWorkspaceCreate;
    expect(message).toContain('createWorkspaceWithLayout');
    expect(message).toContain('create-workspace-saga');
    expect(message).toContain('bootstrapNewWorkspaceLayout');
    expect(message).toContain('cloudlands-fe#5426');
  });

  it('takes no options', () => {
    expect(rule.meta.schema).toEqual([]);
  });
});

tester.run('no-direct-workspace-create', rule, {
  valid: [
    { code: 'yield* call(createWorkspaceWithLayout, request);', filename: tsFile },
    { code: 'await workspaceClient.update({ id, title });', filename: tsFile },
    { code: 'await workspaceClient.list();', filename: tsFile },
    { code: 'yield* call([workspaceClient, workspaceClient.open], id);', filename: tsFile },
    { code: "yield* call([workspaceClient, 'archive'], id);", filename: tsFile },
    { code: 'const { update, open } = workspaceClient;', filename: tsFile },
    { code: 'await otherClient.create(request);', filename: tsFile },
    { code: 'await appClient.agents.create(request);', filename: tsFile },
    { code: 'await appClient.workspaces.get(id);', filename: tsFile },
    { code: 'const { get } = appClient.workspaces;', filename: tsFile },
    svelte('  await workspaceClient.update({ id, title });'),
  ],
  invalid: [
    {
      code: 'await workspaceClient.create(request);',
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: 'await workspaceClient.create?.(request);',
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: "await workspaceClient['create'](request);",
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: 'await workspaceClient[`create`](request);',
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: 'await (workspaceClient as any).create(request);',
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: 'function* s() { yield* call([workspaceClient, workspaceClient.create], request); }',
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: "function* s() { yield* call([workspaceClient, 'create'], request); }",
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: "function* s() { yield* fork([workspaceClient, 'create'], request); }",
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: "function* s() { yield* spawn([workspaceClient, 'create'], request); }",
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: "function* s() { yield* call({ context: workspaceClient, fn: 'create' }, request); }",
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: "function* s() { yield* apply(workspaceClient, 'create', [request]); }",
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: 'const fn = workspaceClient.create;',
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: 'const { create } = workspaceClient;',
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: "const { ['create']: createWorkspace } = workspaceClient;",
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: 'let create; ({ create } = workspaceClient);',
      filename: tsFile,
      errors: [error('workspaceClient.create')],
    },
    {
      code: 'await appClient.workspaces.create(request);',
      filename: tsFile,
      errors: [error('appClient.workspaces.create')],
    },
    {
      code: "await appClient.workspaces['create'](request);",
      filename: tsFile,
      errors: [error('appClient.workspaces.create')],
    },
    {
      code: 'const { create } = appClient.workspaces;',
      filename: tsFile,
      errors: [error('appClient.workspaces.create')],
    },
    {
      code: "function* s() { yield* call([appClient.workspaces, 'create'], request); }",
      filename: tsFile,
      errors: [error('appClient.workspaces.create')],
    },
    {
      ...svelte('  async function run(req: any) {\n    await workspaceClient.create(req);\n  }'),
      errors: [error('workspaceClient.create', 3)],
    },
  ],
});

describe('eslint.config.js scope for intent/no-direct-workspace-create', () => {
  const eslint = new ESLint({ cwd: root });

  it('rejects workspaceClient.create in an ordinary production module', async () => {
    const [result] = await eslint.lintText(
      'import { workspaceClient } from "$store/renderer/slices/workspace/utils/workspace.client";\nexport const run = (req: Parameters<typeof workspaceClient.create>[0]) => workspaceClient.create(req);\n',
      { filePath: path.resolve(root, 'src/features/probe/extra-create.ts') },
    );
    expect(result.messages.map((m) => m.ruleId)).toContain('intent/no-direct-workspace-create');
  });

  it('allows the shared create saga and the workspace client itself', async () => {
    for (const rel of [
      'src/store/renderer/slices/workspace/sagas/create-workspace-saga.ts',
      'src/store/renderer/slices/workspace/utils/workspace.client.ts',
    ]) {
      const config = await eslint.calculateConfigForFile(path.resolve(root, rel));
      expect(config.rules).not.toHaveProperty('intent/no-direct-workspace-create');
    }
  });
});
