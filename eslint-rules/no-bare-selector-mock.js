import path from 'node:path';
import { relativeFilename } from './design-system/common.js';
import { suppressedLines } from './lib/disable-directives.js';

// Every store selector module under store slices or features, at any depth.
const SELECTOR_MODULE = /^src\/(?:store\/renderer\/slices|features)\/.+-selectors$/;
const SELECTOR_EXPORT = /^select[A-Z]/;
const SOURCE_ALIASES = ['lib', 'store', 'features'];
const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration']);
const WRAPPERS = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
  'TSNonNullExpression',
  'ChainExpression',
]);

/**
 * Rejects bare-function `select*` overrides in `vi.mock` / `vi.doMock` factories for
 * store selector modules (`src/store/renderer/slices/...-selectors` and
 * `src/features/...-selectors`):
 *
 *   vi.mock('$store/renderer/slices/provider-settings/provider-settings-selectors', async (importOriginal) => ({
 *     ...(await importOriginal()),
 *     selectEnabledProviders: () => mocks.readable({}),
 *   }));
 *
 * Real selectors created by `store.createSelector` expose both the callable Svelte
 * readable stream and `.select` / `.withStore` / `.effect`. A bare-function override
 * strips `.select`, so composing another selector from it crashes unrelated tests
 * (cloudlands-fe#5741 broke 11 test files with `selectEnabledProviders.select is not a
 * function`).
 *
 * Use `createMockSelector` from
 * `src/store/renderer/utils/test-helpers/selector-runtime.ts`, `store.createSelector`,
 * or `Object.assign(fn, { select })`.
 *
 * Pre-existing bare overrides are tracked in a shrink-only per-file baseline under
 * `eslint-rules/baselines/no-bare-selector-mock/`. Counts may only shrink
 * (`eslint-rules/no-bare-selector-mock.test.js`).
 */
const RULE_NAME = 'no-bare-selector-mock';

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow bare-function select* overrides in mocked store selector modules without .select',
    },
    schema: [
      {
        type: 'object',
        properties: {
          // Package-relative test file → number of legacy bare selector overrides tolerated.
          baseline: {
            type: 'object',
            additionalProperties: { type: 'integer', minimum: 1 },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      bareSelector:
        'Do not mock store selector `{{name}}` as a bare function: it strips `.select` and crashes any selector that composes it (cloudlands-fe#5741 broke 11 test files). Wrap it with `createMockSelector` from `$store/renderer/utils/test-helpers/selector-runtime` (or `Object.assign(fn, { select })`).',
    },
  },

  create(context) {
    const { sourceCode } = context;
    const file = relativeFilename(context);
    const allowed = context.options[0]?.baseline?.[file] ?? 0;
    const suppressed = suppressedLines(sourceCode, RULE_NAME);
    const mocks = [];
    const returns = [];

    function modulePath(node) {
      node = unwrap(node);
      if (node?.type === 'ImportExpression') node = node.source;
      let value = literal(node);
      if (typeof value !== 'string') return null;
      const alias = SOURCE_ALIASES.find((prefix) => value.startsWith(`$${prefix}/`));
      if (alias) value = `src/${value.slice(1)}`;
      else if (value.startsWith('.')) value = path.posix.join(path.posix.dirname(file), value);
      return value.replace(/\.[cm]?[jt]s$/, '');
    }

    function variable(identifier) {
      for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
        const found = scope.set.get(identifier.name);
        if (found) return found;
      }
      return null;
    }

    function immutableDefinition(identifier) {
      const binding = variable(identifier);
      const definition = binding?.defs[0];
      if (!definition || binding.references.some((ref) => ref.isWrite() && !ref.init)) {
        return null;
      }
      if (definition.type === 'FunctionName') return { binding, node: definition.node, kind: 'fn' };
      if (
        definition.type === 'Variable' &&
        definition.parent.kind === 'const' &&
        definition.node.id.type === 'Identifier'
      ) {
        return { binding, node: unwrap(definition.node.init), kind: 'const' };
      }
      return null;
    }

    function objectAssignMaySetSelect(args) {
      return args.some((arg) => {
        const unwrapped = unwrap(arg);
        if (unwrapped?.type !== 'ObjectExpression') return true;
        return unwrapped.properties.some(
          (prop) =>
            prop.type === 'SpreadElement' || (prop.kind !== 'set' && keyName(prop) === 'select'),
        );
      });
    }

    function attachesSelect(binding) {
      return binding.references.some((ref) => {
        const id = ref.identifier;
        const parent = id.parent;
        if (
          parent?.type === 'MemberExpression' &&
          parent.object === id &&
          propertyName(parent) === 'select' &&
          parent.parent?.type === 'AssignmentExpression' &&
          parent.parent.left === parent
        ) {
          return true;
        }
        if (
          parent?.type === 'CallExpression' &&
          isObjectMethodCall(parent, 'assign') &&
          parent.arguments[0] === id &&
          objectAssignMaySetSelect(parent.arguments.slice(1))
        ) {
          return true;
        }
        if (
          parent?.type === 'CallExpression' &&
          isObjectMethodCall(parent, 'defineProperty') &&
          parent.arguments[0] === id &&
          literal(parent.arguments[1]) === 'select'
        ) {
          return true;
        }
        return false;
      });
    }

    function isViFnChain(node) {
      node = unwrap(node);
      if (node?.type !== 'CallExpression') return false;
      if (isViCall(node, ['fn'])) return true;
      const callee = unwrap(node.callee);
      return (
        callee?.type === 'MemberExpression' &&
        /^mock[A-Z]/.test(propertyName(callee) ?? '') &&
        isViFnChain(callee.object)
      );
    }

    function isBareFunctionOrSpy(node, seen = new Set()) {
      node = unwrap(node);
      if (!node || seen.has(node)) return false;
      seen = new Set(seen).add(node);
      if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') {
        return true;
      }
      if (node.type === 'CallExpression') {
        if (isViFnChain(node)) return true;
        if (isObjectMethodCall(node, 'assign') && node.arguments.length >= 1) {
          return (
            isBareFunctionOrSpy(node.arguments[0], seen) &&
            !objectAssignMaySetSelect(node.arguments.slice(1))
          );
        }
        return false;
      }
      if (node.type === 'Identifier') {
        const def = immutableDefinition(node);
        if (!def || attachesSelect(def.binding)) return false;
        if (def.kind === 'fn') return true;
        return isBareFunctionOrSpy(def.node, seen);
      }
      return false;
    }

    function returnValues(factory) {
      if (factory.body.type !== 'BlockStatement') return [factory.body];
      return returns
        .filter(
          (statement) =>
            sourceCode.getAncestors(statement).findLast((node) => FUNCTIONS.has(node.type)) ===
            factory,
        )
        .map((statement) => statement.argument);
    }

    function collectOverrideObjects(node, seen = new Set()) {
      node = unwrap(node);
      if (!node || seen.has(node)) return [];
      seen = new Set(seen).add(node);
      if (node.type === 'AwaitExpression') return collectOverrideObjects(node.argument, seen);
      if (node.type === 'ObjectExpression') return [node];
      if (node.type === 'Identifier') {
        const def = immutableDefinition(node);
        return def?.kind === 'const' ? collectOverrideObjects(def.node, seen) : [];
      }
      if (node.type === 'CallExpression') {
        if (isObjectMethodCall(node, 'assign')) {
          return node.arguments.flatMap((arg) => collectOverrideObjects(arg, seen));
        }
        const callee = unwrap(node.callee);
        const name = callee?.type === 'Identifier' ? callee.name : propertyName(callee);
        if (name === 'withRealSelectors' && node.arguments.length >= 2) {
          return collectOverrideObjects(node.arguments[1], seen);
        }
      }
      return [];
    }

    function inspectMock(mock, findings) {
      const module = modulePath(mock.arguments[0]);
      if (module === null || !SELECTOR_MODULE.test(module)) return;
      let factory = unwrap(mock.arguments[1]);
      if (!factory || factory.type === 'ObjectExpression') return;
      if (factory.type === 'Identifier') factory = immutableDefinition(factory)?.node ?? null;
      if (!FUNCTIONS.has(factory?.type)) return;
      for (const returned of returnValues(factory)) {
        for (const object of collectOverrideObjects(returned)) {
          for (const prop of object.properties) {
            if (prop.type !== 'Property' || prop.kind !== 'init') continue;
            const name = keyName(prop);
            if (typeof name !== 'string' || !SELECTOR_EXPORT.test(name)) continue;
            if (isBareFunctionOrSpy(prop.value)) {
              findings.push({ node: prop, name });
            }
          }
        }
      }
    }

    return {
      CallExpression(node) {
        if (isViCall(node, ['mock', 'doMock'])) mocks.push(node);
      },
      ReturnStatement(node) {
        returns.push(node);
      },
      'Program:exit'() {
        const findings = [];
        for (const mock of mocks) inspectMock(mock, findings);
        findings.sort((left, right) => left.node.range[0] - right.node.range[0]);
        let seen = 0;
        for (const { node, name } of findings) {
          // A disabled site still gets its report, so ESLint counts the directive as
          // used, but it does not use up the baseline allowance.
          if (!suppressed(node.loc.start.line)) {
            seen += 1;
            if (seen <= allowed) continue;
          }
          context.report({
            node,
            messageId: 'bareSelector',
            data: { name },
          });
        }
      },
    };
  },
};

function unwrap(node) {
  while (node && WRAPPERS.has(node.type)) node = node.expression;
  return node;
}

function literal(node) {
  if (node?.type === 'Literal') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  return null;
}

function keyName(property) {
  return property.computed ? literal(property.key) : (property.key.name ?? property.key.value);
}

function propertyName(node) {
  return node?.computed ? literal(node.property) : node?.property?.name;
}

function isViCall(node, methods) {
  const callee = node?.type === 'CallExpression' ? unwrap(node.callee) : null;
  return (
    callee?.type === 'MemberExpression' &&
    ['vi', 'vitest'].includes(callee.object.name) &&
    methods.includes(propertyName(callee))
  );
}

function isObjectMethodCall(node, method) {
  const callee = node?.type === 'CallExpression' ? unwrap(node.callee) : null;
  return (
    callee?.type === 'MemberExpression' &&
    callee.object?.type === 'Identifier' &&
    callee.object.name === 'Object' &&
    propertyName(callee) === method
  );
}
