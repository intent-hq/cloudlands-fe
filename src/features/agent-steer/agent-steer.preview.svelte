<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  interface Props {
    /** Agent is mid-turn. */
    busy?: boolean;
    /** Live session can take a steer (`AgentLite.steerable`). */
    steerable?: boolean;
    /** Daemon advertises `agentSteer: 1`. */
    capability?: boolean;
    /** "⌘Enter steers a running agent" setting. */
    setting?: boolean;
    /** Keyboard-focus the Steer button so its tooltip shows. */
    focusSteer?: boolean;
  }

  export const preview = definePreview<Props>({
    id: 'agent-steer',
    title: 'Agent steer',
    defaultState: 'busy-steerable',
    states: {
      'busy-steerable': { props: { busy: true, steerable: true } },
      'busy-not-steerable': { props: { busy: true, steerable: false } },
      idle: { props: { busy: false, steerable: true } },
      'no-capability': { props: { busy: true, steerable: true, capability: false } },
      'hint-setting-on': { props: { busy: true, steerable: true, setting: true } },
      'hint-setting-off': { props: { busy: true, steerable: true, setting: false } },
      'steer-tooltip': { props: { busy: true, steerable: true, focusSteer: true } },
    },
  });
</script>

<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { writable } from 'svelte/store';
  import { store } from '$store/renderer/store';
  import {
    AgentStatus,
    WorkspaceStatus,
    type AgentSession,
    type QueuedMessage,
  } from '$shared/types';
  import { AgentId, WorkspaceId } from '$shared/types/branded-ids';
  import { bulkUpsertSessions } from '$store/renderer/slices/agent-session/agent-session-slice';
  import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
  import {
    setSteerByDefault,
    setForceSendSteers,
  } from '$store/renderer/slices/user-preferences/user-preferences-slice';
  import { admitLegacyPrincipal } from '../../test/fixtures/principal-state';
  import QueuedMessageList from '$lib/components/chat/QueuedMessageList.svelte';
  import ForceSendSteersSettings from '$lib/components/settings/ForceSendSteersSettings.svelte';
  import { ShortcutChip } from '$lib/components/ui/kbd';
  import { effectiveShortcutReadable } from '$lib/utils/effective-shortcuts';
  import { formatShortcut } from '$lib/utils/shortcuts';
  import { m } from '$shared/paraglide/messages.js';
  import { forceSendHintLabel } from './force-send-hint';
  import {
    selectSteerByDefaultAgent,
    selectAgentCanSteer,
    selectForceSendSteersAgent,
  } from './agent-steer-selectors';

  let {
    busy = true,
    steerable = true,
    capability = true,
    setting,
    focusSteer = false,
  }: Props = $props();

  const workspaceId = 'preview-agent-steer';
  const agentId = 'preview-agent-steer-agent';
  const createdAt = '2026-12-01T08:00:00Z';
  const agentIdStore = writable(agentId);
  const canSteer$ = selectAgentCanSteer(agentIdStore);
  const forceShortcut = effectiveShortcutReadable('chat.force-send');
  const steerFirst$ = selectSteerByDefaultAgent(agentIdStore);
  const forceSendSteers$ = selectForceSendSteersAgent(agentIdStore);
  let root: HTMLDivElement;

  $effect(() => {
    admitLegacyPrincipal('owner', capability ? { agentSteer: 1 } : {});
    store.dispatch(setSteerByDefault(setting === undefined));
    store.dispatch(setForceSendSteers(setting ?? false));
    store.dispatch(
      setWorkspaceEntity({
        id: WorkspaceId(workspaceId),
        title: 'Agent steer',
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
            id: AgentId(agentId),
            backendSessionId: null,
            workspaceId: WorkspaceId(workspaceId),
            name: 'Developer',
            status: busy ? AgentStatus.Processing : AgentStatus.Idle,
            messages: [],
            createdAt,
            updatedAt: createdAt,
            steerable,
          } as unknown as AgentSession,
        ],
        { preserveExplicitRuntimeFlags: true },
      ),
    );
  });

  // i18n-ignore (sample queued message supplied as fixture content)
  const messages: QueuedMessage[] = [
    {
      id: 'preview-steer-1',
      content: 'Also run the migration tests before you finish.',
      position: 0,
      queuedAt: createdAt,
    },
  ];

  // Focus shows the Steer tooltip only in the steer-tooltip state.
  onMount(() => {
    if (!focusSteer) return;
    // The Steer button mounts once the seeded store reports a steerable agent.
    let frame = 0;
    const focusWhenReady = () => {
      const steer = root?.querySelector<HTMLElement>('[data-testid="queued-message-steer"]');
      if (steer) steer.focus();
      else if (++frame < 120) requestAnimationFrame(focusWhenReady);
    };
    void tick().then(focusWhenReady);
  });
</script>

<div
  bind:this={root}
  class="flex w-full flex-col gap-4 bg-background p-4 text-foreground"
  data-can-steer={$canSteer$}
  data-force-send-steers={$forceSendSteers$}
>
  <QueuedMessageList
    {messages}
    ownPrincipalId="preview-self"
    ownerPrincipalId="preview-self"
    isHostOwner
    canSteer={$canSteer$}
    onsendnow={() => new Promise(() => undefined)}
    onremove={() => undefined}
    onedit={async () => ({ success: true })}
  />
  <!-- The composer send button's tooltip lines, rendered inline so the capture shows them. -->
  <div
    class="overlay-surface surface-inverse type-caption flex w-fit flex-col items-stretch gap-1.5 px-2 py-1"
    data-testid="agent-steer-hint"
  >
    <div class="flex items-center justify-between gap-3">
      <span class="type-caption"
        >{$steerFirst$
          ? m.chat_queuedMessages_steer_label()
          : m.chat_richInput_queueMessage_ariaLabel()}</span
      >
      <ShortcutChip>↵</ShortcutChip>
    </div>
    <div class="flex items-center justify-between gap-3">
      <span class="type-caption"
        >{$steerFirst$
          ? m.chat_richInput_queueMessage_ariaLabel()
          : forceSendHintLabel($forceSendSteers$)}</span
      >
      <div class="flex items-center gap-1 text-muted-foreground">
        <ShortcutChip>{formatShortcut($forceShortcut)}</ShortcutChip>
      </div>
    </div>
  </div>
  <div class="rounded-xl bg-card px-6 py-4">
    <ForceSendSteersSettings />
  </div>
</div>
