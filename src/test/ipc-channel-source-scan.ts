/**
 * Static channel-name resolution shared by every IPC source scanner: the
 * renderer invoke reconciliation, the path-parity ledger, main-handler
 * reachability, and the startup race guard. Scan IPC channels with these
 * helpers; do not add a private resolver to a test.
 *
 * `scanMainInvokeHandlers` evaluates each `ipcMain.handle` channel argument
 * through local declarations and real imports, and reports any argument it
 * cannot read. `resolveChannelArgument` maps renderer call-site expressions
 * (string literals, `X_CHANNELS.KEY`, `IPC_CHANNELS.GROUP.KEY`, group-alias
 * locals like `const BACKEND = IPC_CHANNELS.BACKEND`) to channel names.
 */
import fs from 'node:fs';
import path from 'node:path';
import { IPC_CHANNELS } from '$shared/ipc-registry';

/**
 * Extract the first-argument expression of a call whose name ends at `index`,
 * skipping an optional generic argument list with a bracket-depth counter.
 * A regex like `<[^>]*>` stops at the FIRST `>`, so any call site with a
 * nested generic (an invoke typed as `<{ data?: Record<string, any> }>`)
 * failed to match at all and silently escaped the audit (settings:getAll
 * reached the runtime UnbridgedMockIpcChannelError exactly this way).
 */
export function extractFirstArgument(source: string, index: number): string | undefined {
  let i = skipGenericArguments(source, index);
  if (source[i] !== '(') return undefined;
  i += 1;
  while (i < source.length && /\s/.test(source[i])) i += 1;
  return readArgumentExpression(source, i);
}

/** Skip an optional `<...>` generic argument list (plus trailing whitespace). */
export function skipGenericArguments(source: string, index: number): number {
  let i = index;
  if (source[i] !== '<') return i;
  let depth = 0;
  while (i < source.length) {
    const char = source[i];
    // `=>` inside a function-type generic is not a closing bracket.
    if (char === '<') depth += 1;
    else if (char === '>' && source[i - 1] !== '=') {
      depth -= 1;
      if (depth === 0) {
        i += 1;
        break;
      }
    }
    i += 1;
  }
  while (i < source.length && /\s/.test(source[i])) i += 1;
  return i;
}

/** Read one argument expression starting at `index` (up to `,`, `)`, or EOL). */
export function readArgumentExpression(source: string, index: number): string | undefined {
  let i = index;
  while (i < source.length && source[i] !== ',' && source[i] !== ')' && source[i] !== '\n') {
    i += 1;
  }
  return source.slice(index, i).trim() || undefined;
}

export const LITERAL_RE = /^['"`]([^'"`$]+)['"`]$/;
const CHANNELS_CONST_RE = /^([A-Z][A-Z0-9_]*_CHANNELS)\.([A-Z0-9_]+)$/;
const REGISTRY_REF_RE = /^IPC_CHANNELS\.([A-Z0-9_]+(?:\.[A-Z0-9_]+)*)\.([A-Z0-9_]+)$/;
/** Group aliases may name nested groups, e.g. `IPC_CHANNELS.BACKEND.REPOSITORY_RESOURCE`. */
const GROUP_ALIAS_DECL_RE =
  /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*IPC_CHANNELS\.([A-Z0-9_]+(?:\.[A-Z0-9_]+)*)\b/g;
/** `ALIAS.KEY` argument shape, resolved through the file's group aliases. */
const ALIAS_REF_RE = /^([A-Za-z_$][A-Za-z0-9_$]*)\.([A-Z0-9_]+)$/;

/** Map per-file group-alias locals (alias name → complete IPC_CHANNELS group path). */
export function collectGroupAliases(source: string): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const decl of source.matchAll(GROUP_ALIAS_DECL_RE)) aliases.set(decl[1], decl[2]);
  return aliases;
}

function resolveRegistryChannel(group: string, key: string): string | undefined {
  let value: unknown = IPC_CHANNELS;
  for (const segment of [...group.split('.'), key]) {
    if (!value || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return typeof value === 'string' ? value : undefined;
}

/**
 * Resolve one channel-argument expression to a concrete channel name.
 * `unresolvedConstant` marks constant-style references the resolver could not
 * map (audit-exhaustiveness failures); anything else non-matching (variables,
 * wrapper parameters) is dynamic — the concrete channels show up at the
 * wrappers' call sites, which the scan covers.
 */
export function resolveChannelArgument(
  argument: string,
  groupAliases: Map<string, string>,
): { channel?: string; unresolvedConstant: boolean } {
  let constMatch: RegExpMatchArray | null;
  if ((constMatch = argument.match(LITERAL_RE))) {
    return { channel: constMatch[1], unresolvedConstant: false };
  }
  if ((constMatch = argument.match(CHANNELS_CONST_RE))) {
    const channel = resolveRegistryChannel(constMatch[1].replace(/_CHANNELS$/, ''), constMatch[2]);
    return { channel, unresolvedConstant: !channel };
  }
  if ((constMatch = argument.match(REGISTRY_REF_RE))) {
    const channel = resolveRegistryChannel(constMatch[1], constMatch[2]);
    return { channel, unresolvedConstant: !channel };
  }
  if ((constMatch = argument.match(ALIAS_REF_RE)) && groupAliases.has(constMatch[1])) {
    const channel = resolveRegistryChannel(groupAliases.get(constMatch[1])!, constMatch[2]);
    return { channel, unresolvedConstant: !channel };
  }
  return { unresolvedConstant: false };
}

/** `ipcMain.handle(` call heads (member-call form only; the monkeypatch in main/index.ts is not one). */
const MAIN_HANDLE_HEAD_RE = /\bipcMain\.handle\s*\(/g;
/** A bare identifier argument, e.g. `GET_BATTERY_STATE_CHANNEL`. */
const IDENTIFIER_ARGUMENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** `GROUP.KEY` with an upper-case group, e.g. a re-exported `COLLABORATION_AUTH.POLICY`. */
const UPPER_GROUP_REF_RE = /^([A-Z][A-Z0-9_]*)\.([A-Z0-9_]+)$/;

/** Whether the match at `index` sits on a `//` or block-comment (`*`) line. */
function isOnCommentLine(source: string, index: number): boolean {
  const lineStart = source.lastIndexOf('\n', index - 1) + 1;
  const prefix = source.slice(lineStart, index).trimStart();
  return prefix.startsWith('//') || prefix.startsWith('*') || prefix.startsWith('/*');
}

/**
 * Resolve a channel token for the bridge-caller scan. Beyond
 * {@link resolveChannelArgument} this accepts a module constant aliasing a
 * full registry path (`const GET_BATTERY_STATE_CHANNEL = IPC_CHANNELS.POWER.GET_BATTERY_STATE`)
 * and a group re-exported under its registry name (`COLLABORATION_AUTH.POLICY`).
 * Main-process registrations use {@link resolveChannelReference} instead.
 */
function resolveMainHandlerChannel(
  argument: string,
  groupAliases: Map<string, string>,
): string | undefined {
  const resolved = resolveChannelArgument(argument, groupAliases);
  if (resolved.channel) return resolved.channel;
  if (IDENTIFIER_ARGUMENT_RE.test(argument) && groupAliases.has(argument)) {
    const segments = groupAliases.get(argument)!.split('.');
    const key = segments.pop()!;
    if (segments.length > 0) return resolveRegistryChannel(segments.join('.'), key);
  }
  const upper = argument.match(UPPER_GROUP_REF_RE);
  if (upper) return resolveRegistryChannel(upper[1], upper[2]);
  return undefined;
}

// ── Main-process registrations ─────────────────────────────────────────────
//
// `ipcMain.handle(CHANNEL, …)` arguments are evaluated, not pattern-matched:
// identifiers resolve through local `const` declarations and named or
// namespace imports, and imported modules are loaded for real. Any argument
// that does not evaluate to a string is reported, never skipped, so a new way
// of writing a channel fails the scanners instead of escaping them
// (cloudlands-fe#5229 broke a regex copy with valid registry code).

/** A source file whose identifiers a channel expression is evaluated in. */
interface ChannelSourceFile {
  /** Absolute path, used to resolve relative imports. */
  filePath: string;
  source: string;
}

const MAX_RESOLVE_DEPTH = 8;
const DOTTED_PATH_RE = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/;
const NAMED_IMPORT_RE = /\bimport\s+\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;
const NAMESPACE_IMPORT_RE =
  /\bimport\s+\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s*['"]([^'"]+)['"]/g;
const moduleCache = new Map<string, Promise<Record<string, unknown>>>();

/**
 * Evaluate a channel argument (`'a:b'`, `channel`, `X_CHANNELS.KEY`,
 * `ALIAS.GROUP.KEY`, …) in `file`'s scope. `index` is the call's offset, so a
 * name declared in several functions takes its nearest preceding declaration.
 */
async function resolveChannelReference(
  argument: string,
  file: ChannelSourceFile,
  index = file.source.length,
): Promise<{ channel: string } | { unreadable: string }> {
  const expression = argument.trim();
  try {
    const value = await evaluateExpression(expression, file, index, 0);
    return typeof value === 'string' ? { channel: value } : { unreadable: expression };
  } catch (error) {
    if (!(error instanceof UnreadableChannelError)) throw error;
    return { unreadable: `${expression} (${error.message})` };
  }
}

/** A binding that cannot be read soundly (failed import, shadowed name); reported at the call site. */
class UnreadableChannelError extends Error {}

async function evaluateExpression(
  expression: string,
  file: ChannelSourceFile,
  index: number,
  depth: number,
): Promise<unknown> {
  if (depth > MAX_RESOLVE_DEPTH) return undefined;
  const literal = expression.match(LITERAL_RE);
  if (literal) return literal[1];
  if (!DOTTED_PATH_RE.test(expression)) return undefined;
  const [root, ...keys] = expression.split('.');
  let value = await resolveIdentifier(root, file, index, depth);
  for (const key of keys) {
    if (value === null || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/**
 * The value of an identifier in `file` (the registry included): the nearest
 * in-scope local `const NAME = <literal | dotted path>` or binding destructured
 * from an awaited dynamic import, else a module-level `const`, else a named or
 * namespace import. A same-named parameter or local visible at the call makes
 * it unreadable.
 */
async function resolveIdentifier(
  name: string,
  file: ChannelSourceFile,
  index: number,
  depth: number,
): Promise<unknown> {
  const escaped = name.replace(/\$/g, '\\$');
  const declRe = new RegExp(
    `\\bconst\\s+${escaped}\\s*(?::[^=\\n]+)?=\\s*([^;\\n]+?)\\s*(?:as\\s+const\\s*)?(?:;|\\n)`,
    'g',
  );
  const decls = [...file.source.matchAll(declRe)].filter(
    (match) => !isOnCommentLine(file.source, match.index),
  );
  const declBefore = decls
    .filter((match) => match.index < index && isInScopeAt(file, match.index, index))
    .at(-1);
  const dynamic = findDynamicImportBinding(name, file, index);
  if (dynamic && (!declBefore || dynamic.index > declBefore.index)) {
    assertNotShadowed(file, name, index, dynamic.index);
    return loadImportedBinding(dynamic, file);
  }
  const decl = declBefore ?? decls.find((match) => isTopLevel(file, match.index));
  const imported = decl ? undefined : findImport(name, file.source);
  if (!decl && !imported) return undefined;
  assertNotShadowed(file, name, index, decl && decl.index < index ? decl.index : -1);
  if (decl) return evaluateExpression(decl[1], file, decl.index, depth + 1);
  return imported && loadImportedBinding(imported, file);
}

function assertNotShadowed(file: ChannelSourceFile, name: string, index: number, after: number) {
  if (isShadowedAt(file, name, index, after)) {
    throw new UnreadableChannelError(`${name} is shadowed by a parameter or local binding`);
  }
}

interface ImportedBinding {
  /** Undefined for a whole-module binding (`import * as`, an undestructured dynamic import). */
  exportedName?: string;
  specifier: string;
}

/** Load an imported binding from a relative or `$`-aliased module; packages never hold channels. */
async function loadImportedBinding(imported: ImportedBinding, file: ChannelSourceFile) {
  const modulePath = imported.specifier.startsWith('.')
    ? path.resolve(path.dirname(file.filePath), imported.specifier)
    : imported.specifier.startsWith('$')
      ? imported.specifier
      : undefined;
  if (!modulePath) return undefined;
  let mod: Record<string, unknown>;
  try {
    mod = await importModule(modulePath);
  } catch (error) {
    throw new UnreadableChannelError(`import of ${imported.specifier} failed: ${String(error)}`);
  }
  return imported.exportedName === undefined ? mod : mod[imported.exportedName];
}

/** `const { A } = await import('x')` or `const [m, { A }] = await Promise.all([import('y'), import('x')])`. */
const DESTRUCTURED_IMPORT_RE =
  /\bconst\s*(\{[^}]*\}|\[[^\]]*\])\s*=\s*await\s+(?:Promise\.all\(\s*\[([^\]]*)\]\s*\)|(import\(\s*['"][^'"]+['"]\s*\)))/g;
const DYNAMIC_IMPORT_RE = /^import\(\s*['"]([^'"]+)['"]\s*\)$/;

/** The nearest in-scope binding of `name` destructured from an awaited dynamic import before `index`. */
function findDynamicImportBinding(
  name: string,
  file: ChannelSourceFile,
  index: number,
): (ImportedBinding & { index: number }) | undefined {
  let found: (ImportedBinding & { index: number }) | undefined;
  const code = commentFreeCode(file);
  for (const match of code.matchAll(DESTRUCTURED_IMPORT_RE)) {
    if (match.index >= index || !isInScopeAt(file, match.index, index)) continue;
    const pattern = match[1];
    // Array slots are positional: keep elisions (`[, { A }]`) so bindings pair with their import.
    const patterns = pattern.startsWith('{')
      ? [pattern]
      : splitTopLevel(pattern.slice(1, -1), { keepEmpty: true });
    const sources =
      match[2] !== undefined ? splitTopLevel(match[2], { keepEmpty: true }) : [match[3]];
    patterns.forEach((element, position) => {
      const specifier = sources[position]?.match(DYNAMIC_IMPORT_RE)?.[1];
      if (!specifier) return;
      if (element === name) found = { index: match.index, specifier };
      if (!element.startsWith('{')) return;
      for (const entry of splitTopLevel(element.slice(1, -1))) {
        const [exportedName, local = exportedName] = entry.split(':').map((part) => part.trim());
        if (local === name) found = { index: match.index, exportedName, specifier };
      }
    });
  }
  return found;
}

/** Split a list on depth-0 commas, trimming entries; empty entries are dropped unless `keepEmpty`. */
function splitTopLevel(list: string, { keepEmpty = false } = {}): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= list.length; i += 1) {
    const char = list[i];
    if (char !== undefined && '([{'.includes(char)) depth += 1;
    else if (char !== undefined && ')]}'.includes(char)) depth -= 1;
    else if (char === undefined || (char === ',' && depth === 0)) {
      const part = list.slice(start, i).trim();
      if (part || keepEmpty) parts.push(part);
      start = i + 1;
    }
  }
  return parts;
}

const codeCache = new Map<string, string>();

/** `file`'s source with comments blanked (offsets preserved). */
function commentFreeCode(file: ChannelSourceFile): string {
  let code = codeCache.get(file.source);
  if (code === undefined) {
    code = stripComments(file.source);
    codeCache.set(file.source, code);
  }
  return code;
}

/** Brace balance of `file`'s code (comments blanked) over `[from, to)`: final and lowest. */
function braceBalance(file: ChannelSourceFile, from: number, to: number) {
  const code = commentFreeCode(file);
  let balance = 0;
  let lowest = 0;
  for (let i = from; i < to; i += 1) {
    if (code[i] === '{') balance += 1;
    else if (code[i] === '}') lowest = Math.min(lowest, (balance -= 1));
  }
  return { balance, lowest };
}

/**
 * Whether a parameter, loop, catch, `let`/`var` or destructured binding of
 * `name` that starts after `after` is visible at `index`, hiding the module
 * declaration or import the resolver would otherwise read.
 */
function isShadowedAt(file: ChannelSourceFile, name: string, index: number, after: number) {
  const code = commentFreeCode(file);
  const n = name.replace(/\$/g, '\\$');
  const bindsName = new RegExp(
    `(?:^|[,{[]|\\b(?:const|let|var)\\s)\\s*(?:\\.\\.\\.)?${n}\\s*(?:[?:,=)}\\]]|\\b(?:of|in)\\b|$)`,
  );
  const heads: { start: number; end: number }[] = [];
  for (const m of code.matchAll(/\(([^()]*)\)/g)) {
    if (/\b(?:if|while|switch)\s*$/.test(code.slice(Math.max(0, m.index - 10), m.index))) continue;
    if (bindsName.test(m[1])) heads.push({ start: m.index, end: m.index + m[0].length });
  }
  for (const m of code.matchAll(new RegExp(`(?<![\\w$.])${n}(?=\\s*=>)`, 'g'))) {
    heads.push({ start: m.index, end: m.index + m[0].length });
  }
  for (const { start, end } of heads) {
    if (start <= after || start >= index) continue;
    const tail = code.slice(end).match(/^\s*(?::\s*[^{};=()]+?)?\s*(=>)?\s*(\{)?/);
    if (!tail) continue;
    if (!tail[1] && !tail[2]) {
      // An unbraced loop body is one statement: `for (const channel of list) ipcMain.handle(…);`.
      const loopHead = /\bfor\s*(?:await\s*)?$/.test(code.slice(Math.max(0, start - 12), start));
      if (loopHead && index >= end && expressionContinues(code, end, index)) return true;
      continue;
    }
    const bodyStart = end + tail[0].length;
    if (index < bodyStart) continue;
    if (
      tail[2] ? isInScopeAt(file, bodyStart, index) : expressionContinues(code, bodyStart, index)
    ) {
      return true;
    }
  }
  const locals = new RegExp(
    `\\b(?:let|var)\\s+${n}\\b|\\b(?:const|let|var)\\s*[{[][^=;]*?\\b${n}\\b[^=;]*?[}\\]]\\s*=`,
    'g',
  );
  for (const m of code.matchAll(locals)) {
    if (m.index > after && m.index < index && isInScopeAt(file, m.index, index)) return true;
  }
  return false;
}

/** Whether an arrow's expression body starting at `from` still runs at `to` (no closing bracket or `;`). */
function expressionContinues(code: string, from: number, to: number): boolean {
  let depth = 0;
  for (let i = from; i < to; i += 1) {
    if ('([{'.includes(code[i])) depth += 1;
    else if (')]}'.includes(code[i]) && (depth -= 1) < 0) return false;
    else if (code[i] === ';' && depth === 0) return false;
  }
  return true;
}

/** Whether a declaration at `declIndex` is still in scope at `index` (its block never closes between). */
function isInScopeAt(file: ChannelSourceFile, declIndex: number, index: number): boolean {
  return braceBalance(file, declIndex, index).lowest >= 0;
}

/** Whether `index` sits at module level (outside every block). */
function isTopLevel(file: ChannelSourceFile, index: number): boolean {
  return braceBalance(file, 0, index).balance === 0;
}

/** The import binding `localName`; `exportedName` is undefined for `import * as`. */
function findImport(localName: string, source: string): ImportedBinding | undefined {
  for (const match of source.matchAll(NAMESPACE_IMPORT_RE)) {
    if (match[1] === localName) return { specifier: match[2] };
  }
  for (const match of source.matchAll(NAMED_IMPORT_RE)) {
    for (const raw of match[1].split(',')) {
      const binding = raw.trim();
      if (!binding || binding.startsWith('type ')) continue;
      const [exportedName, alias] = binding.split(/\s+as\s+/);
      if ((alias ?? exportedName) === localName) return { exportedName, specifier: match[2] };
    }
  }
  return undefined;
}

function importModule(modulePath: string): Promise<Record<string, unknown>> {
  let mod = moduleCache.get(modulePath);
  if (!mod) {
    mod = import(/* @vite-ignore */ modulePath) as Promise<Record<string, unknown>>;
    moduleCache.set(modulePath, mod);
    mod.catch(() => moduleCache.delete(modulePath));
  }
  return mod;
}

interface MainHandlerScan {
  /** Channel → `file:line` registration sites (paths relative to `srcRoot`). */
  handled: Map<string, string[]>;
  /** File (relative to `srcRoot`) → channels it registers, in source order. */
  byFile: Map<string, string[]>;
  /** `file:line :: expression` registrations whose channel argument could not be read. */
  unresolved: string[];
}

/**
 * Statically scan every non-test source under `srcRoot` for main-process
 * `ipcMain.handle(CHANNEL, …)` registrations and resolve their channels.
 */
export async function scanMainInvokeHandlers(srcRoot: string): Promise<MainHandlerScan> {
  const handled = new Map<string, string[]>();
  const byFile = new Map<string, string[]>();
  const unresolved: string[] = [];
  const files: { relative: string; file: ChannelSourceFile }[] = [];
  const walk = (dir: string, relativeDir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== '__tests__') {
          walk(path.join(dir, entry.name), relative);
        }
        continue;
      }
      if (!/\.ts$/.test(entry.name) || /\.(test|spec)\.ts$|\.d\.ts$/.test(entry.name)) continue;
      const filePath = path.join(dir, entry.name);
      const source = fs.readFileSync(filePath, 'utf8');
      if (source.includes('ipcMain.handle')) files.push({ relative, file: { filePath, source } });
    }
  };
  walk(srcRoot, '');
  for (const { relative, file } of files) {
    for (const match of file.source.matchAll(MAIN_HANDLE_HEAD_RE)) {
      if (isOnCommentLine(file.source, match.index)) continue;
      const site = `${relative}:${lineOf(file.source, match.index)}`;
      const [argument = ''] = readCallArguments(file.source, match.index + match[0].length);
      const resolved = await resolveChannelReference(argument, file, match.index);
      if (!('channel' in resolved)) {
        unresolved.push(`${site} :: ${resolved.unreadable}`);
        continue;
      }
      handled.set(resolved.channel, [...(handled.get(resolved.channel) ?? []), site]);
      const fileChannels = byFile.get(relative) ?? [];
      if (!fileChannels.includes(resolved.channel)) {
        byFile.set(relative, [...fileChannels, resolved.channel]);
      }
    }
  }
  return { handled, byFile, unresolved };
}

// ── Direct preload-bridge callers ──────────────────────────────────────────
//
// The generated `invoke()` always routes through the renderer mock router, so a
// main-process `ipcMain.handle` handler only runs when something calls the
// preload bridge (`window.electronAPI.invoke`) on its channel: a seeder that
// forwards, or code that bypasses the router. This scan finds the second kind.

/** Directories (relative to the package root) whose sources may call the bridge. */
const BRIDGE_CALLER_DIRS = ['src', 'e2e', 'scripts', 'cdp-mcp-server'] as const;

/** Sources the direct-caller scan reads. */
const BRIDGE_SOURCE_FILE_RE = /\.(?:ts|mts|cts|js|mjs|cjs|svelte)$/;
/**
 * Test-only sources, which install fake bridges and never reach a real main
 * process: unit tests, component specs, previews, and fixtures.
 */
const BRIDGE_TEST_ONLY_FILE_RE =
  /(?:^|\/)(?:__tests__|__mocks__|test|fixtures)\/|\.(?:test|spec)\.[cm]?[jt]s$|\.d\.ts$|\.preview\.(?:ts|svelte)$|[.-]preview-fixtures\.ts$|-fixtures?\.ts$|Harness\.svelte$/;

/**
 * `RECEIVER.invoke` heads: `window.electronAPI.invoke`, `?.invoke`,
 * `(window as any).electronAPI.invoke`, `electronAPI().invoke`, and calls
 * through a bridge-bound receiver (`api.invoke`, `getPreloadBridge().invoke`).
 */
const INVOKE_HEAD_RE = /\b([A-Za-z_$][A-Za-z0-9_$]*)(?:\(\))?!?\s*\??\.\s*invoke\b/g;
/**
 * Dedicated preloads (not the generated general bridge) call `ipcRenderer.invoke`
 * on literal channels, e.g. the frame page and browser-panel passkey preloads.
 */
const DEDICATED_PRELOAD_RE = /^src\/preload\/(?!index\.)[^/]+\.ts$/;
/** A file may hold bridge calls only if it names the bridge (value or `ElectronAPI` type). */
const BRIDGE_AWARE_RE = /electronAPI/i;
/** `const NAME`, `function NAME`, or a typed `NAME:` / `NAME?:` parameter or property. */
const BINDING_RE =
  /\b(?:(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)|function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)|([A-Za-z_$][A-Za-z0-9_$]*)\s*\??\s*:(?!:))/g;

/** Blank out block comments and whole-line `//` comments (strings stay intact). */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/^\s*\/\/.*$/gm, (comment) => ' '.repeat(comment.length));
}

/**
 * Read a binding's text from `index`: a declaration's initializer or type up
 * to the end of its statement, or a function's signature and body. Tracks
 * brackets and strings; stops at a depth-0 `;`, `,`, or (once text has
 * started) newline, or where an enclosing bracket closes.
 */
function readBindingText(source: string, index: number, isFunction: boolean): string {
  let depth = 0;
  let quote: string | undefined;
  let sawBody = false;
  let i = index;
  while (i < source.length && /\s/.test(source[i])) i += 1;
  const start = i;
  for (; i < source.length; i += 1) {
    const char = source[i];
    if (quote) {
      if (char === '\\') i += 1;
      else if (char === quote) quote = undefined;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if ('([{'.includes(char)) {
      depth += 1;
      if (char === '{' && depth === 1) sawBody = true;
    } else if (')]}'.includes(char)) {
      if (depth === 0) break;
      depth -= 1;
      if (isFunction && sawBody && depth === 0 && char === '}') return source.slice(start, i + 1);
    } else if (depth === 0 && !isFunction) {
      if (char === ';' || char === ',') break;
      if (
        char === '\n' &&
        !/[=?:|&(,]\s*$/.test(source.slice(start, i)) &&
        !/^\s*(?:\?|:|&&|\|\||\.)/.test(source.slice(i + 1))
      ) {
        break;
      }
    }
  }
  return source.slice(start, i);
}

/**
 * Identifiers bound to the preload bridge in one file, to a fixpoint from
 * `electronAPI`: a local, parameter, or getter function whose initializer,
 * type, or body names a bridge identifier (`const api = window.electronAPI`,
 * `bridge: Window['electronAPI']`, `function getApi() { return window.electronAPI }`),
 * and a type annotated onto a bridge identifier (`{ electronAPI?: IpcLike }`
 * makes `ipc: IpcLike` a bridge parameter). Receivers outside this set — a
 * mock-router client, a class's `this.invoke` — are not bridge calls.
 */
function collectBridgeReceivers(source: string): Set<string> {
  const code = stripComments(source);
  const bindings: { name: string; text: string }[] = [];
  for (const match of code.matchAll(BINDING_RE)) {
    const name = match[1] ?? match[2] ?? match[3];
    bindings.push({
      name,
      text: readBindingText(code, match.index + match[0].length, match[2] !== undefined),
    });
  }
  const receivers = new Set(['electronAPI']);
  const mentionsReceiver = (text: string) =>
    [...text.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/g)].some(([word]) => receivers.has(word));
  for (let grew = true; grew;) {
    grew = false;
    for (const { name, text } of bindings) {
      if (!receivers.has(name) && mentionsReceiver(text)) {
        receivers.add(name);
        grew = true;
      }
      const typeName = text.match(/^([A-Z][A-Za-z0-9_$]*)\s*(?:[|;,)}]|$)/)?.[1];
      if (receivers.has(name) && typeName && !receivers.has(typeName)) {
        receivers.add(typeName);
        grew = true;
      }
    }
  }
  return receivers;
}

/** Module constants bound to a channel literal, e.g. `const X_CHANNEL = 'browser:resolve-url'`. */
const LITERAL_CONST_DECL_RE =
  /\b(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=\n]+)?=\s*(['"`][^'"`$\n]+['"`])/g;
/** Candidate channel tokens inside an expression: string literals and dotted references. */
const CHANNEL_TOKEN_RE = /(['"`])([^'"`$\n]+)\1|\b[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z0-9_]+)*/g;

/** Per-file resolution context for channel tokens. */
interface FileChannelContext {
  groupAliases: Map<string, string>;
  /** Locals bound through a group alias; one name may be rebound per function. */
  chainedAliases: Map<string, string[]>;
  literalConstants: Map<string, string>;
}

/** `const channels = BACKEND.REPOSITORY_SELECTION` — a local bound through an existing group alias. */
const CHAINED_ALIAS_DECL_RE =
  /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([A-Za-z_$][A-Za-z0-9_$]*)((?:\.[A-Z0-9_]+)+)\s*[;\n]/g;

function collectFileChannelContext(source: string): FileChannelContext {
  const groupAliases = collectGroupAliases(source);
  const chainedAliases = new Map<string, string[]>();
  for (const decl of source.matchAll(CHAINED_ALIAS_DECL_RE)) {
    const base = groupAliases.get(decl[2]);
    if (base)
      chainedAliases.set(decl[1], [...(chainedAliases.get(decl[1]) ?? []), `${base}${decl[3]}`]);
  }
  const literalConstants = new Map<string, string>();
  for (const decl of source.matchAll(LITERAL_CONST_DECL_RE)) {
    const literal = decl[2].match(LITERAL_RE);
    if (literal) literalConstants.set(decl[1], literal[1]);
  }
  return { groupAliases, chainedAliases, literalConstants };
}

/** Resolve one token (literal, constant reference, or identifier) to a channel. */
function resolveChannelToken(token: string, context: FileChannelContext): string | undefined {
  if (IDENTIFIER_ARGUMENT_RE.test(token) && context.literalConstants.has(token)) {
    return context.literalConstants.get(token);
  }
  const resolved = resolveMainHandlerChannel(token, context.groupAliases);
  if (resolved) return resolved;
  // `ALIAS.NESTED.KEY` through a group alias (`BACKEND.REPOSITORY.RELEASE`) or a
  // local bound through one (`const channels = BACKEND.REPOSITORY_SELECTION`).
  const [head, ...rest] = token.split('.');
  if (rest.length === 0 || !rest.every((segment) => /^[A-Z0-9_]+$/.test(segment))) return undefined;
  const bases = [
    ...(rest.length > 1 && context.groupAliases.has(head) ? [context.groupAliases.get(head)!] : []),
    ...(context.chainedAliases.get(head) ?? []),
  ];
  for (const base of bases) {
    const channel = resolveRegistryChannel([base, ...rest.slice(0, -1)].join('.'), rest.at(-1)!);
    if (channel) return channel;
  }
  return undefined;
}

/**
 * Every channel an expression can name: each literal and constant reference in
 * it, so a ternary (`isGet ? CHANNELS.GET : CHANNELS.SET`) yields both arms.
 */
function channelsInExpression(expression: string, context: FileChannelContext): string[] {
  const channels = new Set<string>();
  for (const match of expression.matchAll(CHANNEL_TOKEN_RE)) {
    const channel = resolveChannelToken(match[0], context);
    if (channel) channels.add(channel);
  }
  return [...channels];
}

/**
 * Read a call's comma-separated arguments starting just after its `(`,
 * tracking brackets, strings, and template literals so multi-line and nested
 * arguments stay whole.
 */
function readCallArguments(source: string, index: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = index;
  let quote: string | undefined;
  for (let i = index; i < source.length; i += 1) {
    const char = source[i];
    if (quote) {
      if (char === '\\') i += 1;
      else if (char === quote) quote = undefined;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') {
      if (depth === 0) {
        const last = source.slice(start, i).trim();
        if (last) args.push(last);
        return args;
      }
      depth -= 1;
    } else if (char === ',' && depth === 0) {
      args.push(source.slice(start, i).trim());
      start = i + 1;
    }
  }
  return args;
}

function previousSignificant(source: string, index: number): { char: string; at: number } {
  let i = index - 1;
  while (i >= 0 && /\s/.test(source[i])) i -= 1;
  return { char: source[i] ?? '', at: i };
}

/**
 * Whether a non-call `…invoke` reference hands the bridge function to other
 * code (`call([api, api.invoke], CH)`, `resolve(url, window.electronAPI?.invoke)`)
 * rather than feature-testing it (`if (!api?.invoke)`, `typeof api.invoke`).
 */
function isInvokeHandoff(source: string, start: number, end: number): boolean {
  let expressionStart = start;
  while (expressionStart > 0 && /[A-Za-z0-9_$.?!]/.test(source[expressionStart - 1])) {
    expressionStart -= 1;
  }
  const before = previousSignificant(source, expressionStart);
  const after = source.slice(end).trimStart()[0] ?? '';
  if (!',)];:}'.includes(after) || after === '') return false;
  if (before.char === '(') {
    return !/\b(?:if|while|Boolean)\s*$/.test(source.slice(0, before.at));
  }
  if (before.char === '?') return source[before.at - 1] !== '?';
  if (before.char === '=') return !'=!<>'.includes(source[before.at - 1] ?? '');
  return before.char === ',' || before.char === '[' || before.char === ':';
}

/** One source file read by the direct-caller scan. */
export interface BridgeSourceFile {
  /** Path relative to the package root, e.g. `src/lib/foo.ts`. */
  file: string;
  source: string;
}

/** List every non-test bridge-caller source under `dirs` (relative to `packageRoot`). */
export function readBridgeCallerSources(
  packageRoot: string,
  dirs: readonly string[] = BRIDGE_CALLER_DIRS,
): BridgeSourceFile[] {
  const files: BridgeSourceFile[] = [];
  const walk = (relativeDir: string) => {
    const absolute = path.join(packageRoot, relativeDir);
    if (!fs.existsSync(absolute)) return;
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const relative = `${relativeDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(relative);
        continue;
      }
      if (!BRIDGE_SOURCE_FILE_RE.test(entry.name) || BRIDGE_TEST_ONLY_FILE_RE.test(relative)) {
        continue;
      }
      files.push({
        file: relative,
        source: fs.readFileSync(path.join(packageRoot, relative), 'utf8'),
      });
    }
  };
  for (const dir of dirs) walk(dir);
  return files;
}

/**
 * A wrapper that calls the bridge with a channel it receives as a parameter.
 * Its channels come from its own file plus the call sites of `callers`.
 */
export interface KnownBridgeWrapper {
  /** Why this wrapper exists. */
  reason: string;
  /** Extra files (package-root relative) whose channel tokens the wrapper reaches. */
  channelFiles?: readonly string[];
  /** Exported wrapper functions; the channel tokens of their first argument count at every call site. */
  callers?: readonly string[];
}

export interface BridgeCallerScan {
  /** Channel → `file:line` sites that reach the bridge with that channel. */
  called: Map<string, string[]>;
  /** Bridge calls or handoffs whose channel is not statically named, by file. */
  dynamicSites: Map<string, string[]>;
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

/** Resolve the first-argument channels of every `name(` call in `source`. */
function wrapperCallChannels(source: string, name: string, context: FileChannelContext): string[] {
  const channels: string[] = [];
  const callRe = new RegExp(`\\b${name}\\b`, 'g');
  for (const match of source.matchAll(callRe)) {
    if (isOnCommentLine(source, match.index)) continue;
    const i = skipGenericArguments(source, match.index + match[0].length);
    if (source[i] === '(') {
      const [first] = readCallArguments(source, i + 1);
      if (first) channels.push(...channelsInExpression(first, context));
      continue;
    }
    // Saga form: `call(name<T>, CHANNEL, …)` — the channel is the next argument.
    if (source[i] === ',') {
      const [next] = readCallArguments(source, i + 1);
      if (next) channels.push(...channelsInExpression(next, context));
    }
  }
  return channels;
}

/** Every channel token on a non-comment line of `source`. */
function fileChannelTokens(source: string, context: FileChannelContext): string[] {
  const channels = new Set<string>();
  for (const match of source.matchAll(CHANNEL_TOKEN_RE)) {
    if (isOnCommentLine(source, match.index)) continue;
    const channel = resolveChannelToken(match[0], context);
    if (channel) channels.add(channel);
  }
  return [...channels];
}

/**
 * Statically find every channel called directly through the preload bridge:
 * `electronAPI.invoke(CHANNEL, …)` in any of its spellings, calls through a
 * local alias of the bridge object, and — for wrappers listed in
 * `knownWrappers` (keyed by file) — the channels the wrapper is called with.
 * Call sites and handoffs whose channel cannot be named land in `dynamicSites`
 * so the caller can require each to be a known wrapper.
 */
export function scanDirectBridgeCallers(
  files: readonly BridgeSourceFile[],
  knownWrappers: ReadonlyMap<string, KnownBridgeWrapper> = new Map(),
): BridgeCallerScan {
  const called = new Map<string, string[]>();
  const dynamicSites = new Map<string, string[]>();
  const record = (channel: string, site: string) => {
    const sites = called.get(channel) ?? [];
    if (!sites.includes(site)) called.set(channel, [...sites, site]);
  };
  const byFile = new Map(files.map((entry) => [entry.file, entry.source]));
  const contexts = new Map(
    files.map((entry) => [entry.file, collectFileChannelContext(entry.source)]),
  );

  for (const { file, source } of files) {
    const dedicatedPreload = DEDICATED_PRELOAD_RE.test(file);
    if (!BRIDGE_AWARE_RE.test(source) && !dedicatedPreload) continue;
    const context = contexts.get(file)!;
    const receivers = collectBridgeReceivers(source);
    if (dedicatedPreload) receivers.add('ipcRenderer');
    for (const match of source.matchAll(INVOKE_HEAD_RE)) {
      if (!receivers.has(match[1]) || isOnCommentLine(source, match.index)) continue;
      const site = `${file}:${lineOf(source, match.index)}`;
      const end = match.index + match[0].length;
      let i = end;
      if (source[i] === '!') i += 1;
      if (source.startsWith('?.', i)) i += 2;
      i = skipGenericArguments(source, i);
      if (source[i] !== '(') {
        // Saga context call: `call([api, api.invoke], CHANNEL, …)`.
        const contextCall = source.slice(end).match(/^\s*\]\s*,/);
        if (contextCall) {
          const [next] = readCallArguments(source, end + contextCall[0].length);
          const channels = next ? channelsInExpression(next, context) : [];
          for (const channel of channels) record(channel, site);
          if (channels.length > 0) continue;
        }
        if (isInvokeHandoff(source, match.index, end)) {
          dynamicSites.set(file, [...(dynamicSites.get(file) ?? []), `${site} :: handoff`]);
        }
        continue;
      }
      const [first] = readCallArguments(source, i + 1);
      const channels = first ? channelsInExpression(first, context) : [];
      if (channels.length === 0) {
        dynamicSites.set(file, [...(dynamicSites.get(file) ?? []), `${site} :: ${first ?? ''}`]);
        continue;
      }
      for (const channel of channels) record(channel, site);
    }
  }

  for (const [file, wrapper] of knownWrappers) {
    const source = byFile.get(file);
    if (source === undefined) continue;
    for (const channelFile of [file, ...(wrapper.channelFiles ?? [])]) {
      const channelSource = byFile.get(channelFile);
      if (channelSource === undefined) continue;
      for (const channel of fileChannelTokens(channelSource, contexts.get(channelFile)!)) {
        record(channel, `${channelFile} (via ${file})`);
      }
    }
    for (const name of wrapper.callers ?? []) {
      for (const entry of files) {
        if (!entry.source.includes(name)) continue;
        for (const channel of wrapperCallChannels(entry.source, name, contexts.get(entry.file)!)) {
          record(channel, `${entry.file} (via ${name})`);
        }
      }
    }
  }
  return { called, dynamicSites };
}
