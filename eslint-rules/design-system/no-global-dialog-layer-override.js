import postcss from 'postcss';
import { isWithin, relativeFilename } from './common.js';

const DIALOG_PRIMITIVES_DIR = 'src/lib/components/ui/dialog';
const TOKENS_CSS_PATH = 'src/lib/styles/tokens.css';

const DIALOG_TARGET_PATTERNS = [
  /\[\s*data-slot\s*=\s*(?:['"])?dialog-(?:overlay|content)(?:['"])?(?:\s+[is])?\s*\]/i,
  /\[\s*data-dialog-(?:overlay|content)(?:\s*=[^\]]*)?\s*\]/i,
  /\.dialog-editorial-content(?![a-zA-Z0-9_-])/,
];

function stripCssComments(input) {
  return input.replace(/\/\*[\s\S]*?\*\//g, '');
}

function splitTopLevel(input, delimiter) {
  const parts = [];
  let current = '';
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = null;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      current += ch;
      if (ch === '\\' && i + 1 < input.length) {
        current += input[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === delimiter && parenDepth === 0 && bracketDepth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }

  parts.push(current);
  return parts;
}

function unwrapOuterPseudo(selector, names) {
  const trimmed = selector.trim();
  const match = trimmed.match(/^:([a-z-]+)\(/i);
  if (!match || !names.includes(match[1].toLowerCase()) || !trimmed.endsWith(')')) {
    return null;
  }
  let depth = 0;
  let quote = null;
  for (let i = match[0].length - 1; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === '\\' && i + 1 < trimmed.length) i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return i === trimmed.length - 1 ? trimmed.slice(match[0].length, i) : null;
      }
    }
  }
  return null;
}

function extractTrailingCompound(selector) {
  const trimmed = stripCssComments(selector).trim();
  if (!trimmed) return '';

  const unwrappedGlobal = unwrapOuterPseudo(trimmed, ['global']);
  if (unwrappedGlobal !== null) return extractTrailingCompound(unwrappedGlobal);

  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = null;
  let lastSplit = -1;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === '\\' && i + 1 < trimmed.length) i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (parenDepth === 0 && bracketDepth === 0 && /[\s>+~]/.test(ch)) {
      lastSplit = i;
    }
  }

  const compound = trimmed.slice(lastSplit + 1).trim();
  const compoundGlobal = unwrapOuterPseudo(compound, ['global']);
  if (compoundGlobal !== null) return extractTrailingCompound(compoundGlobal);
  return compound;
}

function extractPseudoArguments(compound, names) {
  const args = [];
  let stripped = '';
  let i = 0;

  while (i < compound.length) {
    const rest = compound.slice(i);
    const match = rest.match(/^:([a-z-]+)\(/i);
    if (!match) {
      stripped += compound[i];
      i += 1;
      continue;
    }
    const name = match[1].toLowerCase();
    let depth = 0;
    let quote = null;
    let end = i + match[0].length - 1;
    for (; end < compound.length; end += 1) {
      const ch = compound[end];
      if (quote) {
        if (ch === '\\' && end + 1 < compound.length) end += 1;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"') quote = ch;
      else if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const inner = compound.slice(i + match[0].length, end);
    if (names.includes(name)) {
      args.push(inner);
    } else if (!['not', 'has'].includes(name)) {
      stripped += compound.slice(i, end + 1);
    }
    i = end + 1;
  }

  return { stripped, args };
}

function compoundTargetsDialog(compound) {
  if (!compound) return false;
  const { stripped, args } = extractPseudoArguments(compound, ['global', 'is', 'where']);
  if (DIALOG_TARGET_PATTERNS.some((pattern) => pattern.test(stripped))) {
    return true;
  }
  return args.some((arg) => splitTopLevel(arg, ',').some((part) => selectorTargetsDialog(part)));
}

function selectorTargetsDialog(selector) {
  const compound = extractTrailingCompound(selector);
  return compoundTargetsDialog(compound);
}

function resolveRuleSelectors(rule) {
  const ownSelectors = splitTopLevel(rule.selector, ',')
    .map((part) => stripCssComments(part).trim())
    .filter(Boolean);

  let parent = rule.parent;
  while (parent && parent.type !== 'rule') {
    parent = parent.parent;
  }
  if (!parent) return ownSelectors;

  const parentSelectors = resolveRuleSelectors(parent);
  if (parentSelectors.every((part) => /^:global$/i.test(part))) {
    return ownSelectors;
  }

  const resolved = [];
  for (const own of ownSelectors) {
    if (own.includes('&')) {
      for (const parentSelector of parentSelectors) {
        resolved.push(own.replaceAll('&', parentSelector));
      }
    } else {
      for (const parentSelector of parentSelectors) {
        resolved.push(`${parentSelector} ${own}`);
      }
    }
  }
  return resolved;
}

function ruleTargetsDialog(node) {
  let current = node;
  while (current && current.type !== 'rule') {
    current = current.parent;
  }
  if (!current) return false;
  return resolveRuleSelectors(current).some((selector) => selectorTargetsDialog(selector));
}

function checkCss(context, text, offset, filename) {
  const allowDialogZIndex = isWithin(filename, DIALOG_PRIMITIVES_DIR);
  const allowModalLayerToken = filename === TOKENS_CSS_PATH;

  const root = postcss.parse(text);
  root.walkDecls((declaration) => {
    const prop = declaration.prop.toLowerCase();
    const start = offset + (declaration.source?.start?.offset ?? 0);

    if (prop === '--layer-modal' && !allowModalLayerToken) {
      context.report({
        loc: context.sourceCode.getLocFromIndex(start),
        messageId: 'modalLayerRebind',
      });
      return;
    }

    if (prop === 'z-index' && !allowDialogZIndex && ruleTargetsDialog(declaration.parent)) {
      context.report({
        loc: context.sourceCode.getLocFromIndex(start),
        messageId: 'dialogZIndexOverride',
      });
    }
  });
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Reject global z-index overrides targeting dialog-overlay or dialog-content outside dialog primitives and reject rebinding --layer-modal outside tokens.css',
    },
    schema: [],
    messages: {
      dialogZIndexOverride:
        'Use `the shared --layer-modal band in ui/dialog primitives` instead — /sandbox/popovers',
      modalLayerRebind:
        'Use `the shared --layer-modal token from tokens.css` instead — /sandbox/popovers',
    },
  },
  create(context) {
    const filename = relativeFilename(context);
    return {
      Program() {
        if (filename.endsWith('.css')) {
          checkCss(context, context.sourceCode.text, 0, filename);
        }
      },
      SvelteText(node) {
        if (node.parent?.type === 'SvelteStyleElement') {
          checkCss(context, node.value, node.range[0], filename);
        }
      },
    };
  },
};
