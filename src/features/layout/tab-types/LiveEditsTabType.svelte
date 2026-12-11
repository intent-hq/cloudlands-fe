<script lang="ts">
  /**
   * Live File Edits Tab Type Component
   *
   * Streams workspace file edits in real time with a follow-latest diff viewer.
   */

  import { toStore } from 'svelte/store';
  import type { TabTypeComponentProps } from './registry';
  import LiveFileEditsView from '$features/live-file-edits/components/LiveFileEditsView.svelte';
  import { buildLiveEditItems } from '$features/live-file-edits/utils/live-edit-stream';
  import type { TrackedChange } from '$features/file-tracking/types';
  import { getPanelHeaderContext } from '$lib/components/layout/panel-system/panel-header-context.svelte';
  import ViewSettingsDropdown from '../components/ViewSettingsDropdown.svelte';
  import {
    changesConsumerMounted,
    changesConsumerUnmounted,
  } from '$store/renderer/slices/changes/changes-slice';
  import { selectFileTrackingChanges } from '$store/renderer/slices/changes/changes-selectors';
  import {
    selectLiveFileEditCountsByPath,
    selectLiveFileEditEntries,
    selectLiveFileEditLatestSequence,
  } from '$store/renderer/slices/live-file-edits/live-file-edits-selectors';
  import { clearLiveFileEdits } from '$store/renderer/slices/live-file-edits/live-file-edits-slice';
  import { selectAllWorkspaceAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import { openAgentTabRequested } from '$store/renderer/slices/app-layout/app-layout-slice';
  import {
    openWorkspaceDiff,
    openWorkspaceFile,
  } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import {
    selectDiffSideBySide,
    selectFoldUnchanged,
    selectLineWrapping,
  } from '$store/renderer/slices/ui-layout/ui-layout-selectors';
  import {
    toggleDiffSideBySide,
    toggleFoldUnchanged,
    toggleLineWrapping,
  } from '$store/renderer/slices/ui-layout/ui-layout-slice';
  import { store as appStore } from '$store/renderer/store';

  let { workspaceId, isActive }: TabTypeComponentProps = $props();

  const headerContext = getPanelHeaderContext();
  const workspaceId$ = toStore(() => workspaceId);

  const lineWrapping = selectLineWrapping();
  const foldUnchanged = selectFoldUnchanged();
  const diffSideBySide = selectDiffSideBySide();

  const liveEntries$ = selectLiveFileEditEntries(workspaceId$);
  const editCountsByPath$ = selectLiveFileEditCountsByPath(workspaceId$);
  const latestSequence$ = selectLiveFileEditLatestSequence(workspaceId$);
  const ftChanges$ = selectFileTrackingChanges(workspaceId$);
  const agents$ = selectAllWorkspaceAgents(workspaceId$);

  let hideSeeded = $state(false);

  $effect(() => {
    const wsId = workspaceId;
    if (!isActive || !wsId) return;
    appStore.dispatch(changesConsumerMounted(wsId, 'files'));
    return () => appStore.dispatch(changesConsumerUnmounted(wsId, 'files'));
  });

  // Reset hideSeeded when switching workspaces.
  $effect(() => {
    void workspaceId;
    hideSeeded = false;
  });

  const agentNamesById = $derived.by(() => {
    const map: Record<string, string> = {};
    for (const agent of $agents$) {
      if (agent.id && agent.name) map[agent.id] = agent.name;
    }
    return map;
  });

  const items = $derived(
    buildLiveEditItems({
      liveEntries: $liveEntries$,
      editCountsByPath: $editCountsByPath$,
      trackedChanges: $ftChanges$,
      agentNamesById,
      includeSeeded: !hideSeeded,
    }),
  );

  function resolveSourcePanelId(event?: MouseEvent): string | undefined {
    const panelElement = (event?.target as HTMLElement | null)?.closest('[data-panel-id]');
    return panelElement?.getAttribute('data-panel-id') ?? undefined;
  }

  function handleClear() {
    hideSeeded = true;
    appStore.dispatch(clearLiveFileEdits(workspaceId));
  }

  function handleOpenFile(filePath: string, event?: MouseEvent) {
    const openInAdjacentPanel = event?.metaKey || event?.ctrlKey || false;
    appStore.dispatch(
      openWorkspaceFile(workspaceId, filePath, {
        openInAdjacentPanel,
        sourcePanelId: resolveSourcePanelId(event),
      }),
    );
  }

  function handleOpenDiff(change: TrackedChange, event?: MouseEvent) {
    const openInAdjacentPanel = event?.metaKey || event?.ctrlKey || false;
    appStore.dispatch(
      openWorkspaceDiff(workspaceId, change as never, {
        filePath: change.relativePath || change.file,
        changeId: change.id,
        openInAdjacentPanel,
        sourcePanelId: resolveSourcePanelId(event),
      }),
    );
  }

  function handleOpenAgent(agentId: string, event?: MouseEvent) {
    const openInAdjacentPanel = event?.metaKey || event?.ctrlKey || false;
    appStore.dispatch(
      openAgentTabRequested(workspaceId, {
        agentId,
        openInAdjacentPanel,
        sourcePanelId: resolveSourcePanelId(event),
      }),
    );
  }

  $effect(() => {
    if (!headerContext || !isActive) return;
    headerContext.registerActions({ display: liveEditsDisplayActions });
  });
</script>

{#snippet liveEditsDisplayActions()}
  <ViewSettingsDropdown
    embedded
    foldEnabled={$foldUnchanged}
    onToggleFold={() => appStore.dispatch(toggleFoldUnchanged())}
    wrapEnabled={$lineWrapping}
    onToggleWrap={() => appStore.dispatch(toggleLineWrapping())}
    splitEnabled={$diffSideBySide}
    onToggleSplit={() => appStore.dispatch(toggleDiffSideBySide())}
  />
{/snippet}

<LiveFileEditsView
  {workspaceId}
  {items}
  latestSequence={$latestSequence$}
  active={isActive}
  viewMode={$diffSideBySide ? 'split' : 'unified'}
  foldUnchanged={$foldUnchanged}
  lineWrapping={$lineWrapping}
  onClear={handleClear}
  onOpenFile={handleOpenFile}
  onOpenDiff={handleOpenDiff}
  onOpenAgent={handleOpenAgent}
/>
