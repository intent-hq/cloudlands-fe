// Calling `workspaceClient.create` (or `appClient.workspaces.create`) directly
// creates a workspace without seeding its starting panel layout via
// `bootstrapNewWorkspaceLayout`, so its Spec opens empty instead of deferring
// until first write (cloudlands-fe#5180, cloudlands-fe#5426).
//
// `createWorkspaceWithLayout` in
// `src/store/renderer/slices/workspace/sagas/create-workspace-saga.ts` wraps
// `workspaceClient.create` and seeds the layout for both normal and
// `launch-failed` creates. This rule rejects direct accesses, destructuring,
// and redux-saga string-method invocations of `workspaceClient.create` and
// `appClient.workspaces.create` everywhere outside that saga and the client.

const SAGA_CALL_EFFECTS = new Set(['call', 'fork', 'spawn']);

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

/**
 * Returns the forbidden create target label when `node` refers to
 * `workspaceClient` or `appClient.workspaces`, else null.
 */
function createTargetLabel(node) {
  const expr = unwrap(node);
  if (!expr) return null;
  if (expr.type === 'Identifier' && expr.name === 'workspaceClient') {
    return 'workspaceClient.create';
  }
  if (expr.type === 'MemberExpression' && propertyName(expr) === 'workspaces') {
    const obj = unwrap(expr.object);
    if (obj?.type === 'Identifier' && obj.name === 'appClient') {
      return 'appClient.workspaces.create';
    }
  }
  return null;
}

function findCreateDestructureProperty(pattern) {
  if (pattern?.type !== 'ObjectPattern') return null;
  for (const prop of pattern.properties) {
    if (patternPropertyName(prop) === 'create') return prop;
  }
  return null;
}

function sagaStringCreateTarget(callExpr) {
  const callee = unwrap(callExpr.callee);
  if (callee?.type !== 'Identifier') return null;
  if (callee.name === 'apply') {
    const target = createTargetLabel(callExpr.arguments[0]);
    if (target && staticString(callExpr.arguments[1]) === 'create') return target;
    return null;
  }
  if (!SAGA_CALL_EFFECTS.has(callee.name)) return null;
  const first = unwrap(callExpr.arguments[0]);
  if (!first) return null;
  if (first.type === 'ArrayExpression' && first.elements.length >= 2) {
    const target = createTargetLabel(first.elements[0]);
    if (target && staticString(first.elements[1]) === 'create') return target;
    return null;
  }
  if (first.type === 'ObjectExpression') {
    let contextNode = null;
    let fnNode = null;
    for (const prop of first.properties) {
      if (prop.type !== 'Property') continue;
      const key =
        !prop.computed && prop.key.type === 'Identifier' ? prop.key.name : staticString(prop.key);
      if (key === 'context') contextNode = prop.value;
      if (key === 'fn') fnNode = prop.value;
    }
    const target = createTargetLabel(contextNode);
    if (target && staticString(fnNode) === 'create') return target;
  }
  return null;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow direct workspaceClient.create / appClient.workspaces.create outside createWorkspaceWithLayout so every created workspace seeds its starting panel layout.',
    },
    schema: [],
    messages: {
      directWorkspaceCreate:
        'Do not use `{{target}}` directly — it skips `bootstrapNewWorkspaceLayout` and leaves the new workspace opening an empty Spec pane (cloudlands-fe#5426). ' +
        'Call `createWorkspaceWithLayout` from `$store/renderer/slices/workspace/sagas/create-workspace-saga` instead.',
    },
  },
  create(context) {
    function report(node, target) {
      context.report({
        node,
        messageId: 'directWorkspaceCreate',
        data: { target },
      });
    }

    return {
      MemberExpression(node) {
        if (propertyName(node) !== 'create') return;
        const target = createTargetLabel(node.object);
        if (target) report(node, target);
      },
      VariableDeclarator(node) {
        const target = createTargetLabel(node.init);
        if (!target) return;
        const prop = findCreateDestructureProperty(node.id);
        if (prop) report(prop, target);
      },
      AssignmentExpression(node) {
        const target = createTargetLabel(node.right);
        if (!target) return;
        const prop = findCreateDestructureProperty(node.left);
        if (prop) report(prop, target);
      },
      CallExpression(node) {
        const target = sagaStringCreateTarget(node);
        if (target) report(node, target);
      },
    };
  },
};
