import { relativeFilename } from './design-system/common.js';
import { suppressedLines } from './lib/disable-directives.js';

/**
 * Requires every background worker (saga) that writes daemon settings to be scoped to
 * the active host administration context (`selectHostAdministrationContext` or the
 * stricter `selectPrincipalActionContext`), so switching hosts while a read-modify-write
 * or queued save is in flight cannot leak settings from Host A into Host B.
 *
 * Incident: intent-hq/cloudlands-fe#5425 (comment r4814738718) copied the boolean
 * `selectCanAdministerHost` guard from `agent-failure-group-saga.ts`. A boolean admin
 * check stays `true` when switching between two owned hosts and does not cancel in-flight
 * work or discard queued actions.
 *
 * Detected settings writes:
 * - `<client>.settings.{update,updateSnapshot,reset,updateUserRule,setUserPreferences,
 *   setProviderSettings,setMcpServers,setBackgroundAgentSettings}` called directly or
 *   through redux-saga effects (`call`, `fork`, `spawn`, `apply`);
 * - `updateSettings` imported from `live-settings-client` (direct or saga effect);
 * - `backendRequest('settings.update' | 'settings.reset', ...)` or `.request(...)`.
 *
 * A write is accepted when ANY of these holds:
 * 1. The file is listed in `parentScopedFiles` — its saga is mounted exclusively inside
 *    a host-admin-scoped parent (`settingsHydrationSaga` or `hostOwnerServicesSaga`),
 *    verified by `eslint-rules/require-host-scoped-settings-write.test.js`.
 * 2. The write is lifetime-scoped in the same file: reachable exclusively from a
 *    `takeLatestFromSelector(selectHostAdministrationContext | selectPrincipalActionContext,
 *    handler)` callback, and not also called from an unscoped function in the file.
 * 3. The write is guarded in the same function by a fresh context comparison (`===` / `!==`
 *    against `selectHostAdministrationContext` or `selectPrincipalActionContext`, directly
 *    or via a synchronous-selector local predicate helper) with no suspending `yield` or
 *    `await` between the check and the write (nor across a loop iteration). A bare truthy
 *    check or boolean `selectCanAdministerHost` check is not accepted.
 *
 * Ratchet: the `baseline` option maps each legacy file to its count of unscoped writes;
 * the first `count` in source order are tolerated and counts may only shrink
 * (`eslint-rules/require-host-scoped-settings-write.test.js`).
 */

const RULE_NAME = 'require-host-scoped-settings-write';

const MESSAGE =
  'Background settings writes must be scoped to the active host administration context ' +
  'so switching hosts cannot leak an in-flight read-modify-write or queued save across ' +
  'machines (cloudlands-fe#5425). Either compose this saga inside settingsHydrationSaga ' +
  '(src/store/renderer/slices/settings-events/sagas/settings-hydration-saga.ts) or ' +
  'hostOwnerServicesSaga (src/store/renderer/slices/principal/sagas/host-owner-services-saga.ts) ' +
  'and list it in hostScopedSettingsSagaFiles in eslint.config.js, scope its lifetime with ' +
  'takeLatestFromSelector(selectHostAdministrationContext, ...) (see setup-scripts-saga.ts), ' +
  'or capture selectHostAdministrationContext.effect() before async work and verify it still ' +
  'matches immediately before writing (see agent-failure-group-saga.ts). A boolean ' +
  'selectCanAdministerHost check alone stays true across owned hosts.';

const HOST_CONTEXT_SELECTORS = new Set([
  'selectHostAdministrationContext',
  'selectPrincipalActionContext',
]);

const SETTINGS_WRITE_METHODS = new Set([
  'update',
  'updateSnapshot',
  'reset',
  'updateUserRule',
  'setUserPreferences',
  'setProviderSettings',
  'setMcpServers',
  'setBackgroundAgentSettings',
]);

const RAW_SETTINGS_WRITE_RPCS = new Set(['settings.update', 'settings.reset']);
const SAGA_CALL_EFFECTS = new Set(['call', 'fork', 'spawn', 'apply']);
const SAGA_EFFECT_SOURCES = new Set(['typed-redux-saga', 'redux-saga/effects']);
const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);
const EXIT_TYPES = new Set([
  'ReturnStatement',
  'ThrowStatement',
  'ContinueStatement',
  'BreakStatement',
]);
const LOOP_TYPES = new Set([
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
]);

function unwrap(node) {
  let current = node;
  while (
    current?.type === 'ChainExpression' ||
    current?.type === 'TSAsExpression' ||
    current?.type === 'TSNonNullExpression' ||
    current?.type === 'TSSatisfiesExpression' ||
    current?.type === 'TSTypeAssertion'
  ) {
    current = current.expression;
  }
  return current;
}

function staticString(node) {
  const target = unwrap(node);
  if (target?.type === 'Literal' && typeof target.value === 'string') return target.value;
  if (target?.type === 'TemplateLiteral' && target.expressions.length === 0) {
    return target.quasis[0].value.cooked;
  }
  return null;
}

function memberName(node) {
  const target = unwrap(node);
  if (target?.type !== 'MemberExpression') return null;
  if (!target.computed && target.property.type === 'Identifier') return target.property.name;
  return staticString(target.property);
}

function enclosingFunction(node) {
  let current = node.parent;
  while (current && !FUNCTION_TYPES.has(current.type)) current = current.parent;
  return current ?? null;
}

function alwaysExits(statement) {
  if (EXIT_TYPES.has(statement?.type)) return true;
  return statement?.type === 'BlockStatement' && alwaysExits(statement.body.at(-1));
}

function isTrivialComparisonTarget(node) {
  const target = unwrap(node);
  if (!target) return true;
  if (target.type === 'Literal') {
    return target.value === null || typeof target.value === 'boolean' || target.value === '';
  }
  return target.type === 'Identifier' && target.name === 'undefined';
}

function later(a, b) {
  if (a == null) return b;
  if (b == null) return a;
  return a >= b ? a : b;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require background sagas that write daemon settings to be scoped to selectHostAdministrationContext (or selectPrincipalActionContext).',
    },
    schema: [
      {
        type: 'object',
        properties: {
          baseline: {
            type: 'object',
            additionalProperties: { type: 'integer', minimum: 1 },
          },
          parentScopedFiles: {
            type: 'array',
            items: { type: 'string', minLength: 1 },
            uniqueItems: true,
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      unscopedSettingsWrite: MESSAGE,
    },
  },

  create(context) {
    const { sourceCode } = context;
    const relative = relativeFilename(context);
    const options = context.options[0] ?? {};
    if (options.parentScopedFiles?.includes(relative)) return {};

    const allowed = options.baseline?.[relative] ?? 0;
    const suppressed = suppressedLines(sourceCode, RULE_NAME);

    const allFunctions = new Set();
    const parentFn = new Map();
    const childFns = new Map();
    const callEdges = new Map();
    const scopedRoots = new Set();
    const detachedRoots = new Set();
    const writeCalls = [];

    const variableOf = (identifier) => {
      for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const variable = scope.set.get(identifier.name);
        if (variable) return variable;
      }
      return null;
    };

    const importOf = (identifier) => {
      const def = variableOf(identifier)?.defs[0];
      if (def?.type !== 'ImportBinding') return null;
      const decl = def.parent;
      if (decl.importKind === 'type' || def.node.importKind === 'type') return null;
      const source = decl.source.value;
      if (def.node.type === 'ImportSpecifier') {
        return { source, imported: def.node.imported.name ?? def.node.imported.value, ns: false };
      }
      if (def.node.type === 'ImportNamespaceSpecifier') {
        return { source, imported: null, ns: true };
      }
      return { source, imported: 'default', ns: false };
    };

    const declarationOf = (identifier) => {
      const def = variableOf(identifier)?.defs[0];
      if (!def) return null;
      if (def.type === 'FunctionName') return def.node;
      if (def.type === 'Variable') {
        const init = unwrap(def.node.init);
        return init && FUNCTION_TYPES.has(init.type) ? init : null;
      }
      return null;
    };

    const isHostContextSelector = (node) => {
      const target = unwrap(node);
      if (target?.type === 'Identifier') {
        const imp = importOf(target);
        return (
          imp !== null &&
          !imp.ns &&
          /principal-selectors(?:\.[jt]s)?$/.test(imp.source) &&
          HOST_CONTEXT_SELECTORS.has(imp.imported)
        );
      }
      if (target?.type === 'MemberExpression' && target.object.type === 'Identifier') {
        const imp = importOf(target.object);
        return (
          imp !== null &&
          imp.ns &&
          /principal-selectors(?:\.[jt]s)?$/.test(imp.source) &&
          HOST_CONTEXT_SELECTORS.has(memberName(target))
        );
      }
      return false;
    };

    const isLiveUpdateSettings = (node) => {
      const target = unwrap(node);
      if (target?.type === 'Identifier') {
        const imp = importOf(target);
        return (
          imp !== null &&
          !imp.ns &&
          /live-settings-client(?:\.[jt]s)?$/.test(imp.source) &&
          imp.imported === 'updateSettings'
        );
      }
      if (target?.type === 'MemberExpression' && target.object.type === 'Identifier') {
        const imp = importOf(target.object);
        return (
          imp !== null &&
          imp.ns &&
          /live-settings-client(?:\.[jt]s)?$/.test(imp.source) &&
          memberName(target) === 'updateSettings'
        );
      }
      return false;
    };

    const sagaEffectName = (node) => {
      const target = unwrap(node);
      if (target?.type === 'Identifier') {
        const imp = importOf(target);
        if (imp) {
          return !imp.ns && SAGA_EFFECT_SOURCES.has(imp.source) ? imp.imported : null;
        }
        return variableOf(target) ? null : target.name;
      }
      if (target?.type === 'MemberExpression' && target.object.type === 'Identifier') {
        const imp = importOf(target.object);
        if (imp?.ns && SAGA_EFFECT_SOURCES.has(imp.source)) return memberName(target);
      }
      return null;
    };

    const isTakeLatestFromSelector = (node) => {
      const target = unwrap(node);
      if (target?.type === 'Identifier') {
        const imp = importOf(target);
        if (imp) return !imp.ns && imp.imported === 'takeLatestFromSelector';
        return !variableOf(target) && target.name === 'takeLatestFromSelector';
      }
      return memberName(target) === 'takeLatestFromSelector';
    };

    const isSettingsMemberWrite = (node) => {
      const target = unwrap(node);
      if (target?.type !== 'MemberExpression') return false;
      if (!SETTINGS_WRITE_METHODS.has(memberName(target))) return false;
      return memberName(target.object) === 'settings';
    };

    const isBackendRequestRef = (node) => {
      const target = unwrap(node);
      if (target?.type === 'Identifier') {
        const imp = importOf(target);
        if (imp) return !imp.ns && imp.imported === 'backendRequest';
        return !variableOf(target) && target.name === 'backendRequest';
      }
      return false;
    };

    const isSettingsWriteCall = (node) => {
      const callee = unwrap(node.callee);
      if (isSettingsMemberWrite(callee) || isLiveUpdateSettings(callee)) return true;
      if (
        (isBackendRequestRef(callee) || memberName(callee) === 'request') &&
        RAW_SETTINGS_WRITE_RPCS.has(staticString(node.arguments[0]))
      ) {
        return true;
      }

      const effect = sagaEffectName(callee);
      if (!effect || !SAGA_CALL_EFFECTS.has(effect)) return false;

      if (effect === 'apply') {
        return isSettingsMemberWrite(node.arguments[1]);
      }

      const first = unwrap(node.arguments[0]);
      if (!first) return false;
      if (isSettingsMemberWrite(first) || isLiveUpdateSettings(first)) return true;
      if (first.type === 'ArrayExpression' && first.elements.length >= 2) {
        return isSettingsMemberWrite(first.elements[1]);
      }
      if (first.type === 'ObjectExpression') {
        const fnProp = first.properties.find(
          (prop) =>
            prop.type === 'Property' &&
            !prop.computed &&
            prop.key.type === 'Identifier' &&
            prop.key.name === 'fn',
        );
        if (fnProp && isSettingsMemberWrite(fnProp.value)) return true;
      }
      if (
        isBackendRequestRef(first) &&
        RAW_SETTINGS_WRITE_RPCS.has(staticString(node.arguments[1]))
      ) {
        return true;
      }
      return false;
    };

    // `<hostCtx>.effect()`, `<hostCtx>.select(...)`, `select(<hostCtx>.select)`, or `yield* ...`.
    const isHostContextRead = (node) => {
      let target = unwrap(node);
      if (target?.type === 'YieldExpression') target = unwrap(target.argument);
      if (target?.type !== 'CallExpression') return false;
      const callee = unwrap(target.callee);
      const method = memberName(callee);
      if ((method === 'effect' || method === 'select') && isHostContextSelector(callee.object)) {
        return true;
      }
      if (sagaEffectName(callee) === 'select') {
        const arg = unwrap(target.arguments[0]);
        if (isHostContextSelector(arg)) return true;
        if (memberName(arg) === 'select' && isHostContextSelector(arg.object)) return true;
      }
      return false;
    };

    const predicateHelperCache = new Map();

    // A synchronous selector effect does not suspend across ticks/host switches.
    const isSyncSelectorYieldArg = (arg) => {
      const target = unwrap(arg);
      if (target?.type !== 'CallExpression') return false;
      const callee = unwrap(target.callee);
      if (sagaEffectName(callee) === 'select') return true;
      if (memberName(callee) === 'effect') {
        const obj = unwrap(callee.object);
        const name = obj?.type === 'Identifier' ? obj.name : memberName(obj);
        if (name && /^select[A-Z]/.test(name)) return true;
      }
      if (callee?.type === 'Identifier') {
        const decl = declarationOf(callee);
        if (decl && isHostContextPredicateHelper(decl)) return true;
      }
      return false;
    };

    const isSuspendingNode = (node) => {
      if (node.type === 'AwaitExpression') return true;
      if (node.type === 'ForOfStatement' && node.await) return true;
      if (node.type === 'YieldExpression') return !isSyncSelectorYieldArg(node.argument);
      return false;
    };

    const isFalsyReturnArg = (node) => {
      if (!node) return true;
      const target = unwrap(node);
      if (target?.type === 'Literal') {
        return (
          target.value === false ||
          target.value === null ||
          target.value === '' ||
          target.value === 0
        );
      }
      return target?.type === 'Identifier' && target.name === 'undefined';
    };

    // True when `expr` can only evaluate truthy if a fresh host-context read equals a
    // non-trivial captured context value. Rejects `!==`, non-null checks, and `true || ...`.
    const expressionProvesHostMatch = (expr, localReads) => {
      const target = unwrap(expr);
      if (!target) return false;
      if (target.type === 'BinaryExpression' && ['===', '=='].includes(target.operator)) {
        if (isTrivialComparisonTarget(target.left) || isTrivialComparisonTarget(target.right)) {
          return false;
        }
        return (
          freshContextReadEnd(target.left, localReads) !== null ||
          freshContextReadEnd(target.right, localReads) !== null
        );
      }
      if (target.type === 'LogicalExpression' && target.operator === '&&') {
        return (
          expressionProvesHostMatch(target.left, localReads) ||
          expressionProvesHostMatch(target.right, localReads)
        );
      }
      if (target.type === 'LogicalExpression' && target.operator === '||') {
        return (
          expressionProvesHostMatch(target.left, localReads) &&
          expressionProvesHostMatch(target.right, localReads)
        );
      }
      if (target.type === 'ConditionalExpression') {
        const consOk =
          isFalsyReturnArg(target.consequent) ||
          expressionProvesHostMatch(target.consequent, localReads);
        const altOk =
          isFalsyReturnArg(target.alternate) ||
          expressionProvesHostMatch(target.alternate, localReads);
        return (
          consOk &&
          altOk &&
          (expressionProvesHostMatch(target.consequent, localReads) ||
            expressionProvesHostMatch(target.alternate, localReads))
        );
      }
      return false;
    };

    // A local generator/function helper whose truthy return paths all synchronously prove
    // equality with a non-trivial captured host context (e.g. `stillTargets` in
    // workspace-share-saga.ts) without suspending on async effects.
    const isHostContextPredicateHelper = (fnNode) => {
      if (predicateHelperCache.has(fnNode)) return predicateHelperCache.get(fnNode);
      predicateHelperCache.set(fnNode, false);
      let suspends = false;
      const returns = [];
      const reassigned = new Set();
      const visit = (node) => {
        if (node !== fnNode && FUNCTION_TYPES.has(node.type)) return;
        if (isSuspendingNode(node)) {
          suspends = true;
          return;
        }
        if (node.type === 'ReturnStatement') returns.push(node);
        if (node.type === 'AssignmentExpression' && node.left.type === 'Identifier') {
          reassigned.add(node.left.name);
        }
        for (const key of sourceCode.visitorKeys[node.type] ?? []) {
          const value = node[key];
          for (const child of Array.isArray(value) ? value : [value]) {
            if (child && typeof child.type === 'string') visit(child);
          }
        }
      };
      visit(fnNode.body);
      if (suspends) return false;

      let result;
      if (fnNode.body.type !== 'BlockStatement') {
        result = expressionProvesHostMatch(fnNode.body, new Map());
      } else {
        const localReads = new Map();
        for (const statement of fnNode.body.body) {
          if (statement.type !== 'VariableDeclaration') continue;
          for (const decl of statement.declarations) {
            if (
              decl.id.type === 'Identifier' &&
              !reassigned.has(decl.id.name) &&
              decl.init &&
              isHostContextRead(decl.init)
            ) {
              localReads.set(decl.id.name, decl.init.range[1]);
            }
          }
        }
        let hasProvingReturn = false;
        let allReturnsValid = returns.length > 0;
        for (const ret of returns) {
          if (isFalsyReturnArg(ret.argument)) continue;
          if (expressionProvesHostMatch(ret.argument, localReads)) {
            hasProvingReturn = true;
          } else {
            allReturnsValid = false;
            break;
          }
        }
        result = hasProvingReturn && allReturnsValid;
      }
      predicateHelperCache.set(fnNode, result);
      return result;
    };

    const isPredicateHelperCall = (node) => {
      let target = unwrap(node);
      if (target?.type === 'YieldExpression') target = unwrap(target.argument);
      if (target?.type !== 'CallExpression') return false;
      const callee = unwrap(target.callee);
      if (callee?.type === 'Identifier') {
        const decl = declarationOf(callee);
        return Boolean(decl && isHostContextPredicateHelper(decl));
      }
      if (sagaEffectName(callee) === 'call') {
        const first = unwrap(target.arguments[0]);
        if (first?.type === 'Identifier') {
          const decl = declarationOf(first);
          return Boolean(decl && isHostContextPredicateHelper(decl));
        }
      }
      return false;
    };

    const suspendsBetween = (fn, start, callNode) => {
      const callYield =
        callNode.parent?.type === 'YieldExpression' && callNode.parent.argument === callNode
          ? callNode.parent
          : null;
      const visit = (node) => {
        if (node !== fn && FUNCTION_TYPES.has(node.type)) return false;
        if (
          node !== callYield &&
          isSuspendingNode(node) &&
          node.range[0] >= start &&
          node.range[1] <= callNode.range[1] &&
          (node.range[1] <= callNode.range[0] || node.range[0] >= callNode.range[0])
        ) {
          return true;
        }
        for (const key of sourceCode.visitorKeys[node.type] ?? []) {
          const value = node[key];
          for (const child of Array.isArray(value) ? value : [value]) {
            if (child && typeof child.type === 'string' && visit(child)) return true;
          }
        }
        return false;
      };
      return visit(fn);
    };

    const suspendsWithin = (root) => {
      const visit = (node) => {
        if (FUNCTION_TYPES.has(node.type)) return false;
        if (isSuspendingNode(node)) return true;
        for (const key of sourceCode.visitorKeys[node.type] ?? []) {
          const value = node[key];
          for (const child of Array.isArray(value) ? value : [value]) {
            if (child && typeof child.type === 'string' && visit(child)) return true;
          }
        }
        return false;
      };
      return visit(root);
    };

    // Return the range-end timestamp of the fresh host-context read inside a comparison
    // expression, or null if not a fresh host-context read.
    const freshContextReadEnd = (node, localReads) => {
      const target = unwrap(node);
      if (isHostContextRead(target)) return target.range[1];
      if (target?.type === 'Identifier' && localReads.has(target.name)) {
        return localReads.get(target.name);
      }
      return null;
    };

    // Comparison test that is TRUE when the active host context no longer matches.
    const mismatchCheckEnd = (node, localReads) => {
      const test = unwrap(node);
      if (test?.type === 'BinaryExpression' && ['!==', '!='].includes(test.operator)) {
        if (isTrivialComparisonTarget(test.left) || isTrivialComparisonTarget(test.right)) {
          return null;
        }
        return later(
          freshContextReadEnd(test.left, localReads),
          freshContextReadEnd(test.right, localReads),
        );
      }
      if (test?.type === 'UnaryExpression' && test.operator === '!') {
        return isPredicateHelperCall(test.argument) ? test.argument.range[1] : null;
      }
      if (test?.type === 'BinaryExpression' && ['===', '=='].includes(test.operator)) {
        const [call, other] = isPredicateHelperCall(test.left)
          ? [test.left, unwrap(test.right)]
          : [test.right, unwrap(test.left)];
        if (isPredicateHelperCall(call) && other?.type === 'Literal' && other.value === false) {
          return call.range[1];
        }
      }
      if (test?.type === 'LogicalExpression' && test.operator === '||') {
        return later(
          mismatchCheckEnd(test.left, localReads),
          mismatchCheckEnd(test.right, localReads),
        );
      }
      return null;
    };

    // Comparison test that is TRUE when the active host context still matches.
    const matchCheckEnd = (node, localReads) => {
      const test = unwrap(node);
      if (test?.type === 'BinaryExpression' && ['===', '=='].includes(test.operator)) {
        if (isTrivialComparisonTarget(test.left) || isTrivialComparisonTarget(test.right)) {
          return null;
        }
        return later(
          freshContextReadEnd(test.left, localReads),
          freshContextReadEnd(test.right, localReads),
        );
      }
      if (isPredicateHelperCall(test)) return test.range[1];
      if (test?.type === 'LogicalExpression' && test.operator === '&&') {
        return later(matchCheckEnd(test.left, localReads), matchCheckEnd(test.right, localReads));
      }
      return null;
    };

    const recordLocalReads = (statement, localReads) => {
      if (statement.type === 'VariableDeclaration') {
        for (const decl of statement.declarations) {
          if (decl.id.type === 'Identifier' && decl.init && isHostContextRead(decl.init)) {
            localReads.set(decl.id.name, decl.init.range[1]);
          }
        }
      }
    };

    const isWriteGuarded = (callNode) => {
      const fn = enclosingFunction(callNode);
      if (!fn) return false;
      const checkEnds = [];
      const loops = [];
      const chain = [];
      let child = callNode;
      for (let node = callNode.parent; node && node !== fn; node = node.parent) {
        chain.push([node, child]);
        child = node;
      }
      // Walk outermost-to-innermost so local variable bindings are visible to inner blocks.
      const localReads = new Map();
      for (const [node, nextChild] of chain.reverse()) {
        if (node.type === 'BlockStatement') {
          for (const statement of node.body) {
            if (statement === nextChild) break;
            recordLocalReads(statement, localReads);
            if (statement.type === 'IfStatement' && alwaysExits(statement.consequent)) {
              const end = mismatchCheckEnd(statement.test, localReads);
              if (end !== null) checkEnds.push(end);
            }
          }
        }
        if (node.type === 'IfStatement' && node.consequent === nextChild) {
          const end = matchCheckEnd(node.test, localReads);
          if (end !== null) checkEnds.push(end);
        }
        if (LOOP_TYPES.has(node.type)) loops.push(node);
      }
      return checkEnds.some(
        (end) =>
          !suspendsBetween(fn, end, callNode) &&
          !loops.some((loop) => loop.range[0] >= end && suspendsWithin(loop)),
      );
    };

    const addEdge = (from, to) => {
      if (!from || !to || from === to) return;
      let targets = callEdges.get(from);
      if (!targets) {
        targets = new Set();
        callEdges.set(from, targets);
      }
      targets.add(to);
    };

    const registerFunction = (node) => {
      allFunctions.add(node);
      const parent = enclosingFunction(node);
      parentFn.set(node, parent);
      if (parent) {
        let children = childFns.get(parent);
        if (!children) {
          children = new Set();
          childFns.set(parent, children);
        }
        children.add(node);
      }
    };

    const resolveFn = (node) => {
      const target = unwrap(node);
      if (!target) return null;
      if (FUNCTION_TYPES.has(target.type)) return target;
      if (target.type === 'Identifier') return declarationOf(target);
      return null;
    };

    const collectReferencedFns = (node, out) => {
      const target = unwrap(node);
      if (!target) return;
      if (FUNCTION_TYPES.has(target.type)) {
        out.push(target);
        return;
      }
      if (target.type === 'Identifier') {
        const decl = declarationOf(target);
        if (decl) out.push(decl);
        return;
      }
      if (target.type === 'ArrayExpression') {
        for (const el of target.elements) collectReferencedFns(el, out);
        return;
      }
      if (target.type === 'ObjectExpression') {
        const fnProp = target.properties.find(
          (prop) =>
            prop.type === 'Property' &&
            !prop.computed &&
            prop.key.type === 'Identifier' &&
            prop.key.name === 'fn',
        );
        if (fnProp) collectReferencedFns(fnProp.value, out);
      }
    };

    // Named function declarations and variable-initialized helpers do not execute just
    // because their enclosing function runs; only explicit references/calls run them.
    const isNamedHelperDeclaration = (fnNode) =>
      fnNode.type === 'FunctionDeclaration' ||
      (fnNode.parent?.type === 'VariableDeclarator' && unwrap(fnNode.parent.init) === fnNode);

    return {
      FunctionDeclaration: registerFunction,
      FunctionExpression: registerFunction,
      ArrowFunctionExpression: registerFunction,
      CallExpression(node) {
        if (isSettingsWriteCall(node)) {
          writeCalls.push(node);
        }

        const callee = unwrap(node.callee);
        if (isTakeLatestFromSelector(callee) && isHostContextSelector(node.arguments[0])) {
          const handler = resolveFn(node.arguments[1]);
          if (handler) scopedRoots.add(handler);
          return;
        }

        // `spawn(...)` launches a detached task that survives parent cancellation, so it
        // must not inherit host-scoped lifetime from an enclosing takeLatestFromSelector.
        if (sagaEffectName(callee) === 'spawn') {
          const spawned = [];
          for (const arg of node.arguments) collectReferencedFns(arg, spawned);
          for (const target of spawned) detachedRoots.add(target);
          return;
        }

        const caller = enclosingFunction(node);
        if (!caller) return;
        const targets = [];
        collectReferencedFns(callee, targets);
        for (const arg of node.arguments) collectReferencedFns(arg, targets);
        for (const target of targets) addEdge(caller, target);
      },
      'Program:exit'() {
        if (!writeCalls.length) return;

        const propagate = (seeds, { unscopedPass = false } = {}) => {
          const visited = new Set(seeds);
          const queue = [...seeds];
          while (queue.length) {
            const current = queue.pop();
            for (const next of callEdges.get(current) ?? []) {
              if (visited.has(next)) continue;
              visited.add(next);
              queue.push(next);
            }
            for (const next of childFns.get(current) ?? []) {
              if (unscopedPass && (scopedRoots.has(next) || isNamedHelperDeclaration(next))) {
                continue;
              }
              if (detachedRoots.has(next) && !unscopedPass) continue;
              if (visited.has(next)) continue;
              visited.add(next);
              queue.push(next);
            }
          }
          return visited;
        };

        const scopedReachable = propagate(scopedRoots);
        const unscopedRoots = new Set([
          ...[...allFunctions].filter(
            (fn) => parentFn.get(fn) === null && !scopedReachable.has(fn),
          ),
          ...detachedRoots,
        ]);
        const unscopedReachable = propagate(unscopedRoots, {
          unscopedPass: true,
        });

        const isLifetimeScoped = (callNode) => {
          const fn = enclosingFunction(callNode);
          return Boolean(fn && scopedReachable.has(fn) && !unscopedReachable.has(fn));
        };

        let seen = 0;
        for (const node of writeCalls) {
          if (isLifetimeScoped(node) || isWriteGuarded(node)) continue;
          if (!suppressed(node.loc.start.line)) {
            seen += 1;
            if (seen <= allowed) continue;
          }
          context.report({ node, messageId: 'unscopedSettingsWrite' });
        }
      },
    };
  },
};
