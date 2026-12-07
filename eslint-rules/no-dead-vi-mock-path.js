import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Rejects a `vi.mock` / `vi.doMock` / `vi.unmock` / `vi.doUnmock` whose local path
 * resolves to no file:
 *
 *   vi.mock('$store/renderer/middlewares/daemon-health-service', () => ({ ... }));
 *
 * Vitest registers a mock path without resolving it, so when the module is renamed or
 * deleted the mock silently fakes nothing and the test keeps passing. cloudlands-fe#5298
 * found InlineProposal.test.ts faking three removed store modules. Delete the mock when
 * nothing imports that path, or point it at the module's new location.
 *
 * Only `$lib/`, `$store/`, `$features/`, `$shared/` and relative paths are checked; bare
 * package specifiers and `$app/` (src/__mocks__/$app) are left alone, and so are the
 * build-generated modules in GENERATED, which a fresh checkout does not have yet.
 */

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// svelte.config.js kit.alias entries that map `$name/` to `src/name/`.
const SOURCE_ALIASES = ['lib', 'store', 'features', 'shared'];
// vitest.config.ts resolve.extensions. It leaves out '.svelte', so an extensionless
// specifier never reaches a component or a `.svelte.ts` rune module.
const EXTENSIONS = ['.mjs', '.js', '.ts', '.jsx', '.tsx', '.json'];
// Package-relative, extensionless; a trailing `/` covers a whole generated directory.
const GENERATED = ['src/shared/paraglide/', 'src/main/build-config.generated', 'src/preload/index'];
const METHODS = new Set(['mock', 'doMock', 'unmock', 'doUnmock']);
const WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression']);

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow vi.mock paths that resolve to no file' },
    schema: [],
    messages: {
      deadPath:
        "vi.{{method}}('{{specifier}}') matches no file, so it fakes nothing and the test " +
        'passes without it (cloudlands-fe#5298 mocked three removed store modules). Delete ' +
        'the mock if nothing imports this path any more, or point it at the new location.',
    },
  },

  create(context) {
    const filename = context.filename;
    if (!filename || filename.startsWith('<')) return {};
    const directory = path.dirname(path.resolve(filename));

    return {
      CallExpression(node) {
        const method = viMethod(node);
        if (!method) return;
        const specifier = literal(sourceOf(node.arguments[0]));
        if (typeof specifier !== 'string') return;
        const target = localPath(specifier, directory);
        if (target === null || isGenerated(target) || resolves(target)) return;
        context.report({
          node: node.arguments[0],
          messageId: 'deadPath',
          data: { method, specifier },
        });
      },
    };
  },
};

function localPath(specifier, directory) {
  const bare = specifier.replace(/[?#].*$/, '');
  if (bare.startsWith('./') || bare.startsWith('../')) return path.resolve(directory, bare);
  const alias = SOURCE_ALIASES.find((name) => bare.startsWith(`$${name}/`));
  if (alias) return path.join(packageRoot, 'src', alias, bare.slice(alias.length + 2));
  return null;
}

function isGenerated(target) {
  const relative = path
    .relative(packageRoot, target)
    .split(path.sep)
    .join('/')
    .replace(/\.[cm]?[jt]s$/, '');
  return GENERATED.some((entry) =>
    entry.endsWith('/') ? relative.startsWith(entry) : relative === entry,
  );
}

// Vite's resolution of an extensionless or `.js` specifier: the file itself, the file
// with a known extension, a `.js` specifier backed by `.ts`, or a directory index.
function resolves(target) {
  if (isFile(target)) return true;
  if (EXTENSIONS.some((extension) => isFile(target + extension))) return true;
  const typescript = target.replace(/\.([cm]?)js(x?)$/, '.$1ts$2');
  if (typescript !== target && isFile(typescript)) return true;
  return EXTENSIONS.some((extension) => isFile(path.join(target, `index${extension}`)));
}

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function viMethod(node) {
  let callee = node.callee;
  while (WRAPPERS.has(callee?.type)) callee = callee.expression;
  if (callee?.type !== 'MemberExpression') return null;
  if (!['vi', 'vitest'].includes(callee.object.name)) return null;
  const name = callee.computed ? literal(callee.property) : callee.property.name;
  return METHODS.has(name) ? name : null;
}

function sourceOf(node) {
  while (WRAPPERS.has(node?.type)) node = node.expression;
  return node?.type === 'ImportExpression' ? node.source : node;
}

function literal(node) {
  if (node?.type === 'Literal') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  return null;
}
