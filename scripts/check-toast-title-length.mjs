#!/usr/bin/env node
// Rejects toast notification calls whose static title exceeds the two-line header budget.
//
// Toast.svelte clamps `[data-title]` and `[data-toast-title]` to 2 lines beside the
// icon and close button (22rem / 352px card width, narrower still when an `action` or
// `cancel` button shares row 1 or a Machine Rail host prefix is prepended). Four bug
// fixes (cloudlands-fe#3474, #3547, #5710, #5943) each had to split an oversized toast
// title into a short title plus `{ description }` after shipping truncated copy.
//
// Existing long-title callers are recorded in a shrink-only per-file baseline under
// `scripts/toast-title-baselines/<source>.json` (`{ "count": N }`), so parallel fix PRs
// touch disjoint files. The check fails when a file exceeds its baseline allowance or
// drops below it (run `--update-baseline` to lock in reductions). CI also rejects
// baseline growth against the PR base (`LINT_BASELINE_BASE_REF`).
//
// Usage: node scripts/check-toast-title-length.mjs [--update-baseline]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scriptArgs } from './script-args.mjs';
import {
  findObjectLiterals,
  lineOf,
  ownProperty,
  parseErrors,
  parseSource,
  propertyValue,
  stringValue,
  svelteMarkupText,
  svelteTagEnd,
  ts,
  unwrapExpression,
  walk,
} from './source-ast-lib.mjs';

export const SCRIPT_PATH = 'scripts/check-toast-title-length.mjs';
export const BASELINES_DIR = 'scripts/toast-title-baselines';
export const MESSAGES_PATH = 'messages/en.json';
export const SCAN_ROOT = 'src';
export const SCANNED_EXTENSIONS = new Set(['.ts', '.svelte', '.js', '.mjs']);
export const UPDATE_COMMAND = 'pnpm run lint:toast-title-length --update-baseline';
export const INCIDENTS = Object.freeze([
  'https://github.com/intent-hq/cloudlands-fe/pull/3474',
  'https://github.com/intent-hq/cloudlands-fe/pull/3547',
  'https://github.com/intent-hq/cloudlands-fe/pull/5710',
  'https://github.com/intent-hq/cloudlands-fe/pull/5943',
]);

// Derived from Toast.svelte (`--app-toast-width: min(22rem, ...)` = 352px, padding 28px,
// icon 26px, close button 32px, 13px medium Inter, 2-line clamp) with headroom for word
// wrap, localization expansion, and Machine Rail host prefixes.
export const MAX_TITLE_CHARS = 65;
export const MAX_TITLE_WITH_ACTION_CHARS = 50;

export const NOTIFY_METHODS = new Set(['warning', 'info', 'success', 'error', 'undoable']);

const CALL_EFFECTS = new Set(['call', 'fork', 'spawn']);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'build', '.git', 'paraglide']);
const TEST_OR_PREVIEW_PATTERN =
  /(?:^|\/)(?:__tests__|test|test-helpers|__mocks__|mocks|__fixtures__|(?:test-)?fixtures)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|\.(?:ct|visual)\.spec\.|\.preview\.svelte$|\.test-harness\.|[.-]fixtures?\.[cm]?[jt]s$/;
const PARAGLIDE_SPECIFIER = /(?:^|\/)paraglide\/messages(?:\.[cm]?js)?$/;
const NOTIFY_SPECIFIER = /(?:^|\/)patterns\/notify(?:\/notify)?(?:\.[cm]?[jt]s)?$/;
const CANDIDATE_PATTERN = /\bnotify\b/;
const MAX_CANDIDATE_COMBINATIONS = 8;

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const normalize = (value) => value.split(path.sep).join('/').replace(/^\.\//, '');
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const charLength = (text) => [...text].length;

export const isScannedPath = (filePath) =>
  SCANNED_EXTENSIONS.has(path.posix.extname(filePath)) && !TEST_OR_PREVIEW_PATTERN.test(filePath);

const opensScope = (node) =>
  ts.isFunctionLike(node) ||
  ts.isBlock(node) ||
  ts.isForStatement(node) ||
  ts.isForInStatement(node) ||
  ts.isForOfStatement(node) ||
  ts.isCatchClause(node) ||
  ts.isCaseBlock(node);

const isBlockScoped = (parent) =>
  ts.isCatchClause(parent) || (parent.flags & ts.NodeFlags.BlockScoped) !== 0;

const isPlainAssignment = (node) =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
  ts.isIdentifier(node.left);

function isReference(node, parent) {
  if (!parent) return false;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (parent.name === node) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
  return !(
    (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) &&
    parent.label === node
  );
}

// Collects lexical variable bindings and identifier references so local titles and
// options objects (`const title = m.foo(); notify.warning(title, opts)`) resolve
// accurately without leaking across shadowed scopes.
function collectBindings(sourceFile) {
  const references = new Map();
  const pending = [];
  const assignments = [];
  const createScope = (parent, isFunction) => {
    const scope = { parent, declarations: new Map() };
    scope.functionScope = isFunction || !parent ? scope : parent.functionScope;
    return scope;
  };
  const declare = (scope, name) => {
    let binding = scope.declarations.get(name);
    if (!binding) {
      binding = { expressions: [] };
      scope.declarations.set(name, binding);
    }
    return binding;
  };
  const declarePattern = (scope, nameNode, initializers = []) => {
    if (ts.isIdentifier(nameNode)) {
      const binding = declare(scope, nameNode.text);
      binding.expressions.push(...initializers);
      return;
    }
    if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
      for (const element of nameNode.elements) {
        if (!ts.isBindingElement(element)) continue;
        declarePattern(scope, element.name, element.initializer ? [element.initializer] : []);
      }
    }
  };
  const lookup = (scope, name) => {
    for (let current = scope; current; current = current.parent) {
      const binding = current.declarations.get(name);
      if (binding) return binding;
    }
    return undefined;
  };
  const root = createScope(undefined, true);
  const visit = (node, scope, parent) => {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isIdentifier(node)) {
      if (isReference(node, parent)) pending.push({ node, scope });
      return;
    }
    if (isPlainAssignment(node)) {
      assignments.push({ name: node.left.text, expression: node.right, scope });
    }
    const inner = opensScope(node) ? createScope(scope, ts.isFunctionLike(node)) : scope;
    if (ts.isVariableDeclaration(node)) {
      const target = isBlockScoped(parent) ? inner : inner.functionScope;
      declarePattern(target, node.name, node.initializer ? [node.initializer] : []);
    } else if (ts.isParameter(node)) {
      declarePattern(inner, node.name, node.initializer ? [node.initializer] : []);
    }
    ts.forEachChild(node, (child) => visit(child, inner, node));
  };
  visit(sourceFile, root, undefined);
  for (const { name, expression, scope } of assignments) {
    const binding = lookup(scope, name);
    if (binding) binding.expressions.push(expression);
  }
  for (const { node, scope } of pending) {
    const binding = lookup(scope, node.text);
    if (binding) references.set(node, binding);
  }
  return { root, references };
}

// Paraglide namespace identifiers bound in `sourceFile` (e.g. `m`, or `msg` from
// `import { m as msg } from '$shared/paraglide/messages.js'`). Always includes `'m'`
// so dynamic `import('.../paraglide/messages.js')` destructuring works too.
function paraglideNamespaces(sourceFile) {
  const namespaces = new Set(['m']);
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue;
    }
    if (!PARAGLIDE_SPECIFIER.test(statement.moduleSpecifier.text)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
    } else if (ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (imported === 'm') namespaces.add(element.name.text);
      }
    }
  }
  return namespaces;
}

// Local identifiers bound to the `notify` helper via static imports
// (`import { notify as notifyService } from '$lib/components/patterns/notify'`)
// or dynamic import destructuring (`const { notify: toastLib } = await import(...)`).
function notifyAliases(sourceFile) {
  const aliases = new Set(['notify']);
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue;
    }
    if (!NOTIFY_SPECIFIER.test(statement.moduleSpecifier.text)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (imported === 'notify') aliases.add(element.name.text);
    }
  }
  walk(sourceFile, (node) => {
    if (
      ts.isBindingElement(node) &&
      node.propertyName &&
      ts.isIdentifier(node.propertyName) &&
      node.propertyName.text === 'notify' &&
      ts.isIdentifier(node.name)
    ) {
      aliases.add(node.name.text);
    }
  });
  return aliases;
}

function resolveMethodNames(node, context, seen = new Set()) {
  const expr = unwrapExpression(node);
  if (!expr) return [];
  const literal = stringValue(expr);
  if (literal !== null) return NOTIFY_METHODS.has(literal) ? [literal] : [];
  if (ts.isConditionalExpression(expr)) {
    return [
      ...resolveMethodNames(expr.whenTrue, context, seen),
      ...resolveMethodNames(expr.whenFalse, context, seen),
    ];
  }
  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return [
        ...resolveMethodNames(expr.left, context, seen),
        ...resolveMethodNames(expr.right, context, seen),
      ];
    }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return resolveMethodNames(expr.right, context, seen);
    }
  }
  if (ts.isIdentifier(expr)) {
    const binding = lookupBinding(expr, context);
    if (!binding || seen.has(binding)) return [];
    const nextSeen = new Set(seen);
    nextSeen.add(binding);
    const out = [];
    for (const assigned of binding.expressions) {
      out.push(...resolveMethodNames(assigned, context, nextSeen));
    }
    return out;
  }
  return [];
}

function getNotifyMethods(node, context) {
  const expr = unwrapExpression(node);
  if (!expr) return [];
  if (ts.isPropertyAccessExpression(expr)) {
    const receiver = unwrapExpression(expr.expression);
    if (
      receiver &&
      ts.isIdentifier(receiver) &&
      context.notifyAliases.has(receiver.text) &&
      NOTIFY_METHODS.has(expr.name.text)
    ) {
      return [expr.name.text];
    }
  }
  if (ts.isElementAccessExpression(expr)) {
    const receiver = unwrapExpression(expr.expression);
    if (receiver && ts.isIdentifier(receiver) && context.notifyAliases.has(receiver.text)) {
      return [...new Set(resolveMethodNames(expr.argumentExpression, context))];
    }
  }
  if (ts.isArrayLiteralExpression(expr) && expr.elements.length === 2) {
    return getNotifyMethods(expr.elements[1], context);
  }
  if (ts.isObjectLiteralExpression(expr)) {
    const fn = propertyValue(expr, 'fn');
    return fn ? getNotifyMethods(fn, context) : [];
  }
  return [];
}

function calleeName(node) {
  const expr = unwrapExpression(node);
  if (!expr) return null;
  if (ts.isIdentifier(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return null;
}

// Extracts `{ methods, messageNode, optionsNode }` from a `notify.*` / `notify[...]` call
// (direct, optional-chained, `.call`/`.apply`, or redux-saga `call`/`fork`/`spawn`/`apply`).
function extractNotifyCall(node, context) {
  const callee = unwrapExpression(node.expression);
  if (!callee) return null;

  const directMethods = getNotifyMethods(callee, context);
  if (directMethods.length) {
    return {
      methods: directMethods,
      messageNode: node.arguments[0],
      optionsNode: node.arguments[1],
    };
  }

  // `notify.warning.call(ctx, msg, opts)` / `notify.warning.apply(ctx, [msg, opts])`
  if (ts.isPropertyAccessExpression(callee)) {
    const targetMethods = getNotifyMethods(callee.expression, context);
    if (targetMethods.length && callee.name.text === 'call') {
      return {
        methods: targetMethods,
        messageNode: node.arguments[1],
        optionsNode: node.arguments[2],
      };
    }
    if (targetMethods.length && callee.name.text === 'apply') {
      const argList = unwrapExpression(node.arguments[1]);
      if (argList && ts.isArrayLiteralExpression(argList)) {
        return {
          methods: targetMethods,
          messageNode: argList.elements[0],
          optionsNode: argList.elements[1],
        };
      }
      return null;
    }
  }

  // Saga effects: `call(notify.warning, msg, opts)`, `fork(...)`, `spawn(...)`, `apply(notify, notify.warning, [msg, opts])`
  const name = calleeName(callee);
  if (name && CALL_EFFECTS.has(name) && node.arguments.length >= 2) {
    const effectMethods = getNotifyMethods(node.arguments[0], context);
    if (effectMethods.length) {
      return {
        methods: effectMethods,
        messageNode: node.arguments[1],
        optionsNode: node.arguments[2],
      };
    }
  }
  if (name === 'apply' && node.arguments.length >= 3) {
    const effectMethods = getNotifyMethods(node.arguments[1], context);
    const argList = unwrapExpression(node.arguments[2]);
    if (effectMethods.length && argList && ts.isArrayLiteralExpression(argList)) {
      return {
        methods: effectMethods,
        messageNode: argList.elements[0],
        optionsNode: argList.elements[1],
      };
    }
  }

  return null;
}

function resolveParaglideKey(callExpr, namespaces) {
  const callee = unwrapExpression(callExpr.expression);
  if (!callee) return null;
  if (ts.isPropertyAccessExpression(callee)) {
    const receiver = unwrapExpression(callee.expression);
    if (receiver && ts.isIdentifier(receiver) && namespaces.has(receiver.text)) {
      return callee.name.text;
    }
  }
  if (ts.isElementAccessExpression(callee)) {
    const receiver = unwrapExpression(callee.expression);
    const key = stringValue(callee.argumentExpression);
    if (receiver && ts.isIdentifier(receiver) && namespaces.has(receiver.text) && key) {
      return key;
    }
  }
  return null;
}

function combinePieces(lists) {
  let acc = [{ text: '', keys: [] }];
  for (const choices of lists) {
    const options = choices.length ? choices : [{ text: '', key: null }];
    const next = [];
    for (const prefix of acc) {
      for (const option of options) {
        const keys = option.key ? [...prefix.keys, option.key] : prefix.keys;
        next.push({ text: prefix.text + option.text, keys });
        if (next.length >= MAX_CANDIDATE_COMBINATIONS) break;
      }
      if (next.length >= MAX_CANDIDATE_COMBINATIONS) break;
    }
    acc = next;
  }
  return acc
    .filter((entry) => entry.text.length > 0)
    .map((entry) => ({
      text: entry.text,
      key: entry.keys.length === 1 ? entry.keys[0] : null,
    }));
}

function lookupBinding(identifier, context) {
  return context.references.get(identifier) ?? context.outerDeclarations?.get(identifier.text);
}

// Resolves all statically readable title strings reachable from `node`.
function resolveTitleCandidates(node, context, seen = new Set()) {
  const expr = unwrapExpression(node);
  if (!expr) return [];

  const literal = stringValue(expr);
  if (literal !== null) return [{ text: literal, key: null }];

  if (ts.isCallExpression(expr)) {
    const key = resolveParaglideKey(expr, context.namespaces);
    if (key && Object.hasOwn(context.messages, key) && typeof context.messages[key] === 'string') {
      return [{ text: context.messages[key], key }];
    }
    return [];
  }

  if (ts.isConditionalExpression(expr)) {
    return [
      ...resolveTitleCandidates(expr.whenTrue, context, seen),
      ...resolveTitleCandidates(expr.whenFalse, context, seen),
    ];
  }

  if (ts.isBinaryExpression(expr)) {
    const op = expr.operatorToken.kind;
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return [
        ...resolveTitleCandidates(expr.left, context, seen),
        ...resolveTitleCandidates(expr.right, context, seen),
      ];
    }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return resolveTitleCandidates(expr.right, context, seen);
    }
    if (op === ts.SyntaxKind.PlusToken) {
      const left = resolveTitleCandidates(expr.left, context, seen);
      const right = resolveTitleCandidates(expr.right, context, seen);
      if (!left.length && !right.length) return [];
      return combinePieces([left, right]);
    }
  }

  if (ts.isTemplateExpression(expr)) {
    const pieces = [[{ text: expr.head.text, key: null }]];
    for (const span of expr.templateSpans) {
      pieces.push(resolveTitleCandidates(span.expression, context, seen));
      if (span.literal.text) pieces.push([{ text: span.literal.text, key: null }]);
    }
    return combinePieces(pieces);
  }

  if (ts.isIdentifier(expr)) {
    const binding = lookupBinding(expr, context);
    if (!binding || seen.has(binding)) return [];
    const nextSeen = new Set(seen);
    nextSeen.add(binding);
    const out = [];
    for (const assigned of binding.expressions) {
      out.push(...resolveTitleCandidates(assigned, context, nextSeen));
    }
    return out;
  }

  return [];
}

function isAbsentValue(node) {
  const expr = unwrapExpression(node);
  if (!expr) return true;
  if (expr.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(expr) && expr.text === 'undefined') return true;
  const lit = stringValue(expr);
  return lit === '';
}

function hasActiveProperty(objectLiteral, name) {
  const prop = ownProperty(objectLiteral, name);
  if (!prop) return false;
  const value = propertyValue(objectLiteral, name);
  return value ? !isAbsentValue(value) : true;
}

function spreadContainsProperty(spreadExpr, names) {
  for (const name of names) {
    for (const object of findObjectLiterals(spreadExpr, name)) {
      if (hasActiveProperty(object, name)) return true;
    }
  }
  return false;
}

function inspectOptions(node, context, seen = new Set()) {
  const expr = unwrapExpression(node);
  if (!expr) return { hasDescription: false, hasAction: false };

  if (ts.isObjectLiteralExpression(expr)) {
    let hasDescription = hasActiveProperty(expr, 'description');
    let hasAction = hasActiveProperty(expr, 'action') || hasActiveProperty(expr, 'cancel');
    for (const prop of expr.properties) {
      if (!ts.isSpreadAssignment(prop)) continue;
      const spreadOpts = inspectOptions(prop.expression, context, seen);
      if (spreadOpts.hasAction) hasAction = true;
      if (spreadOpts.hasDescription) hasDescription = true;
      if (!hasAction && spreadContainsProperty(prop.expression, ['action', 'cancel'])) {
        hasAction = true;
      }
      if (!hasDescription && spreadContainsProperty(prop.expression, ['description'])) {
        hasDescription = true;
      }
    }
    return { hasDescription, hasAction };
  }

  if (ts.isConditionalExpression(expr)) {
    const whenTrue = inspectOptions(expr.whenTrue, context, seen);
    const whenFalse = inspectOptions(expr.whenFalse, context, seen);
    return {
      hasDescription: whenTrue.hasDescription && whenFalse.hasDescription,
      hasAction: whenTrue.hasAction || whenFalse.hasAction,
    };
  }

  if (ts.isCallExpression(expr)) {
    let hasDescription = false;
    let hasAction = false;
    for (const arg of expr.arguments) {
      const inner = inspectOptions(arg, context, seen);
      if (inner.hasDescription) hasDescription = true;
      if (inner.hasAction) hasAction = true;
    }
    return { hasDescription, hasAction };
  }

  if (ts.isIdentifier(expr)) {
    const binding = lookupBinding(expr, context);
    if (!binding || seen.has(binding)) return { hasDescription: false, hasAction: false };
    const nextSeen = new Set(seen);
    nextSeen.add(binding);
    let hasDescription = false;
    let hasAction = false;
    for (const assigned of binding.expressions) {
      const inner = inspectOptions(assigned, context, nextSeen);
      if (inner.hasDescription) hasDescription = true;
      if (inner.hasAction) hasAction = true;
    }
    return { hasDescription, hasAction };
  }

  return { hasDescription: false, hasAction: false };
}

function collectViolationsFromAst(sourceFile, filePath, context) {
  const violations = [];
  const seenAtCall = new Set();

  walk(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;
    const call = extractNotifyCall(node, context);
    if (!call || !call.messageNode) return;

    let titleNode = call.messageNode;
    if (call.methods.includes('error')) {
      const unwrapped = unwrapExpression(titleNode);
      if (
        unwrapped &&
        ts.isObjectLiteralExpression(unwrapped) &&
        ownProperty(unwrapped, 'message')
      ) {
        titleNode = propertyValue(unwrapped, 'message');
      }
    }
    if (!titleNode) return;

    const options = inspectOptions(call.optionsNode, context);
    const hasAction = options.hasAction || call.methods.includes('undoable');
    const hasDescription = options.hasDescription;
    const method = call.methods.includes('undoable') ? 'undoable' : call.methods[0];
    const budget = hasAction ? MAX_TITLE_WITH_ACTION_CHARS : MAX_TITLE_CHARS;
    const line = lineOf(node);

    for (const candidate of resolveTitleCandidates(titleNode, context)) {
      const text = candidate.text.trim();
      const length = charLength(text);
      if (length <= budget) continue;
      const dedupKey = `${line}\0${method}\0${candidate.key ?? ''}\0${text}`;
      if (seenAtCall.has(dedupKey)) continue;
      seenAtCall.add(dedupKey);
      violations.push({
        file: filePath,
        line,
        method,
        key: candidate.key,
        text,
        length,
        budget,
        hasDescription,
        hasAction,
      });
    }
  });

  return violations;
}

function buildMarkupNotifyPattern(aliases) {
  const escaped = [...aliases].map(escapeRegex).join('|');
  return new RegExp(
    `\\b(?:${escaped})\\s*(?:\\??\\.\\s*(?:warning|info|success|error|undoable)\\b|\\??\\[)`,
  );
}

function wrapSvelteMarkupTag(inner, leadingNewlines) {
  const trimmed = inner.trimStart();
  if (/^\.\.\./.test(trimmed)) {
    return `${leadingNewlines}({${inner}});`;
  }
  if (/^@const\b/.test(trimmed)) {
    return `${leadingNewlines}${inner.replace(/@const\b/, ' const')};`;
  }
  if (/^@(?:render|attach|html|debug)\b/.test(trimmed)) {
    return `${leadingNewlines}(${inner.replace(/@(?:render|attach|html|debug)\b/, ' ')});`;
  }
  if (/^#snippet\b/.test(trimmed)) {
    return `${leadingNewlines}${inner.replace(/^(\s*)#snippet\b/, '$1function')} {}`;
  }
  if (/^(?:#if|:else\s+if|#key|#await)\b/.test(trimmed)) {
    return `${leadingNewlines}(${inner.replace(/^(\s*)(?:#if|:else\s+if|#key|#await)\b/, '$1')});`;
  }
  return `${leadingNewlines}(${inner});`;
}

function scanSvelteMarkup(content, filePath, messages, namespaces, aliases, outerDeclarations) {
  const markup = svelteMarkupText(content);
  const markupPattern = buildMarkupNotifyPattern(aliases);
  if (!markupPattern.test(markup)) return { violations: [], parseError: null };

  const violations = [];
  for (let index = 0; index < markup.length; index++) {
    if (markup[index] !== '{') continue;
    const close = svelteTagEnd(markup, index);
    if (close === -1) {
      const line = markup.slice(0, index).split('\n').length;
      return {
        violations,
        parseError: { line, message: 'Unclosed `{` expression in Svelte markup' },
      };
    }
    const inner = markup.slice(index + 1, close);
    if (markupPattern.test(inner)) {
      const leadingNewlines = markup.slice(0, index).replace(/[^\n]/g, '');
      const snippet = wrapSvelteMarkupTag(inner, leadingNewlines);
      const source = parseSource(snippet, `${filePath}.markup.ts`);
      const error = parseErrors(source)[0];
      if (error) return { violations, parseError: error };
      const { references } = collectBindings(source);
      violations.push(
        ...collectViolationsFromAst(source, filePath, {
          messages,
          namespaces,
          notifyAliases: aliases,
          references,
          outerDeclarations,
        }),
      );
    }
    index = close;
  }

  return { violations, parseError: null };
}

// Scans one file and returns `{ violations, parseError }`.
export function scanFile(content, filePath, messages) {
  if (!CANDIDATE_PATTERN.test(content)) return { violations: [], parseError: null };
  const source = parseSource(content, filePath);
  const parseError = parseErrors(source)[0] ?? null;
  if (parseError) return { violations: [], parseError };

  const namespaces = paraglideNamespaces(source);
  const aliases = notifyAliases(source);
  const { root, references } = collectBindings(source);
  const violations = collectViolationsFromAst(source, filePath, {
    messages,
    namespaces,
    notifyAliases: aliases,
    references,
    outerDeclarations: undefined,
  });

  if (filePath.endsWith('.svelte')) {
    const markupResult = scanSvelteMarkup(
      content,
      filePath,
      messages,
      namespaces,
      aliases,
      root.declarations,
    );
    if (markupResult.parseError) return { violations, parseError: markupResult.parseError };
    violations.push(...markupResult.violations);
  }

  violations.sort((a, b) => a.line - b.line || compare(a.text, b.text));
  return { violations, parseError: null };
}

export function loadMessages(root = ROOT) {
  const filePath = path.join(root, MESSAGES_PATH);
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function collectSourceFiles(root = ROOT, directory = path.join(root, SCAN_ROOT)) {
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
  return files.sort((a, b) => compare(a.path, b.path));
}

export function scanFiles(files, messages) {
  const byFile = new Map();
  const unreadable = [];
  for (const file of files) {
    const filePath = normalize(file.path);
    if (!isScannedPath(filePath)) continue;
    const { violations, parseError } = scanFile(file.content, filePath, messages);
    if (parseError) unreadable.push({ file: filePath, ...parseError });
    if (violations.length) byFile.set(filePath, violations);
  }
  return { byFile, unreadable };
}

export function countByFile(byFile) {
  return new Map([...byFile].map(([file, violations]) => [file, violations.length]));
}

export function parseBaselineEntries(entries, label) {
  const baseline = new Map();
  for (const [relative, contents] of entries) {
    if (!relative.endsWith('.json')) {
      throw new Error(`${label}/${relative}: expected <source path>.json`);
    }
    let entry;
    try {
      entry = JSON.parse(contents);
    } catch (error) {
      throw new Error(`${label}/${relative}: ${error.message}`, { cause: error });
    }
    const keys = entry && typeof entry === 'object' ? Object.keys(entry) : [];
    if (keys.length !== 1 || !Number.isInteger(entry.count) || entry.count < 1) {
      throw new Error(`${label}/${relative}: expected { "count": <integer >= 1> }`);
    }
    baseline.set(relative.slice(0, -'.json'.length), entry.count);
  }
  return baseline;
}

export function loadBaseline(root = ROOT) {
  const dir = path.join(root, BASELINES_DIR);
  if (!fs.existsSync(dir)) return new Map();
  const entries = fs
    .readdirSync(dir, { recursive: true })
    .map(normalize)
    .filter((relative) => fs.statSync(path.join(dir, relative)).isFile())
    .map((relative) => [relative, fs.readFileSync(path.join(dir, relative), 'utf8')]);
  return parseBaselineEntries(entries, BASELINES_DIR);
}

export function writeBaseline(root, counts) {
  const dir = path.join(root, BASELINES_DIR);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [file, count] of [...counts].sort(([a], [b]) => compare(a, b))) {
    if (count < 1) continue;
    const target = path.join(dir, `${file}.json`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // Prettier's JSON layout, so a rewrite never fails format:check.
    fs.writeFileSync(target, `{ "count": ${count} }\n`);
  }
}

export function compareCounts(baseline, counts) {
  const files = [...new Set([...baseline.keys(), ...counts.keys()])].sort(compare);
  const grown = [];
  const shrunk = [];
  for (const file of files) {
    const allowed = baseline.get(file) ?? 0;
    const current = counts.get(file) ?? 0;
    if (current > allowed) grown.push({ file, allowed, current });
    else if (current < allowed) shrunk.push({ file, allowed, current });
  }
  return { grown, shrunk };
}

const git = (root, args) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 << 20,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

// The baseline as committed at `ref`, or `null` when this check did not yet exist there
// (so the PR introducing the check may establish its starting debt).
export function readCommittedBaseline(root, ref, scriptPath = SCRIPT_PATH) {
  const listing = git(root, ['ls-tree', '-r', '-z', ref, '--', BASELINES_DIR])
    .split('\0')
    .filter(Boolean);
  if (!listing.length) {
    const tracked = git(root, ['ls-tree', '--name-only', ref, '--', scriptPath]).trim();
    return tracked ? new Map() : null;
  }
  const blobs = listing.map((record) => {
    const tab = record.indexOf('\t');
    return { sha: record.slice(0, tab).split(' ')[2], file: record.slice(tab + 1) };
  });
  return parseBaselineEntries(
    blobs.map(({ sha, file }) => [
      file.slice(BASELINES_DIR.length + 1),
      git(root, ['cat-file', 'blob', sha]),
    ]),
    `${ref}:${BASELINES_DIR}`,
  );
}

export function readRenames(root, ref) {
  const fields = git(root, ['diff', '-M', '-z', '--name-status', '--diff-filter=R', ref, '--'])
    .split('\0')
    .filter(Boolean);
  const renames = new Map();
  for (let i = 0; i + 2 < fields.length; i += 3) renames.set(fields[i + 1], fields[i + 2]);
  return renames;
}

export function findBaselineGrowth(committed, checkedOut, renames = new Map()) {
  if (committed === null) return [];
  const moved = new Map();
  for (const [file, count] of committed) {
    const target = renames.get(file) ?? file;
    moved.set(target, (moved.get(target) ?? 0) + count);
  }
  return compareCounts(moved, checkedOut).grown;
}

export function formatViolation(v) {
  const source = v.key ? `m.${v.key}()` : 'string literal';
  const context = v.hasAction
    ? 'header row with action button'
    : v.hasDescription
      ? 'header row (has description)'
      : 'header row without description';
  const advice = !v.hasDescription
    ? 'split into a short title and `{ description: ... }`'
    : 'shorten the title to fit the 2-line header clamp';
  return `  ${v.file}:${v.line} notify.${v.method} (${source}, ${v.length} chars > ${v.budget}-char budget for ${context}) — ${advice}\n    "${v.text}"`;
}

export function checkToastTitleLength({ root = ROOT, update = false, files, messages } = {}) {
  const loadedMessages = messages ?? loadMessages(root);
  const scannedFiles = files ?? collectSourceFiles(root);
  const { byFile, unreadable } = scanFiles(scannedFiles, loadedMessages);
  const lines = [];
  let ok = true;

  if (unreadable.length) {
    ok = false;
    lines.push('Cannot parse, so toast titles there may be missed (fix the syntax error):');
    lines.push(...unreadable.map(({ file, line, message }) => `  ${file}:${line} ${message}`));
    return { ok, lines, byFile, unreadable, grown: [], shrunk: [], stale: [] };
  }

  const counts = countByFile(byFile);
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);

  if (update) {
    const before = loadBaseline(root);
    writeBaseline(root, counts);
    const { grown } = compareCounts(before, counts);
    let committed = null;
    try {
      committed = readCommittedBaseline(root, 'HEAD');
    } catch {
      // Not a git checkout: nothing to compare with.
    }
    lines.push(
      `Updated toast title baseline: ${total} known long title(s) in ${counts.size} file(s) (${BASELINES_DIR}/).`,
    );
    if (committed !== null) {
      for (const { file, allowed, current } of grown) {
        lines.push(`  Warning: ${file}: ${allowed} -> ${current}; CI rejects baseline growth.`);
      }
    }
    return { ok: true, lines, byFile, unreadable, grown, shrunk: [], stale: [] };
  }

  const compared = compareCounts(loadBaseline(root), counts);
  const { grown } = compared;
  const stale = compared.shrunk.filter(
    ({ file, current }) => current === 0 && !fs.existsSync(path.join(root, file)),
  );
  const shrunk = compared.shrunk.filter((entry) => !stale.includes(entry));

  for (const { file, allowed, current } of grown) {
    ok = false;
    lines.push(`${file}: ${current} oversized toast title(s), baseline allows ${allowed}:`);
    lines.push(...byFile.get(file).map(formatViolation));
  }

  if (shrunk.length) {
    ok = false;
    lines.push('Fewer oversized toast titles than the baseline records:');
    for (const { file, allowed, current } of shrunk) {
      lines.push(`  ${file}: ${allowed} -> ${current}`);
    }
    lines.push(`Lock in the reduction: ${UPDATE_COMMAND}`);
  }

  if (grown.length) {
    lines.push(
      '',
      `Toast titles clamp to 2 lines in Toast.svelte (budget: <= ${MAX_TITLE_CHARS} chars,`,
      `or <= ${MAX_TITLE_WITH_ACTION_CHARS} chars when an action/cancel button shares the header row).`,
      'Use a short title and move detailed copy into `{ description: ... }`.',
      `The baseline only tracks existing debt and may only shrink (${INCIDENTS.join(', ')}).`,
    );
  }

  if (!grown.length && !shrunk.length) {
    lines.push(
      `Toast title length check passed: ${total} baselined long title(s) in ${counts.size} file(s), none new.`,
    );
  }

  if (stale.length) {
    lines.push('Baseline entries for deleted files (not blocking here); remove them:');
    lines.push(...stale.map(({ file }) => `  ${BASELINES_DIR}/${file}.json`));
  }

  return { ok, lines, byFile, unreadable, grown, shrunk, stale };
}

export function parseArgs(args) {
  const argv = scriptArgs(args);
  let update = false;
  for (const arg of argv) {
    if (arg === '--update-baseline') update = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return { update };
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  const { ok, lines } = checkToastTitleLength(options);
  (ok ? console.log : console.error)(lines.join('\n'));
  return ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
