<script module lang="ts">
  import type { ComponentProps } from 'svelte';
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import WorkspaceSetupCard from './WorkspaceSetupCard.svelte';
  import { store } from '$store/renderer/store';
  import {
    beginWorkspaceCreateProgress,
    clearWorkspaceCreateProgress,
    workspaceCreateProgressReceived,
  } from '$store/renderer/slices/workspace-create-progress/workspace-create-progress-slice';
  import { principalContextChanged } from '$store/renderer/slices/principal/principal-slice';
  import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';

  type Props = ComponentProps<typeof WorkspaceSetupCard>;
  const base: Props = {
    repoName: 'sample-project',
    repoPath: '/demo/sample-project',
    worktreePath: '/demo/workspaces/ui-polish',
    branch: 'ui-polish',
    baseRef: 'origin/main',
    specialistId: 'developer',
    projectType: 'Node.js',
    onFocusSetupTerminal: () => {},
  };

  const cloneProgressId = 'workspace-setup-card-live-clone';

  function setupLiveClone() {
    store.dispatch(beginWorkspaceCreateProgress(cloneProgressId));
    store.dispatch(
      workspaceCreateProgressReceived(cloneProgressId, {
        phase: 'receiving',
        percent: 42,
        message: 'Receiving objects: 60%',
        transfer: {
          receivedObjects: 612_000,
          totalObjects: 1_020_000,
          receivedBytes: 123_400_000,
          bytesPerSecond: 5_700_000,
        },
      }),
    );
    return () => store.dispatch(clearWorkspaceCreateProgress(cloneProgressId));
  }

  function setupOrchestrator() {
    admitLegacyPrincipal('owner', {}, 'orchestrator');
    return () => store.dispatch(principalContextChanged(null));
  }

  export const preview = definePreview<Props>({
    id: 'workspace-setup-card',
    title: 'Workspace setup card',
    defaultState: 'ready',
    states: {
      starting: {
        props: { ...base, repoStatus: 'active', branchStatus: 'active', agentStatus: 'active' },
      },
      'live-clone': {
        props: {
          ...base,
          repoStatus: 'active',
          branchStatus: 'pending',
          agentStatus: 'pending',
          progressId: cloneProgressId,
        },
        setup: setupLiveClone,
      },
      ready: {
        props: {
          ...base,
          repoStatus: 'done',
          branchStatus: 'done',
          setupScriptStatus: 'done',
          agentStatus: 'done',
        },
      },
      'long-path': {
        props: {
          ...base,
          repoStatus: 'done',
          branchStatus: 'done',
          agentStatus: 'done',
          worktreePath: '/demo/workspaces/a-very-long-workspace-name-for-inline-wrapping',
          branch: 'a-very-long-feature-branch-name-for-wrapping',
        },
      },
      orchestrator: {
        props: {
          ...base,
          repoName: 'caepg_lp',
          repoPath: '/root/intent/repos/caepg-lp',
          worktreePath: '/root/intent/workspaces/vercel-build/caepg-lp',
          branch: 'vercel-build',
          repoStatus: 'done',
          branchStatus: 'done',
          setupScriptStatus: 'done',
          agentStatus: 'done',
        },
        setup: setupOrchestrator,
      },
    },
  });
</script>

<script lang="ts">
  let props: Props = $props();
</script>

<WorkspaceSetupCard {...props} />
