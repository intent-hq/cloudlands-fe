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

export interface WorkspaceCreateErrorContext {
  /** The create ran on an Intent cloud tenant connection (Labs). */
  cloudTenant?: boolean;
  /** The daemon's `error.data` code and reason, when the caller holds them apart from `error`. */
  errorCode?: string;
  errorReason?: string;
}

function errorData(error: unknown): { code?: unknown; reason?: unknown } | null {
  if (!error || typeof error !== 'object' || !('data' in error)) return null;
  const data = (error as { data?: unknown }).data;
  return data && typeof data === 'object' ? (data as { code?: unknown; reason?: unknown }) : null;
}

/**
 * A cloud tenant runs repository workspaces only on a machine or sandbox
 * home (PROTOCOL `09-error-codes.md`, "Cloud tenant refusals"): with no
 * machine, the server fails the create with `placement-unavailable` reason
 * `no-agent-machine`. Other `cloud-managed` refusals (a clone URL the cloud
 * does not allow) keep the daemon's own message.
 */
export function cloudTenantNeedsMachine(
  data: { code?: unknown; reason?: unknown } | null | undefined,
): boolean {
  return data?.code === 'placement-unavailable' && data.reason === 'no-agent-machine';
}

export function formatWorkspaceCreateErrorToast(
  error: unknown,
  context: WorkspaceCreateErrorContext = {},
): WorkspaceCreateErrorToast {
  if (
    context.cloudTenant &&
    cloudTenantNeedsMachine(
      context.errorCode
        ? { code: context.errorCode, reason: context.errorReason }
        : errorData(error),
    )
  ) {
    return {
      title: m.workspace_cloudTenant_needsMachine_title(),
      description: m.workspace_cloudTenant_needsMachine_description(),
    };
  }
  const title = m.workspace_compactInitializer_createFailed_error();
  const detail = cleanWorkspaceCreateErrorDetail(error);
  if (!detail || detail === title || detail === m.workspace_client_createFailed_error()) {
    return { title };
  }
  return { title, description: detail };
}
