/**
 * Name rules and error classification for "Add GitHub/GitLab repo → Create"
 * (PROTOCOL integrations.md "Creating repositories", repository-checkout.md
 * "Creating a project"). The daemon re-validates; these rules only decide
 * what the form shows before a request.
 */
export type RepoCreateForge = 'github' | 'gitlab';

export type RepoNameIssue = 'empty' | 'invalid' | 'too-long';

const SLUG = /^[A-Za-z0-9._-]+$/;
const MAX_LENGTH: Record<RepoCreateForge, number> = { github: 100, gitlab: 255 };

/** GitLab's full `namespace/name` path limit (PROTOCOL repository-checkout.md). */
const GITLAB_PROJECT_PATH_MAX = 1024;

/** Mirrors `CheckoutCreateProjectQuerySchema`, so a rejected name never reaches the capture. */
export function repoNameIssue(
  forge: RepoCreateForge,
  name: string,
  owner = '',
): RepoNameIssue | null {
  if (name.length === 0) return 'empty';
  if (!SLUG.test(name) || name === '.' || name === '..') return 'invalid';
  if (forge === 'gitlab' && (name.startsWith('-') || /\.(git|atom)$/i.test(name))) return 'invalid';
  if (name.length > MAX_LENGTH[forge]) return 'too-long';
  if (forge === 'gitlab' && owner && owner.length + 1 + name.length > GITLAB_PROJECT_PATH_MAX)
    return 'too-long';
  return null;
}

/** Both forges turn spaces into dashes; do it while typing so the preview matches. */
export function normalizeRepoNameInput(value: string): string {
  return value.replace(/\s/g, '-');
}

export type RepoCreateFailure = 'name-taken' | 'failed';

/** A GitHub `-32602 { code: "repo-name-taken" }` or GitLab `unavailable: name-taken`. */
export function classifyRepoCreateError(error: unknown): RepoCreateFailure {
  if (!error || typeof error !== 'object') return 'failed';
  const value = error as { data?: { code?: unknown }; reason?: unknown };
  if (value.data?.code === 'repo-name-taken' || value.reason === 'name-taken') return 'name-taken';
  return 'failed';
}

export type RepoNameAvailability = 'available' | 'taken' | 'unknown';

export interface RepoCreateOwner {
  /** GitHub login or GitLab namespace full path; sent back as the owner. */
  id: string;
  label: string;
  kind: 'user' | 'group';
  avatarUrl?: string;
}

export interface RepoCreateRequest {
  owner: string;
  name: string;
  private: boolean;
}

/** Forge adapter for the Create form; each call resolves for the form's current owner. */
export interface RepoCreateSource {
  forge: RepoCreateForge;
  /** Shown before the owner, e.g. `github.com/`. */
  prefix: string;
  loadOwners(): Promise<RepoCreateOwner[]>;
  checkName(owner: string, name: string): Promise<RepoNameAvailability>;
  /** Resolves once the new repository is selected; rejects with the forge error. */
  create(request: RepoCreateRequest): Promise<void>;
}
