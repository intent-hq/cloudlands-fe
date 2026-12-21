<!--
  The new-terminal "+" on an orchestrator (`terminalTargets: 1`): opens a list
  of where the terminal can run (the workspace home, remote agents' sandboxes,
  other machines) and creates it on the chosen one. Rows that cannot open a
  terminal now are disabled with their reason. Without targets it is the plain
  "+" button.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import * as Menu from '$lib/components/ui/menu';
  import { Button } from '$lib/components/ui/button';
  import { Tooltip } from '$lib/components/ui/tooltip';
  import Fa from 'svelte-fa';
  import { faPlus } from '@fortawesome/free-solid-svg-icons';
  import { faCube, faDesktop, faServer } from '$lib/icons/phosphor-icons';
  import { m } from '$shared/paraglide/messages.js';
  import type { TerminalTarget } from '$lib/client/app-client';

  interface Props {
    /** Whether the backend offers targets; false keeps the plain button. */
    enabled: boolean;
    disabled?: boolean;
    loadTargets: () => Promise<TerminalTarget[]>;
    onCreate: (target?: TerminalTarget) => void;
    /** Previews: start open, drawn in place. */
    defaultOpen?: boolean;
    staticPosition?: boolean;
  }

  let {
    enabled,
    disabled = false,
    loadTargets,
    onCreate,
    defaultOpen = false,
    staticPosition = false,
  }: Props = $props();

  let open = $state(untrack(() => defaultOpen));
  let targets = $state<TerminalTarget[] | null>(null);
  let failed = $state(false);
  let request = 0;

  const home = $derived(targets?.filter((t) => t.kind === 'home') ?? []);
  const sandboxes = $derived(targets?.filter((t) => t.kind === 'agent') ?? []);
  const machines = $derived(targets?.filter((t) => t.kind === 'machine') ?? []);

  $effect(() => {
    if (!open) return;
    const current = ++request;
    failed = false;
    loadTargets().then(
      (rows) => {
        if (current === request) targets = rows;
      },
      () => {
        if (current === request) failed = true;
      },
    );
  });

  function reasonLabel(target: TerminalTarget): string | undefined {
    if (target.available) return undefined;
    switch (target.reason) {
      case 'update-required':
        return m.terminal_targetMenu_updateRequired_reason();
      case 'home-unavailable':
        return m.terminal_targetMenu_homeUnavailable_reason();
      case 'agent-stopped':
        return m.terminal_targetMenu_agentStopped_reason();
      default:
        return m.terminal_targetMenu_offline_reason();
    }
  }

  function rowLabel(target: TerminalTarget): string {
    return target.kind === 'agent' && target.machineName
      ? m.terminal_targetMenu_agentRow_label({ agent: target.label, machine: target.machineName })
      : target.label;
  }
</script>

{#snippet plusButton(props: Record<string, unknown>)}
  <Button
    {...props}
    variant="ghost-light"
    size="icon-xs"
    class="text-muted-foreground/75 cursor-pointer a11y-ignore"
    {disabled}
    active={open}
    aria-label={m.terminal_quakeOverlay_newTerminal_ariaLabel()}
  >
    <Fa icon={faPlus} class="size-2.75" />
  </Button>
{/snippet}

{#snippet row(target: TerminalTarget, icon: typeof faServer)}
  <Menu.CommandItem
    {icon}
    label={rowLabel(target)}
    disabledReason={reasonLabel(target)}
    data-terminal-target={target.kind}
    onSelect={() => {
      if (target.available) onCreate(target);
    }}
  />
{/snippet}

<Tooltip
  content={m.terminal_quakeOverlay_newTerminal_tooltip()}
  side="top"
  class="mr-auto pl-1"
  delayDuration={300}
>
  {#if enabled}
    <Menu.Root bind:open {staticPosition}>
      <!-- i18n-ignore (snippet parameter type annotation, not UI text) -->
      {#snippet triggerChild({ props }: { props: Record<string, unknown> })}
        {@render plusButton(props)}
      {/snippet}
      <Menu.Trigger child={triggerChild} />
      <Menu.Content align="start" side="top" class="min-w-56">
        {#if failed}
          <Menu.Item disabled>{m.terminal_targetMenu_failed_label()}</Menu.Item>
        {:else if targets === null}
          <Menu.Item disabled>{m.terminal_targetMenu_loading_label()}</Menu.Item>
        {:else}
          {#if home.length > 0}
            <Menu.Group>
              <Menu.Label>{m.terminal_targetMenu_home_label()}</Menu.Label>
              {#each home as target (target.nodeId ?? 'home')}
                {@render row(target, faDesktop)}
              {/each}
            </Menu.Group>
          {/if}
          {#if sandboxes.length > 0}
            <Menu.Separator />
            <Menu.Group>
              <Menu.Label>{m.terminal_targetMenu_sandboxes_label()}</Menu.Label>
              {#each sandboxes as target (target.remoteAgentId)}
                {@render row(target, faCube)}
              {/each}
            </Menu.Group>
          {/if}
          {#if machines.length > 0}
            <Menu.Separator />
            <Menu.Group>
              <Menu.Label>{m.terminal_targetMenu_machines_label()}</Menu.Label>
              {#each machines as target (target.nodeId)}
                {@render row(target, faServer)}
              {/each}
            </Menu.Group>
          {/if}
        {/if}
      </Menu.Content>
    </Menu.Root>
  {:else}
    {@render plusButton({ onclick: () => onCreate() })}
  {/if}
</Tooltip>
