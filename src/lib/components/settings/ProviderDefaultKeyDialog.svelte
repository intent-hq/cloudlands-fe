<script lang="ts">
  /**
   * Set API key: saves a provider's API key on its Default configuration
   * (§5.54 "Default configuration overrides"), so agents that pick the bare
   * provider sign in with it. Every other saved Default override is kept.
   * Offered for DeepSeek Harness, Grok and Cursor; a named key profile stays
   * "Add profile". A login saved in the provider's own CLI still takes priority.
   */
  import { m } from '$shared/paraglide/messages.js';
  import { FormDialog } from '$lib/components/patterns/confirm';
  import { notify } from '$lib/components/patterns/notify';
  import type { ProviderDefaultConfig } from '$shared/provider-profiles';
  import {
    defaultEnvWithApiKey,
    defaultHasApiKey,
    isSecretWellFormed,
    type ProfileProvider,
  } from '$lib/provider-profile-kinds';
  import { defaultKeyDescription, secretShapeError } from './profile-kinds/profile-kind-copy';
  import ProfileSecretFields from './profile-kinds/ProfileSecretFields.svelte';
  import { store as appStore } from '$store/renderer/store';
  import {
    providerDefaultUpdateRequested,
    providerProfileMutationDismissed,
  } from '$store/renderer/slices/provider-settings/provider-settings-slice';
  import { selectProviderProfileMutations } from '$store/renderer/slices/provider-settings/provider-settings-selectors';
  import { selectIsDaemonAppOwned } from '$store/renderer/slices/daemon-health/daemon-health-selectors';
  import { restartGuidance } from '$features/settings/profile-env-form';

  interface Props {
    open?: boolean;
    providerId: string;
    providerName: string;
    provider: ProfileProvider;
    /** The saved Default configuration (absent on daemons that do not report it). */
    defaultConfig?: ProviderDefaultConfig;
    /** The saved list's load status: saving waits for it, so no override is lost. */
    defaultsLoad?: 'idle' | 'success' | 'failure';
    /** Render in place instead of as a modal overlay (component previews). */
    static?: boolean;
  }

  let {
    open = $bindable(false),
    providerId,
    providerName,
    provider,
    defaultConfig,
    defaultsLoad = 'success',
    static: staticPosition = false,
  }: Props = $props();

  const mutations$ = selectProviderProfileMutations();
  const savedEnv = $derived(defaultConfig?.env ?? []);
  const keySaved = $derived(defaultHasApiKey(provider, savedEnv));
  const ready = $derived(defaultsLoad === 'success');

  let secret = $state('');
  let replacing = $state(false);
  let secretError = $state<string | undefined>(undefined);
  let generalError = $state<string | undefined>(undefined);
  let activeRequestId = $state<string | null>(null);

  $effect(() => {
    if (open) return;
    secret = '';
    replacing = false;
    secretError = undefined;
    generalError = undefined;
  });

  const pending = $derived(
    activeRequestId !== null && $mutations$[activeRequestId]?.status === 'pending',
  );
  const showsField = $derived(!keySaved || replacing);

  $effect(() => {
    const id = activeRequestId;
    if (!id) return;
    const settled = $mutations$[id];
    if (!settled || settled.status === 'pending') return;
    appStore.dispatch(providerProfileMutationDismissed(id));
    activeRequestId = null;
    const saved = m.settings_providers_apiKeySaved_label({ provider: providerName });
    if (settled.status === 'success') {
      open = false;
      // Running agents keep the environment they started with.
      if (settled.activation?.envChanged) {
        notify.warning(saved, {
          description: restartGuidance(selectIsDaemonAppOwned.select(appStore.state)),
        });
      } else {
        notify.success(saved);
      }
    } else if (open) {
      generalError = m.settings_providerDefault_saveFailed_error();
    } else {
      // Closed while saving: the error would otherwise never be seen.
      notify.error(m.settings_providerDefault_saveFailed_error());
    }
  });

  function submit() {
    if (pending || !ready) return;
    secretError = undefined;
    generalError = undefined;
    if (!showsField) {
      open = false;
      return;
    }
    if (!isSecretWellFormed(provider, 'apiKey', secret)) {
      secretError = secretShapeError(provider, 'apiKey');
      return;
    }
    const id = crypto.randomUUID();
    activeRequestId = id;
    appStore.dispatch(
      providerDefaultUpdateRequested({
        requestId: id,
        baseProviderId: providerId,
        env: defaultEnvWithApiKey(provider, savedEnv, secret),
      }),
    );
  }
</script>

<FormDialog
  bind:open
  static={staticPosition}
  title={m.settings_providers_setApiKeyTitle_label({ provider: providerName })}
  description={defaultKeyDescription(provider, providerName)}
  submitLabel={m.settings_providerProfiles_save_label()}
  submitBusy={pending}
  canSubmit={ready}
  dismissOnInteractOutside={false}
  onSubmit={submit}
>
  <div class="space-y-5">
    <ProfileSecretFields
      {provider}
      kind="apiKey"
      mode={keySaved ? 'edit' : 'add'}
      bind:secret
      bind:replacing
      secretSaved={keySaved}
      {secretError}
      keyCheck={false}
      pasteStep={false}
      customEndpoint={false}
      disabled={pending || !ready}
    />
    {#if defaultsLoad === 'failure'}
      <p class="type-body text-danger" role="alert">
        {m.settings_providerProfiles_loadFailed_error()}
      </p>
    {/if}
    {#if generalError}
      <p class="type-body text-danger" role="alert">{generalError}</p>
    {/if}
  </div>
</FormDialog>
