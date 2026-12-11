/**
 * Provider status bridge — routes `providers:get-availability`,
 * `providers:check-single`, `providers:get-paths`, and the `auggie:install` /
 * `auggie:authenticate` guidance flows to real daemon probes
 * (`host.checkAuggie` / `host.toolAvailability` / `host.findBinary` /
 * `host.providerAuthStatus`, PROTOCOL §5.14) instead of
 * the retired "installed + authenticated mock@example.com" seeding.
 *
 * Per the integration principle BE = source of truth: availability comes
 * from the daemon's binary resolution and auth comes from the daemon's
 * `host.providerAuthStatus` sweep (intent-hq/intentd#339) — the daemon owns
 * every CLI/ACP probe, output-marker parse, and cache; the FE never runs an
 * auth-check command itself. Uninstalled / unauthenticated states surface
 * honestly (`available:false` / `authenticated:false|undefined`) so
 * AuggieSetupGate, ProviderSelector, and AgentGrid render the truth and show
 * their static install/login guidance.
 *
 * These are the only implementations of the aggregate reads — the mock
 * router intercepts every renderer `invoke()` in every build, so main keeps
 * just the `providers:check-single` recheck (forwarded here for `mock`):
 *  - auggie:      availability via `host.checkAuggie` (settings precedence +
 *                 PATH scan on the daemon).
 *  - claude-code: daemon discovery's installed and gatedOff verdict.
 *  - codex:       `codex` CLI installed (prerequisite for the codex-acp
 *                 adapter). When the CLI is present but neither a local
 *                 `codex-acp` nor npx (the pinned adapter fallback runner)
 *                 resolves, a warning is attached.
 *  - cortex / opencode / pi / droid / grok: binary presence via
 *                 `host.toolAvailability` / `host.findBinary`.
 *  - unsloth:     rides the opencode binary (the daemon injects the managed
 *                 local server's config via OPENCODE_CONFIG_CONTENT) AND the
 *                 daemon-managed server lifecycle shells out to the `unsloth`
 *                 CLI directly — presence requires BOTH `opencode` and
 *                 `unsloth` to resolve; local-only — no login surface, so
 *                 available ⇒ authenticated.
 *  - cursor / dsh: daemon discovery's installed and gatedOff verdict (the
 *                 daemon resolves `cursor-agent` / `dsh`), plus its refusal
 *                 reason for a CLI it will not run.
 *  - auth (all):  `host.providerAuthStatus` — `true`/`false` verdicts attach
 *                 to available providers; the wire `null` (unknown) folds to
 *                 undefined so no indicator renders.
 *  - mock:        gated behind env vars only main can read (`TESTING=true`
 *                 + `MOCK_AGENT_SCRIPT_PATH`, `checkMockAvailability`) — the
 *                 `providers:check-single('mock')` probe is forwarded to the
 *                 real preload bridge (`window.electronAPI.invoke`) when
 *                 present so the packaged app gets main's verdict; without
 *                 a bridge (web build) it stays unavailable, matching main's
 *                 default-deny gating. The mock router intercepts every
 *                 renderer `invoke()` in every build, so nothing else would
 *                 ever reach main's handler.
 *
 * Handlers are registered at import time (host-bridge-seeder idiom) so the
 * AuggieSetupGate's onMount probes resolve against the daemon from the very
 * first render.
 */
import { registerMockIpcHandler } from '$shared/ipc-mock-router';
import { AUGGIE_CHANNELS, PROVIDERS_CHANNELS } from '$shared/ipc/channels';
import { getItem, getItems } from '@themislib/themis/utils/collections/collection-utils';
import { store as appStore } from '$store/renderer/store';
import {
  selectHostRole,
  selectPrincipalConnectionContext,
} from '../slices/principal/principal-selectors';
import { MINIMUM_NODE_VERSION } from '$shared/constants/auggie';
import { CLAUDE_CODE_NPX_MISSING_WARNING } from '$shared/constants/claude-code';
import { CODEX_ADAPTER_MISSING_WARNING } from '$shared/constants/codex';
import { m } from '$shared/paraglide/messages.js';
import { backendRequest } from '$lib/client/live/backend-transport';
import { isElectronPlatform } from '$lib/utils/platform-capabilities';
import { getProviderAuthVerdicts } from '$features/providers/provider-auth-status.client';
import {
  getProviderDiscovery,
  invalidateProviderDiscovery,
} from '$features/providers/provider-discovery.client';
import {
  type ProviderAuthStatusParams,
  type ProviderAuthVerdict,
} from '$shared/provider-auth-status';
import {
  NPX_ONLY_PATH_OVERRIDE_PROVIDERS,
  PROVIDER_AVAILABILITY_KEY_TO_ID,
  type NpxStatus,
  type ProviderAvailabilityResult,
  type ProviderStatus,
} from '$shared/types/provider-availability';

/** Daemon `host.checkAuggie` / `host.findBinary` shape. */
interface HostCheckResult {
  available: boolean;
  version?: string;
  path?: string;
}

/** Daemon `host.toolAvailability` result shape (host_ops.rs §host). */
interface HostToolAvailabilityResult {
  tools?: Record<string, HostCheckResult>;
}

/**
 * Availability binary per provider (mirrors the main-process resolvers).
 * codex keys off the real `codex` CLI — the codex-acp adapter is a
 * launch-time detail (local binary or pinned npx fallback), not the
 * "is codex installed" signal (mirrors isCodexInstalled in codex-resolver).
 */
const PROVIDER_BINARIES: Record<string, string> = {
  codex: 'codex',
  cortex: 'cortex',
  opencode: 'opencode',
  pi: 'pi',
  droid: 'droid',
  grok: 'grok',
  unsloth: 'unsloth',
};

/** The codex ACP adapter binary — only consulted for the codex warning. */
const CODEX_ACP_BINARY = 'codex-acp';

/**
 * Auth verdicts from the daemon's `host.providerAuthStatus`
 * (intent-hq/intentd#339) as an id → verdict map. The daemon owns the
 * CLI/ACP probes and their caching; the wire `null` (unknown) folds to
 * undefined and an RPC failure folds to an empty map (every provider reads
 * as unknown, no indicator — honest degradation). Each verdict also carries
 * the rendered identity line (`authDetails`) when the daemon sent one
 * (the verdict `identity` field, intent-hq/intentd#1685).
 */
async function getAuthVerdicts(
  options: ProviderAuthStatusParams = {},
): Promise<Record<string, ProviderAuthVerdict>> {
  try {
    return await getProviderAuthVerdicts(options);
  } catch {
    return {};
  }
}

/** Daemon `host.checkAuggie` — `available:false` on RPC failure is NOT folded
 * here; callers decide between degrading (availability aggregate) and
 * surfacing the error. */
async function checkAuggie(): Promise<HostCheckResult> {
  const result = await backendRequest<HostCheckResult>('host.checkAuggie');
  return result ?? { available: false };
}

/**
 * Providers gated behind an env var or feature code the renderer cannot
 * verify (featureCodesService / process.env are main-side) stay hidden —
 * matching the main service's default-deny gating.
 */
function computeHiddenProviders(): string[] {
  return getItems(appStore.state.providerCatalog.providers)
    .filter((entry) => entry.requiresEnvVar || entry.requiresFeatureCode)
    .map((entry) => entry.id);
}

/** Attach an auth verdict (and its identity line) only when the provider is
 * actually available. */
function withAuth(
  status: ProviderStatus,
  verdict: ProviderAuthVerdict | undefined,
): ProviderStatus {
  if (!status.available || verdict === undefined) return status;
  if (verdict.authenticated !== undefined) {
    status.authenticated = verdict.authenticated;
  }
  if (verdict.authDetails !== undefined) {
    status.authDetails = verdict.authDetails;
  }
  return status;
}

/**
 * Aggregate availability for all providers — the daemon resolves every binary
 * in one `host.toolAvailability` round-trip and the auth verdicts arrive in
 * one `host.providerAuthStatus` sweep.
 *
 * `checkAuggie()` and `host.toolAvailability` are NOT caught here: a daemon-
 * RPC failure on either means we cannot honestly answer "is it installed",
 * so it propagates to the `GET_AVAILABILITY` handler's catch below, which
 * returns an explicit `{ success: false }` instead of a fabricated
 * all-unavailable result (auth verdicts are a separate, best-effort axis and
 * still degrade to unknown via `getAuthVerdicts()`).
 */
async function getProviderAvailability(): Promise<ProviderAvailabilityResult> {
  if (selectHostRole.select(appStore.state) === 'member') {
    const [discovery, auth] = await Promise.all([sharedProviderDiscovery(), getAuthVerdicts()]);
    const statuses = Object.fromEntries(
      Object.entries(PROVIDER_AVAILABILITY_KEY_TO_ID).map(([key, id]) => [
        key,
        withAuth(
          id in REFUSABLE_PROVIDER_WARNINGS
            ? refusableStatusFromDiscovery(discovery, id)
            : withVersion(providerStatusFromDiscovery(discovery, id), discovery, id),
          auth[id],
        ),
      ]),
    ) as ProviderAvailabilityResult['providers'];
    return {
      providers: statuses,
      hasAnyProvider: Object.values(statuses).some((status) => status.available),
      hiddenProviders: discovery.providers.filter((row) => row.gatedOff).map((row) => row.id),
    };
  }
  const [auggieCheck, toolsResult, authVerdicts, discovery, mock] = await Promise.all([
    auggieRead.shared(),
    toolsRead.shared(),
    getAuthVerdicts(),
    // Serves Antigravity and Claude availability. A
    // successful discovery can omit a provider; a failed discovery is unknown
    // and must reach the existing failure envelope.
    sharedProviderDiscovery(),
    // Main-side env gating via the preload bridge (packaged app only).
    checkMockProvider(),
  ]);
  const tools = toolsResult?.tools ?? {};
  const tool = (name: string): HostCheckResult => tools[name] ?? { available: false };
  // Main forces mock to `{ available: false }` whenever its env gate is
  // closed, so an available verdict means main's gate is open — mirror
  // main's aggregate and stop listing mock as hidden.
  const hiddenProviders = computeHiddenProviders().filter(
    (id) => !(id === 'mock' && mock.available),
  );

  const auggie: ProviderStatus = { available: auggieCheck.available === true };
  const claudeCode = claudeCodeStatusFromDiscovery(discovery);
  const antigravity = antigravityFromDiscovery(discovery);
  const cursor = refusableStatusFromDiscovery(discovery, 'cursor');
  const dsh = refusableStatusFromDiscovery(discovery, 'dsh');
  const codex = withBundledCli(
    { available: tool(PROVIDER_BINARIES.codex).available === true },
    discovery,
    'codex',
  );
  // cortex: presence of the `cortex` CLI; no auth surface probed (the
  // daemon's providerAuthStatus sweep does not cover cortex).
  const cortex: ProviderStatus = { available: tool(PROVIDER_BINARIES.cortex).available === true };
  // codex's ACP adapter is a local codex-acp binary or the pinned npx
  // fallback — warn when the CLI is present but neither can run.
  if (
    codex.available &&
    !codex.viaNpx &&
    tool(CODEX_ACP_BINARY).available !== true &&
    tool('npx').available !== true
  ) {
    codex.warning = CODEX_ADAPTER_MISSING_WARNING;
  }
  const opencodeInstalled = tool(PROVIDER_BINARIES.opencode).available === true;
  const opencode: ProviderStatus = { available: opencodeInstalled };
  const pi: ProviderStatus = { available: tool(PROVIDER_BINARIES.pi).available === true };
  const droid: ProviderStatus = { available: tool(PROVIDER_BINARIES.droid).available === true };
  const grok: ProviderStatus = { available: tool(PROVIDER_BINARIES.grok).available === true };
  // unsloth rides the opencode binary AND requires the unsloth CLI itself
  // (the daemon-managed server lifecycle shells out to `unsloth run`
  // directly); local-only, so available ⇒ authenticated (the daemon's
  // managed server injects its own API key).
  const unsloth: ProviderStatus = {
    available: opencodeInstalled && tool(PROVIDER_BINARIES.unsloth).available === true,
  };
  if (unsloth.available) unsloth.authenticated = true;

  withAuth(auggie, authVerdicts['auggie']);
  withAuth(claudeCode, authVerdicts['claude-code']);
  withAuth(codex, authVerdicts['codex']);
  withAuth(opencode, authVerdicts['opencode']);
  withAuth(pi, authVerdicts['pi']);
  withAuth(droid, authVerdicts['droid']);
  withAuth(grok, authVerdicts['grok']);
  withAuth(antigravity, authVerdicts['antigravity']);
  withAuth(cursor, authVerdicts['cursor']);
  withAuth(dsh, authVerdicts['dsh']);

  const providers = {
    auggie,
    claudeCode,
    codex,
    cortex,
    mock,
    opencode,
    pi,
    droid,
    grok,
    unsloth,
    antigravity,
    cursor,
    dsh,
  };
  for (const [key, id] of Object.entries(PROVIDER_AVAILABILITY_KEY_TO_ID)) {
    const status = providers[key as keyof typeof providers];
    // Not installed but runnable from its npm package: available through npx.
    if (!status.available && withNpxFallback(status, discovery, id).available) {
      withAuth(status, authVerdicts[id]);
    }
    signedOutUnlessConfirmed(status, id);
    withVersion(status, discovery, id);
  }

  return {
    hasAnyProvider:
      auggie.available ||
      claudeCode.available ||
      codex.available ||
      cortex.available ||
      mock.available ||
      opencode.available ||
      pi.available ||
      droid.available ||
      grok.available ||
      unsloth.available ||
      antigravity.available ||
      cursor.available ||
      dsh.available,
    providers,
    hiddenProviders,
  };
}

type ProviderDiscoverySnapshot = { providers: ProviderDiscoveryEntry[]; npx?: NpxStatus };

function providerStatusFromDiscovery(
  discovery: ProviderDiscoverySnapshot,
  providerId: string,
): ProviderStatus {
  const row = discovery.providers.find((provider) => provider.id === providerId);
  return { available: row?.installed === true && !row.gatedOff };
}

/**
 * A provider running through npx has no installed CLI, so it is rarely
 * signed in: show Log in until the daemon confirms a sign-in. The daemon
 * keeps an unknown verdict unknown (it must not block agent creation).
 * OpenCode is exempt: its free models need no account.
 */
function signedOutUnlessConfirmed(status: ProviderStatus, providerId: string): ProviderStatus {
  if (status.viaNpx && providerId !== 'opencode' && status.authenticated !== true) {
    status.authenticated = false;
  }
  return status;
}

/**
 * Claude Code / Codex with no installed CLI (discovery `cliResolved: false`):
 * launches run Intent's bundled CLI when the row has `hasNpxFallback` and npx
 * is usable, so the provider is available through npx; otherwise nothing can
 * launch. An installed CLI keeps its status untouched.
 */
function withBundledCli(
  status: ProviderStatus,
  discovery: ProviderDiscoverySnapshot,
  providerId: string,
): ProviderStatus {
  const row = discovery.providers.find((provider) => provider.id === providerId);
  if (!row || row.gatedOff || row.cliResolved !== false) return status;
  const runnable =
    row.hasNpxFallback === true &&
    Boolean(discovery.npx?.resolvedPath) &&
    discovery.npx?.versionOk === true;
  status.available = runnable;
  if (runnable) {
    status.viaNpx = true;
    status.hasNpxFallback = true;
  }
  return status;
}

/**
 * A provider that is not installed but runs from its npm package through a
 * usable npx (discovery `hasNpxFallback`, today OpenCode) is available via npx.
 */
function withNpxFallback(
  status: ProviderStatus,
  discovery: ProviderDiscoverySnapshot,
  providerId: string,
): ProviderStatus {
  const row = discovery.providers.find((provider) => provider.id === providerId);
  if (!row?.hasNpxFallback || row.gatedOff) return status;
  status.hasNpxFallback = true;
  if (!status.available && discovery.npx?.resolvedPath && discovery.npx.versionOk) {
    status.available = true;
    status.viaNpx = true;
  }
  return status;
}

/** Attach the discovered CLI version (display-only) to an available provider. */
function withVersion(
  status: ProviderStatus,
  discovery: ProviderDiscoverySnapshot | undefined,
  providerId: string,
): ProviderStatus {
  const version = discovery?.providers.find((row) => row.id === providerId)?.cliVersion;
  if (status.available && version && status.version === undefined) status.version = version;
  return status;
}

/** Providers whose daemon can refuse a resolved CLI, with their row guidance. */
const REFUSABLE_PROVIDER_WARNINGS: Record<string, (reason: string) => string> = {
  cursor: (reason) => m.settings_providers_cursorUnsupported_warning({ reason }),
  dsh: (reason) => m.settings_providers_dshUnsupported_warning({ reason }),
};

/**
 * A provider from discovery, plus its CLI version and, for a refused binary (Cursor's
 * Grok agent host, a DeepSeek Harness whose upload Intent cannot turn off), the
 * daemon's reason as row guidance instead of "not installed".
 */
function refusableStatusFromDiscovery(
  discovery: ProviderDiscoverySnapshot,
  providerId: string,
): ProviderStatus {
  const row = discovery.providers.find((provider) => provider.id === providerId);
  const status = providerStatusFromDiscovery(discovery, providerId);
  if (row?.cliVersion) status.version = row.cliVersion;
  const warning = REFUSABLE_PROVIDER_WARNINGS[providerId];
  if (row?.unavailableReason && !row.gatedOff && warning) {
    status.unavailableReason = row.unavailableReason;
    status.warning = warning(row.unavailableReason);
  }
  return status;
}

/** Preserve missing-runner guidance only when discovery confirms the cause. */
function claudeCodeStatusFromDiscovery(discovery: ProviderDiscoverySnapshot): ProviderStatus {
  const row = discovery.providers.find((provider) => provider.id === 'claude-code');
  const status = withVersion(
    providerStatusFromDiscovery(discovery, 'claude-code'),
    discovery,
    'claude-code',
  );
  withBundledCli(status, discovery, 'claude-code');
  if (row && !row.installed && !row.gatedOff && discovery.npx?.resolvedPath === null) {
    status.warning = CLAUDE_CODE_NPX_MISSING_WARNING;
  }
  return status;
}

/** Every legacy IPC caller shares the admitted window's authority and reply fence. */
async function readProviderStatus<T>(read: () => Promise<T>): Promise<T> {
  const role = selectHostRole.select(appStore.state);
  const connection = selectPrincipalConnectionContext.select(appStore.state);
  if (!connection || (role !== 'owner' && role !== 'member')) {
    throw new Error('Provider discovery requires an admitted host owner or member');
  }
  const result = await read();
  if (
    connection !== selectPrincipalConnectionContext.select(appStore.state) ||
    role !== selectHostRole.select(appStore.state)
  ) {
    throw new Error('Provider discovery connection changed');
  }
  return result;
}

/** How long a settled passive read still serves the rest of its sweep. */
const SHARED_READ_REUSE_MS = 2_000;
const sharedReads: Array<() => void> = [];

/**
 * One read per connection for a passive sweep. `shared()` joins the read in
 * flight, or reuses one that settled in the last moment, so a sweep's
 * aggregate and per-provider checks (some read only after an earlier step)
 * send it once. `fresh()` always starts a new read, for explicit rechecks
 * after an install or login; its result then serves later passive reads.
 */
function sharedRead<T>(read: () => Promise<T>): { fresh(): Promise<T>; shared(): Promise<T> } {
  let latest: { connection: unknown; request: Promise<T>; settledAt?: number } | undefined;
  sharedReads.push(() => (latest = undefined));
  const connection = () => selectPrincipalConnectionContext.select(appStore.state);
  const fresh = () => {
    const request = read();
    const entry: NonNullable<typeof latest> = { connection: connection(), request };
    latest = entry;
    request.then(
      () => (entry.settledAt = Date.now()),
      () => {
        if (latest === entry) latest = undefined;
      },
    );
    return request;
  };
  const shared = () =>
    latest?.connection === connection() &&
    (latest.settledAt === undefined || Date.now() - latest.settledAt < SHARED_READ_REUSE_MS)
      ? latest.request
      : fresh();
  return { fresh, shared };
}

/** @internal Test isolation: forget every shared read. */
export function __resetProviderStatusReadsForTests(): void {
  for (const reset of sharedReads) reset();
  invalidateProviderDiscovery();
}

const toolsRead = sharedRead(() =>
  backendRequest<HostToolAvailabilityResult>('host.toolAvailability', {
    // `codex-acp` (the adapter) rides along for the codex warning —
    // availability itself keys off the real `codex` CLI. `npx` rides
    // along as the codex adapter's pinned fallback runner.
    tools: [...Object.values(PROVIDER_BINARIES), CODEX_ACP_BINARY, 'npx'],
  }),
);
const auggieRead = sharedRead(checkAuggie);

function fetchProviderDiscovery(): Promise<ProviderDiscoverySnapshot> {
  return getProviderDiscovery<ProviderDiscoverySnapshot>({ force: true });
}

function sharedProviderDiscovery(): Promise<ProviderDiscoverySnapshot> {
  return getProviderDiscovery<ProviderDiscoverySnapshot>();
}

/** Discovery for display versions only. Failures yield none. */
function discoveryForVersions(): Promise<ProviderDiscoverySnapshot | undefined> {
  return sharedProviderDiscovery().catch(() => undefined);
}

/**
 * Antigravity from discovery. An agy below the daemon's minimum is updated at
 * the next launch, so the row warns with that status (or the failed update).
 */
function antigravityFromDiscovery(discovery: ProviderDiscoverySnapshot): ProviderStatus {
  const row = discovery.providers.find((provider) => provider.id === 'antigravity');
  const status = withVersion(
    { available: row?.installed === true, hasNpxFallback: false },
    discovery,
    'antigravity',
  );
  if (status.available && row?.cliVersionOk === false && row.cliMinimumVersion) {
    const minimum = row.cliMinimumVersion;
    status.warning = row.cliUpdateError
      ? m.settings_providers_agyUpdateFailed_warning({ reason: row.cliUpdateError })
      : m.settings_providers_agyUpdatePending_warning({ minimum });
  }
  return status;
}

/** Main's `providers:check-single` envelope (provider-availability.service.ts). */
interface CheckSingleEnvelope {
  success?: boolean;
  data?: ProviderStatus;
}

/**
 * Mock provider — env-gated in main (`TESTING=true` + `MOCK_AGENT_SCRIPT_PATH`,
 * `checkMockAvailability`), which the renderer cannot read. Forward the probe
 * to the real preload bridge (packaged app) and unwrap main's
 * `{ success, data }` envelope; otherwise keep main's default-deny
 * `{ available: false }`. The gate is `isElectronPlatform()`, not bridge
 * presence: the dev browser mock and the CT host bridge both install a
 * `window.electronAPI` carrying the sentinel electron version — the CT
 * bridge's `invoke` routes back into this mock router (so forwarding would
 * recurse) and the dev mock's private router never reaches main. A rejected
 * invoke is also a deny — the aggregate must not lose the other providers'
 * verdicts over the mock slot.
 */
async function checkMockProvider(): Promise<ProviderStatus> {
  if (!isElectronPlatform()) return { available: false };
  const bridge = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!bridge || typeof bridge.invoke !== 'function') return { available: false };
  try {
    const response = (await bridge.invoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'mock')) as
      CheckSingleEnvelope | undefined;
    return response?.success === true && response.data ? response.data : { available: false };
  } catch {
    return { available: false };
  }
}

/** Single-provider recheck (AgentGrid card refresh) — same verdicts as
 * above, defaulting to `force: true` so a login that just completed bypasses
 * the daemon's auth cache. Passive bulk loads pass `force: false` and ride
 * the daemon's cache instead. */
async function checkSingleProvider(
  providerId: string,
  force = true,
  forceAuth = false,
): Promise<ProviderStatus> {
  if (
    selectHostRole.select(appStore.state) === 'member' ||
    DISCOVERY_STATUS_PROVIDERS.has(providerId)
  ) {
    return signedOutUnlessConfirmed(
      await checkSingleProviderStatus(providerId, force, forceAuth),
      providerId,
    );
  }
  const [status, discovery] = await Promise.all([
    checkSingleProviderStatus(providerId, force, forceAuth),
    discoveryForVersions(),
  ]);
  return withVersion(signedOutUnlessConfirmed(status, providerId), discovery, providerId);
}

/** Providers whose single check already reads discovery (and its version). */
const DISCOVERY_STATUS_PROVIDERS = new Set(['claude-code', 'antigravity', 'cursor', 'dsh', 'mock']);

async function checkSingleProviderStatus(
  providerId: string,
  force: boolean,
  forceAuth: boolean,
): Promise<ProviderStatus> {
  // A passive check reads what the rest of its sweep reads (one discovery, one
  // tool lookup, the all-provider auth sweep); a forced recheck reads fresh.
  // Both resolve binaries through `host.toolAvailability`, which also checks
  // grok's native install directory.
  const readDiscovery = force ? fetchProviderDiscovery : sharedProviderDiscovery;
  const checkAuth = async (): Promise<ProviderAuthVerdict | undefined> =>
    (await getAuthVerdicts(force || forceAuth ? { providerId, force: true } : {}))[providerId];
  let tools: Promise<HostToolAvailabilityResult> | undefined;
  // A tool missing from the reply is unknown, not a confirmed absence.
  const findBinary = async (name: string): Promise<HostCheckResult | undefined> =>
    (await (tools ??= force ? toolsRead.fresh() : toolsRead.shared()))?.tools?.[name];

  if (selectHostRole.select(appStore.state) === 'member') {
    const discovery = await readDiscovery();
    const status = withVersion(
      providerId in REFUSABLE_PROVIDER_WARNINGS
        ? refusableStatusFromDiscovery(discovery, providerId)
        : providerStatusFromDiscovery(discovery, providerId),
      discovery,
      providerId,
    );
    return status.available ? withAuth(status, await checkAuth()) : status;
  }

  if (providerId === 'claude-code') {
    const status = claudeCodeStatusFromDiscovery(await readDiscovery());
    return status.available ? withAuth(status, await checkAuth()) : status;
  }

  if (providerId === 'antigravity') {
    const status = antigravityFromDiscovery(await readDiscovery());
    return status.available ? withAuth(status, await checkAuth()) : status;
  }

  if (providerId in REFUSABLE_PROVIDER_WARNINGS) {
    const status = refusableStatusFromDiscovery(await readDiscovery(), providerId);
    return status.available ? withAuth(status, await checkAuth()) : status;
  }

  if (providerId === 'auggie') {
    const check = await (force ? auggieRead.fresh() : auggieRead.shared());
    const status: ProviderStatus = { available: check.available === true };
    if (!status.available) withNpxFallback(status, await readDiscovery(), providerId);
    return status.available ? withAuth(status, await checkAuth()) : status;
  }
  if (providerId === 'mock') {
    return checkMockProvider();
  }
  if (providerId === 'unsloth') {
    // Rides the opencode binary AND requires the unsloth CLI itself;
    // local-only so available ⇒ authenticated.
    const [opencodeFound, unslothFound] = await Promise.all([
      findBinary(PROVIDER_BINARIES.opencode),
      findBinary(PROVIDER_BINARIES.unsloth),
    ]);
    const status: ProviderStatus = {
      available: opencodeFound?.available === true && unslothFound?.available === true,
    };
    if (status.available) status.authenticated = true;
    return status;
  }

  const binary = PROVIDER_BINARIES[providerId];
  const found = await findBinary(binary);
  const status: ProviderStatus = { available: found?.available === true };
  if (providerId === 'codex') {
    // Static registry fact (intent-providers' `fallback_npx_package` is set
    // only for codex) — mirrors the aggregate path's `hasNpxFallback` so the
    // npx-missing/too-old guidance still renders when codex is unavailable
    // (the UI gates that guidance on `hasNpxFallback && !available`).
    status.hasNpxFallback = true;
    if (!status.available) {
      withBundledCli(status, await readDiscovery(), providerId);
      if (status.available) return withAuth(status, await checkAuth());
    }
  }
  if (!status.available) {
    // Not installed: runnable from its npm package through npx (OpenCode, Grok, Droid).
    withNpxFallback(status, await readDiscovery(), providerId);
    return status.available ? withAuth(status, await checkAuth()) : status;
  }

  if (providerId === 'cortex') {
    // No auth surface — the daemon's providerAuthStatus sweep does not
    // cover cortex, so return presence alone.
    return status;
  }
  if (providerId === 'codex') {
    // Availability (and auth) key off the real `codex` CLI; the codex-acp
    // adapter (local binary or pinned npx fallback) is only probed for the
    // warning. Failed probes are unknowns, not confirmed absences — no
    // warning then.
    const [acp, npx] = await Promise.all([
      findBinary(CODEX_ACP_BINARY).catch(() => undefined),
      findBinary('npx').catch(() => undefined),
    ]);
    if (acp && acp.available !== true && npx && npx.available !== true) {
      status.warning = CODEX_ADAPTER_MISSING_WARNING;
    }
    return withAuth(status, await checkAuth());
  }
  // opencode / pi / droid / grok: presence via host.findBinary, auth from
  // the daemon's providerAuthStatus verdict.
  return withAuth(status, await checkAuth());
}

registerMockIpcHandler(PROVIDERS_CHANNELS.GET_AVAILABILITY, async () => {
  try {
    return { success: true, data: await readProviderStatus(getProviderAvailability) };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
});

/** Daemon `host.providerDiscovery` provider entry (PROTOCOL §5.14). */
interface ProviderDiscoveryEntry {
  id: string;
  installed: boolean;
  /** Not installed, the provider still runs from its npm package through npx. */
  hasNpxFallback?: boolean;
  /** Whether the real CLI an adapter launches was found (Claude Code, Codex). */
  cliResolved?: boolean;
  gatedOff?: string;
  resolvedPath?: string | null;
  npxOnly?: boolean;
  npxPackage?: string;
  secondaryCommand?: string;
  secondaryResolved?: boolean;
  secondaryResolvedPath?: string;
  /** Raw `--version` line of the resolved CLI, when the daemon probed it. */
  cliVersion?: string;
  /** Why a resolved CLI is refused; the daemon then reports `installed: false` (Cursor). */
  unavailableReason?: string;
  /** Daemon verdict against `cliMinimumVersion`; absent when the version is unknown. */
  cliVersionOk?: boolean;
  cliMinimumVersion?: string;
  /** Recent automatic CLI update failure (Antigravity's `agy update`). */
  cliUpdateError?: string;
}

/**
 * providers:get-paths — daemon-resolved CLI paths for every provider's
 * settings path popup, sourced from the daemon's `host.providerDiscovery`
 * snapshot (PROTOCOL §5.14): `paths[id]` is the primary binary's
 * `resolvedPath` (null when unresolved), `secondaryPaths[id]` carries the
 * dual-binary secondary's `secondaryResolvedPath` (unsloth's `unsloth` CLI),
 * and `npxPackages[id]` the pinned package spec of npx-only providers.
 * `npx` rides along from the same round-trip so the onboarding bulk check can
 * fetch it without the aggregated auth sweep.
 * Degrades to empty maps on RPC failure.
 */
registerMockIpcHandler(PROVIDERS_CHANNELS.GET_PATHS, async () => {
  try {
    const discovery = await sharedProviderDiscovery().catch(() => undefined);
    const paths: Record<string, string | null> = {};
    const secondaryPaths: Record<string, string | null> = {};
    const npxPackages: Record<string, string> = {};
    for (const provider of discovery?.providers ?? []) {
      paths[provider.id] = provider.resolvedPath ?? null;
      if (provider.secondaryCommand !== undefined) {
        secondaryPaths[provider.id] = provider.secondaryResolvedPath ?? null;
      }
      if (
        provider.npxOnly === true &&
        provider.npxPackage &&
        NPX_ONLY_PATH_OVERRIDE_PROVIDERS.has(provider.id)
      ) {
        npxPackages[provider.id] = provider.npxPackage;
      }
    }
    return { success: true, data: { paths, secondaryPaths, npxPackages, npx: discovery?.npx } };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
});

registerMockIpcHandler(PROVIDERS_CHANNELS.CHECK_SINGLE, async (arg) => {
  const request = arg as { providerId?: unknown; force?: unknown; forceAuth?: unknown } | undefined;
  const providerId = typeof arg === 'string' ? arg : (request?.providerId as string) || '';
  // Default force: true (explicit rechecks); passive bulk loads send
  // `force: false` so the daemon's auth cache is used.
  const force = typeof arg === 'string' ? true : request?.force !== false;
  const forceAuth = typeof arg !== 'string' && request?.forceAuth === true;
  if (!providerId || !getItem(appStore.state.providerCatalog.providers, providerId)) {
    return {
      success: false,
      providerId,
      error: m.providers_bridge_unknownProvider_error({ providerId }),
    };
  }
  try {
    return {
      success: true,
      providerId,
      data: await readProviderStatus(() => checkSingleProvider(providerId, force, forceAuth)),
    };
  } catch (error) {
    return {
      success: false,
      providerId,
      error: error instanceof Error ? error.message : String(error),
    };
  }
});

/** Manual install step surfaced by the INSTALL / AUTHENTICATE instructions. */
const AUGGIE_INSTALL_COMMAND = 'npm install -g @augmentcode/auggie';

/**
 * `auggie:install` — the reference main handler ran an npm/binary install on
 * the local host; the daemon has no interactive install surface, so the
 * bridge returns the manual instructions the callers (ProviderSelector /
 * AgentGrid `applyInstructionResponse`) render, and the user re-probes with
 * "Check again" (`providers:check-single`).
 */
registerMockIpcHandler(AUGGIE_CHANNELS.INSTALL, async () => ({
  success: true,
  data: {
    instructions: [
      m.providers_bridge_auggieInstallOnDaemon_instruction({ version: MINIMUM_NODE_VERSION }),
    ],
    command: AUGGIE_INSTALL_COMMAND,
  },
}));

/**
 * `auggie:authenticate` — probes the real auth state on the daemon host
 * (`host.checkAuggie` + the daemon's `host.providerAuthStatus` verdict).
 * Already-logged-in resolves `authenticated: true` (callers toast +
 * refresh); otherwise the manual `auggie login` instructions render. There
 * is no interactive login arm on the daemon, so no login flow is fabricated.
 */
registerMockIpcHandler(AUGGIE_CHANNELS.AUTHENTICATE, async () => {
  try {
    const check = await checkAuggie();
    if (
      check.available &&
      (await getAuthVerdicts({ providerId: 'auggie', force: true }))['auggie']?.authenticated ===
        true
    ) {
      return { success: true, data: { authenticated: true } };
    }
    if (!check.available) {
      return {
        success: true,
        data: {
          instructions: [m.providers_bridge_auggieNotInstalledOnDaemon_instruction()],
          command: AUGGIE_INSTALL_COMMAND,
        },
      };
    }
    return {
      success: true,
      data: {
        instructions: [m.providers_bridge_auggieLoginOnDaemon_instruction()],
        command: 'auggie login',
      },
    };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
});
