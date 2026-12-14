import type { SpecialistCatalog, SpecialistDef, SpecialistImportDiagnostic } from '../app-client';

const SHADOWED_MESSAGE = 'Another definition with this name takes precedence.';

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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
      ...(globalCatalog.importDiagnostics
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
  const diagnostics = [
    ...(globalCatalog.importDiagnostics ?? []),
    ...(projectDiagnostics ?? []),
    ...extraDiagnostics,
  ];
  return {
    specialists,
    ...(diagnostics.length > 0 ? { importDiagnostics: diagnostics } : {}),
  };
}
