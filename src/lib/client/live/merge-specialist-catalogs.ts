import type { SpecialistCatalog, SpecialistDef, SpecialistImportDiagnostic } from '../app-client';

const SHADOWED_MESSAGE = 'Another definition with this name takes precedence.';
const MAX_DIAGNOSTICS = 128;
const SCAN_LIMIT_MESSAGE =
  'Further import problems were omitted. Fix the listed files and refresh.';

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function addDiagnostic(
  diagnostics: SpecialistImportDiagnostic[],
  diagnostic: SpecialistImportDiagnostic,
): void {
  if (diagnostics.length >= MAX_DIAGNOSTICS) return;
  if (diagnostics.length === MAX_DIAGNOSTICS - 1) {
    diagnostics.push({
      path: diagnostic.path,
      source: diagnostic.source,
      isDirectory: diagnostic.isDirectory ?? false,
      code: 'scan-limit',
      message: SCAN_LIMIT_MESSAGE,
    });
    return;
  }
  diagnostics.push(diagnostic);
}

function makeShadowedDiagnostic(
  definition: SpecialistDef,
  winner: SpecialistDef,
): SpecialistImportDiagnostic | null {
  if (!definition.path || (definition.source !== 'user' && definition.source !== 'project')) {
    return null;
  }
  return {
    path: definition.path,
    source: definition.source,
    code: 'shadowed',
    message: SHADOWED_MESSAGE,
    specialistId: definition.id,
    ...(winner.path ? { winnerPath: winner.path } : {}),
  };
}

/**
 * True when any global specialist has unresolved `missingSkills`, which a
 * workspace's project `.claude/skills` could satisfy.
 */
export function hasGlobalMissingSkills(globalCatalog: SpecialistCatalog): boolean {
  return globalCatalog.specialists.some((def) => (def.missingSkills?.length ?? 0) > 0);
}

/**
 * True when merging an unscoped global catalog with a `projectOnly` slice could
 * diverge from a full `includeProject: true` workspace read:
 * 1. A global specialist reports `missingSkills` that project-tier skills may satisfy.
 * 2. The global response shadowed a user Claude import (or truncated diagnostics at
 *    `scan-limit`, leaving shadowing state unknown) and a project native override
 *    removed at least one alias from a global native specialist (potentially unshadowing
 *    the user import that the unscoped response already discarded).
 */
export function needsFullWorkspaceCatalogFallback(
  globalCatalog: SpecialistCatalog,
  projectCatalog: SpecialistCatalog,
): boolean {
  if (hasGlobalMissingSkills(globalCatalog)) return true;
  const mayHaveShadowedGlobalImport = Boolean(
    globalCatalog.importDiagnostics?.some(
      (diagnostic) => diagnostic.code === 'shadowed' || diagnostic.code === 'scan-limit',
    ),
  );
  if (!mayHaveShadowedGlobalImport || projectCatalog.specialists.length === 0) return false;

  const globalNativeById = new Map<string, SpecialistDef>();
  for (const def of globalCatalog.specialists) {
    if (!def.importedFrom && def.aliases?.length) globalNativeById.set(def.id, def);
  }
  if (globalNativeById.size === 0) return false;

  for (const projectDef of projectCatalog.specialists) {
    if (projectDef.importedFrom) continue;
    const globalDef = globalNativeById.get(projectDef.id);
    if (!globalDef?.aliases?.length) continue;
    const projectAliases = new Set(projectDef.aliases ?? []);
    if (globalDef.aliases.some((alias) => !projectAliases.has(alias))) {
      return true;
    }
  }
  return false;
}

/**
 * Merge a connection-cached global (bundled + user) specialist catalog with a
 * workspace's `projectOnly: true` catalog using daemon precedence:
 * project native > user native > bundled native > project Claude import > user Claude import,
 * with effective native aliases shadowing Claude imports and emitting matching
 * `shadowed` diagnostics (PROTOCOL §5.11).
 */
export function mergeSpecialistCatalogs(
  globalCatalog: SpecialistCatalog,
  projectCatalog: SpecialistCatalog,
): SpecialistCatalog {
  const projectSpecialists = projectCatalog.specialists;
  const projectDiagnostics = projectCatalog.importDiagnostics;
  if (projectSpecialists.length === 0 && !projectDiagnostics?.length) {
    return {
      specialists: [...globalCatalog.specialists],
      ...(globalCatalog.importDiagnostics?.length
        ? { importDiagnostics: [...globalCatalog.importDiagnostics] }
        : {}),
    };
  }

  const nativeById = new Map<string, SpecialistDef>();
  const globalImports: SpecialistDef[] = [];
  for (const def of globalCatalog.specialists) {
    if (def.importedFrom) globalImports.push(def);
    else nativeById.set(def.id, def);
  }

  const projectImports: SpecialistDef[] = [];
  const projectImportsById = new Map<string, SpecialistDef>();
  for (const def of projectSpecialists) {
    if (def.importedFrom) {
      projectImports.push(def);
      projectImportsById.set(def.id, def);
    } else {
      nativeById.set(def.id, def);
    }
  }

  // Match intentd's BTreeMap order: lexicographically smallest canonical id claims a shared alias.
  const nativeAliases = new Map<string, SpecialistDef>();
  for (const id of [...nativeById.keys()].sort(compareIds)) {
    const def = nativeById.get(id);
    if (!def) continue;
    for (const alias of def.aliases ?? []) {
      if (!nativeAliases.has(alias)) nativeAliases.set(alias, def);
    }
  }

  const merged = new Map<string, SpecialistDef>(nativeById);
  const extraDiagnostics: SpecialistImportDiagnostic[] = [];

  for (const def of globalImports) {
    const projectImport = projectImportsById.get(def.id);
    if (projectImport) {
      const diag = makeShadowedDiagnostic(def, projectImport);
      if (diag) extraDiagnostics.push(diag);
      continue;
    }
    const nativeWinner = nativeById.get(def.id) ?? nativeAliases.get(def.id);
    if (nativeWinner) {
      const diag = makeShadowedDiagnostic(def, nativeWinner);
      if (diag) extraDiagnostics.push(diag);
      continue;
    }
    merged.set(def.id, def);
  }

  for (const def of projectImports) {
    const nativeWinner = nativeById.get(def.id) ?? nativeAliases.get(def.id);
    if (nativeWinner) {
      const diag = makeShadowedDiagnostic(def, nativeWinner);
      if (diag) extraDiagnostics.push(diag);
      continue;
    }
    merged.set(def.id, def);
  }

  const specialists = [...merged.keys()].sort(compareIds).flatMap((id) => {
    const def = merged.get(id);
    return def ? [def] : [];
  });
  const diagnostics: SpecialistImportDiagnostic[] = [];
  for (const diagnostic of [
    ...(globalCatalog.importDiagnostics ?? []),
    ...(projectDiagnostics ?? []),
    ...extraDiagnostics,
  ]) {
    addDiagnostic(diagnostics, diagnostic);
  }
  return {
    specialists,
    ...(diagnostics.length > 0 ? { importDiagnostics: diagnostics } : {}),
  };
}
