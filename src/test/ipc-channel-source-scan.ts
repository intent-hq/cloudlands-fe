/**
 * Static channel-name resolution shared by every IPC source scanner: the
 * renderer invoke reconciliation, the path-parity ledger, main-handler
 * reachability, and the startup race guard. Scan IPC channels with these
 * helpers; do not add a private resolver to a test.
 *
 * `scanMainInvokeHandlers` evaluates each `ipcMain.handle` channel argument
 * through the TypeScript checker's bindings and real imports, and reports any
 * argument it cannot read. `scanRendererInvokes` does the same for renderer
 * invoke calls, reading both arms of a ternary and following wrappers whose
 * parameter is the channel. `resolveChannelArgument` is the older pattern
 * matcher the path-parity ledger and bridge-caller scan still use.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import { parse as parseSvelte } from 'svelte/compiler';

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
function skipGenericArguments(source: string, index: number): number {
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
function readArgumentExpression(source: string, index: number): string | undefined {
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
// `ipcMain.handle(CHANNEL, …)` calls are read from the TypeScript AST and their
// channel arguments are evaluated, not pattern-matched. The type checker binds
// each identifier to its declaration, so scope, shadowing and destructuring
// follow the language; imported modules are loaded for real. Any argument that
// does not evaluate to a string is reported, never skipped, so a new way of
// writing a channel fails the scanners instead of escaping them
// (cloudlands-fe#5229 broke a regex copy; hand-written regex scope rules missed
// a new form in five review rounds of cloudlands-fe#5263).

const MAX_RESOLVE_DEPTH = 8;
const moduleCache = new Map<string, Promise<Record<string, unknown>>>();

/** A binding that cannot be read soundly (failed import, shadowed name); reported at the call site. */
class UnreadableChannelError extends Error {}

/** The arms of a ternary (`cond ? A : B`); one channel argument may name either. */
class ChannelAlternatives {
  constructor(readonly values: unknown[]) {}
}

/** One program over the scanned files: the checker resolves names, nothing is type-checked. */
interface ChannelProgram {
  checker: ts.TypeChecker;
  moduleScopes: Map<ts.SourceFile, Map<string, ts.Symbol>>;
}

/**
 * A program over `filePaths`. `texts` replaces a file's contents, e.g. a
 * `.svelte` component's script blocks under a `.ts` name (offsets kept).
 */
function createChannelProgram(
  filePaths: string[],
  texts: ReadonlyMap<string, string> = new Map(),
): ts.Program {
  const options: ts.CompilerOptions = {
    noLib: true,
    noResolve: true,
    types: [],
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleDetection: ts.ModuleDetectionKind.Force,
  };
  const host = ts.createCompilerHost(options, /* setParentNodes */ true);
  const readSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const text = texts.get(fileName);
    return text === undefined
      ? readSourceFile(fileName, languageVersion, ...rest)
      : ts.createSourceFile(fileName, text, languageVersion, true, ts.ScriptKind.TS);
  };
  return ts.createProgram({ rootNames: filePaths, options, host });
}

/** `ipcMain.handle(…)`, `electron.ipcMain.handle(…)`, `(ipcMain as any)?.handle(…)`. */
function isMainHandleCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const callee = skipWrappers(node.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'handle') return false;
  const receiver = skipWrappers(callee.expression);
  return (
    (ts.isIdentifier(receiver) && receiver.text === 'ipcMain') ||
    (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'ipcMain')
  );
}

/** Evaluate a channel argument to a string, or report it with the reason it cannot be read. */
async function resolveChannelReference(
  argument: ts.Expression | undefined,
  context: ChannelProgram,
): Promise<{ channel: string } | { unreadable: string }> {
  const expression = argument?.getText().trim() ?? '';
  if (!argument) return { unreadable: expression };
  try {
    const value = await evaluate(argument, context, 0);
    return typeof value === 'string' ? { channel: value } : { unreadable: expression };
  } catch (error) {
    if (!(error instanceof UnreadableChannelError)) throw error;
    return { unreadable: `${expression} (${error.message})` };
  }
}

/** Strip parentheses, type assertions and `!`, which do not change the value read. */
function skipWrappers(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function readKey(value: unknown, key: string | number): unknown {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function'))
    return undefined;
  return (value as Record<string | number, unknown>)[key];
}

/** A binding pattern's property name (`{ KEY: local }`, `{ 'KEY': local }`, `{ KEY }`). */
function propertyNameKey(node: ts.PropertyName | ts.BindingName): string | undefined {
  return ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)
    ? node.text
    : undefined;
}

async function evaluate(
  expression: ts.Expression,
  context: ChannelProgram,
  depth: number,
): Promise<unknown> {
  if (depth > MAX_RESOLVE_DEPTH) return undefined;
  const node = skipWrappers(expression);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isIdentifier(node)) return resolveIdentifier(node, context, depth);
  if (ts.isPropertyAccessExpression(node)) {
    return readKey(await evaluate(node.expression, context, depth), node.name.text);
  }
  if (ts.isElementAccessExpression(node)) {
    const key = await evaluate(node.argumentExpression, context, depth);
    if (typeof key !== 'string' && typeof key !== 'number') return undefined;
    return readKey(await evaluate(node.expression, context, depth), key);
  }
  if (ts.isAwaitExpression(node)) return evaluateAwaited(node.expression, context, depth);
  if (ts.isConditionalExpression(node)) {
    return new ChannelAlternatives([
      await evaluate(node.whenTrue, context, depth),
      await evaluate(node.whenFalse, context, depth),
    ]);
  }
  return undefined;
}

/**
 * The value of `await expression`: `import('x')` yields the module. Any other
 * value is read as is, since an un-awaited `import()` already reads as unknown.
 */
function evaluateAwaited(
  expression: ts.Expression,
  context: ChannelProgram,
  depth: number,
): Promise<unknown> {
  const node = skipWrappers(expression);
  const specifier = dynamicImportSpecifier(node);
  if (specifier === undefined) return evaluate(node, context, depth);
  return loadImportedBinding({ specifier }, node.getSourceFile().fileName);
}

/** The specifier of `import('x')`. */
function dynamicImportSpecifier(node: ts.Expression): string | undefined {
  if (!ts.isCallExpression(node) || node.expression.kind !== ts.SyntaxKind.ImportKeyword) {
    return undefined;
  }
  const [argument] = node.arguments;
  return argument && ts.isStringLiteralLike(argument) ? argument.text : undefined;
}

/**
 * The elements an array pattern reads positionally from `node`: those of
 * `[a, b]`, or of `await Promise.all([a, b])`, whose elements are awaited.
 */
function positionalElements(
  node: ts.Expression,
): { elements: readonly ts.Expression[]; awaited: boolean } | undefined {
  if (ts.isArrayLiteralExpression(node)) return { elements: node.elements, awaited: false };
  if (!ts.isAwaitExpression(node)) return undefined;
  const call = skipWrappers(node.expression);
  if (
    ts.isCallExpression(call) &&
    call.expression.getText() === 'Promise.all' &&
    call.arguments.length === 1
  ) {
    const list = skipWrappers(call.arguments[0]);
    if (ts.isArrayLiteralExpression(list)) return { elements: list.elements, awaited: true };
  }
  return undefined;
}

/**
 * Evaluate `expression` and follow a destructuring path into it. Array steps
 * pick one element of a literal or `Promise.all` list, so only the import a
 * binding names is loaded. A spread before the slot shifts positions, so the
 * slot is then unknown.
 */
async function evaluatePath(
  expression: ts.Expression,
  steps: readonly (string | number)[],
  context: ChannelProgram,
  depth: number,
  awaited = false,
): Promise<unknown> {
  const node = skipWrappers(expression);
  const [step, ...rest] = steps;
  const list = typeof step === 'number' && !awaited ? positionalElements(node) : undefined;
  if (list && typeof step === 'number') {
    const element = list.elements[step];
    const shifted = list.elements.slice(0, step + 1).some(ts.isSpreadElement);
    if (!element || shifted || ts.isOmittedExpression(element)) return undefined;
    return evaluatePath(element, rest, context, depth, list.awaited);
  }
  let value = await (awaited
    ? evaluateAwaited(node, context, depth)
    : evaluate(node, context, depth));
  for (const key of steps) value = readKey(value, key);
  return value;
}

/** The `const` declaration a binding comes from, with the destructuring path from its initializer. */
function constBindingSource(
  declaration: ts.VariableDeclaration | ts.BindingElement,
): { initializer: ts.Expression; steps: (string | number)[] } | undefined {
  const steps: (string | number)[] = [];
  let node: ts.Node = declaration;
  while (ts.isBindingElement(node)) {
    if (node.dotDotDotToken || node.initializer) return undefined;
    const pattern: ts.BindingPattern = node.parent;
    if (ts.isArrayBindingPattern(pattern)) {
      steps.unshift(pattern.elements.indexOf(node));
    } else {
      const key = propertyNameKey(node.propertyName ?? node.name);
      if (key === undefined) return undefined;
      steps.unshift(key);
    }
    node = pattern.parent;
  }
  if (
    !ts.isVariableDeclaration(node) ||
    !node.initializer ||
    !ts.isVariableStatement(node.parent.parent) ||
    (node.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const
  ) {
    return undefined;
  }
  return { initializer: node.initializer, steps };
}

/**
 * The value of an identifier at its use: the checker finds the binding in
 * scope there. A `const` (destructured or not) is evaluated, an import is
 * loaded; any other binding (parameter, loop variable, `let`) is unreadable,
 * and reported as shadowing when it hides a module binding of the same name.
 */
async function resolveIdentifier(
  identifier: ts.Identifier,
  context: ChannelProgram,
  depth: number,
): Promise<unknown> {
  const symbol = context.checker.getSymbolAtLocation(identifier);
  const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  if (!symbol || !declaration) return undefined;
  const filePath = declaration.getSourceFile().fileName;
  if (ts.isImportSpecifier(declaration)) {
    const specifier = declaration.parent.parent.parent.moduleSpecifier;
    if (!ts.isStringLiteral(specifier)) return undefined;
    const exportedName = (declaration.propertyName ?? declaration.name).text;
    return loadImportedBinding({ exportedName, specifier: specifier.text }, filePath);
  }
  if (ts.isNamespaceImport(declaration) || ts.isImportClause(declaration)) {
    const importDeclaration = ts.isNamespaceImport(declaration)
      ? declaration.parent.parent
      : declaration.parent;
    const specifier = importDeclaration.moduleSpecifier;
    if (!ts.isStringLiteral(specifier)) return undefined;
    const exportedName = ts.isImportClause(declaration) ? 'default' : undefined;
    return loadImportedBinding({ exportedName, specifier: specifier.text }, filePath);
  }
  const source =
    ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration)
      ? constBindingSource(declaration)
      : undefined;
  if (source) return evaluatePath(source.initializer, source.steps, context, depth + 1);
  const moduleBinding = moduleScope(identifier.getSourceFile(), context).get(identifier.text);
  if (moduleBinding && moduleBinding !== symbol) {
    throw new UnreadableChannelError(
      `${identifier.text} is shadowed by a parameter or local binding`,
    );
  }
  return undefined;
}

/** Module-level bindings of `file` by name. */
function moduleScope(file: ts.SourceFile, context: ChannelProgram): Map<string, ts.Symbol> {
  let scope = context.moduleScopes.get(file);
  if (!scope) {
    const symbols = context.checker.getSymbolsInScope(
      file,
      ts.SymbolFlags.Value | ts.SymbolFlags.Alias,
    );
    scope = new Map(symbols.map((symbol) => [symbol.name, symbol]));
    context.moduleScopes.set(file, scope);
  }
  return scope;
}

interface ImportedBinding {
  /** Undefined for a whole-module binding (`import * as`, an undestructured dynamic import). */
  exportedName?: string;
  specifier: string;
}

/** Load an imported binding from a relative or `$`-aliased module; packages never hold channels. */
async function loadImportedBinding(imported: ImportedBinding, filePath: string) {
  const modulePath = imported.specifier.startsWith('.')
    ? path.resolve(path.dirname(filePath), imported.specifier)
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
  const files: { relative: string; filePath: string }[] = [];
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
      if (/\bipcMain\b/.test(fs.readFileSync(filePath, 'utf8'))) {
        files.push({ relative, filePath });
      }
    }
  };
  walk(srcRoot, '');
  const program = createChannelProgram(files.map((file) => file.filePath));
  const context: ChannelProgram = { checker: program.getTypeChecker(), moduleScopes: new Map() };
  for (const { relative, filePath } of files) {
    const sourceFile = program.getSourceFile(filePath);
    if (!sourceFile) throw new Error(`TypeScript did not load ${filePath}`);
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node) => {
      if (isMainHandleCall(node)) calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    for (const call of calls) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(call.getStart());
      const site = `${relative}:${line + 1}`;
      const resolved = await resolveChannelReference(call.arguments[0], context);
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

// ── Renderer invoke calls ──────────────────────────────────────────────────
//
// Renderer code reaches IPC through `invoke(…)` / `typedInvoke(…)` imports,
// member `….invoke(…)` calls (the preload bridge and its stand-ins), saga
// effects `call(invoke, CHANNEL, …)`, and wrappers that pass one of their
// parameters on as the channel. Calls are read from the AST, so declarations,
// interface members and comments are never mistaken for calls, and every
// channel argument is evaluated by the checker-based resolver above. An
// argument it cannot read is reported, never skipped.

const INVOKE_NAMES: ReadonlySet<string> = new Set(['invoke', 'typedInvoke']);
const SAGA_EFFECT_MODULES: ReadonlySet<string> = new Set([
  'typed-redux-saga',
  'redux-saga/effects',
]);

/** One renderer source to scan; `relative` labels its call sites. */
export interface RendererSourceFile {
  relative: string;
  filePath: string;
}

export interface RendererInvokeScan {
  /** Channel → `relative:line` call sites. */
  invoked: Map<string, string[]>;
  /** `relative:line :: expression (reason)` channel arguments that could not be read. */
  unresolved: string[];
  /**
   * Channels passed as a parameter of a function with no name, so its callers
   * cannot be followed: `relative :: <anonymous>(parameter)` → call sites.
   */
  dynamic: Map<string, string[]>;
}

/** A function whose parameter at `index` is passed on as an invoke channel. */
interface InvokeWrapper {
  index: number;
  /** The names it is exported under (`default` included), so importing files call it too. */
  exportedAs: string[];
  /** A method or object property, called as `receiver.name(…)`. */
  member: boolean;
}

/** The wrappers known so far: per file, exported by name, and members by name. */
interface InvokeWrappers {
  local: ReadonlyMap<string, InvokeWrapper>;
  exported: ReadonlyMap<string, InvokeWrapper>;
  members: ReadonlyMap<string, InvokeWrapper>;
}

type InvokeChannelResolution =
  | { channels: string[] }
  | ({ parameter: string; owner: string } & InvokeWrapper)
  | { unreadable: string };

/** Whether `identifier` names a namespace import (`import * as m`). */
function isNamespaceImport(identifier: ts.Identifier, context: ChannelProgram): boolean {
  const declaration = context.checker.getSymbolAtLocation(identifier)?.declarations?.[0];
  return !!declaration && ts.isNamespaceImport(declaration);
}

/** The import an identifier is bound to: its module and exported name. */
function importOf(
  identifier: ts.Identifier,
  context: ChannelProgram,
): { module: string; name: string } | undefined {
  const declaration = context.checker.getSymbolAtLocation(identifier)?.declarations?.[0];
  if (!declaration || !ts.isImportSpecifier(declaration)) return undefined;
  const specifier = declaration.parent.parent.parent.moduleSpecifier;
  if (!ts.isStringLiteral(specifier)) return undefined;
  return { module: specifier.text, name: (declaration.propertyName ?? declaration.name).text };
}

/** Whether `declaration` binds a local function or variable (not an import or parameter). */
function isLocalBinding(declaration: ts.Declaration | undefined): boolean {
  return (
    !!declaration &&
    (ts.isFunctionDeclaration(declaration) ||
      ts.isVariableDeclaration(declaration) ||
      ts.isBindingElement(declaration))
  );
}

/**
 * The channel parameter index when calling `identifier` invokes IPC: an
 * imported `invoke` / `typedInvoke` (or alias), a caller-supplied `invoke`
 * parameter, an imported exported wrapper, or a wrapper in this file. A
 * same-file `invoke` that is not a wrapper is an unrelated function.
 */
function invokeHeadIndex(
  identifier: ts.Identifier,
  context: ChannelProgram,
  wrappers: InvokeWrappers,
): number | undefined {
  const imported = importOf(identifier, context);
  if (imported) {
    if (INVOKE_NAMES.has(imported.name)) return 0;
    return wrappers.exported.get(imported.name)?.index;
  }
  const local = wrappers.local.get(identifier.text);
  if (local) return local.index;
  if (!INVOKE_NAMES.has(identifier.text)) return undefined;
  const declaration = context.checker.getSymbolAtLocation(identifier)?.declarations?.[0];
  return isLocalBinding(declaration) ? undefined : 0;
}

/** The channel argument of `call` when it invokes IPC, else undefined (`null`: a head with no argument). */
function invokeChannelArgument(
  call: ts.CallExpression,
  context: ChannelProgram,
  wrappers: InvokeWrappers,
): ts.Expression | null | undefined {
  const callee = skipWrappers(call.expression);
  const argumentAt = (index: number | undefined) =>
    index === undefined ? undefined : (call.arguments[index] ?? null);
  if (ts.isPropertyAccessExpression(callee)) {
    const name = callee.name.text;
    if (INVOKE_NAMES.has(name)) return argumentAt(0);
    const receiver = skipWrappers(callee.expression);
    if (ts.isIdentifier(receiver) && isNamespaceImport(receiver, context)) {
      return argumentAt(wrappers.exported.get(name)?.index);
    }
    return argumentAt(wrappers.members.get(name)?.index);
  }
  if (!ts.isIdentifier(callee)) return undefined;
  const effect = importOf(callee, context);
  if (effect && effect.name === 'call' && SAGA_EFFECT_MODULES.has(effect.module)) {
    let target = call.arguments[0] && skipWrappers(call.arguments[0]);
    // `call(invokeTransfer<Result>, CHANNEL)` passes an instantiation expression.
    if (target && ts.isExpressionWithTypeArguments(target)) target = target.expression;
    if (!target || !ts.isIdentifier(target)) return undefined;
    const index = invokeHeadIndex(target, context, wrappers);
    return argumentAt(index === undefined ? undefined : index + 1);
  }
  return argumentAt(invokeHeadIndex(callee, context, wrappers));
}

/**
 * A function's name for wrapper lookup — its own, or the binding or property it
 * is assigned to ('' if none) — and whether it is called as a member.
 */
function functionName(fn: ts.SignatureDeclaration): { name: string; member: boolean } {
  if (ts.isMethodDeclaration(fn) && (ts.isIdentifier(fn.name) || ts.isPrivateIdentifier(fn.name))) {
    return { name: fn.name.text, member: true };
  }
  if ((ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) && fn.name) {
    return { name: fn.name.text, member: false };
  }
  const parent = fn.parent;
  if (ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)) {
    return { name: parent.name.text, member: true };
  }
  if (
    (ts.isVariableDeclaration(parent) || ts.isParameter(parent)) &&
    ts.isIdentifier(parent.name)
  ) {
    return { name: parent.name.text, member: false };
  }
  return { name: '', member: false };
}

/**
 * The names a module-level function is exported under: its declaration's
 * `export` (or `export default`), `export { name as other }`, `export default name`.
 */
function exportNames(fn: ts.SignatureDeclaration, name: string): string[] {
  const names: string[] = [];
  const statement = ts.isFunctionDeclaration(fn) ? fn : fn.parent?.parent?.parent;
  if (statement && (ts.isFunctionDeclaration(statement) || ts.isVariableStatement(statement))) {
    const modifiers = ts.getModifiers(statement) ?? [];
    if (modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      names.push(modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : name);
    }
  }
  if (!name || statement?.parent !== fn.getSourceFile()) return names;
  for (const top of fn.getSourceFile().statements) {
    if (
      ts.isExportDeclaration(top) &&
      !top.moduleSpecifier &&
      top.exportClause &&
      ts.isNamedExports(top.exportClause)
    ) {
      for (const element of top.exportClause.elements) {
        if ((element.propertyName ?? element.name).text === name) names.push(element.name.text);
      }
    } else if (
      ts.isExportAssignment(top) &&
      ts.isIdentifier(top.expression) &&
      top.expression.text === name
    ) {
      names.push('default');
    }
  }
  return names;
}

/**
 * The function whose parameter `identifier` reads, or a loop variable
 * (owner ''); undefined for any other binding.
 */
function parameterOwner(
  identifier: ts.Identifier,
  context: ChannelProgram,
): ({ owner: string } & InvokeWrapper) | undefined {
  let node: ts.Node | undefined =
    context.checker.getSymbolAtLocation(identifier)?.declarations?.[0];
  while (node && ts.isBindingElement(node)) node = node.parent.parent;
  if (!node) return undefined;
  if (ts.isParameter(node)) {
    const fn = node.parent;
    const { name, member } = functionName(fn);
    return {
      owner: name,
      index: fn.parameters.indexOf(node),
      exportedAs: exportNames(fn, name),
      member,
    };
  }
  const loop = ts.isVariableDeclaration(node) ? node.parent.parent : undefined;
  if (loop && (ts.isForOfStatement(loop) || ts.isForInStatement(loop))) {
    return { owner: '', index: -1, exportedAs: [], member: false };
  }
  return undefined;
}

/** Every channel a value names, or undefined when any alternative is not a string. */
function channelsOf(value: unknown): string[] | undefined {
  if (typeof value === 'string') return [value];
  if (!(value instanceof ChannelAlternatives)) return undefined;
  const channels = new Set<string>();
  for (const alternative of value.values) {
    const nested = channelsOf(alternative);
    if (!nested) return undefined;
    for (const channel of nested) channels.add(channel);
  }
  return [...channels];
}

/** Template keys whose value is one JavaScript expression (`{expr}`, `onclick={…}`, `{#if test}`, `{@const x = init}`). */
const SVELTE_EXPRESSION_KEYS: ReadonlySet<string> = new Set(['expression', 'test', 'init']);

/** Offset ranges of every JavaScript expression in a Svelte template fragment. */
function svelteTemplateExpressions(fragment: unknown): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      const node = child as { start?: unknown; end?: unknown } | null;
      if (
        SVELTE_EXPRESSION_KEYS.has(key) &&
        node &&
        typeof node.start === 'number' &&
        typeof node.end === 'number'
      ) {
        ranges.push({ start: node.start, end: node.end });
      } else if (key !== 'metadata') {
        visit(child);
      }
    }
  };
  visit(fragment);
  return ranges;
}

/**
 * A component as TypeScript: its `<script>` contents in place with everything
 * else blanked (each block's closing `<` becomes `;`), then every template
 * expression appended as `(expression);`, so template code shares the script
 * scope. `originalOffset` maps an offset back into the component.
 */
function svelteAsTypeScript(
  text: string,
  filePath: string,
): { text: string; originalOffset: (offset: number) => number } {
  let root: ReturnType<typeof parseSvelte>;
  try {
    root = parseSvelte(text, { modern: true });
  } catch (error) {
    throw new Error(`Svelte could not parse ${filePath}: ${String(error)}`);
  }
  let script = text.replace(/[^\n]/g, ' ');
  for (const block of [root.module, root.instance]) {
    if (!block) continue;
    const { start, end } = block.content as unknown as { start: number; end: number };
    script = `${script.slice(0, start)}${text.slice(start, end)};${script.slice(end + 1)}`;
  }
  const appended: { at: number; start: number; end: number }[] = [];
  for (const { start, end } of svelteTemplateExpressions(root.fragment)) {
    script += '\n;(';
    appended.push({ at: script.length, start, end });
    script += `${text.slice(start, end)});`;
  }
  const originalOffset = (offset: number) => {
    const range = appended.find(({ at, start, end }) => offset >= at && offset < at + end - start);
    return range ? range.start + offset - range.at : offset;
  };
  return { text: script, originalOffset };
}

/** Resolve one invoke channel argument: its channels, the wrapper parameter it is, or why it is unreadable. */
async function resolveInvokeChannel(
  argument: ts.Expression,
  context: ChannelProgram,
): Promise<InvokeChannelResolution> {
  const node = skipWrappers(argument);
  const expression = argument.getText().trim();
  if (ts.isConditionalExpression(node)) {
    const channels = new Set<string>();
    for (const arm of [node.whenTrue, node.whenFalse]) {
      const resolved = await resolveInvokeChannel(arm, context);
      if ('unreadable' in resolved) return resolved;
      if ('parameter' in resolved) {
        return { unreadable: `${expression} (${resolved.parameter} is a parameter)` };
      }
      for (const channel of resolved.channels) channels.add(channel);
    }
    return { channels: [...channels] };
  }
  if (ts.isIdentifier(node)) {
    const owner = parameterOwner(node, context);
    if (owner) return { parameter: node.text, ...owner };
  }
  try {
    const channels = channelsOf(await evaluate(node, context, 0));
    return channels ? { channels } : { unreadable: expression };
  } catch (error) {
    if (!(error instanceof UnreadableChannelError)) throw error;
    return { unreadable: `${expression} (${error.message})` };
  }
}

/**
 * Find every renderer IPC invoke call in `files` and resolve its channel.
 * A named function whose parameter is the channel becomes a wrapper: its own
 * call sites (and, when exported, those of files importing it) are scanned,
 * repeating until no new wrapper appears.
 */
export async function scanRendererInvokes(
  files: readonly RendererSourceFile[],
): Promise<RendererInvokeScan> {
  const texts = new Map<string, string>();
  const lineAt = new Map<string, (offset: number) => number>();
  const roots = files.map((file) => {
    if (!file.filePath.endsWith('.svelte')) return file.filePath;
    const virtual = `${file.filePath}.ts`;
    const original = fs.readFileSync(file.filePath, 'utf8');
    const component = svelteAsTypeScript(original, file.filePath);
    texts.set(virtual, component.text);
    lineAt.set(
      file.relative,
      (offset) => original.slice(0, component.originalOffset(offset)).split('\n').length,
    );
    return virtual;
  });
  const program = createChannelProgram(roots, texts);
  const context: ChannelProgram = { checker: program.getTypeChecker(), moduleScopes: new Map() };
  const sources = files.map((file, i) => {
    const sourceFile = program.getSourceFile(roots[i]);
    if (!sourceFile) throw new Error(`TypeScript did not load ${roots[i]}`);
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return { ...file, sourceFile, calls };
  });
  const localByFile = new Map(
    sources.map((file) => [file.relative, new Map<string, InvokeWrapper>()]),
  );
  const exported = new Map<string, InvokeWrapper>();
  const members = new Map<string, InvokeWrapper>();
  /** Record a wrapper; true when it is new. */
  const learn = (table: Map<string, InvokeWrapper>, name: string, wrapper: InvokeWrapper) =>
    !table.has(name) && !!table.set(name, wrapper);
  for (;;) {
    const scan: RendererInvokeScan = { invoked: new Map(), unresolved: [], dynamic: new Map() };
    let grew = false;
    for (const { relative, sourceFile, calls } of sources) {
      const local = localByFile.get(relative)!;
      const wrappers: InvokeWrappers = { local, exported, members };
      for (const call of calls) {
        const argument = invokeChannelArgument(call, context, wrappers);
        if (argument === undefined) continue;
        const start = call.getStart();
        const line =
          lineAt.get(relative)?.(start) ?? sourceFile.getLineAndCharacterOfPosition(start).line + 1;
        const site = `${relative}:${line}`;
        if (argument === null) {
          scan.unresolved.push(`${site} :: <no channel>`);
          continue;
        }
        const resolved = await resolveInvokeChannel(argument, context);
        if ('unreadable' in resolved) {
          scan.unresolved.push(`${site} :: ${resolved.unreadable}`);
        } else if ('channels' in resolved) {
          for (const channel of resolved.channels) {
            scan.invoked.set(channel, [...(scan.invoked.get(channel) ?? []), site]);
          }
        } else if (resolved.owner) {
          const { owner, index, member, exportedAs } = resolved;
          const wrapper = { index, exportedAs, member };
          if (learn(member ? members : local, owner, wrapper)) grew = true;
          for (const name of exportedAs) {
            if (name === 'default') {
              // A default import can take any local name, so its callers cannot be matched.
              scan.unresolved.push(
                `${site} :: ${resolved.parameter} (default-exported wrapper ${owner}: export it by name)`,
              );
            } else if (learn(exported, name, wrapper)) {
              grew = true;
            }
          }
        } else {
          const key = `${relative} :: <anonymous>(${resolved.parameter})`;
          scan.dynamic.set(key, [...(scan.dynamic.get(key) ?? []), site]);
        }
      }
    }
    if (!grew) return scan;
  }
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
