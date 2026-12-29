// @vitest-environment node
// @verify-changed-triggers: eslint.config.js, eslint-rules/no-direct-get-all-windows.js
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint, RuleTester } from 'eslint';
import typescriptParser from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';
import rule from './no-direct-get-all-windows.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const mainFile = path.resolve(root, 'src/main/probe-windows.ts');

const tester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    parser: typescriptParser,
  },
});

const error = (line = 1) => ({
  messageId: 'directGetAllWindows',
  line,
});

describe('no-direct-get-all-windows guidance', () => {
  it('names getAppWindows, offscreen-window.ts, and the incident', () => {
    const message = rule.meta.messages.directGetAllWindows;
    expect(message).toContain('getAppWindows');
    expect(message).toContain('src/main/offscreen-window.ts');
    expect(message).toContain('cloudlands-fe#6257');
  });

  it('takes no options', () => {
    expect(rule.meta.schema).toEqual([]);
  });
});

tester.run('no-direct-get-all-windows', rule, {
  valid: [
    {
      code: "import { getAppWindows } from './offscreen-window';\nconst wins = getAppWindows();",
      filename: mainFile,
    },
    {
      code: "import { BrowserWindow } from 'electron';\nconst focused = BrowserWindow.getFocusedWindow();",
      filename: mainFile,
    },
    {
      code: "import { BrowserWindow } from 'electron';\nconst win = BrowserWindow.fromId(1);",
      filename: mainFile,
    },
    {
      code: 'export function run(deps: { getAllWindows: () => unknown[] }) { return deps.getAllWindows(); }',
      filename: mainFile,
    },
    {
      code: 'const obj = { getAllWindows: () => [] };\nobj.getAllWindows();',
      filename: mainFile,
    },
    {
      code: "import { BrowserWindow as BW } from './local-helper';\nBW.getAllWindows();",
      filename: mainFile,
    },
  ],
  invalid: [
    {
      code: "import { BrowserWindow } from 'electron';\nBrowserWindow.getAllWindows();",
      filename: mainFile,
      errors: [error(2)],
    },
    {
      code: 'BrowserWindow.getAllWindows();',
      filename: mainFile,
      errors: [error(1)],
    },
    {
      code: 'BrowserWindow.getAllWindows?.();',
      filename: mainFile,
      errors: [error(1)],
    },
    {
      code: "BrowserWindow['getAllWindows']();",
      filename: mainFile,
      errors: [error(1)],
    },
    {
      code: 'BrowserWindow[`getAllWindows`]();',
      filename: mainFile,
      errors: [error(1)],
    },
    {
      code: '(BrowserWindow as any).getAllWindows();',
      filename: mainFile,
      errors: [error(1)],
    },
    {
      code: 'const fn = BrowserWindow.getAllWindows;',
      filename: mainFile,
      errors: [error(1)],
    },
    {
      code: 'const { getAllWindows } = BrowserWindow;',
      filename: mainFile,
      errors: [error(1)],
    },
    {
      code: "const { ['getAllWindows']: listWindows } = BrowserWindow;",
      filename: mainFile,
      errors: [error(1)],
    },
    {
      code: 'let getAllWindows; ({ getAllWindows } = BrowserWindow);',
      filename: mainFile,
      errors: [error(1)],
    },
    {
      code: "import { BrowserWindow as BW } from 'electron';\nBW.getAllWindows();",
      filename: mainFile,
      errors: [error(2)],
    },
    {
      code: "import * as electron from 'electron';\nelectron.BrowserWindow.getAllWindows();",
      filename: mainFile,
      errors: [error(2)],
    },
    {
      code: "const { BrowserWindow: BW } = require('electron');\nBW.getAllWindows();",
      filename: mainFile,
      errors: [error(2)],
    },
    {
      code: "const electron = require('electron');\nelectron.BrowserWindow.getAllWindows();",
      filename: mainFile,
      errors: [error(2)],
    },
    {
      code: "require('electron').BrowserWindow.getAllWindows();",
      filename: mainFile,
      errors: [error(1)],
    },
  ],
});

describe('eslint.config.js scope for intent/no-direct-get-all-windows', () => {
  const eslint = new ESLint({ cwd: root });

  it('rejects BrowserWindow.getAllWindows() in unallowlisted main-process files', async () => {
    for (const rel of ['src/main/file-dialogs.ts', 'src/features/system/main/system.ipc.ts']) {
      const config = await eslint.calculateConfigForFile(path.resolve(root, rel));
      expect(config.rules).toHaveProperty('intent/no-direct-get-all-windows');
    }

    const [result] = await eslint.lintText(
      "import { BrowserWindow } from 'electron';\nexport const list = () => BrowserWindow.getAllWindows();\n",
      { filePath: path.resolve(root, 'src/main/file-dialogs.ts') },
    );
    expect(result.messages.map((m) => m.ruleId)).toContain('intent/no-direct-get-all-windows');
  });

  it('allows only the explicitly allowlisted low-level lifecycle modules', async () => {
    for (const rel of [
      'src/main/offscreen-window.ts',
      'src/features/backend/main/backend.ipc.ts',
    ]) {
      const config = await eslint.calculateConfigForFile(path.resolve(root, rel));
      expect(config.rules).not.toHaveProperty('intent/no-direct-get-all-windows');
    }
  });

  it('does not apply to test files', async () => {
    const config = await eslint.calculateConfigForFile(
      path.resolve(root, 'src/main/file-dialogs.test.ts'),
    );
    expect(config.rules).not.toHaveProperty('intent/no-direct-get-all-windows');
  });
});
