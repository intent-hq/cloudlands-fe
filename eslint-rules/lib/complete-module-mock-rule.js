import path from 'node:path';
import { relativeFilename } from '../design-system/common.js';
import { suppressedLines } from './disable-directives.js';

/**
 * Builds a rule that rejects a hand-written `vi.mock` / `vi.doMock` factory for one
 * module, or for every module a pattern matches. A hand-written factory lists only the exports its test needed on the day it
 * was written, so it breaks when the code under test imports the next export.
 *
 * Allowed factories return a complete module:
 *
 * - the real (or aliased shared) module, through the factory's `importOriginal` or
 *   `vi.importActual(<the mocked module>)`;
 * - a call to one of `completeFactories`, or a value named one of `completeNames`;
 * - an object whose first property spreads one of these, before its own overrides;
 * - with `completeProperties` (`{ <export>: [<factory>, ...] }`), an object that sets
 *   every listed export to a complete value, directly or through a getter, or that
 *   spreads a complete module first and sets no listed export to anything else; a later
 *   spread that may set a listed export must itself be complete. A complete value is a
 *   call of one of the export's factories, `Object.assign(<complete value>, ...)`, or
 *   `<owner>.<export>` where the owner is a complete module or a call of one of
 *   `propertyOwners`. `moduleBuilders` (`{ <factory>: [<export>, ...] }`) names calls
 *   that build such an object from their arguments, in order. Conditional values
 *   (`a ?? b`, `c ? a : b`) are not followed.
 *
 * Automock (`vi.mock(path)`) and `vi.mock(path, { spy: true })` are allowed too. Values
 * are followed through `await`, TypeScript wrappers and never-reassigned `const` aliases
 * only; a factory the rule cannot read is reported, and so is a block-bodied factory
 * whose last statement is not a `return`.
 *
 * Ratchet: the `baseline` option maps each file that already had hand-written factories
 * to its count; the first `count` in source order are tolerated and every further one is
 * reported.
 *
 * `target` is package-relative without extension (`src/lib/...`), a bare specifier
 * such as `$app/navigation`, or a RegExp over such paths; `$lib/`, `$store/` and
 * relative paths are resolved before comparison.
 *
 * `autofix` lets `eslint --fix` rewrite an arrow factory whose returns are all object
 * literals:
 *
 * - `true` spreads the real module first:
 *   `async (importOriginal) => ({ ...(await importOriginal()), ... })` (typed with
 *   `typeof import(<path>)` in TypeScript). Use it only for modules that load under
 *   test: the fix makes the real module load.
 * - `{ module, factory }` passes each object to a shared fake instead:
 *   `async () => (await import('<module, relative to the test>')).<factory>({ ... })`.
 *   `module` is package-relative without extension, and `factory` must be one of
 *   `completeFactories`. Use it when the real module's exports must not reach the mock.
 *   The fix adds no `importOriginal` call, but keeps any the factory already makes (for
 *   example to reuse an error class), so the real module may still load.
 */
export function createCompleteModuleMockRule({
  ruleName,
  description,
  message,
  target,
  completeFactories = [],
  completeNames = [],
  completeProperties = {},
  moduleBuilders = {},
  propertyOwners = [],
  autofix = false,
}) {
  const factories = new Set(completeFactories);
  if (autofix && autofix !== true && !factories.has(autofix.factory)) {
    throw new Error(
      `${ruleName}: autofix.factory ${autofix.factory} must be one of completeFactories, ` +
        'or the fixed factory is still reported',
    );
  }
  const names = new Set(completeNames);
  const propertyFactories = new Map(
    Object.entries(completeProperties).map(([key, list]) => [key, new Set(list)]),
  );
  const owners = new Set(propertyOwners);
  const isTarget =
    typeof target === 'string' ? (module) => module === target : (module) => target.test(module);

  return {
    meta: {
      type: 'problem',
      docs: { description },
      ...(autofix && { fixable: 'code' }),
      schema: [
        {
          type: 'object',
          properties: {
            // Package-relative test file → number of hand-written factories it may keep.
            baseline: {
              type: 'object',
              additionalProperties: { type: 'integer', minimum: 1 },
            },
          },
          additionalProperties: false,
        },
      ],
      messages: {
        handRolled: message,
      },
    },

    create(context) {
      const { sourceCode } = context;
      const file = relativeFilename(context);
      const allowed = context.options[0]?.baseline?.[file] ?? 0;
      const suppressed = suppressedLines(sourceCode, ruleName);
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

      // The function or never-reassigned const initializer `identifier` names in this file.
      function definitionOf(identifier) {
        const binding = variable(identifier);
        const definition = binding?.defs[0];
        if (!definition || binding.references.some((ref) => ref.isWrite() && !ref.init)) {
          return null;
        }
        if (definition.type === 'FunctionName') return definition.node;
        if (
          definition.type === 'Variable' &&
          definition.parent.kind === 'const' &&
          definition.node.id.type === 'Identifier'
        ) {
          return unwrap(definition.node.init);
        }
        return null;
      }

      function isImportOriginal(node, factory) {
        const param = factory.params[0];
        return (
          node?.type === 'Identifier' &&
          param?.type === 'Identifier' &&
          variable(node) !== null &&
          variable(node) === variable(param)
        );
      }

      // Whether `node` evaluates to the complete `module`.
      function isComplete(node, factory, module, seen = new Set()) {
        node = unwrap(node);
        if (!node || seen.has(node)) return false;
        seen = new Set(seen).add(node);
        switch (node.type) {
          case 'AwaitExpression':
            return isComplete(node.argument, factory, module, seen);
          case 'MemberExpression':
            return names.has(propertyName(node));
          case 'Identifier': {
            if (names.has(node.name)) return true;
            const definition = definitionOf(node);
            return definition !== null && isComplete(definition, factory, module, seen);
          }
          case 'CallExpression': {
            // A helper is complete only when called; the bare function is not a module.
            const callee = unwrap(node.callee);
            const name = callee.type === 'Identifier' ? callee.name : propertyName(callee);
            if (factories.has(name)) return true;
            if (propertyFactories.size > 0 && Object.hasOwn(moduleBuilders, name)) {
              return [...propertyFactories.keys()].every((key) => {
                const index = moduleBuilders[name].indexOf(key);
                return (
                  index !== -1 && isCompleteProperty(node.arguments[index], key, factory, module)
                );
              });
            }
            if (isImportOriginal(callee, factory)) return true;
            return isViCall(node, ['importActual']) && modulePath(node.arguments[0]) === module;
          }
          case 'ObjectExpression': {
            // The complete module must come first: spread later, it replaces the test's
            // own overrides.
            const [first] = node.properties;
            const spreadsComplete =
              first?.type === 'SpreadElement' && isComplete(first.argument, factory, module, seen);
            if (propertyFactories.size === 0) return spreadsComplete;
            return [...propertyFactories.keys()].every((key) => {
              const index = node.properties.findLastIndex(
                (candidate) =>
                  candidate.type === 'Property' &&
                  candidate.kind !== 'set' &&
                  keyName(candidate) === key,
              );
              // A later spread can replace the export with its own value.
              const later = node.properties.slice(index === -1 ? 1 : index + 1);
              if (
                later.some(
                  (candidate) =>
                    candidate.type === 'SpreadElement' &&
                    mayReplace(candidate.argument, key, factory, module, seen),
                )
              ) {
                return false;
              }
              if (index === -1) return spreadsComplete;
              const property = node.properties[index];
              if (property.kind !== 'get') {
                return isCompleteProperty(property.value, key, factory, module);
              }
              const values = returnValues(property.value);
              return (
                values !== null &&
                values.length > 0 &&
                values.every((value) => isCompleteProperty(value, key, factory, module))
              );
            });
          }
          default:
            return false;
        }
      }

      // Whether a spread of `node` may set `key` to something other than a complete value.
      function mayReplace(node, key, factory, module, seen) {
        node = unwrap(node);
        if (node?.type === 'ObjectExpression') {
          return node.properties.some((property) =>
            property.type === 'SpreadElement'
              ? mayReplace(property.argument, key, factory, module, seen)
              : keyName(property) === key,
          );
        }
        return !isComplete(node, factory, module, seen);
      }

      // Whether `node` is a complete value for the `completeProperties` export `key`.
      function isCompleteProperty(node, key, factory, module, seen = new Set()) {
        node = unwrap(node);
        if (!node || seen.has(node)) return false;
        seen = new Set(seen).add(node);
        switch (node.type) {
          case 'AwaitExpression':
            return isCompleteProperty(node.argument, key, factory, module, seen);
          case 'Identifier': {
            const definition = definitionOf(node);
            return (
              definition !== null && isCompleteProperty(definition, key, factory, module, seen)
            );
          }
          case 'MemberExpression':
            return propertyName(node) === key && isOwner(node.object, factory, module, seen);
          case 'CallExpression': {
            const callee = unwrap(node.callee);
            // Object.assign returns its (complete) target with extra members.
            if (
              callee.type === 'MemberExpression' &&
              callee.object.type === 'Identifier' &&
              callee.object.name === 'Object' &&
              propertyName(callee) === 'assign'
            ) {
              return isCompleteProperty(node.arguments[0], key, factory, module, seen);
            }
            const name = callee.type === 'Identifier' ? callee.name : propertyName(callee);
            return propertyFactories.get(key).has(name);
          }
          default:
            return false;
        }
      }

      // Whether `node` holds complete values under every `completeProperties` export.
      function isOwner(node, factory, module, seen) {
        node = unwrap(node);
        if (!node || seen.has(node)) return false;
        if (node.type === 'AwaitExpression') return isOwner(node.argument, factory, module, seen);
        if (node.type === 'Identifier') {
          const definition = definitionOf(node);
          if (
            definition !== null &&
            isOwner(definition, factory, module, new Set(seen).add(node))
          ) {
            return true;
          }
        }
        if (node.type === 'CallExpression') {
          const callee = unwrap(node.callee);
          const name = callee.type === 'Identifier' ? callee.name : propertyName(callee);
          if (owners.has(name)) return true;
        }
        return isComplete(node, factory, module, seen);
      }

      function returnsCompleteModule(factory, module) {
        if (factory?.type === 'Identifier') factory = definitionOf(factory);
        if (!FUNCTIONS.has(factory?.type)) return false;
        // A block body that can run off its end returns undefined, not a module.
        const values = returnValues(factory);
        return (
          values !== null &&
          values.length > 0 &&
          values.every((value) => isComplete(value, factory, module))
        );
      }

      // The factory's own return values, or null when a block body can run off its end.
      function returnValues(factory) {
        if (factory.body.type !== 'BlockStatement') return [factory.body];
        if (factory.body.body.at(-1)?.type !== 'ReturnStatement') return null;
        return returns
          .filter(
            (statement) =>
              sourceCode.getAncestors(statement).findLast((node) => FUNCTIONS.has(node.type)) ===
              factory,
          )
          .map((statement) => statement.argument);
      }

      // Completes every object an arrow factory returns, by `autofix` mode.
      function fixer(mock, module) {
        const factory = unwrap(mock.arguments[1]);
        // `async` would break a declared return type.
        if (
          factory?.type !== 'ArrowFunctionExpression' ||
          factory.typeParameters ||
          factory.returnType
        ) {
          return null;
        }
        const objects = returnValues(factory)?.map(unwrap);
        if (!objects?.length || objects.some((node) => node?.type !== 'ObjectExpression')) {
          return null;
        }
        // A complete spread after the overrides still replaces them; moving it changes what
        // the test sees, so leave that to a person.
        if (
          objects.some((object) =>
            object.properties.some(
              (property) =>
                property.type === 'SpreadElement' && isComplete(property.argument, factory, module),
            ),
          )
        ) {
          return null;
        }
        return autofix === true
          ? spreadFixer(mock, factory, objects)
          : fakeFixer(factory, objects, autofix);
      }

      // Passes every returned object to the shared fake `factory` exported by `module`.
      function fakeFixer(factory, objects, { module, factory: fakeFactory }) {
        if (file.startsWith('<') || file.startsWith('..') || path.isAbsolute(file)) return null;
        let specifier = path.posix.relative(path.posix.dirname(file), module);
        if (!specifier.startsWith('.')) specifier = `./${specifier}`;
        const callee = `(await import('${specifier}')).${fakeFactory}`;

        return (fix) => {
          const fixes = [];
          if (!factory.async) fixes.push(fix.insertTextBefore(factory, 'async '));
          for (const object of objects) {
            const call = `${callee}(${sourceCode.getText(object)})`;
            const open = sourceCode.getTokenBefore(object);
            const close = sourceCode.getTokenAfter(object);
            // The parentheses an expression body needs around an object literal go too.
            if (
              object === factory.body &&
              open.value === '(' &&
              close.value === ')' &&
              sourceCode.getCommentsBefore(object).length === 0 &&
              sourceCode.getCommentsAfter(object).length === 0
            ) {
              fixes.push(fix.replaceTextRange([open.range[0], close.range[1]], call));
            } else {
              fixes.push(fix.replaceText(object, call));
            }
          }
          return fixes;
        };
      }

      // Spreads the real module first into every returned object.
      function spreadFixer(mock, factory, objects) {
        // A typed parameter may not be generic.
        const [param] = factory.params;
        if (
          factory.params.length > 1 ||
          (param && (param.type !== 'Identifier' || param.typeAnnotation))
        ) {
          return null;
        }
        const name = param?.name ?? 'importOriginal';
        const scope = sourceCode.getScope(factory);
        if (
          declaresInside(scope, name) ||
          (!param && scope.through.some((ref) => ref.identifier.name === name))
        ) {
          return null;
        }
        let specifier = unwrap(mock.arguments[0]);
        if (specifier?.type === 'ImportExpression') specifier = specifier.source;
        const typed = /\.[cm]?tsx?$/.test(context.filename)
          ? `<typeof import('${literal(specifier).replace(/\.[cm]?[jt]s$/, '')}')>`
          : '';
        const spread = `...(await ${name}${typed}())`;

        return (fix) => {
          const fixes = [];
          if (!factory.async) fixes.push(fix.insertTextBefore(factory, 'async '));
          if (!param)
            fixes.push(
              fix.insertTextAfter(
                sourceCode.getFirstToken(factory, { skip: factory.async ? 1 : 0 }),
                name,
              ),
            );
          for (const object of objects) {
            const open = sourceCode.getFirstToken(object);
            const [first] = object.properties;
            if (!first) {
              fixes.push(
                sourceCode.getCommentsInside(object).length === 0
                  ? fix.replaceText(object, `{ ${spread} }`)
                  : fix.insertTextAfter(open, ` ${spread},`),
              );
            } else if (first.loc.start.line === open.loc.end.line) {
              fixes.push(fix.insertTextAfter(open, ` ${spread},`));
            } else {
              // Above the first property's own leading comment, which stays with it.
              const start = sourceCode.getCommentsBefore(first)[0] ?? first;
              const indent = sourceCode.lines[start.loc.start.line - 1].match(/^\s*/)[0];
              fixes.push(fix.insertTextBefore(start, `${spread},\n${indent}`));
            }
          }
          return fixes;
        };
      }

      function isAllowed(mock, module) {
        const factory = unwrap(mock.arguments[1]);
        // Automock and `{ spy: true }` keep every export of the module.
        if (!factory || factory.type === 'ObjectExpression') return true;
        return returnsCompleteModule(factory, module);
      }

      return {
        CallExpression(node) {
          if (isViCall(node, ['mock', 'doMock'])) mocks.push(node);
        },
        ReturnStatement(node) {
          returns.push(node);
        },
        'Program:exit'() {
          let seen = 0;
          for (const mock of mocks) {
            const module = modulePath(mock.arguments[0]);
            if (module === null || !isTarget(module) || isAllowed(mock, module)) continue;
            // A disabled site still gets its report, so ESLint counts the directive as
            // used, but it does not use up the baseline allowance.
            if (!suppressed(mock.loc.start.line)) {
              seen += 1;
              if (seen <= allowed) continue;
            }
            context.report({
              node: mock,
              messageId: 'handRolled',
              fix: autofix ? fixer(mock, module) : null,
            });
          }
        },
      };
    },
  };
}

// svelte.config.js kit.alias entries that map `$name/` to `src/name/`.
const SOURCE_ALIASES = ['lib', 'store'];
const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration']);
const WRAPPERS = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
  'TSNonNullExpression',
  'ChainExpression',
]);

// Whether `name` is declared, other than as the factory's own parameter, in `scope` or
// any scope nested in it: the inserted spread would call that binding instead.
function declaresInside(scope, name) {
  const declared = scope.set.get(name);
  if (declared?.defs.some((definition) => definition.type !== 'Parameter')) return true;
  return scope.childScopes.some((child) => child.set.has(name) || declaresInside(child, name));
}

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
  return node.computed ? literal(node.property) : node.property?.name;
}

function isViCall(node, methods) {
  const callee = node?.type === 'CallExpression' ? unwrap(node.callee) : null;
  return (
    callee?.type === 'MemberExpression' &&
    ['vi', 'vitest'].includes(callee.object.name) &&
    methods.includes(propertyName(callee))
  );
}
