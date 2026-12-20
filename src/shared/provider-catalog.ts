/**
 * Typed contract for the daemon's `providers.catalog` RPC (PROTOCOL §5.38 —
 * the static provider registry served over the wire, monorepo#928).
 *
 * Workspace reads carry optional routing context; direct reads may omit it. The daemon owns the registry
 * (including the env-var / feature-code `visible` verdict); the FE only
 * consumes the rows. Zod schemas validate the request/response shapes at the
 * wire boundary so a divergent payload fails loudly instead of being silently
 * absorbed (FE testing policy — see AGENTS.md "Faithfully reproduce BE state").
 */

import { z } from 'zod';

export const PROVIDERS_CATALOG_METHOD = 'providers.catalog';

/** `providers.catalog` request — optional workspace routing context (§5.38). */
export const ProviderCatalogRequestSchema = z
  .object({ workspaceId: z.string().min(1).optional() })
  .strict();

/**
 * One registry row (§5.38). Optional fields are omitted when unset, never
 * null — clients detect by presence. `.passthrough()` preserves unknown
 * fields so future additive bumps (detected by presence per the PROTOCOL
 * compatibility policy) survive validation instead of being silently
 * stripped. No row carries a default designation: the effective default
 * provider is derived from user settings, never from the registry.
 */
const ProviderCatalogEntrySchema = z
  .object({
    id: z.string().min(1),
    displayName: z.string(),
    shortName: z.string(),
    command: z.string(),
    canBeDisabled: z.boolean(),
    // Daemon-authoritative historical identities. Absence provides no alias mapping.
    legacyAliases: z.array(z.string().min(1)).optional(),
    loginCommandHint: z.string().optional(),
    // `loginCommandHint` run from the npm fallback package, for a provider used through npx.
    npxLoginCommandHint: z.string().optional(),
    loginDocsUrl: z.string().optional(),
    authErrorPatterns: z.array(z.string()).optional(),
    requiresEnvVar: z.string().optional(),
    requiresFeatureCode: z.string().optional(),
    visible: z.boolean(),
    // Always present on rows from a daemon that serves `host.providerTestPrompt`;
    // optional here so an older daemon's rows (no such RPC) still validate —
    // consumers treat absence as unsupported.
    supportsTestPrompt: z.boolean().optional(),
    supportsFastMode: z.boolean().optional(),
    // Named profiles (§5.54): absence means unsupported, including older daemons.
    supportsProfiles: z.boolean().optional(),
  })
  .passthrough();

/**
 * `providers.catalog` response: ALL registered providers (gated-off rows
 * included) in registry order — clients must key rows by `id`, never by
 * array position. `.passthrough()` for the same additive-field preservation
 * as the entry schema.
 */
/**
 * One named profile summary (§5.54 `ProviderProfileSummary`): identity and
 * display name only — never env. `providerRef` is the value every provider
 * field carries; clients read it and never compose it.
 */
/**
 * Why a configuration can't run on another machine (§5.54 "Remote
 * compatibility"). `reason` is an open enum: an unknown reason still means
 * incompatible. `keys` names variables only, never values.
 */
const RemoteIncompatibilitySchema = z
  .object({ reason: z.string(), keys: z.array(z.string()) })
  .passthrough();

const ProviderProfileSummarySchema = z
  .object({
    id: z.string().min(1),
    providerRef: z.string().min(1),
    baseProviderId: z.string().min(1),
    name: z.string(),
    /** Backup failover flag; absent on daemons without backup failover. */
    backup: z.boolean().optional(),
    /** Can run a remote agent; absent on daemons that predate remote compatibility. */
    remoteCompatible: z.boolean().optional(),
    /** Present exactly when `remoteCompatible` is false. */
    remoteIncompatibility: RemoteIncompatibilitySchema.optional(),
  })
  .passthrough();

export const ProviderCatalogResponseSchema = z
  .object({
    providers: z.array(ProviderCatalogEntrySchema),
    // Named profiles (§5.54): absent on older daemons and hosts without profiles.
    profiles: z.array(ProviderProfileSummarySchema).optional(),
    // Renamed Default configurations by base provider id (§5.54); omitted when none is.
    defaultNames: z.record(z.string(), z.string()).optional(),
    // Default configurations that can't run on another machine, by base id;
    // omitted when every Default can (§5.54 "Remote compatibility").
    defaultRemoteIncompatibility: z.record(z.string(), RemoteIncompatibilitySchema).optional(),
    // What a remote launch of each base provider's Default does (§5.54):
    // "send" (marked), "machine-sign-in" or "refused". Open enum.
    defaultRemoteLaunch: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();

export type RemoteIncompatibility = z.infer<typeof RemoteIncompatibilitySchema>;
export type ProviderProfileSummary = z.infer<typeof ProviderProfileSummarySchema>;

export type ProviderCatalogEntry = z.infer<typeof ProviderCatalogEntrySchema>;
export type ProviderCatalogResult = z.infer<typeof ProviderCatalogResponseSchema>;

/**
 * Providers this app no longer supports. An older daemon can still list them
 * in its catalog; they are dropped on ingest so no picker offers them and no
 * check runs for them. Stored agents that name one still render generically.
 */
const RETIRED_PROVIDER_IDS: ReadonlySet<string> = new Set(['cortex']);

/** `catalog` without rows for retired providers (same object when none are listed). */
export function withoutRetiredProviders(catalog: ProviderCatalogResult): ProviderCatalogResult {
  if (!catalog.providers.some((row) => RETIRED_PROVIDER_IDS.has(row.id))) return catalog;
  return {
    ...catalog,
    providers: catalog.providers.filter((row) => !RETIRED_PROVIDER_IDS.has(row.id)),
  };
}

// The daemon's own sign-in failure for any provider (intentd
// `not_authenticated_message`): `provider "<id>" (<name>) is not
// authenticated — run "<command>" in a terminal, then retry.`
const DAEMON_NOT_AUTHENTICATED = /\) is not authenticated\b[^"]*"([^"]+)" in a terminal/;

/** The login command named by the daemon's sign-in failure, or null for other errors. */
export function daemonLoginCommand(errorMessage: string): string | null {
  return DAEMON_NOT_AUTHENTICATED.exec(errorMessage)?.[1] ?? null;
}

/**
 * Whether an error message is the daemon's sign-in failure or matches a
 * catalog row's `authErrorPatterns` (case-insensitive substring match).
 */
export function isProviderAuthenticationErrorForEntry(
  entry: Pick<ProviderCatalogEntry, 'authErrorPatterns'> | undefined,
  errorMessage: string,
): boolean {
  if (daemonLoginCommand(errorMessage)) return true;
  const patterns = entry?.authErrorPatterns;
  if (!patterns || patterns.length === 0) return false;
  const errorLower = errorMessage.toLowerCase();
  return patterns.some((pattern) => errorLower.includes(pattern.toLowerCase()));
}

/**
 * The connected host's enabled providers (`host.executionContext`
 * `enabledProviderIds`, PROTOCOL §5.12 "Effective provider enablement") as a
 * complete on/off map over `knownProviderIds`. The daemon owns the rule;
 * clients never re-derive it from `providers.enabled`. An unknown list
 * (null) maps to `{}`: no provider is known to be on or off.
 */
export function projectEnabledProviders(
  enabledProviderIds: readonly string[] | null | undefined,
  knownProviderIds: readonly string[],
): Record<string, boolean> {
  if (!enabledProviderIds) return {};
  const enabled = new Set(enabledProviderIds);
  const projected: Record<string, boolean> = {};
  for (const id of knownProviderIds) projected[id] = enabled.has(id);
  for (const id of enabledProviderIds) projected[id] = true;
  return projected;
}
