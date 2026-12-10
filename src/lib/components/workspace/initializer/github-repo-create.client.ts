import { backendRequest } from '$lib/client/live/backend-transport';
import type { RepoCreateOwner, RepoCreateRequest, RepoNameAvailability } from './forge-repo-create';

interface GithubRepoOwnerWire {
  login: string;
  kind: 'user' | 'organization';
  avatarUrl?: string;
}

interface GithubRepoWire {
  owner: string;
  name: string;
  defaultBranch?: string;
}

/** `github.repos.owners` / `get` / `create` (PROTOCOL integrations.md "Creating repositories"). */
export const githubRepoCreateClient = {
  async owners(): Promise<RepoCreateOwner[]> {
    const result = await backendRequest<{ owners?: GithubRepoOwnerWire[] }>('github.repos.owners');
    return (result?.owners ?? []).map((owner) => ({
      id: owner.login,
      label: owner.login,
      kind: owner.kind === 'organization' ? 'group' : 'user',
      ...(owner.avatarUrl ? { avatarUrl: owner.avatarUrl } : {}),
    }));
  },

  /** `{ repo: null }` reads as available; a private repo the user cannot see does too. */
  async checkName(owner: string, name: string): Promise<RepoNameAvailability> {
    try {
      const result = await backendRequest<{ repo?: GithubRepoWire | null }>('github.repos.get', {
        owner,
        repo: name,
      });
      return result?.repo ? 'taken' : 'available';
    } catch {
      return 'unknown';
    }
  },

  async create(request: RepoCreateRequest): Promise<GithubRepoWire> {
    const result = await backendRequest<{ repo: GithubRepoWire }>('github.repos.create', {
      owner: request.owner,
      name: request.name,
      private: request.private,
    });
    return result.repo;
  },
};
