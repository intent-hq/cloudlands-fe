import type { StorageReclaimableItem } from '$lib/client/app-client';

const WORKSPACE_SCOPED_CATEGORIES = new Set([
  'archived_workspace',
  'orphaned_workspace',
  'build_artifact',
  'tool_outputs',
  'daemon_script_output',
  'daemon_agent_logs',
  'agent_tmp',
]);

export interface StorageItemDisplay {
  primaryTitle: string;
  primaryIsRepository: boolean;
  artifactName: string | null;
  secondaryWorkspace: string | null;
  secondaryRepository: string | null;
}

function cleanText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function describeStorageItem(item: StorageReclaimableItem): StorageItemDisplay {
  const workspaceName = cleanText(item.workspaceTitle) ?? cleanText(item.workspaceId);
  const repository = cleanText(item.repository);
  const artifactName = item.category === 'build_artifact' ? cleanText(item.artifactType) : null;

  if (item.category === 'repo_cache') {
    return {
      primaryTitle: repository ?? item.label,
      primaryIsRepository: repository !== null,
      artifactName: null,
      secondaryWorkspace: null,
      secondaryRepository: null,
    };
  }

  if (WORKSPACE_SCOPED_CATEGORIES.has(item.category)) {
    let primaryTitle = workspaceName ?? item.label;
    if (!workspaceName && artifactName) {
      const suffix = ` · ${artifactName}`;
      if (item.label.endsWith(suffix) && item.label.length > suffix.length) {
        primaryTitle = item.label.slice(0, -suffix.length);
      }
    }
    return {
      primaryTitle,
      primaryIsRepository: false,
      artifactName,
      secondaryWorkspace: null,
      secondaryRepository: repository,
    };
  }

  return {
    primaryTitle: item.label,
    primaryIsRepository: false,
    artifactName,
    secondaryWorkspace: workspaceName && workspaceName !== item.label ? workspaceName : null,
    secondaryRepository: repository,
  };
}

export function formatStorageItemConfirmTarget(item: StorageReclaimableItem): string {
  const workspaceName = cleanText(item.workspaceTitle) ?? cleanText(item.workspaceId);
  const repository = cleanText(item.repository);
  const artifactName = item.category === 'build_artifact' ? cleanText(item.artifactType) : null;

  let base = item.label;
  if (workspaceName) {
    if (artifactName) {
      base = `${workspaceName} · ${artifactName}`;
    } else if (item.category === 'archived_workspace' || item.category === 'orphaned_workspace') {
      base = workspaceName;
    } else if (!item.label.includes(workspaceName)) {
      base = `${item.label} · ${workspaceName}`;
    }
  }

  if (repository && !base.includes(repository)) {
    return `${base} (${repository})`;
  }
  return base;
}

export function matchesStorageSearch(
  item: StorageReclaimableItem,
  query: string,
  categoryText: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystacks = [
    item.label,
    item.path,
    item.category,
    categoryText,
    item.workspaceTitle,
    item.workspaceId,
    item.repository,
    item.artifactType,
  ];
  return haystacks.some((value) => typeof value === 'string' && value.toLowerCase().includes(q));
}
