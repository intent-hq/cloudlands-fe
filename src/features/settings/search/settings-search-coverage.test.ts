import ts from 'typescript';
import { expect, it } from 'vitest';
import terms from './settings-search-terms.ts?raw';
import index from './settings-search-index.ts?raw';

const forms = import.meta.glob<string>(
  ['../../../lib/components/settings/**/*.svelte', '../**/*.svelte', '!**/*.preview.svelte'],
  { eager: true, query: '?raw', import: 'default' },
);

// Inspect literal schema entries without mounting platform-specific or permission-gated forms.
// Compare message keys, since two different controls may share the same English translation.
it('indexes translated settings controls even when the whole row is absent from the index', () => {
  const missing: string[] = [];
  const indexed = new Set(
    Array.from((terms + index).matchAll(/\bm\.(\w+)\(/g), (match) => match[1]),
  );
  let controls = 0;
  for (const [path, source] of Object.entries(forms)) {
    if (!source.includes('defineSettings(')) continue;
    for (const [, script] of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
      const file = ts.createSourceFile(
        path,
        script,
        ts.ScriptTarget.Latest,
        false,
        ts.ScriptKind.TS,
      );
      function visit(node: ts.Node) {
        if (ts.isObjectLiteralExpression(node)) {
          const fields = new Map(
            node.properties
              .filter(ts.isPropertyAssignment)
              .map((p) => [p.name.getText(file), p.initializer]),
          );
          const kind = fields.get('kind');
          if (
            kind &&
            ts.isStringLiteral(kind) &&
            ['switch', 'select', 'input', 'number', 'path', 'keybinding', 'custom'].includes(
              kind.text,
            ) &&
            fields.has('id')
          ) {
            controls++;
            for (const field of ['label', 'description']) {
              const value = fields.get(field);
              const key = value?.getText(file).match(/^m\.(\w+)\(\)$/)?.[1];
              if (key && !indexed.has(key)) missing.push(path + ' ' + key);
            }
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(file);
    }
  }
  expect(controls).toBeGreaterThan(0);
  expect(missing).toEqual([]);
});
