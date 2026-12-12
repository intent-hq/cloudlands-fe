import type { Workspace } from '../types';

export type BenchSummary = Pick<Workspace, 'displayStatus' | 'activity' | 'attention' | 'waiting'>;
export interface BenchWorkspace {
  id: string;
  title: string;
  waiting: boolean;
  sent: number;
  created?: number;
  status: BenchSummary;
  repository: string;
  agents: string[];
}

export function benchRepository(workspace: Pick<Workspace, 'repositoryOwner' | 'repositoryName'>) {
  return workspace.repositoryName
    ? [workspace.repositoryOwner, workspace.repositoryName].filter(Boolean).join('/')
    : '';
}
