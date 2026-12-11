<!--
  One remote agent's run of a saved script as a radio choice in a panel menu,
  named by its machine as the bottom-bar sidebar names it.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import * as Menu from '$lib/components/ui/menu';
  import {
    selectLocalRunnerHostLabel,
    selectRemoteMachine,
  } from '$features/remote-machines/remote-machines-selectors';
  import { selectAgentSession } from '$store/renderer/slices/agent-session/agent-session-selectors';
  import type { ScriptMachineRun } from '../types';
  import { machineRunLocation } from '../utils/script-location';

  let { run }: { run: ScriptMachineRun } = $props();

  const agentIdStore = writable<string | undefined>(untrack(() => run.remoteAgentId));
  const machineIdStore = writable<string | undefined>(untrack(() => run.nodeId));
  $effect(() => {
    agentIdStore.set(run.remoteAgentId);
    machineIdStore.set(run.nodeId);
  });
  const agent$ = selectAgentSession(agentIdStore);
  const machine$ = selectRemoteMachine(machineIdStore);
  const hostLabel$ = selectLocalRunnerHostLabel(machineIdStore);
  const name = $derived(machineRunLocation(run, $agent$, $machine$, $hostLabel$).name);
</script>

<Menu.RadioItem value={run.remoteAgentId} textValue={name}>{name}</Menu.RadioItem>
