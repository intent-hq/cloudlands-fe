import path from 'node:path';
import { relativeFilename, svelteElementName } from './common.js';

const PORTAL_CANONICAL_PATH = 'src/lib/components/ui/Portal.svelte';
const VALID_LAYERS = new Set([
  'chrome',
  'connection-overlay',
  'toast',
  'popover',
  'popover-submenu',
  'modal',
  'lightbox',
  'tooltip',
  'drag-overlay',
]);
const VALID_LAYERS_LIST = [...VALID_LAYERS].join('|');

function isPortalImport(source, filename) {
  if (typeof source !== 'string') return false;
  if (source === '$lib/components/ui/Portal.svelte') return true;
  if (!source.startsWith('.')) return false;
  if (!filename || filename.startsWith('<')) {
    return /(?:^|\/)Portal\.svelte$/.test(source);
  }
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(filename), source));
  return resolved === PORTAL_CANONICAL_PATH;
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require semantic `layer` tokens on Portal instead of raw numeric zIndex values',
    },
    schema: [],
    messages: {
      rawZIndex: `Use \`<Portal layer="${VALID_LAYERS_LIST}">\` instead — /sandbox/popovers`,
      invalidLayer: `Use \`layer="${VALID_LAYERS_LIST}"\` instead — /sandbox/popovers`,
    },
  },
  create(context) {
    const filename = relativeFilename(context);
    if (filename && !filename.startsWith('<') && !filename.endsWith('.svelte')) return {};
    const portalNames = new Set();

    return {
      ImportDeclaration(node) {
        if (!isPortalImport(node.source.value, filename)) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportDefaultSpecifier') {
            portalNames.add(specifier.local.name);
          }
        }
      },
      SvelteElement(node) {
        const name = svelteElementName(node);
        if (!portalNames.has(name)) return;

        for (const attr of node.startTag.attributes) {
          if (attr.type === 'SvelteShorthandAttribute') {
            if (attr.key?.name === 'zIndex') {
              context.report({ node: attr, messageId: 'rawZIndex' });
            }
            continue;
          }
          if (attr.type !== 'SvelteAttribute') continue;

          if (attr.key?.name === 'zIndex') {
            context.report({ node: attr, messageId: 'rawZIndex' });
            continue;
          }

          if (attr.key?.name !== 'layer' || attr.value.length !== 1) continue;
          const val = attr.value[0];
          if (val.type === 'SvelteLiteral') {
            if (!VALID_LAYERS.has(val.value)) {
              context.report({ node: attr, messageId: 'invalidLayer' });
            }
            continue;
          }
          if (val.type !== 'SvelteMustacheTag') continue;
          const expr = val.expression;
          if (expr.type === 'Literal') {
            if (typeof expr.value !== 'string' || !VALID_LAYERS.has(expr.value)) {
              context.report({ node: attr, messageId: 'invalidLayer' });
            }
          } else if (expr.type === 'TemplateLiteral' && expr.expressions.length === 0) {
            if (!VALID_LAYERS.has(expr.quasis[0]?.value?.cooked)) {
              context.report({ node: attr, messageId: 'invalidLayer' });
            }
          } else if (
            expr.type === 'UnaryExpression' &&
            expr.argument?.type === 'Literal' &&
            typeof expr.argument.value === 'number'
          ) {
            context.report({ node: attr, messageId: 'invalidLayer' });
          }
        }
      },
    };
  },
};
