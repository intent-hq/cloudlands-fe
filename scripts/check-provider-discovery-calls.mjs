import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  lineOf,
  parseErrors,
  parseSource,
  propertyName,
  stringValue,
  svelteMarkupText,
  ts,
  unwrapExpression,
  walk,
} from './source-ast-lib.mjs';

// Renderer source must route `host.providerDiscovery` through `getProviderDiscovery()`
// (`src/features/providers/provider-discovery.client.ts`), never directly via
// `backendRequest` / `transport.request`. Independent callers trigger duplicate slow
// provider probes during startup and navigation (cloudlands-fe#5703). Main-process code
// uses its own shared per-client cache (`requestSharedProviderDiscovery`) and is not
// scanned.
export const SCRIPT_PATH = 'scripts/check-provider-discovery-calls.mjs';
export const SCAN_ROOT = 'src';
export const SCANNED_EXTENSIONS = new Set(['.ts', '.svelte', '.js', '.mjs']);

// Documented exceptions: repo-relative path → one-line justification. An entry whose
// file no longer carries a match is reported as stale and must be removed.
export const ALLOWLIST = Object.freeze({
  'src/features/providers/provider-discovery.client.ts':
    'Shared renderer host.providerDiscovery single-flight cache client.',
  'src/shared/provider-discovery-cache.ts':
    'Shared per-client discovery cache and canonical PROVIDER_DISCOVERY_METHOD constant.',
  'src/shared/provider-adapter-preparation.ts':
    'Default discover fallback for createProviderAdapterPreparer; production callers inject cached discoverers.',
});

export const REMEDIATION_HINT = [
  'Call `getProviderDiscovery()` (src/features/providers/provider-discovery.client.ts)',
  'instead of sending `host.providerDiscovery` directly through `backendRequest` or',
  '`transport.request`: direct callers bypass the shared single-flight TTL cache and',
  'duplicate slow provider probes on startup and navigation (cloudlands-fe#5703).',
  'A request in Svelte markup cannot be read: move it into the `<script>` block.',
  `A deliberate exception is an ALLOWLIST entry in ${SCRIPT_PATH} with a one-line justification.`,
].join('\n');

const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', '.git', 'paraglide']);
const TEST_PATH_PATTERN =
  /(?:^|\/)(?:__tests__|test)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.(?:ct|visual)\.spec\./;
const MOCK_PATH_PATTERN =
  /(?:^|\/)(?:__mocks__|mocks?|__fixtures__|(?:test-)?fixtures)\/|[.-]fixtures?\.[cm]?[jt]s$/;
const MAIN_PROCESS_PATTERN = /^src\/(?:[^/]+\/)*main\//;
const DISCOVERY_METHOD = 'host.providerDiscovery';
const DISCOVERY_METHOD_EXPORT = 'PROVIDER_DISCOVERY_METHOD';
const REQUEST_FUNCTIONS = new Set(['backendRequest', 'request']);
const CALL_EFFECTS = new Set(['call', 'fork', 'spawn']);
// Cheap text filter: a file that cannot contain a discovery call or import is not parsed.
const CANDIDATE_PATTERN = /host\.providerDiscovery|PROVIDER_DISCOVERY_METHOD/;
// Svelte markup is not parsed, so any discovery method reference there fails closed.
const MARKUP_CALL_PATTERN = /(['"`])host\.providerDiscovery\1|\bPROVIDER_DISCOVERY_METHOD\b/g;

const normalize = (value) => value.split(path.sep).join('/').replace(/^\.\//, '');

export const isScannedPath = (filePath) =>
  SCANNED_EXTENSIONS.has(path.posix.extname(filePath)) &&
  !TEST_PATH_PATTERN.test(filePath) &&
  !MOCK_PATH_PATTERN.test(filePath) &&
  !MAIN_PROCESS_PATTERN.test(filePath);

// Whether `node` names a request function: `backendRequest` / `request`, a
// `.request` / `.backendRequest` member, either with type arguments
// (`backendRequest<T>`), or a saga `[context, fn]` / `{ context, fn }` holding one.
function isRequestFunction(node) {
  let expression = unwrapExpression(node);
  if (expression && ts.isExpressionWithTypeArguments(expression)) {
    expression = unwrapExpression(expression.expression);
  }
  if (!expression) return false;
  if (ts.isIdentifier(expression)) return REQUEST_FUNCTIONS.has(expression.text);
  if (ts.isPropertyAccessExpression(expression)) {
    return REQUEST_FUNCTIONS.has(expression.name.text);
  }
  if (ts.isArrayLiteralExpression(expression)) {
    return expression.elements.length === 2 && isRequestFunction(expression.elements[1]);
  }
  if (ts.isObjectLiteralExpression(expression)) {
    const fn = expression.properties.find((property) => propertyName(property) === 'fn');
    return !!fn && ts.isPropertyAssignment(fn) && isRequestFunction(fn.initializer);
  }
  return false;
}

// The expression `node` sits in, looking through parentheses, `as`, `satisfies` and `!`.
function outermost(node) {
  let current = node;
  while (
    ts.isParenthesizedExpression(current.parent) ||
    ts.isAsExpression(current.parent) ||
    ts.isSatisfiesExpression(current.parent) ||
    ts.isNonNullExpression(current.parent)
  ) {
    current = current.parent;
  }
  return current;
}

const calleeName = (callee) => {
  if (ts.isIdentifier(callee)) return callee.text;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
};

// Whether `node` is the method element of a saga `apply(context, fn, [method, ...])` or
// `fn.apply(thisArg, [method, ...])`.
function isApplyCall(node, array) {
  if (array.elements.indexOf(node) !== 0) return false;
  const argument = outermost(array);
  const call = argument.parent;
  if (!ts.isCallExpression(call)) return false;
  const callee = unwrapExpression(call.expression);
  if (calleeName(callee) !== 'apply') return false;
  const index = call.arguments.indexOf(argument);
  const viaFunction =
    index === 1 && ts.isPropertyAccessExpression(callee) && isRequestFunction(callee.expression);
  const viaSaga = index === 2 && isRequestFunction(call.arguments[1]);
  return viaFunction || viaSaga;
}

// Whether `node` is the method argument of a request call: `fn(method, ...)`; a saga
// `call` / `fork` / `spawn(fn, method, ...)`, bare or namespaced (`effects.call`);
// `fn.call(thisArg, method, ...)` / `fn.bind(thisArg, method, ...)`; or either `apply` form.
function isRequestCall(node) {
  const argument = outermost(node);
  const parent = argument.parent;
  if (ts.isArrayLiteralExpression(parent)) return isApplyCall(argument, parent);
  if (!ts.isCallExpression(parent)) return false;
  const index = parent.arguments.indexOf(argument);
  const callee = unwrapExpression(parent.expression);
  if (index === 0 && isRequestFunction(callee)) return true;
  if (index !== 1) return false;
  const viaFunction =
    ts.isPropertyAccessExpression(callee) &&
    (callee.name.text === 'call' || callee.name.text === 'bind') &&
    isRequestFunction(callee.expression);
  const viaSaga = CALL_EFFECTS.has(calleeName(callee)) && isRequestFunction(parent.arguments[0]);
  return viaFunction || viaSaga;
}

// Same-file constants and imports that hold `host.providerDiscovery`: local variables,
// object-literal members, namespace imports (`import * as cache from ...`), exported
// constants another module could import, and direct imports/re-exports of the canonical
// `PROVIDER_DISCOVERY_METHOD` constant.
function discoveryBindings(source) {
  const names = new Set();
  const members = new Set();
  const namespaceImports = new Set();
  const declarations = new Map();
  const exportedNames = new Set();
  const directExports = [];
  const imported = [];
  const isNamespaceMember = (value) =>
    ts.isPropertyAccessExpression(value) &&
    ts.isIdentifier(value.expression) &&
    namespaceImports.has(value.expression.text) &&
    value.name.text === DISCOVERY_METHOD_EXPORT;
  const holdsDiscovery = (node) => {
    const value = node && unwrapExpression(node);
    if (!value) return false;
    return (
      stringValue(value) === DISCOVERY_METHOD ||
      (ts.isIdentifier(value) && names.has(value.text)) ||
      isNamespaceMember(value)
    );
  };
  walk(source, (node) => {
    if (ts.isImportDeclaration(node) && node.importClause && !node.importClause.isTypeOnly) {
      const bindings = node.importClause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        namespaceImports.add(bindings.name.text);
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (element.isTypeOnly) continue;
          if ((element.propertyName ?? element.name).text === DISCOVERY_METHOD_EXPORT) {
            imported.push(element);
          }
        }
      }
    }
    if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause)
    ) {
      for (const element of node.exportClause.elements) {
        if (element.isTypeOnly) continue;
        const exportedName = (element.propertyName ?? element.name).text;
        if (node.moduleSpecifier) {
          if (exportedName === DISCOVERY_METHOD_EXPORT) imported.push(element);
        } else {
          exportedNames.add(exportedName);
        }
      }
    }
    if (ts.isExportAssignment(node)) {
      const value = unwrapExpression(node.expression);
      if (ts.isIdentifier(value)) exportedNames.add(value.text);
      else if (holdsDiscovery(value)) directExports.push(node);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer
    ) {
      const init = unwrapExpression(node.initializer);
      if (ts.isIdentifier(init) && namespaceImports.has(init.text)) {
        for (const element of node.name.elements) {
          const prop = element.propertyName ?? element.name;
          if (ts.isIdentifier(prop) && prop.text === DISCOVERY_METHOD_EXPORT) {
            imported.push(element);
          }
        }
      }
      return;
    }
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) {
      return;
    }
    const name = node.name.text;
    const value = unwrapExpression(node.initializer);
    let holds = holdsDiscovery(value);
    if (holds) names.add(name);
    else if (ts.isObjectLiteralExpression(value)) {
      for (const property of value.properties) {
        const member = ts.isShorthandPropertyAssignment(property)
          ? property.name
          : ts.isPropertyAssignment(property) && property.initializer;
        if (member && holdsDiscovery(member)) {
          members.add(`${name}.${propertyName(property)}`);
          holds = true;
        }
      }
    }
    if (!holds) return;
    declarations.set(name, node);
    if (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) exportedNames.add(name);
  });
  const exported = [
    ...[...declarations]
      .filter(([name]) => exportedNames.has(name))
      .map(([, declaration]) => declaration),
    ...directExports,
  ];
  return { names, members, namespaceImports, exported, imported };
}

// Whether `node` spells the discovery method: the literal, a local constant, an object
// member holding it, or a namespace import's `PROVIDER_DISCOVERY_METHOD`.
function isDiscoveryMethod(node, bindings) {
  if (ts.isStringLiteralLike(node)) return node.text === DISCOVERY_METHOD;
  if (ts.isIdentifier(node)) {
    return bindings.names.has(node.text) && !ts.isVariableDeclaration(node.parent);
  }
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    (bindings.members.has(`${node.expression.text}.${node.name.text}`) ||
      (bindings.namespaceImports.has(node.expression.text) &&
        node.name.text === DISCOVERY_METHOD_EXPORT))
  );
}

// One file's direct discovery calls / exports / forbidden imports (`{ line, text }` each)
// and its first parse error (`{ line, message }`, or null). A `.svelte` file is read
// through its script blocks; any discovery reference in markup fails closed.
function scanFile(content, filePath) {
  if (!CANDIDATE_PATTERN.test(content)) return { calls: [], parseError: null };
  const lines = content.split('\n');
  const hit = (line) => ({ line, text: lines[line - 1].trim() });
  const calls = [];
  const source = parseSource(content, filePath);
  const bindings = discoveryBindings(source);
  for (const declaration of bindings.exported) calls.push(hit(lineOf(declaration)));
  for (const element of bindings.imported) calls.push(hit(lineOf(element)));
  walk(source, (node) => {
    if (!isDiscoveryMethod(node, bindings)) return;
    if (isRequestCall(node)) calls.push(hit(lineOf(node)));
  });
  if (filePath.endsWith('.svelte')) {
    const markup = svelteMarkupText(content);
    for (const match of markup.matchAll(MARKUP_CALL_PATTERN)) {
      calls.push(hit(markup.slice(0, match.index).split('\n').length));
    }
  }
  calls.sort((x, y) => x.line - y.line);
  return { calls, parseError: parseErrors(source)[0] ?? null };
}

// Every direct `host.providerDiscovery` usage in one file: `{ line, text }` per offending site.
export const findProviderDiscoveryCalls = (content, filePath = 'source.ts') =>
  scanFile(content, filePath).calls;

// Hits in non-allowlisted renderer files, allowlist entries that no longer match
// anything, and candidate files the check cannot parse (`{ path, line, message }`,
// allowlisted or not): a recovered parse can drop a direct call.
export function checkProviderDiscoveryCalls(files, allowlist = ALLOWLIST) {
  const hits = [];
  const unreadable = [];
  const matched = new Set();
  for (const file of files) {
    const filePath = normalize(file.path);
    if (!isScannedPath(filePath)) continue;
    const { calls, parseError } = scanFile(file.content, filePath);
    if (parseError) unreadable.push({ path: filePath, ...parseError });
    if (!calls.length) continue;
    if (Object.hasOwn(allowlist, filePath)) matched.add(filePath);
    else hits.push(...calls.map((call) => ({ path: filePath, ...call })));
  }
  const stale = Object.keys(allowlist).filter((filePath) => !matched.has(filePath));
  return { hits, stale, unreadable };
}

export const formatHit = ({ path: filePath, line, text }) => `${filePath}:${line}\n    ${text}`;

export function collectSourceFiles(root, directory = path.join(root, SCAN_ROOT)) {
  const files = [];
  if (!fs.existsSync(directory)) return files;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) files.push(...collectSourceFiles(root, absolute));
    } else if (entry.isFile()) {
      const relative = normalize(path.relative(root, absolute));
      if (isScannedPath(relative)) {
        files.push({ path: relative, content: fs.readFileSync(absolute, 'utf8') });
      }
    }
  }
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { hits, stale, unreadable } = checkProviderDiscoveryCalls(
    collectSourceFiles(process.cwd()),
  );
  if (hits.length || stale.length || unreadable.length) {
    const lines = [];
    if (unreadable.length) {
      lines.push('Cannot parse, so discovery calls there may be missed (fix the syntax error):');
      lines.push(
        ...unreadable.map(
          ({ path: filePath, line, message }) => `  ${filePath}:${line} ${message}`,
        ),
      );
    }
    if (hits.length) {
      lines.push(
        `Direct \`host.providerDiscovery\` call${hits.length === 1 ? '' : 's'} outside the shared discovery client:`,
      );
      lines.push(...hits.map((hit) => `  ${formatHit(hit)}`));
      lines.push('', REMEDIATION_HINT);
    }
    if (stale.length) {
      lines.push(
        `Stale ALLOWLIST ${stale.length === 1 ? 'entry' : 'entries'} in ${SCRIPT_PATH} (no match left):`,
      );
      lines.push(...stale.map((filePath) => `  ${filePath}`));
    }
    console.error(lines.join('\n'));
    process.exit(1);
  }
  console.log(
    'host.providerDiscovery check passed: renderer code routes discovery through provider-discovery.client.ts.',
  );
}
