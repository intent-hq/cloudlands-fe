import { describe, expect, it } from 'vitest';
import { extractToolFileEdits } from './tool-edit-extractor';

describe('extractToolFileEdits', () => {
  it('extracts targeted Edit tool calls with old_string and new_string and relativizes workspace paths', () => {
    const edits = extractToolFileEdits({
      toolName: 'Edit',
      toolKind: 'edit',
      workspacePath: '/work/repo',
      input: {
        file_path: '/work/repo/src/lib/app.ts',
        old_string: 'const x = 1;',
        new_string: 'const x = 2;\nconst y = 3;',
      },
    });

    expect(edits).toEqual([
      {
        operationIndex: 0,
        filePath: 'src/lib/app.ts',
        action: 'modify',
        oldSnippet: 'const x = 1;',
        newSnippet: 'const x = 2;\nconst y = 3;',
        additions: 2,
        deletions: 1,
      },
    ]);
  });

  it('extracts MultiEdit chunks (including equal-length replacements with distinct indices) and full Write payloads', () => {
    const multi = extractToolFileEdits({
      toolName: 'MultiEdit',
      input: {
        path: 'src/a.ts',
        edits: [
          { old_string: 'a()', new_string: 'b()' },
          { old_string: 'c()', new_string: 'd()' },
        ],
      },
    });
    expect(multi).toHaveLength(2);
    expect(multi[0]).toMatchObject({
      operationIndex: 0,
      filePath: 'src/a.ts',
      oldSnippet: 'a()',
      newSnippet: 'b()',
    });
    expect(multi[1]).toMatchObject({
      operationIndex: 1,
      filePath: 'src/a.ts',
      oldSnippet: 'c()',
      newSnippet: 'd()',
    });

    const write = extractToolFileEdits({
      toolName: 'write_file',
      input: {
        Path: 'src/new.ts',
        Content: 'export const ok = true;\n',
      },
    });
    expect(write).toHaveLength(1);
    expect(write[0]).toMatchObject({
      filePath: 'src/new.ts',
      action: 'create',
      newContent: 'export const ok = true;\n',
    });
  });

  it('ignores non-edit tools and .git internal paths', () => {
    expect(
      extractToolFileEdits({
        toolName: 'read_file',
        toolKind: 'file',
        input: { path: 'src/a.ts' },
      }),
    ).toEqual([]);

    expect(
      extractToolFileEdits({
        toolName: 'Edit',
        input: { path: '.git/HEAD', old_string: 'a', new_string: 'b' },
      }),
    ).toEqual([]);
  });
});
