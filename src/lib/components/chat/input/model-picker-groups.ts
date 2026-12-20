import type { DropdownGroup, DropdownOption } from '$lib/components/ui/dropdown';
import {
  selectAllCatalogProviderIds,
  selectNormalizedProviderId,
  selectProviderCatalogDefaultNames,
  selectProviderCatalogProfilesLoaded,
  selectProviderDisplayName,
} from '$store/renderer/slices/provider-catalog/provider-catalog-selectors';
import { selectContextProviderOrder } from '$store/renderer/slices/provider-catalog/workspace-catalog-selectors';
import { store as appStore } from '$store/renderer/store';
import { m } from '$shared/paraglide/messages.js';
import { orderProviderIds } from '$shared/provider-order';
import {
  expandProviderIdsWithProfiles,
  isProviderProfileRef,
  providerRefBaseId,
  type ProviderProfileRefInfo,
} from '$shared/provider-profiles';
import { formatProviderRefLabel } from '$shared/provider-ref-label';

import type { ProviderProfileSummary, RemoteIncompatibility } from '$shared/provider-catalog';
import { splitLegacyCompoundId } from '$shared/utils/legacy-model-id';
import type { RemoteMachine } from '$shared/types/remote-machines';
import {
  isMachineProviderOffered,
  defaultRemoteOwnSignIn,
  defaultRemoteSends,
  remoteAutoPickProfile,
  remoteIncompatibilityFor,
} from '$features/remote-machines/remote-model-picker';
import type { ModelWarningKind } from '$shared/models/wire-model-info';
import { formatProviderLoadError, type ProviderLoadError } from './model-picker-provider-errors';
import {
  filterDefaultPseudoOptions,
  isDefaultPseudoModelId,
  toDropdownOptions,
} from './model-picker-utils';

type ModelPickerOptions = Parameters<typeof toDropdownOptions>[0];

export const AUGGIE_LEGACY_GROUP_KEY = 'auggie:legacy-models';

interface BuildGroupedModelOptionsParams {
  workspaceId?: string;
  showDefaultOption: boolean;
  useDefaultOption: DropdownOption;
  effectiveProviderId: string;
  availableModels: ModelPickerOptions;
  /**
   * Provider `availableModels` was actually loaded for ('' when unknown).
   * The disabled-effective-provider fallback group only renders those models
   * when this matches the effective provider — otherwise a stale catalog from
   * a previously active provider would show up under the wrong group label.
   */
  availableModelsProviderId: string;
  enabledProviderIds: string[];
  /**
   * The effective provider was explicitly disabled in Settings > Agents for an
   * existing agent. The disabled-effective-provider fallback group (kept since
   * cloudlands-fe#749 so a since-unavailable provider's model was not
   * orphaned) is then NOT rendered: the daemon refuses to run the agent on a
   * disabled provider and re-homes it on the next send (intent#5737), so the
   * picker must report the model as unavailable instead of keeping it
   * selectable. Defaults to false (guest windows, transient unavailability).
   */
  effectiveProviderDisabled?: boolean;
  allProviderModels: Record<string, DropdownOption[]>;
  allProviderLoading: Record<string, boolean>;
  allProviderErrors: Record<string, ProviderLoadError>;
  allProviderWarnings: Record<string, string>;
  allProviderWarningKinds?: Record<string, ModelWarningKind>;
  /**
   * Named profile summaries (§5.54). Each profile becomes its own group right
   * after its base provider, keyed by its `providerRef`; once a base has
   * profiles its original configuration is labelled `<Provider> · Default`.
   */
  profiles?: readonly ProviderProfileRefInfo[];
  /** Explicit display order for enabled base providers (`providers.order`, §5.12). */
  providerOrder?: readonly string[];
}

export function buildGroupedModelOptions({
  workspaceId,
  showDefaultOption,
  useDefaultOption,
  effectiveProviderId,
  availableModels,
  availableModelsProviderId,
  enabledProviderIds,
  effectiveProviderDisabled = false,
  allProviderModels,
  allProviderLoading,
  allProviderErrors,
  allProviderWarnings,
  allProviderWarningKinds,
  profiles = [],
  providerOrder,
}: BuildGroupedModelOptionsParams): DropdownGroup[] {
  const groups: DropdownGroup[] = [];

  if (showDefaultOption) {
    groups.push({
      key: 'default',
      label: '',
      options: [useDefaultOption],
    });
  }

  const state = appStore.state;
  const normalizedEnabledProviderIds = new Set(
    enabledProviderIds.map((pid) => selectNormalizedProviderId.select(state, pid, workspaceId)),
  );
  // Keep the agent's current provider group visible while that provider is
  // merely unavailable (or a guest window cannot see the host's settings), so
  // the selected model isn't orphaned — unless it was explicitly disabled in
  // settings (see `effectiveProviderDisabled`).
  const normalizedEffectiveProviderId = selectNormalizedProviderId.select(
    state,
    effectiveProviderId,
    workspaceId,
  );
  // Settings win: `enabledProviderIds` also carries the active provider, which
  // can still name the disabled one until the daemon re-derives the default.
  if (effectiveProviderDisabled) normalizedEnabledProviderIds.delete(normalizedEffectiveProviderId);
  // Only use the shared catalog for the fallback group when it was actually
  // loaded for the effective provider (see availableModelsProviderId doc).
  const fallbackModelsMatchEffectiveProvider =
    availableModelsProviderId !== '' &&
    selectNormalizedProviderId.select(state, availableModelsProviderId, workspaceId) ===
      normalizedEffectiveProviderId;

  const defaultNames = selectProviderCatalogDefaultNames.select(state, workspaceId);
  const profilesLoaded = selectProviderCatalogProfilesLoaded.select(state, workspaceId);
  const groupLabel = (pid: string) =>
    formatProviderRefLabel(
      pid,
      selectProviderDisplayName.select(state, providerRefBaseId(pid), workspaceId),
      profiles,
      providerRefBaseId(pid),
      defaultNames,
      profilesLoaded,
    );

  const effectiveOrder = providerOrder ?? selectContextProviderOrder.select(state, workspaceId);
  for (const pid of expandProviderIdsWithProfiles(
    orderProviderIds(selectAllCatalogProviderIds.select(state, workspaceId), effectiveOrder),
    profiles,
  )) {
    const isDisabledEffectiveProvider =
      !effectiveProviderDisabled &&
      pid === normalizedEffectiveProviderId &&
      !normalizedEnabledProviderIds.has(pid);
    if (!normalizedEnabledProviderIds.has(pid) && !isDisabledEffectiveProvider) continue;
    const rawModels =
      allProviderModels[pid] ??
      (isDisabledEffectiveProvider && fallbackModelsMatchEffectiveProvider
        ? toDropdownOptions(availableModels)
        : undefined);
    // Never list a `default` pseudo-row (older daemons can still serve one);
    // pseudo-rows are kept only when no real rows remain, so the group is
    // never empty (D1).
    const models = rawModels && filterDefaultPseudoOptions(rawModels);
    if (models && models.length > 0) {
      const displayName = groupLabel(pid);
      if (pid === 'auggie') {
        const currentModels = models.filter((model) => model.data?.isLegacyModel !== true);
        const legacyModels = models.filter((model) => model.data?.isLegacyModel === true);
        if (currentModels.length > 0) {
          groups.push({ key: pid, label: displayName, options: currentModels });
        }
        if (legacyModels.length > 0) {
          groups.push({
            key: AUGGIE_LEGACY_GROUP_KEY,
            parentKey: pid,
            label: m.chat_modelPicker_legacyModels_label(),
            searchLabel: displayName,
            options: legacyModels,
          });
        }
      } else {
        groups.push({ key: pid, label: displayName, options: models });
      }
    } else if (allProviderLoading[pid]) {
      const displayName = groupLabel(pid);
      groups.push({
        key: pid,
        label: displayName,
        options: [
          {
            value: `provider-loading:${pid}`,
            label: m.chat_modelPicker_loadingProviderModels_label({
              provider: displayName,
            }),
            disabled: true,
            class: 'cursor-default disabled:opacity-100',
            data: { providerLoading: true },
          },
        ],
      });
    } else if (allProviderErrors[pid]) {
      const error = allProviderErrors[pid];
      groups.push({
        key: pid,
        label: groupLabel(pid),
        options: [
          {
            value: `provider-error:${pid}`,
            label: error.displayText,
            description: error.hint,
            disabled: true,
            class: 'cursor-default disabled:opacity-100',
            data: { providerLoadError: error },
          },
        ],
      });
    } else if (allProviderWarnings[pid]) {
      // Enabled provider that legitimately returned zero models with a
      // daemon warning (PROTOCOL §5.30 degraded response) — surface the
      // warning as a disabled row instead of silently dropping the group.
      const warning = formatProviderLoadError(
        pid,
        allProviderWarnings[pid],
        allProviderWarningKinds?.[pid],
      );
      groups.push({
        key: pid,
        label: groupLabel(pid),
        options: [
          {
            value: `provider-warning:${pid}`,
            label: warning.displayText,
            description: warning.hint,
            disabled: true,
            class: 'cursor-default disabled:opacity-100',
            data: { providerLoadError: warning },
          },
        ],
      });
    }
  }

  return groups;
}

interface BuildMachineModelGroupsParams {
  machine: RemoteMachine;
  /** Provider refs (base ids and profile refs) in display order. */
  providerRefs: readonly string[];
  groupLabel: (providerRef: string) => string;
  /**
   * Backend catalog rows by provider ref: labels and descriptions for the
   * machine's models, and the list itself when the machine reports none for
   * a configuration that brings its own credentials.
   */
  catalogModels: Record<string, DropdownOption[] | undefined>;
  catalogProfiles: readonly ProviderProfileSummary[];
  defaultRemoteIncompatibility?: Record<string, RemoteIncompatibility>;
  /** Catalog `defaultRemoteLaunch` (what each Default does on a remote machine). */
  defaultRemoteLaunch?: Record<string, string>;
  /**
   * The picker starts an agent, so the plain Default may auto-pick a Remote
   * Ready profile. A model switch (`agent.setModel`) never auto-picks.
   */
  allowAutoPick?: boolean;
  /**
   * Whether each base provider's Default saves env overrides (an API key
   * runs without the machine's sign-in), from the admin-only profile list.
   * Absent when unknown.
   */
  defaultHasOverrides?: Record<string, boolean>;
  useDefaultOption?: DropdownOption;
  /** Name for a reported model the catalog rows don't list (e.g. a remembered name). */
  fallbackLabel?: (modelId: string, providerId: string) => string | undefined;
}

/**
 * The configurations a remote machine can run, one group each, listing the
 * machine's models (labels from the backend catalog, else the machine's own, else the raw id). A
 * provider must be installed there and not hidden (`visible: false`); then (a) its Default runs with the
 * machine's own sign-in when it has one (signed in, or unknown), and (b) a
 * remote-compatible configuration from this backend may be sent: a marked
 * profile, or the marked Default when it brings credentials. Anything else is
 * not offered, except that when starting an agent (`allowAutoPick`) the plain
 * Default on a machine without sign-in runs the first Remote Ready profile of
 * its provider (auto-pick). An E2B
 * sandbox has no sign-in of its own, so only (b) applies.
 * When the machine lists no models for a configuration that brings its own
 * credentials, the backend catalog's models stand in. A configuration with
 * no models is left out, unless the machine has not listed them yet
 * (`modelsStale`, as in its first report after joining a backend): its tab
 * then holds one disabled row saying so, since an orchestrator has no catalog
 * of its own to stand in.
 */
export function buildMachineModelGroups({
  machine,
  providerRefs,
  groupLabel,
  catalogModels,
  catalogProfiles,
  defaultRemoteIncompatibility,
  defaultRemoteLaunch,
  defaultHasOverrides,
  useDefaultOption,
  allowAutoPick = false,
  fallbackLabel,
}: BuildMachineModelGroupsParams): DropdownGroup[] {
  const defaults = { defaultRemoteLaunch, defaultRemoteIncompatibility, defaultHasOverrides };
  const reported = new Map(
    (machine.capabilities?.providers ?? []).map((provider) => [provider.id, provider]),
  );
  const groups: DropdownGroup[] = [];
  if (useDefaultOption) groups.push({ key: 'default', label: '', options: [useDefaultOption] });
  for (const ref of providerRefs) {
    const base = providerRefBaseId(ref);
    const provider = reported.get(base);
    if (!provider || !isMachineProviderOffered(provider)) continue;
    const isProfile = isProviderProfileRef(ref);
    const sendable = isProfile
      ? !remoteIncompatibilityFor(ref, catalogProfiles)
      : defaultRemoteSends(base, defaults);
    const ownSignIn = !isProfile && defaultRemoteOwnSignIn(machine, base, defaults);
    const autoPick = allowAutoPick
      ? remoteAutoPickProfile({ machine, providerRef: ref, catalogProfiles, ...defaults })
      : null;
    if (!ownSignIn && !sendable && !autoPick) continue;
    const modelSource = autoPick ? autoPick.providerRef : ref;
    const labelled = new Map(
      (catalogModels[modelSource] ?? catalogModels[base] ?? []).map((option) => [
        splitLegacyCompoundId(option.value).modelId,
        option,
      ]),
    );
    const listsBackendModels =
      isProfile || defaultHasOverrides?.[base] === true || autoPick !== null;
    // Only the configuration's own list: a profile can serve other models than its Default.
    // An auto-picked profile serves its own list.
    const modelIds =
      provider.models.length > 0 || !listsBackendModels
        ? provider.models
        : (catalogModels[modelSource] ?? [])
            .filter((option) => !isDefaultPseudoModelId(option.value))
            .map((option) => splitLegacyCompoundId(option.value).modelId);
    const options = modelIds.map((modelId): DropdownOption => {
      const known = labelled.get(modelId);
      const machineLevels = provider.modelEffortLevels?.[modelId];
      if (known) {
        return machineLevels?.length
          ? { ...known, value: modelId, data: { ...known.data, effortLevels: machineLevels } }
          : { ...known, value: modelId };
      }
      return {
        value: modelId,
        label: provider.modelLabels?.[modelId] ?? fallbackLabel?.(modelId, ref) ?? modelId,
        ...(machineLevels?.length ? { data: { effortLevels: machineLevels } } : {}),
      };
    });
    if (options.length === 0) {
      // Nothing to pick: no tab, unless the machine's list isn't in yet.
      if (provider.modelsStale !== true) continue;
      groups.push({
        key: ref,
        label: groupLabel(ref),
        options: [
          {
            value: `machine-models-pending:${ref}`,
            label: m.chat_modelPicker_remoteModelsPending_label({ machine: machine.name }),
            description: m.chat_modelPicker_remoteModelsPending_hint(),
            disabled: true,
            class: 'cursor-default disabled:opacity-100',
            data: { machineModelsPending: true },
          },
        ],
      });
      continue;
    }
    groups.push({ key: ref, label: groupLabel(ref), options });
  }
  return groups;
}
