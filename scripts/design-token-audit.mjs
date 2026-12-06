import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFromScript = createRequire(import.meta.url);
let cachedSvelteParse;

async function loadSvelteParse() {
  if (cachedSvelteParse) return cachedSvelteParse;
  try {
    cachedSvelteParse = requireFromScript('svelte/compiler').parse;
  } catch {
    ({ parse: cachedSvelteParse } = await import('svelte/compiler'));
  }
  return cachedSvelteParse;
}
const approved = [
  'background',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-ink',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'accent',
  'accent-foreground',
  'muted',
  'muted-foreground',
  'danger',
  'danger-background',
  'border',
  'input',
  'ring',
  'info',
  'info-foreground',
  'success',
  'success-foreground',
  'warning',
  'warning-foreground',
  'sidebar',
  'sidebar-foreground',
  'sidebar-accent',
  'sidebar-accent-foreground',
  'sidebar-border',
  'hover',
  'active',
  'selected',
  'overlay',
  'focus-ring',
  'surface-1',
  'surface-2',
  'surface-3',
  'surface-4',
  'surface-5',
  'surface-6',
  'surface-7',
  'surface-8',
  'shadow-surface-1',
  'shadow-surface-2',
  'shadow-surface-3',
  'shadow-surface-4',
  'shadow-surface-5',
  'shadow-surface-6',
  'shadow-surface-7',
  'shadow-surface-8',
];
const extensions = new Set(['.css', '.svelte', '.ts']);
const palettePattern =
  /(?:bg|text|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:[1-9]50|[1-9]00)\b/g;
const arbitraryPattern =
  /(?:bg|text|border|ring|fill|stroke|shadow|rounded|w|h|min-w|min-h|max-w|max-h|p[trblxy]?|m[trblxy]?|gap)-\[[^\]\r\n]+\]/g;
const definitionPattern = /(--[A-Za-z0-9_-]+)\s*:/g;
const setPropertyPattern = /\.setProperty\(\s*(['"])(--[A-Za-z0-9_-]+)\1\s*,/g;
const varUsagePattern = /var\((--[A-Za-z0-9_-]+)/g;
const negativeAssertionPattern =
  /\.not\.(?:toContain|toEqual|toMatch)\(\s*(['"`])(?:\\[\s\S]|(?!\1)[\s\S])*\1\s*\)/g;

// Sidebar surfaces inherit the shared `--sidebar*` tokens; a component-scoped
// redeclaration (stylesheet rule, inline style, style directive, setProperty) would
// silently retheme one shell away from the rest of the app. Tests may pin a sentinel.
const TOKEN_SOURCE = 'src/lib/styles/tokens.css';
const sharedOnly = approved.filter((token) => token === 'sidebar' || token.startsWith('sidebar-'));
const isTestFile = (file) => /(?:^|\/)__tests__\/|\.(?:test|spec)\.[^/]+$/.test(file);

const runtimePatterns = [
  // Set by svelte-sonner on Toaster from the measured front toast height.
  /^--front-toast-height$/,
  /^--color-(?:white|black)$/,
  /^--color-[a-z]+-[0-9]{2,3}$/,
  /^--radix-/,
  /^--bits-popover-content-available-(height|width)$/,
  // Set by bits-ui at runtime on Select content; externally owned, not a design token.
  /^--bits-select-content-available-height$/,
  // Set by bits-ui at runtime on menu content (dropdown-menu content and the shared
  // menu primitive used by SubContent); externally owned, not design tokens.
  /^--bits-(?:dropdown-)?menu-content-available-(?:height|width)$/,
  /^--bits-dropdown-menu-anchor-width$/,
  // Set by Bits UI from measured ScrollArea thumb geometry.
  /^--bits-scroll-area-thumb-(?:height|width)$/,
  // Set by Bits UI's floating-positioning layer for Tooltip content.
  /^--bits-tooltip-content-transform-origin$/,
];

const USAGE_MESSAGE = 'usage: design-token-audit.mjs [approved|aliases|raw|undefined|check]';

function walk(directory, files) {
  for (const entry of fs
    .readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(target, files);
    else if (extensions.has(path.extname(entry.name))) files.push(target);
  }
}

function withoutNegativeAssertions(source) {
  if (!source.includes('.not.')) return source;
  return source.replace(negativeAssertionPattern, '');
}

// Svelte style directives (`style:--token={expr}` / `style:--token="value"`) define the
// custom property at runtime on the element. Only real directive attributes count, so
// the component is parsed and `StyleDirective` nodes are collected; comments, text,
// script bodies, and other attributes' values never contribute definitions.
function styleDirectiveDefinitions(source, parse) {
  const names = [];
  let ast;
  try {
    ast = parse(source, { modern: true });
  } catch {
    return names;
  }
  const stack = [ast.fragment];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'StyleDirective' && node.name.startsWith('--')) names.push(node.name);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) stack.push(...value);
      else if (value && typeof value === 'object' && typeof value.type === 'string') {
        stack.push(value);
      }
    }
  }
  return names;
}

export function formatApprovedTokens() {
  return approved.map((token) => `--${token}`).join('\n');
}

export async function collectDesignTokenAudit({
  root = defaultRoot,
  sourceRoot = path.join(root, 'src'),
  includeDefinitions = true,
  includeStyleDirectives = true,
  includeUsages = true,
  includeRaw = true,
} = {}) {
  const allowlist = JSON.parse(
    fs.readFileSync(path.join(root, 'scripts/design-token-allowlist.json'), 'utf8'),
  );
  const tokenSource = fs.readFileSync(path.join(root, TOKEN_SOURCE), 'utf8');

  const files = [];
  walk(sourceRoot, files);

  const definitions = new Set();
  const definedIn = new Map();
  const usages = new Map();
  const rawByFile = new Map();
  const styleDirectiveCandidates = [];

  function define(token, relative) {
    definitions.add(token);
    if (!definedIn.has(token)) definedIn.set(token, new Set());
    definedIn.get(token).add(relative);
  }

  for (const file of files) {
    const relative = path.relative(root, file);
    const source = fs.readFileSync(file, 'utf8');
    if (includeDefinitions && source.includes('--')) {
      for (const match of source.matchAll(definitionPattern)) define(match[1], relative);
      if (source.includes('.setProperty(')) {
        for (const match of source.matchAll(setPropertyPattern)) define(match[2], relative);
      }
      if (
        includeStyleDirectives &&
        path.extname(file) === '.svelte' &&
        source.includes('style:--')
      ) {
        styleDirectiveCandidates.push({ relative, source });
      }
    }
    if (includeUsages && source.includes('--') && source.includes('var(')) {
      for (const match of withoutNegativeAssertions(source).matchAll(varUsagePattern)) {
        if (!usages.has(match[1])) usages.set(match[1], new Set());
        usages.get(match[1]).add(relative);
      }
    }
    if (includeRaw) {
      const paletteMatches =
        source.includes('00') || source.includes('50') ? source.match(palettePattern) : null;
      const arbitraryMatches = source.includes('-[') ? source.match(arbitraryPattern) : null;
      if (paletteMatches?.length || arbitraryMatches?.length) {
        rawByFile.set(relative, {
          palette: paletteMatches?.length ?? 0,
          arbitrary: arbitraryMatches?.length ?? 0,
          paletteUtilities: paletteMatches ? [...new Set(paletteMatches)] : [],
          arbitraryUtilities: arbitraryMatches ? [...new Set(arbitraryMatches)] : [],
        });
      }
    }
  }

  if (styleDirectiveCandidates.length > 0) {
    const parse = await loadSvelteParse();
    for (const { relative, source } of styleDirectiveCandidates) {
      for (const name of styleDirectiveDefinitions(source, parse)) define(name, relative);
    }
  }

  const exceptionFiles = new Map(
    allowlist.undefined.map((entry) => [entry.token, new Set(entry.allowedFiles ?? [])]),
  );
  const unknown = [...usages.entries()]
    .filter(([token]) => !definitions.has(token))
    .filter(([token]) => !runtimePatterns.some((pattern) => pattern.test(token)))
    .flatMap(([token, paths]) =>
      [...paths]
        .filter((file) => !exceptionFiles.get(token)?.has(file))
        .map((file) => ({ token, file })),
    )
    .sort((a, b) => a.token.localeCompare(b.token) || a.file.localeCompare(b.file));
  const totals = [...rawByFile.values()].reduce(
    (sum, value) => ({
      palette: sum.palette + value.palette,
      arbitrary: sum.arbitrary + value.arbitrary,
    }),
    { palette: 0, arbitrary: 0 },
  );
  const ratchetTotals = [...rawByFile].reduce(
    (sum, [file, value]) => {
      if (allowlist.canonicalRaw[file]) return sum;
      return {
        palette: sum.palette + value.palette,
        arbitrary: sum.arbitrary + value.arbitrary,
      };
    },
    { palette: 0, arbitrary: 0 },
  );

  return {
    allowlist,
    tokenSource,
    definitions,
    definedIn,
    usages,
    rawByFile,
    unknown,
    totals,
    ratchetTotals,
  };
}

export function formatDesignTokenAudit(mode, audit) {
  if (mode === 'approved') {
    return { exitCode: 0, stdout: formatApprovedTokens(), stderr: '' };
  }
  if (mode === 'aliases') {
    return {
      exitCode: 0,
      stdout: audit.allowlist.aliases
        .map((entry) => {
          const paths = [...(audit.usages.get(entry.token) ?? [])].filter(
            (file) => file !== TOKEN_SOURCE,
          );
          return `${entry.token}\t${entry.owner}\t${entry.replacement}\t${paths.join(',') || '-'}`;
        })
        .join('\n'),
      stderr: '',
    };
  }
  if (mode === 'raw') {
    const lines = [`palette\t${audit.totals.palette}`, `arbitrary\t${audit.totals.arbitrary}`];
    for (const [file, counts] of [...audit.rawByFile].sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(`${file}\t${counts.palette}\t${counts.arbitrary}`);
    }
    return { exitCode: 0, stdout: lines.join('\n'), stderr: '' };
  }
  if (mode === 'undefined') {
    return {
      exitCode: 0,
      stdout: audit.unknown
        .map(({ token, file }) => `${token}\t${file}\tuse an approved semantic role`)
        .join('\n'),
      stderr: '',
    };
  }
  if (mode === 'check') {
    const failures = audit.unknown.map(
      ({ token, file }) => `${file}: unknown ${token}; use an approved semantic role`,
    );
    for (const token of approved) {
      const count = [...audit.tokenSource.matchAll(new RegExp(`(^|\\s)--${token}:`, 'gm'))].length;
      if (count !== 1) {
        failures.push(
          `src/lib/styles/tokens.css: --${token} declarations=${count}; expected exactly 1`,
        );
      }
    }
    for (const token of sharedOnly) {
      for (const file of audit.definedIn.get(`--${token}`) ?? []) {
        if (file !== TOKEN_SOURCE && !isTestFile(file)) {
          failures.push(`${file}: redeclares --${token}; sidebar surfaces inherit ${TOKEN_SOURCE}`);
        }
      }
    }
    for (const entry of audit.allowlist.aliases) {
      const allowedFiles = new Set(entry.allowedFiles ?? []);
      for (const file of audit.usages.get(entry.token) ?? []) {
        if (file !== TOKEN_SOURCE && !allowedFiles.has(file)) {
          failures.push(`${file}: adapter-only ${entry.token}; use ${entry.replacement}`);
        }
      }
    }
    for (const [file, counts] of audit.rawByFile) {
      if (!file.startsWith('src/lib/components/ui/')) continue;
      const ceiling = audit.allowlist.canonicalRaw[file];
      const paletteBoundary = audit.allowlist.physicalPaletteBoundaries.some(
        (entry) => entry.file === file,
      );
      if (!ceiling) {
        failures.push(`${file}: raw utilities need an explicit canonical-library ceiling`);
      } else if (counts.palette > ceiling.palette || counts.arbitrary > ceiling.arbitrary) {
        failures.push(
          `${file}: raw utilities grew; use approved semantic roles and Tailwind spacing`,
        );
      }
      if (counts.palette > 0 && !paletteBoundary) {
        failures.push(`${file}: physical palette utility; use an approved semantic color family`);
      }
    }
    if (audit.ratchetTotals.palette > audit.allowlist.ratchets.palette) {
      for (const [file, counts] of audit.rawByFile) {
        if (!counts.palette) continue;
        failures.push(
          `${file}: physical palette utilities ${counts.paletteUtilities.join(', ')}; use an approved semantic color family (global total ${audit.ratchetTotals.palette} > ${audit.allowlist.ratchets.palette})`,
        );
      }
    }
    if (audit.ratchetTotals.arbitrary > audit.allowlist.ratchets.arbitrary) {
      for (const [file, counts] of audit.rawByFile) {
        if (!counts.arbitrary) continue;
        failures.push(
          `${file}: arbitrary utilities ${counts.arbitraryUtilities.join(', ')}; use approved semantic roles and Tailwind spacing (global total ${audit.ratchetTotals.arbitrary} > ${audit.allowlist.ratchets.arbitrary})`,
        );
      }
    }
    if (failures.length) {
      return { exitCode: 1, stdout: '', stderr: failures.join('\n') };
    }
    return {
      exitCode: 0,
      stdout: `token audit passed; palette=${audit.totals.palette}; arbitrary=${audit.totals.arbitrary}; unknown=0`,
      stderr: '',
    };
  }
  return { exitCode: 2, stdout: '', stderr: USAGE_MESSAGE };
}

export async function runDesignTokenAudit(mode = 'check', options = {}) {
  if (mode === 'approved') {
    return { exitCode: 0, stdout: formatApprovedTokens(), stderr: '' };
  }
  if (!['aliases', 'raw', 'undefined', 'check'].includes(mode)) {
    return { exitCode: 2, stdout: '', stderr: USAGE_MESSAGE };
  }
  const audit = await collectDesignTokenAudit({
    ...options,
    includeDefinitions: mode === 'undefined' || mode === 'check',
    includeStyleDirectives: mode === 'undefined' || mode === 'check',
    includeUsages: mode === 'aliases' || mode === 'undefined' || mode === 'check',
    includeRaw: mode === 'raw' || mode === 'check',
  });
  return formatDesignTokenAudit(mode, audit);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const mode = process.argv[2] ?? 'check';
  const sourceRoot = process.env.DESIGN_TOKEN_AUDIT_SOURCE_ROOT
    ? path.resolve(process.env.DESIGN_TOKEN_AUDIT_SOURCE_ROOT)
    : path.join(defaultRoot, 'src');
  const result = await runDesignTokenAudit(mode, { sourceRoot });
  if (result.exitCode !== 0) {
    console.error(result.stderr);
    process.exitCode = result.exitCode;
  } else {
    console.log(result.stdout);
  }
}
