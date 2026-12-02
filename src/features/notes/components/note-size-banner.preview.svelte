<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  interface Props {
    size?: 'large' | 'too-large';
    tidyUp?: boolean;
    collaborator?: boolean;
  }

  export const preview = definePreview<Props>({
    id: 'note-size-banner',
    title: 'Note size banner',
    defaultState: 'large',
    states: {
      large: { props: { size: 'large' } },
      'too-large': { props: { size: 'too-large' } },
      'other-note': { props: { size: 'too-large', tidyUp: false } },
      collaborator: { props: { size: 'large', collaborator: true } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { m } from '$shared/paraglide/messages.js';
  import { WorkspaceStatusEnum } from '$shared/types';
  import { WorkspaceId } from '$shared/types/branded-ids';
  import { store } from '$store/renderer/store';
  import {
    removeWorkspaceEntity,
    setWorkspaceEntity,
  } from '$store/renderer/slices/workspace/workspace-slice';
  import { admitLegacyPrincipal } from '../../../test/fixtures/principal-state';
  import NoteSizeBanner from './NoteSizeBanner.svelte';

  let { size = 'large', tidyUp = true, collaborator = false }: Props = $props();
  const workspaceId = 'note-size-banner-preview';
  const timestamp = '2026-12-02T00:00:00.000Z';

  untrack(() => {
    admitLegacyPrincipal(collaborator ? 'guest' : 'owner');
    store.dispatch(
      setWorkspaceEntity({
        id: WorkspaceId(workspaceId),
        title: 'Release runbook',
        path: '/tmp/note-size-banner-preview',
        branch: 'main',
        changesets: [],
        timeline: [],
        conversationInfo: [],
        myRole: collaborator ? 'collaborator' : 'owner',
        status: WorkspaceStatusEnum.Active,
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
  });
  onDestroy(() => store.dispatch(removeWorkspaceEntity(workspaceId)));

  const message = $derived(
    size === 'large'
      ? m.workspace_noteWithComments_large_label({ sizeKb: '142', limitKb: '200' })
      : m.workspace_noteWithComments_tooLarge_label({ sizeKb: '236' }),
  );
</script>

<div class="w-full max-w-3xl bg-background p-6 text-foreground">
  <NoteSizeBanner {workspaceId} {tidyUp} {message} />
</div>
