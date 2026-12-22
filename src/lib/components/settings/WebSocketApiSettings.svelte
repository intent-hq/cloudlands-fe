<script lang="ts">
  import { truncatedTitle } from '$lib/actions/observe-overflow';
  import { tick, untrack, type Snippet } from 'svelte';
  import {
    Button,
    Input,
    IntentMarkLoader,
    Switch,
  } from '$lib/components/patterns/settings/custom-controls';
  import Fa from 'svelte-fa';
  import {
    faCopy,
    faRotateRight,
    faEye,
    faEyeSlash,
    faQrcode,
  } from '@fortawesome/free-solid-svg-icons';
  import { ContentDialog } from '$lib/components/patterns/confirm';
  import {
    SettingsDisclosure,
    SettingsFieldRow,
    SettingsForm,
    SETTINGS_WELL_CLASS,
    SETTINGS_WELL_GUTTER_CLASS,
    defineSettings,
  } from '$lib/components/patterns/settings';
  import { registerWebsocketCredentials } from '$features/settings/websocket-api-credentials';
  import { cn } from '$lib/utils';
  import ListenTargetSelector from './ListenTargetSelector.svelte';
  import type { ListenTargetSelection } from './ListenTargetSelector.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import {
    selectCurrentConnectionId,
    selectCurrentConnection,
    selectKeychainSyncState,
    selectSelfPublication,
    selectSelfPublicationBusy,
  } from '$store/renderer/slices/connections/connections-selectors';
  import {
    settingsFormOpened,
    settingsFormClosed,
  } from '$store/renderer/slices/settings-events/settings-events-slice';
  import {
    selectSettingsFormById,
    selectSettingsFormOperationById,
  } from '$store/renderer/slices/settings-events/settings-events-selectors';
  import { websocketApiRequested } from '$store/renderer/slices/websocket-api/websocket-api-slice';
  import { selectWebsocketApiSnapshotById } from '$store/renderer/slices/websocket-api/websocket-api-selectors';
  import { store as appStore } from '$store/renderer/store';
  import { LOCAL_CONNECTION_ID } from '$shared/types/connections';
  import {
    selectPrincipalActionContext,
    selectPrincipalSnapshot,
  } from '$store/renderer/slices/principal/principal-selectors';

  let {
    expanded = true,
    children,
    onEnabled,
    active = true,
    mobileOnly = false,
    initialAdvancedOpen = false,
    beforeAdvanced,
  }: {
    expanded?: boolean;
    children?: Snippet;
    onEnabled?: () => void;
    active?: boolean;
    mobileOnly?: boolean;
    /** Previews: open Advanced on mount. */
    initialAdvancedOpen?: boolean;
    /** Sections shown between mobile pairing and Advanced, which stays last. */
    beforeAdvanced?: Snippet;
  } = $props();

  const activeConnectionId$ = selectCurrentConnectionId();
  const principalContext$ = selectPrincipalActionContext();
  const principal$ = selectPrincipalSnapshot();
  const connection$ = selectCurrentConnection();
  const mobileIdentity = $derived(
    m.settings_personalDevices_identity_description({
      person:
        $principal$?.principal.displayName ??
        $principal$?.principal.login ??
        $principal$?.principal.id ??
        '',
      host: $connection$?.label ?? '',
      role: m.settings_personalDevices_owner_label(),
    }),
  );
  const isRemote = $derived($activeConnectionId$ !== LOCAL_CONNECTION_ID);
  const formId = crypto.randomUUID();
  let identity = { formId, sessionId: '' };
  const form$ = selectSettingsFormById(formId);
  const snapshot$ = selectWebsocketApiSnapshotById(formId);
  const save$ = selectSettingsFormOperationById(formId, 'save');
  const load$ = selectSettingsFormOperationById(formId, 'load');
  let toggleDraft = $state<boolean | null>(null);
  const enabled = $derived($snapshot$.enabled);
  let token = $state('');
  let personalPairingReady = $state(false);
  const port = $derived($snapshot$.port);
  const certFingerprint = $derived($snapshot$.certFingerprint);
  const localIps = $derived($snapshot$.localIps);
  const availableIps = $derived($snapshot$.availableIps);
  const loading = $derived($load$?.status === 'pending' || (!$form$ && (!isRemote || expanded)));
  const saving = $derived($save$?.status === 'pending');
  const mobileDisabled = $derived(
    !enabled ||
      !(mobileOnly ? personalPairingReady && $principalContext$ : port) ||
      loading ||
      saving,
  );
  const regenerating = $derived(saving);

  // Port editing state
  const persistedPort = $derived($snapshot$.persistedPort);
  let editedPort = $state<string>('5181'); // input value as string
  const portSaving = $derived(saving || loading);
  const portValid = $derived.by(() => {
    const value = Number(editedPort);
    return Number.isInteger(value) && value >= 1024 && value <= 65535;
  });

  const bindIps = $derived($snapshot$.bindIps);
  const bindAddressSupported = $derived($snapshot$.bindAddressSupported);
  const tunnelEnabled = $derived($snapshot$.tunnelEnabled);
  const tunnelOnly = $derived($snapshot$.tunnelOnly);
  const tunnelSupported = $derived($snapshot$.tunnelSupported);
  const tcAddress = $derived($snapshot$.tcAddress);
  let advancedExpanded = $state(untrack(() => initialAdvancedOpen));
  const listenSaving = $derived(saving || loading);

  let showToken = $state(false);
  let qrDataUrl = $state('');
  const showQr = $derived(qrDataUrl !== '');

  // Publish-self state (spec Phase 2: sync is opt-out, so enabling the WSS
  // API auto-publishes this backend to iCloud Keychain). Loaded alongside the
  // WSS status; fail-soft — when it cannot be read, neither the auto-publish
  // nor the button fires.
  const publication$ = selectSelfPublication();
  const publicationBusy$ = selectSelfPublicationBusy();
  const syncState$ = selectKeychainSyncState();
  const publishStateLoaded = $derived($publication$ !== null);
  const syncSupported = $derived($syncState$?.supported ?? false);
  const syncEnabled = $derived($syncState$?.enabled ?? false);
  const selfPublished = $derived($publication$?.published ?? false);
  const publishSuppressed = $derived($publication$?.suppressed ?? false);

  // Gate against overlapping toggle transitions: the awaited auto-unpublish
  // (toggle-off) keeps the toggle interactive otherwise, so a rapid off→on
  // could refresh state while the old record still exists, skip auto-publish,
  // and then have the queued unpublish delete it — WSS enabled but
  // unpublished (PR #1781 review).
  const toggleBusy = $derived(saving || $publicationBusy$);

  const maskedToken = $derived(
    token ? '•'.repeat(Math.max(0, token.length - 8)) + token.slice(-8) : '',
  );

  $effect(() => {
    const connectionId = $activeConnectionId$;
    const context = mobileOnly ? $principalContext$ : undefined;
    if (!active || (mobileOnly ? !context : !(connectionId === LOCAL_CONNECTION_ID || expanded)))
      return;
    const session = { formId, sessionId: crypto.randomUUID() };
    identity = session;
    showToken = false;
    toggleDraft = null;
    const dispose = registerWebsocketCredentials(session.formId, session.sessionId, (value) => {
      token = value.token;
      qrDataUrl = value.qrDataUrl;
      personalPairingReady = !!value.pairingUri;
    });
    appStore.dispatch(settingsFormOpened(session, 'websocket-api'));
    appStore.dispatch(
      websocketApiRequested(
        { ...session, resource: 'load', requestId: crypto.randomUUID() },
        mobileOnly && context
          ? { kind: 'loadMobile', connectionId, context }
          : { kind: 'load', connectionId },
      ),
    );
    return () => {
      dispose();
      appStore.dispatch(settingsFormClosed(session));
    };
  });

  let appliedPortReset = '';
  $effect(() => {
    const reset = $form$?.values.portResetId;
    if (typeof reset === 'string' && reset !== appliedPortReset) {
      appliedPortReset = reset;
      editedPort = String(untrack(() => persistedPort));
    }
  });
  let notifiedEnable = '';
  $effect(() => {
    const requestId = $form$?.values.enabledAcknowledged;
    if (typeof requestId === 'string' && requestId !== notifiedEnable) {
      notifiedEnable = requestId;
      untrack(() => onEnabled?.());
    }
  });

  function handleToggle(checked: boolean) {
    if (toggleBusy || loading) return;
    toggleDraft = checked;
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'save', requestId: crypto.randomUUID() },
        {
          kind: 'toggle',
          enabled: checked,
          connectionId: $activeConnectionId$,
          context: mobileOnly ? ($principalContext$ ?? undefined) : undefined,
        },
      ),
    );
  }

  $effect(() => {
    const operation = $save$;
    if (!operation || operation.status === 'pending' || toggleDraft === null) return;
    let active = true;
    // Let the controlled switch observe its optimistic frame before rollback.
    void tick().then(() => {
      if (active) toggleDraft = null;
    });
    return () => {
      active = false;
    };
  });
  function handleListenTargetChange(selection: ListenTargetSelection) {
    if (listenSaving) return;
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'save', requestId: crypto.randomUUID() },
        { kind: 'listen', ...selection, connectionId: $activeConnectionId$ },
      ),
    );
  }
  function handleTunnelToggle() {
    if (listenSaving) return;
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'save', requestId: crypto.randomUUID() },
        { kind: 'tunnel', connectionId: $activeConnectionId$ },
      ),
    );
  }
  function handlePortSave() {
    if (!portValid || portSaving) return;
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'save', requestId: crypto.randomUUID() },
        { kind: 'port', port: Number(editedPort), connectionId: $activeConnectionId$ },
      ),
    );
  }
  function handleRegenerate() {
    if (saving) return;
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'save', requestId: crypto.randomUUID() },
        { kind: 'rotate', connectionId: $activeConnectionId$ },
      ),
    );
  }
  function handlePublishButton() {
    if (toggleBusy || loading) return;
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'save', requestId: crypto.randomUUID() },
        { kind: 'publish', connectionId: $activeConnectionId$ },
      ),
    );
  }
  function handleUnpublishButton() {
    if (toggleBusy || loading) return;
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'save', requestId: crypto.randomUUID() },
        { kind: 'unpublish', connectionId: $activeConnectionId$ },
      ),
    );
  }
  function handleCopy() {
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'copy', requestId: crypto.randomUUID() },
        { kind: 'copy', target: 'token', connectionId: $activeConnectionId$ },
      ),
    );
  }
  function handleCopyFingerprint() {
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'copy', requestId: crypto.randomUUID() },
        { kind: 'copy', target: 'fingerprint', connectionId: $activeConnectionId$ },
      ),
    );
  }
  function handleCopyTcAddress() {
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'copy', requestId: crypto.randomUUID() },
        { kind: 'copy', target: 'tc', connectionId: $activeConnectionId$ },
      ),
    );
  }
  function handleCopyShareLink() {
    if (mobileDisabled) return;
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'copy', requestId: crypto.randomUUID() },
        {
          kind: 'copy',
          target: 'share',
          connectionId: $activeConnectionId$,
          context: mobileOnly ? ($principalContext$ ?? undefined) : undefined,
        },
      ),
    );
  }
  function handleShowQr() {
    if (mobileDisabled) return;
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'qr', requestId: crypto.randomUUID() },
        {
          kind: 'qr',
          connectionId: $activeConnectionId$,
          context: mobileOnly ? ($principalContext$ ?? undefined) : undefined,
        },
      ),
    );
  }
  function handleCloseQr() {
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'qr', requestId: crypto.randomUUID() },
        { kind: 'closeQr', connectionId: $activeConnectionId$ },
      ),
    );
  }

  function retryMobile() {
    if (!$principalContext$) return;
    appStore.dispatch(
      websocketApiRequested(
        { ...identity, resource: 'load', requestId: crypto.randomUUID() },
        { kind: 'loadMobile', connectionId: $activeConnectionId$, context: $principalContext$ },
      ),
    );
  }

  const mobileSchema = $derived(
    defineSettings({
      sections: [
        {
          id: 'intent-mobile',
          title: m.settings_devices_mobile_title(),
          description:
            mobileOnly && $load$?.status === 'failed'
              ? m.settings_personalDevices_pairing_error()
              : m.settings_wsApi_mobilePairing_description(),
          well: true,
          entries: [
            {
              kind: 'switch',
              id: 'websocket-api-enabled',
              label: m.settings_wsApi_enable_label(),
              description: m.settings_devices_remoteAccess_description(),
              get: () => toggleDraft ?? enabled,
              set: handleToggle,
              disabled: () => loading || toggleBusy || (mobileOnly && !$principalContext$),
            },
            {
              kind: 'custom',
              id: 'intent-mobile-pairing',
              label: m.settings_devices_mobile_title(),
              layout: 'full-width',
              disabled: mobileDisabled,
            },
          ],
        },
      ],
    }),
  );
</script>

{#snippet portRow()}
  <SettingsFieldRow
    id="websocket-port"
    label={m.settings_wsApi_port_label()}
    error={portValid ? undefined : m.settings_wsApi_port_invalid()}
    disabled={portSaving}
  >
    {#snippet control({ labelId, errorId })}
      <div class="flex items-center gap-2">
        <div class="shrink-0 w-32">
          <Input
            type="number"
            min="1024"
            max="65535"
            bind:value={editedPort}
            disabled={portSaving}
            aria-label={m.settings_wsApi_port_ariaLabel()}
            aria-labelledby={labelId}
            aria-describedby={errorId}
          />
        </div>
        {#if Number(editedPort) !== persistedPort}
          <Button
            variant="link"
            size="sm"
            type="button"
            onclick={handlePortSave}
            disabled={portSaving || !portValid}
            class="h-auto px-0"
          >
            {portSaving ? m.settings_wsApi_port_saving() : m.settings_wsApi_port_save()}
          </Button>
        {/if}
      </div>
    {/snippet}
  </SettingsFieldRow>
{/snippet}

{#snippet connectionSettings()}
  <div class="flex min-w-0 flex-col gap-4" data-settings-websocket-api>
    {#if expanded}
      <SettingsDisclosure
        label={m.settings_devices_advanced_label()}
        bind:open={advancedExpanded}
        flush
        muted
      >
        <!-- Offsets the disclosure content's right padding so the well matches the sections above. -->
        <div class={cn('-mr-2 mt-1', SETTINGS_WELL_CLASS)} data-advanced-well>
          {#if enabled && tunnelSupported}
            <!-- Tailcat tunnel toggle: drives server.tunnel.enabled. Absent on
             old daemons predating the server.tunnel.* settings. -->
            {#snippet tunnelDescription()}
              {m.settings_tunnel_enable_description()}{' '}<Button
                variant="link"
                size="sm"
                href="https://github.com/tailscale/tailcat"
                target="_blank"
                rel="noopener noreferrer"
                class="h-auto px-0">{m.settings_tunnel_github_link()}</Button
              >
            {/snippet}
            <SettingsFieldRow
              id="websocket-tunnel"
              label={m.settings_tunnel_enable_label()}
              descriptionContent={tunnelDescription}
              disabled={toggleBusy || listenSaving}
            >
              {#snippet control({ labelId, descriptionId })}
                <Switch
                  checked={tunnelEnabled}
                  onCheckedChange={handleTunnelToggle}
                  disabled={toggleBusy || listenSaving}
                  ariaLabelledby={labelId}
                  ariaDescribedby={descriptionId}
                />
              {/snippet}
            </SettingsFieldRow>
          {/if}

          <!-- Publish or remove this backend in iCloud Keychain (local + macOS
             + sync on; re-publish clears suppression, remove latches it) -->
          {#if enabled && publishStateLoaded && syncSupported && syncEnabled}
            <SettingsFieldRow
              id="websocket-publish-self"
              label={selfPublished
                ? m.settings_wsApi_unpublishSelf_label()
                : m.settings_wsApi_publishSelf_label()}
              description={selfPublished
                ? m.settings_wsApi_unpublishSelf_description()
                : m.settings_wsApi_publishSelf_description()}
              disabled={toggleBusy || loading}
            >
              {#snippet control()}
                {#if selfPublished}
                  <Button
                    variant="secondary"
                    size="sm"
                    onclick={handleUnpublishButton}
                    disabled={toggleBusy || loading}
                  >
                    {m.settings_wsApi_unpublishSelf_button_label()}
                  </Button>
                {:else}
                  <Button
                    variant="secondary"
                    size="sm"
                    onclick={handlePublishButton}
                    disabled={toggleBusy || loading}
                  >
                    {publishSuppressed
                      ? m.settings_wsApi_publishSelf_republish_label()
                      : m.settings_wsApi_publishSelf_button_label()}
                  </Button>
                {/if}
              {/snippet}
            </SettingsFieldRow>
          {/if}
          {@render children?.()}
          {#if enabled && bindAddressSupported}
            <ListenTargetSelector
              availableIps={availableIps ?? localIps}
              selectedIps={tunnelOnly ? [] : bindIps}
              tunnelSelected={tunnelEnabled}
              saving={toggleBusy || listenSaving}
              onchange={handleListenTargetChange}
            />
          {/if}

          <!-- Port remains configurable even while remote access is disabled. -->
          {#if !enabled}
            {@render portRow()}
          {/if}

          {#if enabled}
            <section aria-labelledby="connection-details-heading">
              <h3
                id="connection-details-heading"
                class="px-4 pt-4 pb-1 type-caption font-medium text-muted-foreground sm:px-5"
              >
                {m.settings_wsApi_connectionDetails_label()}
              </h3>
              <div class="divide-y divide-border">
                <!-- This daemon's own tailcat tunnel address (copyable) — shown only
                 while the tunnel is on and the daemon reports one. -->
                {#if tunnelSupported && tunnelEnabled && tcAddress}
                  <section data-tunnel-address-row>
                    <SettingsFieldRow
                      id="websocket-tailcat"
                      label={m.settings_tunnel_tcAddress_label()}
                      class="md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:[&>[data-field-control]]:w-full"
                    >
                      {#snippet control()}
                        <div class="flex min-w-0 w-full items-center gap-2">
                          <code
                            class="type-caption font-mono text-foreground bg-muted px-2 py-1 rounded min-w-0 flex-1 truncate"
                            use:truncatedTitle={tcAddress}>{tcAddress}</code
                          >
                          <Button
                            variant="ghost"
                            size="icon-compact"
                            iconOnly
                            type="button"
                            onclick={handleCopyTcAddress}
                            title={m.settings_tunnel_tcAddress_copy()}
                          >
                            <Fa icon={faCopy} size="sm" />
                          </Button>
                        </div>
                      {/snippet}
                    </SettingsFieldRow>
                  </section>
                {/if}
                {@render portRow()}
                <SettingsFieldRow
                  id="websocket-token"
                  label={m.settings_wsApi_apiToken_label()}
                  class="md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:[&>[data-field-control]]:w-full"
                >
                  {#snippet control()}
                    <div class="flex min-w-0 w-full items-center gap-2">
                      <code
                        class="type-caption font-mono text-foreground bg-muted px-2 py-1 rounded min-w-0 flex-1 truncate select-all"
                      >
                        {showToken ? token : maskedToken}
                      </code>
                      <Button
                        variant="ghost"
                        size="icon-compact"
                        iconOnly
                        type="button"
                        onclick={() => (showToken = !showToken)}
                        class="text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                        title={showToken
                          ? m.settings_wsApi_hideToken()
                          : m.settings_wsApi_showToken()}
                      >
                        <Fa icon={showToken ? faEyeSlash : faEye} size="sm" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-compact"
                        iconOnly
                        type="button"
                        onclick={handleCopy}
                        class="text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                        title={m.settings_wsApi_copyToken()}
                      >
                        <Fa icon={faCopy} size="sm" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-compact"
                        iconOnly
                        type="button"
                        onclick={handleRegenerate}
                        disabled={regenerating}
                        class="text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer disabled:opacity-50"
                        title={m.settings_wsApi_regenerateToken()}
                      >
                        {#if regenerating}
                          <IntentMarkLoader size={14} />
                        {:else}
                          <Fa icon={faRotateRight} size="sm" />
                        {/if}
                      </Button>
                    </div>
                  {/snippet}
                </SettingsFieldRow>
                {#if certFingerprint}
                  <SettingsFieldRow
                    id="websocket-fingerprint"
                    label={m.settings_wsApi_tlsFingerprint_label()}
                    class="md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:[&>[data-field-control]]:w-full"
                  >
                    {#snippet control()}
                      <div class="flex min-w-0 w-full items-center gap-2">
                        <code
                          class="type-caption font-mono text-foreground bg-muted px-2 py-1 rounded min-w-0 flex-1 truncate"
                          title={certFingerprint}>{certFingerprint.slice(0, 23)}…</code
                        >
                        <Button
                          variant="ghost"
                          size="icon-compact"
                          iconOnly
                          type="button"
                          onclick={handleCopyFingerprint}
                          title={m.settings_wsApi_copyFingerprint_label()}
                        >
                          <Fa icon={faCopy} size="sm" />
                        </Button>
                      </div>
                    {/snippet}
                  </SettingsFieldRow>
                {/if}
              </div>
            </section>
          {/if}
        </div>
      </SettingsDisclosure>
    {/if}
  </div>
{/snippet}

{#snippet pairingControls({ disabled }: { disabled: boolean })}
  <div class={cn(SETTINGS_WELL_GUTTER_CLASS, 'py-3')} class:opacity-50={!enabled}>
    {#if !enabled}
      <p class="mb-3 type-body text-muted-foreground">
        {m.settings_devices_mobileDisabled_description()}
      </p>
    {/if}
    {#if mobileOnly && $principal$}
      <p class="mb-3 type-body text-muted-foreground">{mobileIdentity}</p>
    {/if}
    <div class="flex flex-wrap gap-2">
      <Button variant="secondary" size="sm" type="button" onclick={handleShowQr} {disabled}>
        <Fa icon={faQrcode} size="sm" />
        {m.settings_wsApi_showQrCode()}
      </Button>
      <Button variant="secondary" size="sm" type="button" onclick={handleCopyShareLink} {disabled}>
        <Fa icon={faCopy} size="sm" />
        {m.settings_wsApi_shareLink_label()}
      </Button>
      {#if mobileOnly && $load$?.status === 'failed'}
        <Button variant="ghost" size="sm" onclick={retryMobile}
          >{m.settings_devices_retry_label()}</Button
        >
      {/if}
    </div>
  </div>
{/snippet}

{#snippet mobilePairing()}
  {#if active}
    <SettingsForm
      schema={mobileSchema}
      compact={false}
      custom={{ 'intent-mobile-pairing': pairingControls }}
    />
  {/if}
{/snippet}

<div class="space-y-6">
  {@render mobilePairing()}
  {@render beforeAdvanced?.()}
  {#if active && !mobileOnly}
    {@render connectionSettings()}
  {/if}
</div>

{#if showQr}
  <ContentDialog
    open
    title={m.settings_wsApi_mobilePairing_label()}
    description={mobileOnly ? mobileIdentity : m.settings_wsApi_scanDescription()}
    size="sm"
    closeLabel={m.settings_wsApi_close()}
    onClose={handleCloseQr}
  >
    {#if qrDataUrl}<img
        src={qrDataUrl}
        alt={m.settings_wsApi_qrImageAlt()}
        class="h-auto w-full rounded-lg"
        width="544"
        height="544"
      />{/if}
    {#snippet footer()}<Button variant="ghost" onclick={handleCloseQr}
        >{m.settings_wsApi_close()}</Button
      >{/snippet}
  </ContentDialog>
{/if}
