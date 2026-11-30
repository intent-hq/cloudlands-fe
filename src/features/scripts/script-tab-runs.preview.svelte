<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  interface Props {
    run?: 'backend' | 'running' | 'lost';
    menu?: boolean;
  }

  export const preview = definePreview<Props>({
    id: 'script-tab-runs',
    title: 'Script tab with remote runs',
    defaultState: 'backend-menu',
    states: {
      'backend-menu': { props: { run: 'backend', menu: true } },
      running: { props: { run: 'running' } },
      'running-menu': { props: { run: 'running', menu: true } },
      lost: { props: { run: 'lost' } },
    },
  });
</script>

<script lang="ts">
  import { createPanelHeaderContext } from '$lib/components/layout/panel-system/panel-header-context.svelte';
  import * as Menu from '$lib/components/ui/menu';
  import TerminalTabType from '$features/layout/tab-types/TerminalTabType.svelte';
  import { store } from '$store/renderer/store';
  import { AgentStatus, WorkspaceStatus, type AgentSession } from '$shared/types';
  import { AgentId, WorkspaceId } from '$shared/types/branded-ids';
  import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';
  import { bulkUpsertSessions } from '$store/renderer/slices/agent-session/agent-session-slice';
  import {
    setScriptsData,
    setScriptsInitialized,
    setScriptListState,
  } from '$store/renderer/slices/scripts/scripts-slice';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import { admitLegacyPrincipal } from '../../test/fixtures/principal-state';

  let { run = 'backend', menu = false }: Props = $props();
  const workspaceId = 'preview-script-tab-runs';
  const createdAt = '2026-11-30T06:18:00Z';
  const scriptId = 'preview-mac-setup';
  const header = createPanelHeaderContext();

  admitLegacyPrincipal('owner', { remoteScripts: 1 });
  store.dispatch(
    setWorkspaceEntity({
      id: WorkspaceId(workspaceId),
      myRole: 'owner',
      title: 'Script tab runs',
      branch: 'preview',
      path: '/preview/project',
      changesets: [],
      timeline: [],
      conversationInfo: [],
      status: WorkspaceStatus.Active,
      createdAt,
      updatedAt: createdAt,
    }),
  );
  store.dispatch(
    bulkUpsertSessions(
      [
        {
          id: AgentId('preview-mac-agent'),
          backendSessionId: null,
          workspaceId: WorkspaceId(workspaceId),
          name: 'Mac worker',
          status: AgentStatus.Idle,
          messages: [],
          createdAt,
          updatedAt: createdAt,
          nodeId: 'preview-node-mac',
          nodeName: 'Mac Studio',
          placement: { target: 'remote', checkout: 'isolated', os: 'macos', arch: 'aarch64' },
        } as unknown as AgentSession,
      ],
      { preserveExplicitRuntimeFlags: true },
    ),
  );

  $effect(() => {
    store.dispatch(
      setScriptsData(workspaceId, [
        {
          id: scriptId,
          workspaceId,
          name: 'mac-setup',
          command: './scripts/setup.sh',
          mode: 'command',
          source: 'user',
          createdAt,
          runtime: { status: 'idle', restartCount: 0 },
          machineRuns: [
            {
              remoteAgentId: 'preview-mac-agent',
              nodeId: 'preview-node-mac',
              runtime:
                run === 'lost'
                  ? {
                      status: 'exited',
                      exitCode: -1,
                      restartCount: 0,
                      error: 'remote-script-lost: the machine disconnected',
                    }
                  : { status: 'running', restartCount: 0, pid: 4242 },
            },
          ],
        },
      ]),
    );
    store.dispatch(setScriptsInitialized(workspaceId, true));
    store.dispatch(setScriptListState(workspaceId, false, undefined));
  });

  const tab: PanelTab = $derived({
    id: 'preview-script-tab',
    type: 'terminal',
    title: 'mac-setup',
    closable: true,
    scriptId,
    ...(run === 'backend' ? {} : { remoteAgentId: 'preview-mac-agent' }),
  });
</script>

<div class="flex h-120 w-full flex-col bg-background text-foreground">
  <div class="flex items-center justify-between px-3 py-1.5">
    <span class="type-caption">mac-setup</span>
    <Menu.Root open={menu}>
      <Menu.Trigger aria-label="Panel actions">⋯</Menu.Trigger>
      <Menu.Content portal={false} align="end">
        {@render header.actions.current?.display?.()}
        {@render header.actions.current?.actions?.()}
      </Menu.Content>
    </Menu.Root>
  </div>
  <div class="min-h-0 flex-1">
    <TerminalTabType {tab} {workspaceId} isActive={true} isPanelFocused={true} />
  </div>
</div>
