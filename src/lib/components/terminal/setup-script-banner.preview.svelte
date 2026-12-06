<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  interface Props {
    narrow?: boolean;
  }

  export const preview = definePreview<Props>({
    id: 'setup-script-banner',
    title: 'Setup script banner',
    defaultState: 'default',
    states: {
      default: { props: {} },
      narrow: { props: { narrow: true } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { appClient } from '$lib/client';
  import { WorkspaceStatusEnum } from '$shared/types';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import { store } from '$store/renderer/store';
  import {
    removeWorkspaceEntity,
    setWorkspaceEntity,
  } from '$store/renderer/slices/workspace/workspace-slice';
  import {
    hydrateSetupScriptBannerState,
    setupScriptBannerStateCleared,
  } from '$store/renderer/slices/setup-scripts/setup-scripts-slice';
  import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';
  import SetupScriptBanner from './SetupScriptBanner.svelte';

  let { narrow = false }: Props = $props();
  const workspaceId = 'setup-script-banner-preview';
  const timestamp = '2026-12-06T00:00:00.000Z';

  const previousGet = appClient.setupScripts.get;
  untrack(() => {
    appClient.setupScripts.get = async () => null;
    admitLegacyPrincipal('owner');
    store.dispatch(
      setWorkspaceEntity({
        id: WorkspaceId(workspaceId),
        title: 'Preview workspace',
        repositoryPath: '/tmp/setup-script-banner-preview',
        branch: 'main',
        changesets: [],
        timeline: [],
        conversationInfo: [],
        myRole: 'owner',
        status: WorkspaceStatusEnum.Active,
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
    store.dispatch(hydrateSetupScriptBannerState({}));
  });

  onDestroy(() => {
    appClient.setupScripts.get = previousGet;
    store.dispatch(removeWorkspaceEntity(workspaceId));
    store.dispatch(setupScriptBannerStateCleared());
  });
</script>

<div class="bg-background p-6 text-foreground">
  <div
    class="relative border border-border bg-background {narrow
      ? 'w-[560px]'
      : 'w-full max-w-[960px]'}"
  >
    <div class="h-24 bg-background"></div>
    <SetupScriptBanner {workspaceId} />
  </div>
</div>
