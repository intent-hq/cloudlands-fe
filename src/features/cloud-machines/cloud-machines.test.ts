/**
 * E2B contracts the app relies on: wire parsing (no key, ever), the Start On
 * row and its placement, which configurations can run on E2B, and how an
 * agent on E2B and its errors read.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { m } from '$shared/paraglide/messages.js';
import {
  cloudProviderOfEntryId,
  estimateCloudCost,
  nextCloudEntryName,
  parseCloudMachineError,
  parseCloudMachineProvider,
} from '$shared/types/cloud-machines';
import { parseRemoteMachine } from '$shared/types/remote-machines';
import { AgentPlacementRequestSchema, AgentNodeFieldsSchema } from '$shared/types/agent-node';
import { store } from '$store/renderer/store';
import { backendReconnected } from '$store/renderer/slices/workspace-lifecycle/workspace-lifecycle-slice';
import type { AgentSession } from '$shared/types';
import type { ProviderProfilesState } from '$store/renderer/slices/provider-settings/provider-settings-types';
import {
  initialAgentPlacement,
  startOnSubmitted,
  resolveStartOn,
  START_ON_BACKEND,
  START_ON_E2B,
  startOnCloudId,
  startOnOptions,
  startOnVisible,
  type StartOnCloudEntry,
} from '$features/remote-machines/start-on';
import {
  agentMachineChipLabel,
  agentMachineLocation,
  agentPlacementNoticeKind,
  placementFailure,
} from '$features/remote-machines/agent-location';
import { cloudStartFailureView } from '$features/remote-machines/cloud-start-failure';
import {
  AGENT37_ENTRY,
  AGENT37_SANDBOXES,
  E2B_PROVIDER,
  E2B_SANDBOXES,
  NORTHFLANK_ENTRY,
  NORTHFLANK_SANDBOXES,
  NOMAC_ENTRY,
  NOMAC_SANDBOXES,
  TEAM_ENTRY,
  TEAM_SANDBOXES,
  VERCEL_ENTRY,
  VERCEL_SANDBOXES,
  setupCloudMachinesFixture,
} from '../../test/cloud-machines-preview';
import { remoteMachinesLoaded } from '$features/remote-machines/remote-machines-slice';
import {
  selectRemoteMachine,
  selectStartOnOptions,
} from '$features/remote-machines/remote-machines-selectors';
import {
  providerProfilesLoaded,
  setProviderEnabled,
} from '$store/renderer/slices/provider-settings/provider-settings-slice';
import { providerCatalogLoaded } from '$store/renderer/slices/provider-catalog/provider-catalog-slice';
import { cloudProfileBlockReason, startOnCloud } from './cloud-machines-selectors';
import {
  cloudDashboardUrl,
  cloudEntryRelayLabel,
  cloudSandboxCountsLabel,
  cloudErrorText,
  formatUptime,
  liveRunningSeconds,
  sandboxLabel,
} from './cloud-machines-format';

/** A Start On id the user picked, as sent. */
const picked = (id: string) => startOnSubmitted(id, id);

describe('wire parsing', () => {
  it('drops a key the backend must never send, and unknown providers', () => {
    const provider = parseCloudMachineProvider({ ...E2B_PROVIDER, apiKey: 'e2b_sk_x' });
    expect(provider).not.toHaveProperty('apiKey');
    expect(parseCloudMachineProvider({ ...E2B_PROVIDER, provider: 'modal' })).toBeNull();
  });

  it('reads named entries, and an older row without provider only as the entry "e2b"', () => {
    expect(parseCloudMachineProvider(TEAM_ENTRY)).toEqual(TEAM_ENTRY);
    const { provider: _kind, ...legacy } = E2B_PROVIDER;
    expect(parseCloudMachineProvider(legacy)).toEqual(E2B_PROVIDER);
    expect(parseCloudMachineProvider({ ...legacy, id: TEAM_ENTRY.id })).toBeNull();
    const { cloudMachineId: _id, ...oldCloud } = E2B_SANDBOXES[0]!.cloud!;
    expect(
      parseRemoteMachine({ ...E2B_SANDBOXES[0], cloud: oldCloud })?.cloud?.cloudMachineId,
    ).toBe('e2b');
    expect(parseRemoteMachine(TEAM_SANDBOXES[0])?.cloud?.cloudMachineId).toBe(TEAM_ENTRY.id);
  });

  it('keeps only known, well-formed sizes and defaults the saved size', () => {
    const provider = parseCloudMachineProvider({
      ...E2B_PROVIDER,
      size: '3x5',
      sizes: [
        { id: '2x4', vcpu: 2, memoryMiB: 4096, plan: 'hobby' },
        { id: '64x1', vcpu: 64 },
      ],
    });
    expect(provider?.size).toBe('4x8');
    expect(provider?.sizes.map((size) => size.id)).toEqual(['2x4']);
  });

  it('reads the cloud field of a sandbox row and nothing for an exposed machine', () => {
    expect(parseRemoteMachine(E2B_SANDBOXES[0])?.cloud?.startedBy.displayName).toBe('Clément');
    expect(parseRemoteMachine({ ...E2B_SANDBOXES[0], cloud: { provider: 'e2b' } })?.cloud).toBe(
      undefined,
    );
  });

  it('parses the three cloud error codes and ignores others', () => {
    expect(
      parseCloudMachineError({ code: 'cloud-quota', limit: 'plan', retryable: false }),
    ).toEqual({
      code: 'cloud-quota',
      limit: 'plan',
      retryable: false,
    });
    expect(
      parseCloudMachineError({ code: 'cloud-profile-required', providerRef: 'claude-code' }),
    ).toEqual({ code: 'cloud-profile-required', providerRef: 'claude-code' });
    expect(parseCloudMachineError({ code: 'machine-in-use' })).toBeNull();
  });

  it('accepts target e2b only as a bare isolated placement', () => {
    expect(AgentPlacementRequestSchema.safeParse({ target: 'e2b' }).success).toBe(true);
    expect(
      AgentPlacementRequestSchema.safeParse({ target: 'e2b', checkout: 'isolated' }).success,
    ).toBe(true);
    expect(AgentPlacementRequestSchema.safeParse({ target: 'e2b', nodeId: 'x' }).success).toBe(
      false,
    );
    expect(AgentPlacementRequestSchema.safeParse({ target: 'e2b', os: 'linux' }).success).toBe(
      false,
    );
    expect(
      AgentPlacementRequestSchema.safeParse({ target: 'e2b', checkout: 'shared' }).success,
    ).toBe(false);
  });

  it('accepts cloudMachineId only with target e2b', () => {
    expect(
      AgentPlacementRequestSchema.safeParse({ target: 'e2b', cloudMachineId: TEAM_ENTRY.id })
        .success,
    ).toBe(true);
    expect(
      AgentPlacementRequestSchema.safeParse({
        target: 'remote',
        checkout: 'isolated',
        nodeId: 'd-mac',
        cloudMachineId: 'e2b',
      }).success,
    ).toBe(false);
    expect(AgentPlacementRequestSchema.safeParse({ cloudMachineId: 'e2b' }).success).toBe(false);
  });

  it('keeps an e2b agent projection, including a linked sandbox and cloudStart', () => {
    const parsed = AgentNodeFieldsSchema.parse({
      nodeId: 'sb-1',
      nodeName: 'E2B',
      placement: { target: 'e2b', checkout: 'isolated' },
      cloudStart: { step: 'connecting' },
    });
    expect(parsed.placement?.target).toBe('e2b');
    expect(parsed.cloudStart?.step).toBe('connecting');
  });
});

describe('cost and uptime', () => {
  it('estimates from E2B rates and advances only while running', () => {
    expect(estimateCloudCost('4x8', 3600)).toBeCloseTo(0.3312, 4);
    expect(estimateCloudCost('weird', 3600)).toBeNull();
    const running = E2B_SANDBOXES[0]!;
    const paused = E2B_SANDBOXES[2]!;
    expect(liveRunningSeconds(running, 1000, 61_000)).toBe(42 * 60 + 60);
    expect(liveRunningSeconds(paused, 1000, 61_000)).toBe(17 * 60);
    expect(formatUptime(72 * 60)).toBe(
      m.cloudMachines_uptime_hoursMinutes({ hours: '1', minutes: '12' }),
    );
    expect(formatUptime(30)).toBe(m.cloudMachines_uptime_underMinute());
    expect(sandboxLabel(running)).toBe('iOS build fixer');
    expect(sandboxLabel(TEAM_SANDBOXES[0]!, TEAM_ENTRY.name)).toBe('Release notes');
  });
});

describe('Start On', () => {
  const machines = [{ ...E2B_SANDBOXES[0]!, id: 'd-mac', name: 'Mac', cloud: undefined }];
  const entry = (
    cloudMachineId: string,
    unavailableReason: string | null = null,
    needsProfile = true,
  ) =>
    ({
      cloudMachineId,
      label: `E2B · ${cloudMachineId}`,
      unavailableReason,
      needsProfile,
    }) as StartOnCloudEntry;

  it('adds one row per entry after the machines, with the profile hint', () => {
    const options = startOnOptions({
      backendLabel: 'Box',
      machines,
      cloud: [entry('e2b'), entry(TEAM_ENTRY.id, 'key rejected')],
    });
    expect(options.slice(-2)).toMatchObject([
      { id: START_ON_E2B, label: 'E2B · e2b', kind: 'cloud', disabled: false },
      {
        id: startOnCloudId(TEAM_ENTRY.id),
        kind: 'cloud',
        disabled: true,
        reason: 'key rejected',
      },
    ]);
    expect(options.at(-2)?.hint).toBe(m.cloudMachines_startOn_hint());
    const ready = startOnOptions({
      backendLabel: 'Box',
      machines,
      cloud: [entry('e2b', null, false)],
    });
    expect(ready.at(-1)?.hint).toBeUndefined();
    expect(
      startOnOptions({ backendLabel: 'Box', machines, cloud: [] }).some((o) => o.kind === 'cloud'),
    ).toBe(false);
  });

  it('shows with E2B alone, and falls back to the backend when an entry cannot run the model', () => {
    const cloud = [entry('e2b'), entry(TEAM_ENTRY.id, 'needs a key')];
    expect(
      startOnVisible({ remoteMachinesVisible: true, supported: true, machines: [], cloud }),
    ).toBe(true);
    expect(resolveStartOn(START_ON_E2B, [], cloud)).toBe(START_ON_E2B);
    expect(resolveStartOn(startOnCloudId(TEAM_ENTRY.id), [], cloud)).toBe(START_ON_BACKEND);
    expect(resolveStartOn(startOnCloudId('e2b-gone'), [], cloud)).toBe(START_ON_BACKEND);
    expect(resolveStartOn(START_ON_E2B, [], null)).toBe(START_ON_BACKEND);
  });

  it('names the entry in the placement only when the backend keeps entries', () => {
    expect(initialAgentPlacement(picked(START_ON_E2B))).toEqual({
      target: 'e2b',
      checkout: 'isolated',
    });
    expect(
      initialAgentPlacement(picked(startOnCloudId(TEAM_ENTRY.id)), { cloudEntries: true }),
    ).toEqual({
      target: 'e2b',
      checkout: 'isolated',
      cloudMachineId: TEAM_ENTRY.id,
    });
    expect(initialAgentPlacement(picked('d-mac'), { cloudEntries: true })).toEqual({
      target: 'remote',
      checkout: 'isolated',
      nodeId: 'd-mac',
    });
  });
});

describe('which configurations can run on E2B', () => {
  const env = (set: boolean) =>
    set
      ? [{ key: 'ANTHROPIC_API_KEY', kind: 'set' as const, value: '••••' }]
      : [{ key: 'X', kind: 'unset' as const }];

  function seed(profiles: Partial<ProviderProfilesState>) {
    store.init();
    store.dispatch(backendReconnected());
    const state = store.state as unknown as {
      cloudMachines: { providers: Record<string, unknown> };
      providerSettings: { profiles: ProviderProfilesState };
    };
    state.cloudMachines.providers = { e2b: E2B_PROVIDER };
    state.providerSettings.profiles = { ...state.providerSettings.profiles, ...profiles };
  }

  beforeEach(() => seed({}));

  it('blocks a Default with no overrides once the profile list is read', () => {
    seed({ loadStatus: 'success', defaults: {} });
    expect(cloudProfileBlockReason(store.state, 'claude-code')).toBeTruthy();
  });

  it('lets the daemon decide while the profile list is unknown', () => {
    seed({ loadStatus: 'idle', defaults: {} });
    expect(cloudProfileBlockReason(store.state, 'claude-code')).toBeNull();
  });

  it('allows a Default that sets a key, and blocks one that only unsets', () => {
    const base = { baseProviderId: 'claude-code', name: 'Default' };
    seed({ loadStatus: 'success', defaults: { 'claude-code': { ...base, env: env(true) } } });
    expect(cloudProfileBlockReason(store.state, 'claude-code')).toBeNull();
    seed({ loadStatus: 'success', defaults: { 'claude-code': { ...base, env: env(false) } } });
    expect(cloudProfileBlockReason(store.state, 'claude-code')).toBeTruthy();
  });

  it('blocks a provider whose CLI the templates do not install', () => {
    seed({ loadStatus: 'success' });
    expect(cloudProfileBlockReason(store.state, 'gemini')).toBeTruthy();
  });
});

describe('the Start On profile hint (intent#9101)', () => {
  let restore: () => void = () => {};
  afterEach(() => restore());

  const T0 = '2026-11-11T00:00:00Z';
  const keyed = [{ key: 'CLAUDE_CODE_OAUTH_TOKEN', kind: 'set' as const, value: '••••' }];
  const marked = {
    id: 'p-personal',
    providerRef: 'claude-code@p-personal',
    baseProviderId: 'claude-code',
    name: 'clement@frkz.app',
    remoteCompatible: true,
  };

  function seed({
    defaultRemoteLaunch,
    catalogProfiles = [],
    profileEnv,
    defaultEnv,
    disabled = [],
    fixture = 'connected',
  }: {
    defaultRemoteLaunch: Record<string, string>;
    catalogProfiles?: (typeof marked)[];
    profileEnv?: { key: string; kind: 'set' | 'unset'; value?: string }[];
    /** The Default's saved overrides; omitted = not reported. */
    defaultEnv?: typeof keyed;
    disabled?: string[];
    fixture?: 'connected' | 'providers';
  }) {
    store.init();
    restore = setupCloudMachinesFixture(fixture);
    store.dispatch(remoteMachinesLoaded({ ...remoteSnapshot(), initialAgentPlacement: true }));
    store.dispatch(
      providerCatalogLoaded({ providers: [], profiles: catalogProfiles, defaultRemoteLaunch }),
    );
    for (const providerId of ['claude-code', 'codex'])
      store.dispatch(setProviderEnabled({ providerId, enabled: !disabled.includes(providerId) }));
    // Previous cases leave profiles behind; without defaults the list reports none.
    const stamp = { settingsFingerprint: 'f', createdAt: T0, updatedAt: T0 };
    store.dispatch(
      providerProfilesLoaded(
        profileEnv ? [{ ...marked, ...stamp, env: profileEnv }] : [],
        1,
        defaultEnv
          ? [{ baseProviderId: 'claude-code', name: 'Default', env: defaultEnv }]
          : undefined,
      ),
    );
  }
  const cloudHint = () =>
    startOnOptions({ backendLabel: 'Box', machines: [], cloud: startOnCloud(store.state) }).find(
      (option) => option.kind === 'cloud',
    )?.hint;

  it('is hidden when the marked Default sends its settings', () => {
    seed({
      defaultRemoteLaunch: { 'claude-code': 'send', codex: 'machine-sign-in' },
      defaultEnv: keyed,
    });
    expect(cloudHint()).toBeUndefined();
  });

  it("shows while the Default's overrides are unknown, as the picker offers nothing then", () => {
    seed({ defaultRemoteLaunch: { 'claude-code': 'send', codex: 'machine-sign-in' } });
    expect(cloudHint()).toBe(m.cloudMachines_startOn_hint());
  });

  it('ignores a provider turned off in Settings', () => {
    seed({
      defaultRemoteLaunch: { 'claude-code': 'send', codex: 'machine-sign-in' },
      defaultEnv: keyed,
      disabled: ['claude-code'],
    });
    expect(cloudHint()).toBe(m.cloudMachines_startOn_hint());
  });

  it('is hidden when a marked profile sends a set variable', () => {
    seed({
      defaultRemoteLaunch: { 'claude-code': 'machine-sign-in', codex: 'machine-sign-in' },
      catalogProfiles: [marked],
      profileEnv: keyed,
    });
    expect(cloudHint()).toBeUndefined();
  });

  it('shows when nothing marked can be sent', () => {
    seed({
      defaultRemoteLaunch: { 'claude-code': 'machine-sign-in', codex: 'refused' },
      catalogProfiles: [marked],
      profileEnv: [{ key: 'X', kind: 'unset' }],
    });
    expect(cloudHint()).toBe(m.cloudMachines_startOn_hint());
    seed({ defaultRemoteLaunch: { 'claude-code': 'machine-sign-in', codex: 'machine-sign-in' } });
    expect(cloudHint()).toBe(m.cloudMachines_startOn_hint());
  });

  it('follows the same rule on Northflank entries', () => {
    const hints = () =>
      startOnOptions({ backendLabel: 'Box', machines: [], cloud: startOnCloud(store.state) })
        .filter((option) => option.kind === 'cloud')
        .map((option) => option.hint);
    seed({
      defaultRemoteLaunch: { 'claude-code': 'machine-sign-in', codex: 'machine-sign-in' },
      fixture: 'providers',
    });
    expect(hints()).toEqual([m.cloudMachines_startOn_hint(), m.cloudMachines_startOn_hint()]);
    seed({
      defaultRemoteLaunch: { 'claude-code': 'send', codex: 'machine-sign-in' },
      defaultEnv: keyed,
      fixture: 'providers',
    });
    expect(hints()).toEqual([undefined, undefined]);
  });
});

describe('an agent on E2B', () => {
  const agent = (extra: Partial<AgentSession>): AgentSession =>
    ({
      id: 'a1',
      nodeName: 'E2B',
      placement: { target: 'e2b', checkout: 'isolated' },
      ...extra,
    }) as AgentSession;

  it('reads starting, running and paused, and never unreachable while paused', () => {
    expect(
      agentMachineLocation(agent({ cloudStart: { step: 'creating-sandbox' } }))?.cloud?.state,
    ).toBe('starting');
    const running = agentMachineLocation(
      agent({ nodeId: 'sb-1', nodeState: 'offline' }),
      E2B_SANDBOXES[0],
    );
    expect(running?.cloud?.state).toBe('running');
    expect(running?.state).toBe('ready');
    expect(agentMachineChipLabel(running!)).toBe(
      m.cloudMachines_agent_chip({ machine: 'E2B', state: m.cloudMachines_agent_running() }),
    );
    const paused = agentMachineLocation(agent({ nodeId: 'sb-3' }), E2B_SANDBOXES[2]);
    expect(paused?.cloud?.state).toBe('paused');
    expect(agentPlacementNoticeKind(agent({ nodeId: 'sb-3' }), paused)).toBeNull();
  });

  it('shows the starting notice while its sandbox starts', () => {
    const a = agent({ cloudStart: { step: 'connecting' } });
    expect(agentPlacementNoticeKind(a, agentMachineLocation(a))).toBe('starting');
  });

  it('reads cloud start failures in the app words', () => {
    const quota = placementFailure(
      {
        code: 'cloud-quota',
        detail: 'refused {"code":"cloud-quota","provider":"e2b","limit":"plan","retryable":false}',
      },
      'E2B',
    );
    expect(quota.cloud).toMatchObject({ code: 'cloud-quota', limit: 'plan' });
    expect(cloudErrorText(quota.cloud!).description).toBe(
      m.cloudMachines_error_quotaPlan_description(),
    );
    const profile = placementFailure(
      { code: 'cloud-profile-required', detail: 'no profile' },
      'E2B',
    );
    expect(profile.cloud?.code).toBe('cloud-profile-required');
  });

  it('keeps the backend detail when a failure carries only the cloud code', () => {
    const missing = placementFailure(
      { code: 'cloud-machine-unavailable', detail: 'No intent-node template for 0.212.0' },
      'E2B',
    );
    expect(missing.cloud?.code).toBe('cloud-machine-unavailable');
    expect(missing.cloudDetailKnown).toBe(false);
    expect(missing.message).toBe('No intent-node template for 0.212.0');
    const quota = placementFailure(
      { code: 'cloud-quota', detail: 'x {"code":"cloud-quota","limit":"plan","retryable":false}' },
      'E2B',
    );
    expect(quota.cloudDetailKnown).toBe(true);
  });
});

describe('Start On entry names', () => {
  let restore: () => void = () => {};
  afterEach(() => restore());

  it('names a single entry called "E2B" just E2B in Start On', () => {
    store.init();
    restore = setupCloudMachinesFixture('entries-single');
    store.dispatch(remoteMachinesLoaded({ ...remoteSnapshot(), initialAgentPlacement: true }));
    const cloud = selectStartOnOptions.select(store.state).filter((o) => o.kind === 'cloud');
    expect(cloud.map((o) => [o.id, o.label])).toEqual([
      [START_ON_E2B, m.cloudMachines_startOn_label()],
    ]);
  });

  it('lists each entry as "E2B · <name>" in Start On', () => {
    store.init();
    restore = setupCloudMachinesFixture('entries');
    store.dispatch(remoteMachinesLoaded({ ...remoteSnapshot(), initialAgentPlacement: true }));
    const cloud = selectStartOnOptions.select(store.state).filter((o) => o.kind === 'cloud');
    expect(cloud.map((o) => [o.id, o.label])).toEqual([
      [START_ON_E2B, m.cloudMachines_startOn_entry_label({ name: 'E2B' })],
      [
        startOnCloudId(TEAM_ENTRY.id),
        m.cloudMachines_startOn_entry_label({ name: 'Team project' }),
      ],
    ]);
  });
});

describe('an agent already on a cloud machine', () => {
  let restore: () => void = () => {};
  afterEach(() => restore());

  it('shows its sandbox state', () => {
    store.init();
    restore = setupCloudMachinesFixture('connected');
    const sandbox = E2B_SANDBOXES[2]!;
    const location = agentMachineLocation(
      {
        id: 'a-paused',
        nodeName: 'E2B',
        nodeId: sandbox.id,
        placement: { target: 'e2b', checkout: 'isolated' },
      } as AgentSession,
      selectRemoteMachine.select(store.state, sandbox.id),
    );
    expect(location?.cloud?.state).toBe('paused');
  });
});

function remoteSnapshot() {
  return {
    supported: true,
    machines: [],
    localFingerprint: null,
    executorBackends: null,
  };
}

describe('Northflank entries', () => {
  let restore: () => void = () => {};
  afterEach(() => restore());

  it('reads a Northflank entry with its settings and plan per size, never the token', () => {
    const parsed = parseCloudMachineProvider({ ...NORTHFLANK_ENTRY, apiKey: 'nf_secret' });
    expect(parsed).toEqual(NORTHFLANK_ENTRY);
    expect(parsed).not.toHaveProperty('apiKey');
    expect(parsed?.sizes.map((size) => [size.deploymentPlan, size.plan])).toEqual([
      ['nf-compute-200', undefined],
      ['nf-compute-400', undefined],
      ['nf-compute-800-16', undefined],
    ]);
    expect(parseRemoteMachine(NORTHFLANK_SANDBOXES[0])?.cloud?.provider).toBe('northflank');
  });

  it('accepts target cloud as a bare isolated placement, with or without an entry', () => {
    const entry = { target: 'cloud', cloudMachineId: NORTHFLANK_ENTRY.id };
    expect(AgentPlacementRequestSchema.safeParse(entry).success).toBe(true);
    expect(AgentPlacementRequestSchema.safeParse({ target: 'cloud' }).success).toBe(true);
    expect(AgentPlacementRequestSchema.safeParse({ ...entry, nodeId: 'x' }).success).toBe(false);
    expect(AgentPlacementRequestSchema.safeParse({ ...entry, checkout: 'shared' }).success).toBe(
      false,
    );
  });

  it('places a Northflank entry with the provider-neutral target, and E2B as before', () => {
    const providerOf = (id: string) => (id === NORTHFLANK_ENTRY.id ? 'northflank' : 'e2b');
    expect(
      initialAgentPlacement(picked(startOnCloudId(NORTHFLANK_ENTRY.id)), {
        cloudEntries: true,
        providerOf,
      }),
    ).toEqual({ target: 'cloud', checkout: 'isolated', cloudMachineId: NORTHFLANK_ENTRY.id });
    expect(initialAgentPlacement(picked(START_ON_E2B), { cloudEntries: true, providerOf })).toEqual(
      {
        target: 'e2b',
        checkout: 'isolated',
        cloudMachineId: 'e2b',
      },
    );
  });

  it('lists a Northflank entry in Start On by provider and name', () => {
    store.init();
    restore = setupCloudMachinesFixture('providers');
    store.dispatch(remoteMachinesLoaded({ ...remoteSnapshot(), initialAgentPlacement: true }));
    const cloud = selectStartOnOptions.select(store.state).filter((o) => o.kind === 'cloud');
    expect(cloud.map((o) => [o.id, o.label])).toEqual([
      [START_ON_E2B, m.cloudMachines_startOn_entry_label({ name: 'E2B' })],
      [
        startOnCloudId(NORTHFLANK_ENTRY.id),
        m.cloudMachines_startOn_northflank_label({ name: NORTHFLANK_ENTRY.name }),
      ],
    ]);
  });

  it('names Northflank, not E2B, in its errors', () => {
    const rejected = cloudErrorText({
      code: 'cloud-machine-unavailable',
      reason: 'key-rejected',
      retryable: false,
      provider: 'northflank',
    });
    expect(rejected.title).toBe(m.cloudMachines_northflank_error_tokenRejected_title());
    expect(rejected.description).not.toContain('E2B');
    const project = cloudErrorText(
      { code: 'cloud-machine-unavailable', reason: 'project-missing', retryable: false },
      'northflank',
    );
    expect(project.description).toBe(m.cloudMachines_northflank_error_projectMissing_description());
    expect(
      parseCloudMachineError({
        code: 'cloud-machine-unavailable',
        reason: 'permission-denied',
        retryable: false,
        provider: 'northflank',
        action: 'create-service',
      }),
    ).toMatchObject({ provider: 'northflank', action: 'create-service' });
    expect(
      cloudErrorText({ code: 'cloud-quota', limit: 'plan', retryable: false }, 'northflank')
        .description,
    ).not.toContain('E2B');
  });

  it('names a starting Northflank agent by its provider, not E2B', () => {
    const location = agentMachineLocation({
      id: 'a-nf',
      placement: { target: 'e2b', checkout: 'isolated', cloudMachineId: NORTHFLANK_ENTRY.id },
      cloudStart: { step: 'creating-sandbox' },
    } as AgentSession);
    expect(location?.name).toBe('Northflank');
  });

  it('picks the next free default name per provider', () => {
    expect(nextCloudEntryName(['E2B'], 'northflank')).toBe('Northflank');
    expect(nextCloudEntryName(['northflank'], 'northflank')).toBe('Northflank 2');
    expect(nextCloudEntryName(['Northflank'])).toBe('E2B');
  });
});

describe('Agent37 entries', () => {
  let restore: () => void = () => {};
  afterEach(() => restore());

  it('reads an Agent37 entry with its type, region and disk, no plan per size, never the key', () => {
    const parsed = parseCloudMachineProvider({ ...AGENT37_ENTRY, apiKey: 'sk_live_secret' });
    expect(parsed).toEqual(AGENT37_ENTRY);
    expect(JSON.stringify(parsed)).not.toContain('sk_live_secret');
    expect(parsed?.sizes.map((size) => size.id)).toEqual(['2x4', '4x8', '4x16', '4x32']);
    expect(parsed?.sizes.every((size) => size.plan === undefined)).toBe(true);
    expect(parseRemoteMachine(AGENT37_SANDBOXES[0])?.cloud?.provider).toBe('agent37');
    expect(cloudProviderOfEntryId(AGENT37_ENTRY.id)).toBe('agent37');
  });

  it('reads unknown Agent37 settings as a standard sandbox in the US', () => {
    const parsed = parseCloudMachineProvider({
      ...AGENT37_ENTRY,
      agent37: { instanceType: 'gpu', region: 'mars', diskGiB: -1 },
    });
    expect(parsed?.agent37).toEqual({ instanceType: 'default', region: 'us', diskGiB: 20 });
  });

  it('places an Agent37 entry with the provider-neutral target', () => {
    const providerOf = (id: string) => (id === AGENT37_ENTRY.id ? 'agent37' : 'e2b');
    expect(
      initialAgentPlacement(picked(startOnCloudId(AGENT37_ENTRY.id)), {
        cloudEntries: true,
        providerOf,
      }),
    ).toEqual({ target: 'cloud', checkout: 'isolated', cloudMachineId: AGENT37_ENTRY.id });
  });

  it('lists an Agent37 entry in Start On by provider and name', () => {
    store.init();
    restore = setupCloudMachinesFixture('agent37-providers');
    store.dispatch(remoteMachinesLoaded({ ...remoteSnapshot(), initialAgentPlacement: true }));
    const cloud = selectStartOnOptions.select(store.state).filter((o) => o.kind === 'cloud');
    expect(cloud.at(-1)?.label).toBe(
      m.cloudMachines_startOn_agent37_label({ name: AGENT37_ENTRY.name }),
    );
  });

  it('names a starting Agent37 agent by its provider', () => {
    const location = agentMachineLocation({
      id: 'a-37',
      placement: { target: 'cloud', checkout: 'isolated', cloudMachineId: AGENT37_ENTRY.id },
      cloudStart: { step: 'creating-sandbox' },
    } as AgentSession);
    expect(location?.name).toBe('Agent37');
  });

  it('explains Agent37 errors in its own words', () => {
    const agent37 = { provider: 'agent37' as const };
    const capacity = cloudErrorText({
      code: 'cloud-machine-unavailable',
      reason: 'no-capacity',
      retryable: true,
      ...agent37,
    });
    expect(capacity.description).toBe(m.cloudMachines_agent37_error_noCapacity_description());
    const wallet = cloudErrorText({
      code: 'cloud-quota',
      limit: 'plan',
      retryable: false,
      ...agent37,
    });
    expect(wallet.description).toBe(m.cloudMachines_agent37_error_quotaPlan_description());
    const memory = cloudErrorText({
      code: 'cloud-quota',
      limit: 'concurrency',
      retryable: true,
      ...agent37,
    });
    expect(memory.description).toBe(m.cloudMachines_agent37_error_quotaConcurrency_description());
    for (const reason of ['key-rejected', 'permission-denied', 'template-missing', 'api-error']) {
      const text = cloudErrorText(
        { code: 'cloud-machine-unavailable', reason, retryable: false },
        'agent37',
      );
      expect(text.title + text.description).not.toMatch(/E2B|Northflank|sandbox lost/u);
    }
    expect(
      parseCloudMachineError({
        code: 'cloud-machine-unavailable',
        reason: 'no-capacity',
        retryable: true,
        provider: 'agent37',
      }),
    ).toMatchObject({ provider: 'agent37', reason: 'no-capacity' });
  });

  it('offers Retry on no capacity, and only Settings and the dashboard on an empty wallet', () => {
    const fail = (data: object) =>
      cloudStartFailureView(
        placementFailure(
          { code: 'remote-launch-failed', detail: `x ${JSON.stringify(data)}` },
          'Agent37',
        ),
        { canRetry: true },
      );
    const capacity = fail({
      code: 'cloud-machine-unavailable',
      reason: 'no-capacity',
      retryable: true,
      provider: 'agent37',
    });
    expect(capacity).toMatchObject({ provider: 'agent37', tone: 'danger' });
    expect(capacity?.actions[0]).toBe('retry');
    expect(capacity?.title).toBe(m.cloudMachines_agent37_error_noCapacity_title());
    const wallet = fail({
      code: 'cloud-quota',
      limit: 'plan',
      retryable: false,
      provider: 'agent37',
    });
    expect(wallet).toMatchObject({ provider: 'agent37', tone: 'warning', dashboard: true });
    expect(wallet?.actions).toEqual(['settings']);
    expect(wallet?.cause).toBe(m.cloudMachines_agent37_error_quotaPlan_description());
  });

  it('picks the next free default name for Agent37', () => {
    expect(nextCloudEntryName(['E2B', 'Northflank'], 'agent37')).toBe('Agent37');
    expect(nextCloudEntryName(['agent37'], 'agent37')).toBe('Agent37 2');
  });
});

describe('Vercel entries', () => {
  let restore: () => void = () => {};
  afterEach(() => restore());

  it('reads a Vercel entry with its team, project and image, no plan per size, never the token', () => {
    const parsed = parseCloudMachineProvider({ ...VERCEL_ENTRY, apiKey: 'vercel-token-secret' });
    expect(parsed).toEqual(VERCEL_ENTRY);
    expect(JSON.stringify(parsed)).not.toContain('vercel-token-secret');
    expect(parsed?.sizes.every((size) => size.plan === undefined)).toBe(true);
    expect(parseRemoteMachine(VERCEL_SANDBOXES[0])?.cloud?.provider).toBe('vercel');
    expect(cloudProviderOfEntryId(VERCEL_ENTRY.id)).toBe('vercel');
  });

  it("reads missing Vercel settings as empty, on Intent's public image", () => {
    const parsed = parseCloudMachineProvider({ ...VERCEL_ENTRY, vercel: { image: 42 } });
    expect(parsed?.vercel).toEqual({
      teamId: '',
      projectId: '',
      image: 'sutterhill/intent-images/intent-node',
    });
  });

  it('places a Vercel entry with the provider-neutral target', () => {
    const providerOf = (id: string) => (id === VERCEL_ENTRY.id ? 'vercel' : 'e2b');
    expect(
      initialAgentPlacement(picked(startOnCloudId(VERCEL_ENTRY.id)), {
        cloudEntries: true,
        providerOf,
      }),
    ).toEqual({ target: 'cloud', checkout: 'isolated', cloudMachineId: VERCEL_ENTRY.id });
  });

  it('lists a Vercel entry in Start On by provider and name', () => {
    store.init();
    restore = setupCloudMachinesFixture('vercel-providers');
    store.dispatch(remoteMachinesLoaded({ ...remoteSnapshot(), initialAgentPlacement: true }));
    const cloud = selectStartOnOptions.select(store.state).filter((o) => o.kind === 'cloud');
    expect(cloud.at(-1)?.label).toBe(
      m.cloudMachines_startOn_vercel_label({ name: VERCEL_ENTRY.name }),
    );
  });

  it('names a starting Vercel agent by its provider', () => {
    const location = agentMachineLocation({
      id: 'a-vc',
      placement: { target: 'cloud', checkout: 'isolated', cloudMachineId: VERCEL_ENTRY.id },
      cloudStart: { step: 'creating-sandbox' },
    } as AgentSession);
    expect(location?.name).toBe('Vercel');
  });

  it('explains Vercel errors in its own words: token, team, project, image, plan', () => {
    const vercel = { provider: 'vercel' as const, retryable: false };
    const unavailable = (reason: string) =>
      cloudErrorText({ code: 'cloud-machine-unavailable', reason, ...vercel }).description;
    expect(unavailable('key-rejected')).toBe(
      m.cloudMachines_vercel_error_keyRejected_description(),
    );
    expect(unavailable('permission-denied')).toBe(
      m.cloudMachines_vercel_error_permissionDenied_description(),
    );
    expect(unavailable('project-missing')).toBe(
      m.cloudMachines_vercel_error_projectMissing_description(),
    );
    expect(unavailable('template-missing')).toBe(
      m.cloudMachines_vercel_error_imageMissing_description(),
    );
    expect(cloudErrorText({ code: 'cloud-quota', limit: 'plan', ...vercel }).description).toBe(
      m.cloudMachines_vercel_error_quotaPlan_description(),
    );
    for (const reason of ['key-rejected', 'permission-denied', 'project-missing', 'api-error']) {
      const text = cloudErrorText(
        { code: 'cloud-machine-unavailable', reason, retryable: false },
        'vercel',
      );
      expect(text.title + text.description).not.toMatch(/E2B|Northflank|Agent37/u);
    }
  });

  it('sends a missing project or image to Settings with Open Vercel, and retries a busy Vercel', () => {
    const fail = (data: object) =>
      cloudStartFailureView(
        placementFailure(
          { code: 'remote-launch-failed', detail: `x ${JSON.stringify(data)}` },
          'Vercel',
        ),
        { canRetry: true },
      );
    const project = fail({
      code: 'cloud-machine-unavailable',
      reason: 'project-missing',
      retryable: false,
      provider: 'vercel',
    });
    expect(project).toMatchObject({ provider: 'vercel', tone: 'warning', dashboard: true });
    expect(project?.actions).toEqual(['settings']);
    expect(project?.cause).toBe(m.cloudMachines_vercel_error_projectMissing_description());
    const image = fail({
      code: 'cloud-machine-unavailable',
      reason: 'template-missing',
      retryable: false,
      provider: 'vercel',
    });
    expect(image).toMatchObject({ tone: 'warning', actions: ['settings'] });
    expect(image?.cause).toBe(m.cloudMachines_vercel_error_imageMissing_description());
    const rate = fail({ code: 'cloud-quota', limit: 'rate', retryable: true, provider: 'vercel' });
    expect(rate?.actions[0]).toBe('retry');
    expect(cloudDashboardUrl('vercel')).toBe('https://vercel.com/dashboard');
  });

  it('picks the next free default name for Vercel', () => {
    expect(nextCloudEntryName(['E2B', 'Agent37'], 'vercel')).toBe('Vercel');
    expect(nextCloudEntryName(['vercel'], 'vercel')).toBe('Vercel 2');
  });
});

describe('NoMac entries', () => {
  let restore: () => void = () => {};
  afterEach(() => restore());

  it('reads a NoMac entry on its one size, no plan, no settings, never the key', () => {
    const parsed = parseCloudMachineProvider({ ...NOMAC_ENTRY, apiKey: 'nmk_secret' });
    expect(parsed).toEqual(NOMAC_ENTRY);
    expect(JSON.stringify(parsed)).not.toContain('nmk_secret');
    expect(parseRemoteMachine(NOMAC_SANDBOXES[0])?.cloud?.provider).toBe('nomac');
    expect(cloudProviderOfEntryId(NOMAC_ENTRY.id)).toBe('nomac');
  });

  it('reads a NoMac entry without a size on its one size', () => {
    const { size: _size, ...rest } = NOMAC_ENTRY;
    expect(parseCloudMachineProvider(rest)?.size).toBe('6x10');
    const { size: _machineSize, ...cloud } = NOMAC_SANDBOXES[0]!.cloud!;
    expect(parseRemoteMachine({ ...NOMAC_SANDBOXES[0], cloud })?.cloud?.size).toBe('6x10');
  });

  it('lists a NoMac entry in Start On by its name', () => {
    store.init();
    restore = setupCloudMachinesFixture('nomac-providers');
    store.dispatch(remoteMachinesLoaded({ ...remoteSnapshot(), initialAgentPlacement: true }));
    const cloud = selectStartOnOptions.select(store.state).filter((o) => o.kind === 'cloud');
    expect(cloud.at(-1)?.label).toBe('NoMac');
  });

  it('names a starting NoMac agent by its provider', () => {
    const location = agentMachineLocation({
      id: 'a-nm',
      placement: { target: 'cloud', checkout: 'isolated', cloudMachineId: NOMAC_ENTRY.id },
      cloudStart: { step: 'creating-sandbox' },
    } as AgentSession);
    expect(location?.name).toBe('NoMac');
  });

  it('explains NoMac errors in its own words: key, credit, Macs, release, drive', () => {
    const nomac = { provider: 'nomac' as const, retryable: false };
    const unavailable = (reason: string) =>
      cloudErrorText({ code: 'cloud-machine-unavailable', reason, ...nomac }).description;
    const byReason: [string, string][] = [
      ['not-configured', m.cloudMachines_nomac_error_notConfigured_description()],
      ['key-rejected', m.cloudMachines_nomac_error_keyRejected_description()],
      ['permission-denied', m.cloudMachines_nomac_error_permissionDenied_description()],
      ['no-capacity', m.cloudMachines_nomac_error_noCapacity_description()],
      ['template-missing', m.cloudMachines_nomac_error_releaseMissing_description()],
      ['sandbox-lost', m.cloudMachines_nomac_error_driveLost_description()],
      ['bootstrap-failed', m.cloudMachines_nomac_error_bootstrapFailed_description()],
      ['api-error', m.cloudMachines_nomac_error_apiError_description()],
      ['something-new', m.cloudMachines_nomac_error_apiError_description()],
    ];
    for (const [reason, description] of byReason) expect(unavailable(reason)).toBe(description);
    const quota = (limit: 'plan' | 'rate' | 'concurrency') =>
      cloudErrorText({ code: 'cloud-quota', limit, ...nomac }).description;
    expect(quota('plan')).toBe(m.cloudMachines_nomac_error_quotaPlan_description());
    expect(quota('rate')).toBe(m.cloudMachines_nomac_error_quotaRate_description());
    expect(quota('concurrency')).toBe(m.cloudMachines_nomac_error_quotaConcurrency_description());
    for (const reason of ['key-rejected', 'permission-denied', 'no-capacity', 'api-error']) {
      const text = cloudErrorText(
        { code: 'cloud-machine-unavailable', reason, retryable: false },
        'nomac',
      );
      expect(text.title + text.description).not.toMatch(/E2B|Northflank|Agent37|Vercel/u);
    }
  });

  it('retries a busy NoMac, and offers no NoMac dashboard for a missing Intent release', () => {
    const fail = (data: object) =>
      cloudStartFailureView(
        placementFailure(
          { code: 'remote-launch-failed', detail: `x ${JSON.stringify(data)}` },
          'NoMac',
        ),
        { canRetry: true },
      );
    const busy = fail({
      code: 'cloud-machine-unavailable',
      reason: 'no-capacity',
      retryable: true,
      provider: 'nomac',
    });
    expect(busy).toMatchObject({ provider: 'nomac' });
    expect(busy?.actions[0]).toBe('retry');
    expect(busy?.title).toBe(m.cloudMachines_nomac_error_noCapacity_title());
    const release = fail({
      code: 'cloud-machine-unavailable',
      reason: 'template-missing',
      retryable: false,
      provider: 'nomac',
    });
    expect(release).toMatchObject({ provider: 'nomac', dashboard: false });
    expect(release?.cause).toBe(m.cloudMachines_nomac_error_releaseMissing_description());
    expect(cloudDashboardUrl('nomac')).toBe('https://nomac.app/dashboard');
  });

  it('picks the next free default name for NoMac', () => {
    expect(nextCloudEntryName(['E2B', 'Vercel'], 'nomac')).toBe('NoMac');
    expect(nextCloudEntryName(['nomac'], 'nomac')).toBe('NoMac 2');
  });
});

describe('self-hosted relay', () => {
  const RELAY = 'https://relay.example.com/derpmap.json';
  const withRelay = (machine: (typeof E2B_SANDBOXES)[number], relayUrl?: string) => ({
    ...machine,
    cloud: { ...machine.cloud!, ...(relayUrl ? { relayUrl } : {}) },
  });

  it('reads the relay a sandbox uses, and none from an older backend', () => {
    expect(parseRemoteMachine(withRelay(E2B_SANDBOXES[0]!, RELAY))?.cloud?.relayUrl).toBe(RELAY);
    expect(parseRemoteMachine(E2B_SANDBOXES[0])?.cloud).not.toHaveProperty('relayUrl');
    expect(
      parseRemoteMachine({
        ...E2B_SANDBOXES[0],
        cloud: { ...E2B_SANDBOXES[0]!.cloud, relayUrl: 7 },
      })?.cloud,
    ).not.toHaveProperty('relayUrl');
  });

  it('names a custom relay of a running sandbox only, since a paused one changes at resume', () => {
    const [running, , paused] = E2B_SANDBOXES;
    expect(cloudEntryRelayLabel([])).toBeNull();
    expect(cloudEntryRelayLabel([withRelay(paused!, RELAY)])).toBeNull();
    expect(cloudEntryRelayLabel([withRelay(running!)])).toBeNull();
    expect(
      cloudEntryRelayLabel([
        withRelay(paused!, 'https://old.example.com/map'),
        withRelay(running!, RELAY),
      ]),
    ).toBe(m.cloudMachines_relay_host({ host: 'relay.example.com' }));
    expect(cloudEntryRelayLabel([withRelay(running!, 'not a url')])).toBe(
      m.cloudMachines_relay_host({ host: 'not a url' }),
    );
  });

  it('counts running and paused sandboxes, leaving out a zero count', () => {
    const [running, , paused] = E2B_SANDBOXES;
    const settling = (state: string) => ({ ...running!, cloud: { ...running!.cloud!, state } });
    expect(cloudSandboxCountsLabel(E2B_SANDBOXES)).toBe('2 running · 1 paused');
    expect(cloudSandboxCountsLabel([running!])).toBe('1 running');
    expect(cloudSandboxCountsLabel([paused!])).toBe('1 paused');
    expect(cloudSandboxCountsLabel([settling('pausing'), settling('resuming')])).toBeNull();
    expect(cloudSandboxCountsLabel([])).toBeNull();
  });

  it('reads relay-unreachable with the relay it could not use', () => {
    expect(
      parseCloudMachineError({
        code: 'cloud-machine-unavailable',
        reason: 'relay-unreachable',
        retryable: true,
        relayUrl: RELAY,
      }),
    ).toEqual({
      code: 'cloud-machine-unavailable',
      reason: 'relay-unreachable',
      retryable: true,
      relayUrl: RELAY,
    });
  });

  it('explains relay-unreachable in plain words on every provider', () => {
    for (const provider of ['e2b', 'northflank', 'agent37', 'vercel'] as const) {
      const text = cloudErrorText(
        {
          code: 'cloud-machine-unavailable',
          reason: 'relay-unreachable',
          retryable: true,
          relayUrl: RELAY,
        },
        provider,
      );
      expect(text.title).toBe(m.cloudMachines_error_relayUnreachable_title());
      expect(text.description).toBe(
        m.cloudMachines_error_relayUnreachable_description({ host: 'relay.example.com' }),
      );
    }
    expect(
      cloudErrorText({
        code: 'cloud-machine-unavailable',
        reason: 'relay-unreachable',
        retryable: true,
      }).description,
    ).toBe(m.cloudMachines_error_relayUnreachable_noHost_description());
  });

  it('offers Relay settings and Retry on a start that could not reach the relay', () => {
    for (const provider of ['e2b', 'northflank'] as const) {
      const view = cloudStartFailureView(
        placementFailure(
          {
            code: 'remote-launch-failed',
            detail: `x ${JSON.stringify({
              code: 'cloud-machine-unavailable',
              reason: 'relay-unreachable',
              retryable: true,
              provider,
              relayUrl: RELAY,
            })}`,
          },
          'Cloud',
        ),
        { canRetry: true },
      );
      expect(view).toMatchObject({
        tone: 'warning',
        title: m.cloudMachines_error_relayUnreachable_title(),
        cause: m.cloudMachines_error_relayUnreachable_description({ host: 'relay.example.com' }),
        actions: ['relay-settings', 'retry'],
        dashboard: false,
      });
    }
  });
});
