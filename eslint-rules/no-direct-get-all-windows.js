// Direct `BrowserWindow.getAllWindows()` calls include hidden internal helper
// windows (offscreen renders, hidden background browser hosts, hidden print
// windows), so callers that hand-filter windows miss newly added helper
// windows (cloudlands-fe#6257).
//
// Route user-facing window lookups through `getAppWindows()` in
// `src/main/offscreen-window.ts` (and `isNonAppWindow()` for
// `browser-window-created` / `browser-window-focus` listeners). Only the
// explicit allowlist of low-level lifecycle / transport modules in
// `eslint.config.js` may enumerate raw Electron windows.

const WRAPPER_TYPES = new Set([
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'ParenthesizedExpression',
  'ChainExpression',
]);

function unwrap(node) {
  let current = node;
  while (current && WRAPPER_TYPES.has(current.type)) current = current.expression;
  return current;
}

function staticString(node) {
  const value = unwrap(node);
  if (!value) return null;
  if (value.type === 'Literal' && typeof value.value === 'string') return value.value;
  if (value.type === 'TemplateLiteral' && value.expressions.length === 0) {
    return value.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

function propertyName(node) {
  if (!node) return null;
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (node.computed) return staticString(node.property);
  return null;
}

function patternPropertyName(prop) {
  if (prop.type !== 'Property') return null;
  if (!prop.computed && prop.key.type === 'Identifier') return prop.key.name;
  return staticString(prop.key);
}

function isElectronRequireCall(node) {
  const expr = unwrap(node);
  if (!expr || expr.type !== 'CallExpression') return false;
  const callee = unwrap(expr.callee);
  return (
    callee?.type === 'Identifier' &&
    callee.name === 'require' &&
    expr.arguments.length === 1 &&
    staticString(expr.arguments[0]) === 'electron'
  );
}

function findGetAllWindowsProperty(pattern) {
  if (pattern?.type !== 'ObjectPattern') return null;
  for (const prop of pattern.properties) {
    if (patternPropertyName(prop) === 'getAllWindows') return prop;
  }
  return null;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow direct BrowserWindow.getAllWindows() calls outside the explicit allowlist so user-facing lookups route through getAppWindows().',
    },
    schema: [],
    messages: {
      directGetAllWindows:
        'Do not use `BrowserWindow.getAllWindows()` directly — it includes hidden helper windows (offscreen renders, background browser hosts, hidden print windows; cloudlands-fe#6257). ' +
        'Use `getAppWindows()` from `src/main/offscreen-window.ts` instead (or add genuinely low-level window-lifecycle modules to `directGetAllWindowsAllowedFiles` in `eslint.config.js`).',
    },
  },
  create(context) {
    const browserWindowNames = new Set();
    const electronNamespaces = new Set();
    let shadowedByNonElectronImport = false;

    function isBrowserWindowTarget(node) {
      const expr = unwrap(node);
      if (!expr) return false;
      if (expr.type === 'Identifier') {
        if (browserWindowNames.has(expr.name)) return true;
        return expr.name === 'BrowserWindow' && !shadowedByNonElectronImport;
      }
      if (expr.type === 'MemberExpression' && propertyName(expr) === 'BrowserWindow') {
        const obj = unwrap(expr.object);
        if (obj?.type === 'Identifier' && electronNamespaces.has(obj.name)) return true;
        if (isElectronRequireCall(obj)) return true;
      }
      return false;
    }

    function report(node) {
      context.report({
        node,
        messageId: 'directGetAllWindows',
      });
    }

    return {
      ImportDeclaration(node) {
        if (node.importKind === 'type') return;
        const source = staticString(node.source);
        for (const specifier of node.specifiers) {
          if (specifier.importKind === 'type') continue;
          if (source === 'electron') {
            if (specifier.type === 'ImportNamespaceSpecifier') {
              electronNamespaces.add(specifier.local.name);
            } else if (
              specifier.type === 'ImportSpecifier' &&
              specifier.imported.type === 'Identifier' &&
              specifier.imported.name === 'BrowserWindow'
            ) {
              browserWindowNames.add(specifier.local.name);
            } else if (specifier.type === 'ImportDefaultSpecifier') {
              electronNamespaces.add(specifier.local.name);
            }
          } else if (specifier.local.name === 'BrowserWindow') {
            shadowedByNonElectronImport = true;
          }
        }
      },
      VariableDeclarator(node) {
        if (isElectronRequireCall(node.init)) {
          if (node.id.type === 'Identifier') {
            electronNamespaces.add(node.id.name);
          } else if (node.id.type === 'ObjectPattern') {
            for (const prop of node.id.properties) {
              if (
                patternPropertyName(prop) === 'BrowserWindow' &&
                prop.value.type === 'Identifier'
              ) {
                browserWindowNames.add(prop.value.name);
              }
            }
          }
        }
        if (isBrowserWindowTarget(node.init)) {
          const prop = findGetAllWindowsProperty(node.id);
          if (prop) report(prop);
        }
      },
      AssignmentExpression(node) {
        if (!isBrowserWindowTarget(node.right)) return;
        const prop = findGetAllWindowsProperty(node.left);
        if (prop) report(prop);
      },
      MemberExpression(node) {
        if (propertyName(node) !== 'getAllWindows') return;
        if (isBrowserWindowTarget(node.object)) report(node);
      },
    };
  },
};
