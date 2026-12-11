<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';
  import { setupStartOnPreview, startOnPreviewMachine } from './start-on.preview-fixtures';
  import { store } from '$store/renderer/store';
  import { setupPreviewProviders } from '$lib/components/settings/provider-selector.preview';
  import {
    setupModelPickerPreviewHandler,
    setupProviderSelectorPreviewHandlers,
  } from '../../../../test/catalog-preview-ipc';

  function setupPickerProviders() {
    const restoreProviders = setupPreviewProviders();
    const unavailable = { available: false };
    const restoreAvailability = setupProviderSelectorPreviewHandlers({
      hasAnyProvider: true,
      hiddenProviders: [],
      providers: {
        codex: { available: true, authenticated: true },
        claudeCode: unavailable,
        auggie: unavailable,
        cortex: unavailable,
        mock: unavailable,
        opencode: unavailable,
        pi: unavailable,
        droid: unavailable,
        grok: unavailable,
        unsloth: unavailable,
      },
    });
    const restoreModels = setupModelPickerPreviewHandler('codex', [
      { value: 'fixture-model', label: 'Fixture model' },
    ]);
    return () => {
      restoreModels();
      restoreAvailability();
      restoreProviders();
    };
  }

  function setupStartOnFixture(scenario: string) {
    if (scenario.startsWith('start-on-orchestrator'))
      // An orchestrator: Mac Studio is first in Settings → Machines but unreachable.
      return setupStartOnPreview(
        [
          startOnPreviewMachine('d-studio', 'Mac Studio', 'unreachable'),
          startOnPreviewMachine('d-mac', 'Mac mini', 'connected'),
          startOnPreviewMachine('d-lab', 'Lab PC', 'standby'),
        ],
        {
          orchestrator: true,
          order: [
            { kind: 'machine', nodeId: 'd-studio', name: 'Mac Studio' },
            { kind: 'machine', nodeId: 'd-mac', name: 'Mac mini' },
            { kind: 'machine', nodeId: 'd-lab', name: 'Lab PC' },
          ],
        },
      );
    if (scenario.startsWith('start-on-least-busy'))
      // Least busy in Settings → Machines: Auto leads and is preselected.
      return setupStartOnPreview(
        [
          startOnPreviewMachine('d-mac', 'Mac mini', 'connected'),
          startOnPreviewMachine('d-lab', 'Lab PC', 'standby'),
        ],
        {
          strategy: 'leastBusy',
          order: [
            { kind: 'local', name: 'intent1' },
            { kind: 'machine', nodeId: 'd-mac', name: 'Mac mini' },
            { kind: 'machine', nodeId: 'd-lab', name: 'Lab PC' },
          ],
        },
      );
    if (scenario === 'start-on-auto-pick')
      // Codex isn't signed in on the machine; the plain Default uses the Remote Ready profile.
      return setupStartOnPreview(
        [startOnPreviewMachine('d-mac', 'Mac mini', 'connected', ['fixture-model'], 'signed-out')],
        {
          catalog: {
            profiles: [
              {
                id: 'pkey00000001',
                providerRef: 'codex@pkey00000001',
                baseProviderId: 'codex',
                name: 'Team token',
                remoteCompatible: true,
              },
            ],
            defaultRemoteLaunch: { codex: 'machine-sign-in' },
          },
        },
      );
    if (scenario === 'start-on-local-runner-open')
      // The backend's own local runner stays a machine but is never a choice.
      return setupStartOnPreview(
        [
          startOnPreviewMachine('d-mac', 'Mac mini', 'connected'),
          {
            ...startOnPreviewMachine('d-runner', 'This computer (isolated)', 'connected'),
            localRunner: true,
          },
        ],
        {
          order: [
            { kind: 'local', name: 'intent1' },
            { kind: 'machine', nodeId: 'd-mac', name: 'Mac mini' },
          ],
        },
      );
    return setupStartOnPreview(
      scenario === 'start-on-none'
        ? []
        : [
            startOnPreviewMachine('d-mac', 'Mac mini', 'connected'),
            ...(scenario === 'start-on-unreachable'
              ? [startOnPreviewMachine('d-lab', 'Lab PC', 'unreachable')]
              : []),
          ],
    );
  }

  interface Props {
    state?:
      | 'populated'
      | 'orchestration'
      | 'sidebar'
      | 'empty'
      | 'compact'
      | 'welcome'
      | 'crowded'
      | 'builtin'
      | 'start-on-none'
      | 'start-on-machine'
      | 'start-on-unreachable'
      | 'start-on-open'
      | 'start-on-local-runner-open'
      | 'start-on-orchestrator'
      | 'start-on-orchestrator-open'
      | 'start-on-auto-pick'
      | 'start-on-least-busy'
      | 'start-on-least-busy-open';
  }
  export const preview = definePreview<Props>({
    id: 'initial-agent-picker',
    title: 'Initial agent picker',
    defaultState: 'populated',
    states: {
      builtin: { props: { state: 'builtin' } },
      populated: { props: { state: 'populated' } },
      orchestration: { props: { state: 'orchestration' } },
      sidebar: { props: { state: 'sidebar' } },
      empty: { props: { state: 'empty' } },
      compact: { props: { state: 'compact' } },
      welcome: { props: { state: 'welcome' } },
      crowded: { props: { state: 'crowded' } },
      // New Workspace → Start On (remote initial agent).
      'start-on-none': { props: { state: 'start-on-none' } },
      'start-on-machine': { props: { state: 'start-on-machine' } },
      // A machine not signed in to Codex: the plain Default auto-picks a Remote Ready profile.
      'start-on-auto-pick': { props: { state: 'start-on-auto-pick' } },
      'start-on-unreachable': { props: { state: 'start-on-unreachable' } },
      // The open machine list: backend and machine rows both show their platform.
      'start-on-open': { props: { state: 'start-on-open' } },
      // The backend's own local runner is a machine, but not a row here.
      'start-on-local-runner-open': { props: { state: 'start-on-local-runner-open' } },
      // An orchestrator: its first usable runner in Settings → Machines order is preselected.
      'start-on-orchestrator': { props: { state: 'start-on-orchestrator' } },
      'start-on-orchestrator-open': { props: { state: 'start-on-orchestrator-open' } },
      // Least busy: an Auto row leads and is preselected (no placement).
      'start-on-least-busy': { props: { state: 'start-on-least-busy' } },
      'start-on-least-busy-open': { props: { state: 'start-on-least-busy-open' } },
    },
  });
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { SPECIALISTS } from '$lib/constants/specialists';
  import StartOnPicker from './StartOnPicker.svelte';
  import { selectStartOnOptions } from '$features/remote-machines/remote-machines-selectors';
  import { startOnDefault } from '$features/remote-machines/start-on';
  import InitialAgentPicker from './InitialAgentPicker.svelte';
  import SpecialistDropdown from '$lib/components/chat/SpecialistDropdown.svelte';
  import RegularAgentWelcome from '$lib/components/chat/RegularAgentWelcome.svelte';
  import type { AgentSession } from '$shared/types/agent-session';
  import {
    setFileSpecialists,
    setFileSpecialistsLoaded,
    setCustomSpecialistsLoaded,
  } from '$store/renderer/slices/specialists/specialists-slice';
  import {
    selectFileSpecialists,
    selectFileSpecialistsLoaded,
    selectCustomSpecialistsLoaded,
  } from '$store/renderer/slices/specialists/specialists-selectors';

  let { state: scenario = 'populated' }: Props = $props();
  let selected = $state<string | null>(
    untrack(() => (scenario === 'welcome' ? 'fixture-developer' : null)),
  );
  let teamMode = $state(untrack(() => scenario === 'orchestration'));
  const welcomeSession = $derived({
    id: 'fixture-welcome-agent',
    backendSessionId: null,
    metadata: { specialist: selected },
  } as AgentSession);
  onDestroy(setupPickerProviders());
  const startOn = untrack(() => scenario.startsWith('start-on-'));
  let startOnMachineId = $state(
    untrack(() =>
      scenario === 'start-on-machine' || scenario === 'start-on-auto-pick' ? 'd-mac' : '',
    ),
  );
  if (startOn) onDestroy(setupStartOnFixture(untrack(() => scenario)));
  const startOnOptions$ = selectStartOnOptions();
  // Enough rows to overflow the specialist menu's height cap.
  const crowdedSpecialists = () =>
    Array.from({ length: 8 }, (_, index) => ({
      id: `fixture-crowded-${index + 1}`,
      name: `Crowded specialist ${index + 1}`,
      description: 'Keeps a steady pipeline of evidence-backed fixes across components.',
      model: 'fixture-model',
      codingAgent: 'codex',
      behaviorPrompt: '',
      filePath: `/fixture/crowded-${index + 1}.md`,
      source: 'user' as const,
      icon: 'developer',
    }));
  const previousFiles = selectFileSpecialists.select(store.state);
  const previousFilesLoaded = selectFileSpecialistsLoaded.select(store.state);
  const previousCustomLoaded = selectCustomSpecialistsLoaded.select(store.state);
  store.dispatch(
    setFileSpecialists(
      untrack(() =>
        scenario === 'builtin'
          ? SPECIALISTS.map((specialist) => ({
              ...specialist,
              model: '',
              behaviorPrompt: specialist.defaultBehaviorPrompt,
              filePath: `/fixture/${specialist.id}.md`,
              source: 'user' as const,
            }))
          : scenario === 'empty'
            ? []
            : [
                {
                  id: 'fixture-developer',
                  name: 'Developer',
                  description: 'Builds and verifies focused changes.',
                  model: 'fixture-model',
                  codingAgent: 'codex',
                  behaviorPrompt:
                    '## Developer\n\nWork on one focused task at a time.\n\nInspect the relevant components before changing them.\n\nUse the existing design system.\n\nPreserve keyboard and pointer behavior.\n\nVerify narrow and wide layouts.\n\nRun focused tests and report the results.',
                  filePath: '/fixture/developer.md',
                  source: 'user',
                  icon: 'developer',
                },
                {
                  id: 'fixture-long',
                  name: 'A specialist with a very long descriptive name',
                  description:
                    'Investigates difficult rendering problems and verifies accessible behavior in narrow application panels.',
                  model: 'fixture-model',
                  codingAgent: 'codex',
                  behaviorPrompt: '',
                  filePath: '/fixture/long.md',
                  source: 'user',
                  icon: 'reviewer',
                },
                {
                  id: 'fixture-coordinator',
                  name: 'Coordinator',
                  description: 'Plans the work and delegates it.',
                  model: 'fixture-model',
                  codingAgent: 'codex',
                  behaviorPrompt: '',
                  filePath: '/fixture/coordinator.md',
                  source: 'user',
                  icon: 'coordinator',
                  role: 'orchestrator',
                },
                ...(scenario === 'crowded' ? crowdedSpecialists() : []),
              ],
      ),
    ),
  );
  store.dispatch(setCustomSpecialistsLoaded(true));
  store.dispatch(setFileSpecialistsLoaded(true));
  onDestroy(() => {
    store.dispatch(setFileSpecialists(previousFiles));
    store.dispatch(setFileSpecialistsLoaded(previousFilesLoaded));
    store.dispatch(setCustomSpecialistsLoaded(previousCustomLoaded));
  });
</script>

<section
  class="w-full min-w-0 p-4 {scenario === 'sidebar' || startOn ? 'max-w-[300px]' : ''} {startOn
    ? 'ml-auto'
    : ''} {scenario.endsWith('-open') ? 'min-h-[420px]' : ''}"
  data-testid="specialist-fixture"
>
  {#if scenario === 'compact'}
    <SpecialistDropdown value={selected} onchange={(value) => (selected = value)} />
  {:else if scenario === 'welcome'}
    <RegularAgentWelcome
      session={welcomeSession}
      onSpecialistChange={(value) => (selected = value)}
    />
  {:else if scenario.endsWith('-open')}
    <StartOnPicker
      open
      value={startOnMachineId || startOnDefault($startOnOptions$)}
      options={$startOnOptions$}
      onChange={(id) => (startOnMachineId = id)}
    />
  {:else}
    <InitialAgentPicker
      bind:selectedSpecialist={selected}
      bind:isTeamMode={teamMode}
      bind:startOnMachineId
      selectedProvider="codex"
    />
  {/if}
  <output class="sr-only" data-testid="specialist-selection"
    >{teamMode ? 'orchestration' : (selected ?? 'general')}</output
  >
</section>
