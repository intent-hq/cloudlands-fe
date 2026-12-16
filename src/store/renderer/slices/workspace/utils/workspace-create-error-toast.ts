import { m } from '$shared/paraglide/messages.js';

export interface WorkspaceCreateErrorToast {
  title: string;
  description?: string;
}

const CLONE_FAILED_PREFIX = /^workspace\.create clone failed \([^)]+\):\s*/i;

function normalizeErrorDetail(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  return raw.replace(/\s+/g, ' ').trim();
}

function cleanWorkspaceCreateErrorDetail(error: unknown): string {
  const normalized = normalizeErrorDetail(error);
  if (!normalized) return '';
  const stripped = normalized.replace(CLONE_FAILED_PREFIX, '').trim();
  return stripped || normalized;
}

export function formatWorkspaceCreateErrorToast(error: unknown): WorkspaceCreateErrorToast {
  const title = m.workspace_compactInitializer_createFailed_error();
  const detail = cleanWorkspaceCreateErrorDetail(error);
  if (!detail || detail === title || detail === m.workspace_client_createFailed_error()) {
    return { title };
  }
  return { title, description: detail };
}
