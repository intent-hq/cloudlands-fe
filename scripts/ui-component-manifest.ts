import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import type { UiComponentInventory } from '../src/lib/components/ui/component-metadata';
import { parseErrors, parseSource } from './source-ast-lib.mjs';
import { isTestOnlySvelteFile } from './test-only-svelte-files.mjs';
import { uiComponentGuardrails } from './ui-component-guardrails';
import { buildUiComponentInventory } from './ui-component-inventory';

const UI_ROOT = 'src/lib/components/ui';
const sortText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.svelte',
]);
const STORE_MODULE_BASES = new Set([
  'src/store/renderer/store',
  'src/store/renderer/configured-store',
]);
const STORE_MODULE_TARGETS = new Set([
  'src/store/renderer/store.ts',
  'src/store/renderer/configured-store.ts',
]);
const EXACT_IMPORT_ALIASES: Readonly<Record<string, string>> = {
  '@fortawesome/fontawesome-common-types': 'src/lib/icons/phosphor-icons.ts',
  '@fortawesome/fontawesome-svg-core': 'src/lib/icons/phosphor-icons.ts',
  '@fortawesome/free-brands-svg-icons': 'src/lib/icons/phosphor-icons.ts',
  '@fortawesome/free-regular-svg-icons': 'src/lib/icons/phosphor-icons.ts',
  '@fortawesome/free-solid-svg-icons': 'src/lib/icons/phosphor-icons.ts',
  'svelte-fa': 'src/lib/components/shared/icons/fa-proxy.ts',
};
const PREFIX_IMPORT_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ['$lib', 'src/lib'],
  ['$store', 'src/store'],
  ['$features', 'src/features'],
  ['$shared', 'src/shared'],
  ['@', 'src'],
];
const NON_EXECUTABLE_QUERY = /[?&](?:raw|url|inline|worker)(?:=|&|$)/;

export interface UiBarrelStoreImportFinding {
  barrel: string;
  entry: string;
  chain: string[];
}

export interface UiBarrelStoreImportAudit {
  checkedBarrels: string[];
  findings: UiBarrelStoreImportFinding[];
  allowlisted: UiBarrelStoreImportFinding[];
  staleAllowlist: string[];
  parseFailures: string[];
  failures: string[];
}

export interface UiMigrationLedgerEntry {
  oldImport: string;
  replacement: string;
  callers: string[];
  dynamicCallers: string[];
  characterizationTest: string;
  owner: string;
  removalGate: string;
}

export interface UiInternalImportLedgerEntry {
  oldImport: string;
  canonicalImport: string;
  callers: string[];
  dynamicCallers: string[];
  catalogEntry: string;
}

function walk(directory: string): string[] {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(target) : [target];
  });
}

function productionSource(file: string): boolean {
  const normalized = file.split(path.sep).join('/');
  const internalRoute =
    normalized.includes('/src/routes/sandbox/') ||
    normalized.includes('/src/routes/(app)/test-') ||
    normalized.includes('/src/routes/(app)/workspace/[id]/terminal-test/');
  return (
    /\.(?:ts|svelte)$/.test(file) &&
    !internalRoute &&
    !file.includes('/__tests__/') &&
    !/\.(?:test|spec)\.ts$/.test(file) &&
    !isTestOnlySvelteFile(file) &&
    !normalized.endsWith(`${UI_ROOT}/index.ts`) &&
    !normalized.endsWith(`${UI_ROOT}/manifest.ts`)
  );
}

function imports(source: string): Array<{ specifier: string; dynamic: boolean }> {
  const dynamic = [...source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map((match) => ({
    specifier: match[1],
    dynamic: true,
  }));
  const staticImports = [
    ...source.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g),
    ...source.matchAll(/\bimport\s*['"]([^'"]+)['"]/g),
  ].map((match) => ({ specifier: match[1], dynamic: false }));
  return [...staticImports, ...dynamic];
}

function resolveUiSource(root: string, importer: string, specifier: string): string | null {
  const unresolved = specifier.startsWith('$lib/')
    ? `src/lib/${specifier.slice('$lib/'.length)}`
    : specifier.startsWith('.')
      ? path.join(path.dirname(importer), specifier)
      : specifier.startsWith('src/')
        ? specifier
        : null;
  if (!unresolved) return null;
  const relative = path.normalize(unresolved).split(path.sep).join('/');
  if (!relative.startsWith(`${UI_ROOT}/`)) return null;
  for (const candidate of [
    relative,
    `${relative}.ts`,
    `${relative}.svelte`,
    path.join(relative, 'index.ts'),
    relative.endsWith('.js') ? `${relative.slice(0, -3)}.ts` : '',
  ].filter(Boolean)) {
    const absolute = path.join(root, candidate);
    if (fs.existsSync(absolute) && fs.statSync(absolute).isFile())
      return candidate.split(path.sep).join('/');
  }
  return null;
}

function ownerForSource(source: string, inventory: UiComponentInventory) {
  return inventory.components.find(
    (component) =>
      component.source === source ||
      (component.source.endsWith('/index.ts') &&
        path.posix.dirname(component.source) === path.posix.dirname(source)),
  );
}

export function buildUiMigrationLedger(root = process.cwd()): UiMigrationLedgerEntry[] {
  return buildUiComponentInventory(root)
    .components.filter(
      (
        component,
      ): component is typeof component & { replacement: string; characterizationTest: string } =>
        component.category === 'deprecated-wrapper' &&
        component.replacement !== null &&
        component.characterizationTest !== null,
    )
    .map((component) => ({
      oldImport: component.publicImport,
      replacement: component.replacement,
      callers: component.callers,
      dynamicCallers: component.dynamicImports,
      characterizationTest: component.characterizationTest,
      owner: component.owner,
      removalGate: component.removalGate,
    }))
    .sort((left, right) => sortText(left.oldImport, right.oldImport));
}

export function validateMigrationReplacement(
  replacement: string,
  inventory: UiComponentInventory,
  root = process.cwd(),
): string | null {
  if (replacement.startsWith('ledger:')) {
    const target = replacement.slice('ledger:'.length);
    return fs.existsSync(path.join(root, target)) ? null : `missing ledger ${target}`;
  }
  if (replacement.startsWith('$lib/components/ui/')) {
    return inventory.components.some(({ publicImport }) => publicImport === replacement)
      ? null
      : `missing canonical UI import ${replacement}`;
  }
  const alias = replacement.startsWith('$features/')
    ? `src/features/${replacement.slice('$features/'.length)}`
    : replacement.startsWith('$lib/')
      ? `src/lib/${replacement.slice('$lib/'.length)}`
      : null;
  if (!alias) return `unsupported replacement ${replacement}`;
  return fs.existsSync(path.join(root, alias)) ||
    fs.existsSync(path.join(root, `${alias}.ts`)) ||
    fs.existsSync(path.join(root, `${alias}.svelte`)) ||
    fs.existsSync(path.join(root, alias, 'index.ts'))
    ? null
    : `missing replacement ${replacement}`;
}

export function buildUiInternalImportLedger(root = process.cwd()): UiInternalImportLedgerEntry[] {
  const inventory = buildUiComponentInventory(root);
  const entries = new Map<string, UiInternalImportLedgerEntry>();
  for (const absolute of walk(path.join(root, 'src')).filter(productionSource)) {
    const importer = path.relative(root, absolute).split(path.sep).join('/');
    for (const imported of imports(fs.readFileSync(absolute, 'utf8'))) {
      const source = resolveUiSource(root, importer, imported.specifier);
      if (!source) continue;
      const owner = ownerForSource(source, inventory);
      if (!owner || imported.specifier === owner.publicImport) continue;
      if (owner.publicImport === '$lib/components/ui/component-metadata') continue;
      if (
        owner.source.endsWith('/index.ts') &&
        importer.startsWith(`${path.posix.dirname(owner.source)}/`)
      )
        continue;
      const oldImport = imported.specifier.startsWith('.')
        ? `relative:${source}`
        : imported.specifier;
      const entry = entries.get(oldImport) ?? {
        oldImport,
        canonicalImport: owner.publicImport,
        callers: [],
        dynamicCallers: [],
        catalogEntry: `/sandbox/${owner.id}`,
      };
      const target = imported.dynamic ? entry.dynamicCallers : entry.callers;
      if (!target.includes(importer)) target.push(importer);
      entries.set(oldImport, entry);
    }
  }
  return [...entries.values()]
    .map((entry) => ({
      ...entry,
      callers: entry.callers.sort(sortText),
      dynamicCallers: entry.dynamicCallers.sort(sortText),
    }))
    .sort((left, right) => sortText(left.oldImport, right.oldImport));
}

export function countRawUiControls(root = process.cwd()) {
  const approvedRoots = [
    ...[
      'button',
      'input',
      'select',
      'textarea',
      'checkbox',
      'switch',
      'toggle',
      'toggle-group',
      'menu',
      'dialog',
      'sheet',
      'combobox',
      'file-input',
      'slider',
    ].map((family) => `${UI_ROOT}/${family}/`),
    `${UI_ROOT}/sidebar/sidebar-rail.svelte`,
    `${UI_ROOT}/sidebar/sidebar-menu-button.svelte`,
  ];
  const counts = { button: 0, input: 0, select: 0, textarea: 0 };
  for (const absolute of walk(path.join(root, 'src')).filter(
    (file) => file.endsWith('.svelte') && productionSource(file),
  )) {
    const file = path.relative(root, absolute).split(path.sep).join('/');
    if (approvedRoots.some((approved) => file.startsWith(approved))) continue;
    const source = fs.readFileSync(absolute, 'utf8');
    for (const tag of Object.keys(counts) as Array<keyof typeof counts>) {
      counts[tag] += [...source.matchAll(new RegExp(`<${tag}(?=[\\s>])`, 'g'))].length;
    }
  }
  return counts;
}

export function structuralGuardrailFailures(root = process.cwd()): string[] {
  const failures: string[] = [];
  for (const entry of buildUiInternalImportLedger(root)) {
    const count = entry.callers.length + entry.dynamicCallers.length;
    const ceiling =
      uiComponentGuardrails.internalImports[
        entry.oldImport as keyof typeof uiComponentGuardrails.internalImports
      ];
    if (ceiling === undefined || count > ceiling) {
      failures.push(
        `${entry.oldImport}: internal UI import has ${count} callers (ceiling=${ceiling ?? 0}); use ${entry.canonicalImport}; catalog=${entry.catalogEntry}`,
      );
    }
  }
  const raw = countRawUiControls(root);
  for (const tag of Object.keys(raw) as Array<keyof typeof raw>) {
    const ceiling = uiComponentGuardrails.rawControls[tag];
    if (raw[tag] > ceiling) {
      const canonical = tag === 'select' ? 'select' : tag;
      failures.push(
        `raw <${tag}> count ${raw[tag]} exceeds ratchet ${ceiling}; use $lib/components/ui/${canonical}; catalog=/sandbox/${canonical}`,
      );
    }
  }
  return failures.sort(sortText);
}

function isTypeOnlyImportOrExport(statement: ts.Statement): boolean {
  if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (!clause) return false;
    if (clause.isTypeOnly) return true;
    if (clause.name) return false;
    const bindings = clause.namedBindings;
    return (
      bindings !== undefined &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length > 0 &&
      bindings.elements.every((element) => element.isTypeOnly)
    );
  }
  if (ts.isExportDeclaration(statement)) {
    if (statement.isTypeOnly) return true;
    const clause = statement.exportClause;
    return (
      clause !== undefined &&
      ts.isNamedExports(clause) &&
      clause.elements.length > 0 &&
      clause.elements.every((element) => element.isTypeOnly)
    );
  }
  if (ts.isImportEqualsDeclaration(statement)) {
    return statement.isTypeOnly;
  }
  return true;
}

function staticRuntimeSpecifiers(sourceFile: ts.SourceFile): string[] {
  const specifiers: string[] = [];
  for (const statement of sourceFile.statements) {
    if (
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier &&
      ts.isStringLiteralLike(statement.moduleSpecifier) &&
      !isTypeOnlyImportOrExport(statement)
    ) {
      specifiers.push(statement.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(statement) &&
      !isTypeOnlyImportOrExport(statement) &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      ts.isStringLiteralLike(statement.moduleReference.expression)
    ) {
      specifiers.push(statement.moduleReference.expression.text);
    }
  }
  return specifiers;
}

function resolveGraphImport(root: string, importer: string, specifier: string): string | null {
  if (NON_EXECUTABLE_QUERY.test(specifier)) return null;
  const clean = specifier.split(/[?#]/)[0];
  if (!clean) return null;

  let base: string | null = null;
  if (clean.startsWith('.')) {
    base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), clean));
  } else if (Object.hasOwn(EXACT_IMPORT_ALIASES, clean)) {
    base = EXACT_IMPORT_ALIASES[clean];
  } else {
    for (const [alias, target] of PREFIX_IMPORT_ALIASES) {
      if (clean === alias) {
        base = target;
        break;
      }
      if (clean.startsWith(`${alias}/`)) {
        base = path.posix.normalize(`${target}${clean.slice(alias.length)}`);
        break;
      }
    }
    if (!base && clean.startsWith('src/')) {
      base = path.posix.normalize(clean);
    }
  }
  if (!base || base.startsWith('../') || base.startsWith('/')) return null;
  if (base === 'src/shared/paraglide' || base.startsWith('src/shared/paraglide/')) return null;

  const withoutScriptExt = base.replace(/\.(?:[cm]?[jt]s|tsx|jsx)$/, '');
  const storeTarget = STORE_MODULE_BASES.has(withoutScriptExt) ? `${withoutScriptExt}.ts` : null;

  const noJs = base.replace(/\.[cm]?js$/, '');
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.svelte.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.cjs`,
    `${base}.svelte`,
    `${base}/index.ts`,
    `${base}/index.svelte.ts`,
    `${base}/index.js`,
    `${base}/index.mjs`,
    ...(noJs !== base
      ? [`${noJs}.ts`, `${noJs}.svelte.ts`, `${noJs}.tsx`, `${noJs}.svelte`, `${noJs}/index.ts`]
      : []),
  ];
  for (const candidate of candidates) {
    const absolute = path.join(root, candidate);
    if (fs.existsSync(absolute) && fs.statSync(absolute).isFile()) {
      return candidate.split(path.sep).join('/');
    }
  }
  return storeTarget;
}

function discoverUiBarrels(root: string): Array<{ barrel: string; entry: string }> {
  const uiRoot = path.join(root, UI_ROOT);
  if (!fs.existsSync(uiRoot)) return [];
  const barrels: Array<{ barrel: string; entry: string }> = [];
  for (const entry of fs
    .readdirSync(uiRoot, { withFileTypes: true })
    .sort((left, right) => sortText(left.name, right.name))) {
    if (!entry.isDirectory()) continue;
    const indexFile = path.join(uiRoot, entry.name, 'index.ts');
    if (fs.existsSync(indexFile) && fs.statSync(indexFile).isFile()) {
      barrels.push({
        barrel: `$lib/components/ui/${entry.name}`,
        entry: `${UI_ROOT}/${entry.name}/index.ts`,
      });
    }
  }
  const principalAvatar = path.join(uiRoot, 'PrincipalAvatar.svelte');
  if (fs.existsSync(principalAvatar) && fs.statSync(principalAvatar).isFile()) {
    barrels.push({
      barrel: '$lib/components/ui/PrincipalAvatar.svelte',
      entry: `${UI_ROOT}/PrincipalAvatar.svelte`,
    });
  }
  return barrels.sort((left, right) => sortText(left.barrel, right.barrel));
}

export function auditUiBarrelStoreImports(
  root = process.cwd(),
  options?: {
    barrels?: ReadonlyArray<{ barrel: string; entry: string }>;
    allowlist?: Readonly<Record<string, string>>;
  },
): UiBarrelStoreImportAudit {
  const barrels = [...(options?.barrels ?? discoverUiBarrels(root))].sort((left, right) =>
    sortText(left.barrel, right.barrel),
  );
  const allowlist: Readonly<Record<string, string>> =
    options?.allowlist ?? uiComponentGuardrails.storeImportingBarrels;

  const edgesCache = new Map<string, string[]>();
  const parseFailureSet = new Set<string>();
  const missingEntryFailures: string[] = [];

  const outgoingEdges = (repoRelative: string): string[] => {
    const cached = edgesCache.get(repoRelative);
    if (cached !== undefined) return cached;
    if (!CODE_EXTENSIONS.has(path.posix.extname(repoRelative))) {
      edgesCache.set(repoRelative, []);
      return [];
    }
    const absolute = path.join(root, repoRelative);
    if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
      edgesCache.set(repoRelative, []);
      return [];
    }
    const sourceFile = parseSource(fs.readFileSync(absolute, 'utf8'), repoRelative);
    for (const diagnostic of parseErrors(sourceFile)) {
      parseFailureSet.add(
        `${repoRelative}:${diagnostic.line}: failed to parse while checking UI barrel store imports: ${diagnostic.message}`,
      );
    }
    const targets = new Set<string>();
    for (const specifier of staticRuntimeSpecifiers(sourceFile)) {
      const target = resolveGraphImport(root, repoRelative, specifier);
      if (target) targets.add(target);
    }
    const sorted = [...targets].sort(sortText);
    edgesCache.set(repoRelative, sorted);
    return sorted;
  };

  const shortestStoreChain = (entry: string): string[] | null => {
    const visited = new Set<string>([entry]);
    const parent = new Map<string, string | null>([[entry, null]]);
    const queue: string[] = [entry];
    let head = 0;
    while (head < queue.length) {
      const current = queue[head++];
      if (STORE_MODULE_TARGETS.has(current)) {
        const chain: string[] = [];
        for (let node: string | null = current; node !== null; node = parent.get(node) ?? null) {
          chain.unshift(node);
        }
        return chain;
      }
      for (const next of outgoingEdges(current)) {
        if (visited.has(next)) continue;
        visited.add(next);
        parent.set(next, current);
        queue.push(next);
      }
    }
    return null;
  };

  const findings: UiBarrelStoreImportFinding[] = [];
  const allowlisted: UiBarrelStoreImportFinding[] = [];
  const matchedAllowlist = new Set<string>();
  const failures: string[] = [];

  for (const { barrel, entry } of barrels) {
    const absolute = path.join(root, entry);
    if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
      missingEntryFailures.push(`${barrel}: barrel entry ${entry} not found`);
      continue;
    }
    const chain = shortestStoreChain(entry);
    if (!chain) continue;
    const finding: UiBarrelStoreImportFinding = { barrel, entry, chain };
    if (Object.hasOwn(allowlist, barrel) && allowlist[barrel].trim().length > 0) {
      matchedAllowlist.add(barrel);
      allowlisted.push(finding);
      continue;
    }
    findings.push(finding);
    failures.push(
      `${barrel}: transitively imports the renderer Redux store at module load time (${chain.join(' -> ')}); keep shared UI barrels store-free by using a store-free icon, pure SVG, or lazy dynamic import() instead of a static store import`,
    );
  }

  const staleAllowlist: string[] = [];
  for (const barrel of Object.keys(allowlist).sort(sortText)) {
    if (matchedAllowlist.has(barrel)) continue;
    staleAllowlist.push(barrel);
    failures.push(
      `${barrel}: listed in uiComponentGuardrails.storeImportingBarrels but no longer imports the renderer Redux store; remove this stale allowlist entry`,
    );
  }

  const parseFailures = [...parseFailureSet].sort(sortText);
  return {
    checkedBarrels: barrels.map(({ barrel }) => barrel),
    findings,
    allowlisted,
    staleAllowlist,
    parseFailures,
    failures: [...missingEntryFailures, ...parseFailures, ...failures].sort(sortText),
  };
}
