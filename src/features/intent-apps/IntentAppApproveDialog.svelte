<script lang="ts">
  /**
   * The install approval dialog (`docs/protocol/methods/apps.md` → "Install
   * approval dialog (host contract)"). It shows who the app is (icon, name,
   * version, source, bundle hash, Unverified publisher) and what it asks for,
   * in three tiers:
   *
   * 1. Standard: one toggle per level 2 feature.
   * 2. Scoped access (amber): network origins and methods, read and write
   *    folders (Choose folder… for each `$USER_PICK`), clipboard read, secrets.
   * 3. Critical access (red): exec commands, shell and `cwd` mode, Ask before
   *    each command, and every critical flag of the current selection.
   *
   * The user narrows the request; a declined feature or scope is left out of
   * `features` / `grantedScopes` (`approval-model.ts`). While the selection has
   * a critical flag, Approve stays disabled until the user ticks the risk
   * acknowledgement, and the dialog then sends `riskAcknowledged: true`.
   * Approve sends `app.approve` with the installed hash, so the user approves
   * what they saw (a changed bundle is `hash-mismatch`).
   *
   * With `install`, the app is a checked package that is not installed yet:
   * the same review installs it and then approves it with the kept grant.
   */
  import { FormDialog } from '$lib/components/patterns/confirm';
  import {
    Button,
    Checkbox,
    CopyButton,
    Select,
  } from '$lib/components/patterns/settings/custom-controls';
  import { Badge } from '$lib/components/ui/badge';
  import { m } from '$shared/paraglide/messages.js';
  import { untrack } from 'svelte';
  import {
    INTENT_APP_FEATURE_LEVEL,
    intentAppSecretState,
    type IntentApp,
    type IntentAppCwdMode,
    type IntentAppRiskFlag,
  } from '$shared/intent-apps/intent-apps-types';
  import { store as appStore } from '$store/renderer/store';
  import { selectIntentApps } from '$store/renderer/slices/intent-apps/intent-apps-selectors';
  import {
    intentAppApproveRequested,
    intentAppFolderPickRequested,
    intentAppPackageInstallRequested,
    intentAppRiskPreviewRequested,
  } from '$store/renderer/slices/intent-apps/intent-apps-slice';
  import {
    addPick,
    approveParams,
    askBeforeEachCommand,
    canApprove,
    cwdModeChoices,
    FLAG_ORDER,
    featureTier,
    initialSelection,
    MAX_USER_PICKS,
    removePick,
    selectedGrant,
    selectionFlags,
    type ApprovalSelection,
    type FsAccess,
  } from './approval-model';

  let {
    app,
    install = null,
    open = $bindable(false),
    onClose,
  }: {
    app: IntentApp;
    /**
     * Install a checked package first; `replace`: it replaces the installed app;
     * `installed`: the install is done and only the approval is left.
     */
    install?: { replace: boolean; installed: boolean } | null;
    open?: boolean;
    onClose: () => void;
  } = $props();

  const intentApps$ = selectIntentApps();
  const library = $derived($intentApps$.library);
  const env = $derived({ homeDir: library.homeDir });

  const featureLabels: Record<string, () => string> = {
    notifications: () => m.settings_intentApps_feature_notifications(),
    models: () => m.settings_intentApps_feature_models(),
    workspaceRead: () => m.settings_intentApps_feature_workspaceRead(),
    globalShortcuts: () => m.settings_intentApps_feature_globalShortcuts(),
    alwaysOnTop: () => m.settings_intentApps_feature_alwaysOnTop(),
    clipboardWrite: () => m.settings_intentApps_feature_clipboardWrite(),
    openExternal: () => m.settings_intentApps_feature_openExternal(),
    tray: () => m.settings_intentApps_feature_tray(),
    network: () => m.settings_intentApps_feature_network(),
    exec: () => m.settings_intentApps_feature_exec(),
    fsRead: () => m.settings_intentApps_feature_fsRead(),
    fsWrite: () => m.settings_intentApps_feature_fsWrite(),
    clipboardRead: () => m.settings_intentApps_feature_clipboardRead(),
    secrets: () => m.settings_intentApps_feature_secrets(),
  };
  const flagLabels: Record<IntentAppRiskFlag, () => string> = {
    'network-any-origin': () => m.settings_intentApps_flag_networkAnyOrigin(),
    'network-private': () => m.settings_intentApps_flag_networkPrivate(),
    'exec-any-command': () => m.settings_intentApps_flag_execAnyCommand(),
    'exec-shell': () => m.settings_intentApps_flag_execShell(),
    'exec-cwd-any': () => m.settings_intentApps_flag_execCwdAny(),
    'fs-write-broad': () => m.settings_intentApps_flag_fsWriteBroad(),
    'fs-sensitive': () => m.settings_intentApps_flag_fsSensitive(),
  };
  const cwdLabels: Record<IntentAppCwdMode, () => string> = {
    temp: () => m.settings_intentApps_scope_cwdMode_temp(),
    'approved-dirs': () => m.settings_intentApps_scope_cwdMode_approvedDirs(),
    any: () => m.settings_intentApps_scope_cwdMode_any(),
  };

  let selection = $state<ApprovalSelection>(
    untrack(() => initialSelection(app, { homeDir: library.homeDir })),
  );
  let submitted = $state(false);
  /** The folder pick this dialog waits for (answers to older picks are ignored). */
  let pickRequest = $state<number | null>(null);
  let nextPickRequest = 1;

  const level = $derived(app.permissions.level);
  const privileged = $derived(library.privileged);
  /** Level 3 needs `intentAppsPrivileged: 1`. */
  const levelUnavailable = $derived(level === 3 && !privileged);
  const scopes = $derived(app.permissions.scopes ?? {});
  const requestedIn = (tier: 'standard' | 'scoped' | 'critical') =>
    app.permissions.features.filter(
      (feature) =>
        featureTier(feature) === tier &&
        ((INTENT_APP_FEATURE_LEVEL as Record<string, number | undefined>)[feature] ?? 2) <= level,
    );
  const standardFeatures = $derived(requestedIn('standard'));
  const scopedFeatures = $derived(requestedIn('scoped'));
  const criticalFeatures = $derived(requestedIn('critical'));
  const grant = $derived(selectedGrant(app, selection));
  /**
   * The daemon computes the flags of the selection with a dry run of `app.approve`
   * (it knows the daemon host's home and its sensitive paths). An app that is not
   * installed yet (a package review) has no dry run; the host estimate stands.
   */
  const previewable = $derived(privileged);
  /** A checked package that is not installed yet: its dry run goes to `app.install`. */
  const packageUpload = $derived.by(() => {
    const pending = $intentApps$.packageInstall;
    return install !== null && !install.installed && pending
      ? { uploadId: pending.uploadId, replace: install.replace }
      : null;
  });
  const previewParams = $derived.by(() => {
    const { riskAcknowledged: _ack, ...params } = approveParams(
      app,
      { ...selection, riskAcknowledged: false },
      env,
      privileged,
    );
    return params;
  });
  const previewKey = $derived(JSON.stringify(previewParams));
  $effect(() => {
    if (!previewable) return;
    const key = previewKey;
    const params = untrack(() => previewParams);
    const upload = untrack(() => packageUpload);
    appStore.dispatch(intentAppRiskPreviewRequested(key, params, upload));
  });
  const preview = $derived(
    previewable && $intentApps$.riskPreview?.key === previewKey ? $intentApps$.riskPreview : null,
  );
  /** Waiting for the daemon's flags of the current selection. */
  const previewPending = $derived(previewable && (preview === null || preview.pending));
  const flags = $derived.by(() => {
    if (!privileged) return [];
    const all = new Set<IntentAppRiskFlag>([
      ...selectionFlags(app, selection, env),
      ...((preview?.flags ?? []) as IntentAppRiskFlag[]),
    ]);
    return FLAG_ORDER.filter((flag) => all.has(flag));
  });
  const execGranted = $derived(grant.features.includes('exec'));
  const ask = $derived(askBeforeEachCommand(selection, flags));

  const busy = $derived(
    ($intentApps$.busy?.kind === 'approve' && $intentApps$.busy.appId === app.id) ||
      (install !== null && $intentApps$.busy?.kind === 'install'),
  );
  const pickBusy = $derived($intentApps$.busy?.kind === 'pick-folder');
  const failure = $derived(
    ($intentApps$.failure?.kind === 'approve' && $intentApps$.failure.appId === app.id) ||
      (install !== null && $intentApps$.failure?.kind === 'install') ||
      (pickRequest !== null && $intentApps$.failure?.kind === 'pick-folder')
      ? $intentApps$.failure.error
      : null,
  );
  /** The daemon found a critical flag the dialog did not (a picked sensitive folder). */
  const forceAcknowledgement = $derived(failure?.code === 'risk-not-acknowledged');
  const needsAcknowledgement = $derived(flags.length > 0 || forceAcknowledgement);
  const approvable = $derived(
    !previewPending && canApprove(flags, selection, forceAcknowledgement),
  );
  const shortHash = $derived(app.bundleHash.replace(/^sha256:/, '').slice(0, 12));
  const iconUrl = $derived($intentApps$.icons[`${app.id}@${app.bundleHash}`] ?? null);
  const sourceLabel = $derived(
    app.source
      ? m.settings_intentApps_identity_source_workspace({
          workspace: app.source.workspaceId,
          path: app.source.path || '.',
        })
      : m.settings_intentApps_identity_source_package(),
  );

  // The approval landed: the request finished without a failure. (An install
  // closes when the parent drops the checked package.)
  $effect(() => {
    if (install === null && submitted && !busy && !failure) {
      submitted = false;
      onClose();
    }
  });

  // A folder the picker chose for this dialog's request.
  $effect(() => {
    const pick = $intentApps$.folderPick;
    if (!pick || pick.requestId !== pickRequest) return;
    untrack(() => {
      pickRequest = null;
      if (pick.path) selection = addPick(selection, pick.access, pick.path);
    });
  });

  function setFeature(feature: string, on: boolean) {
    selection = { ...selection, features: { ...selection.features, [feature]: on } };
  }

  function toggleIn(
    key: 'network' | 'exec' | 'secrets' | 'openExternal',
    field: string,
    value: string,
    on: boolean,
  ) {
    const scope = selection[key] as Record<string, unknown> | null;
    if (!scope) return;
    const record = scope[field] as Record<string, boolean>;
    selection = { ...selection, [key]: { ...scope, [field]: { ...record, [value]: on } } };
  }

  function setFlag(key: 'network' | 'exec', field: string, on: boolean) {
    const scope = selection[key];
    if (!scope) return;
    selection = { ...selection, [key]: { ...scope, [field]: on } };
  }

  function setLiteral(access: FsAccess, entry: string, on: boolean) {
    const list = selection.fs[access];
    if (!list) return;
    selection = {
      ...selection,
      fs: { ...selection.fs, [access]: { ...list, literals: { ...list.literals, [entry]: on } } },
    };
  }

  function chooseFolder(access: FsAccess) {
    const requestId = nextPickRequest++;
    pickRequest = requestId;
    appStore.dispatch(intentAppFolderPickRequested(requestId, access));
  }

  function submit() {
    if (levelUnavailable || !approvable) return;
    const params = approveParams(app, selection, env, privileged);
    if (install) {
      const { appId: _appId, bundleHash: _bundleHash, ...approval } = params;
      appStore.dispatch(intentAppPackageInstallRequested(approval));
      return;
    }
    submitted = true;
    appStore.dispatch(intentAppApproveRequested(params));
  }

  const submitLabel = $derived(
    install && !install.installed
      ? privileged
        ? m.settings_intentApps_approveInstall_label()
        : m.settings_intentApps_installDialog_install_label()
      : m.settings_intentApps_approveDialog_approve_label(),
  );

  const originLabel = (origin: string) =>
    origin === '*' ? m.settings_intentApps_scope_anyOrigin() : origin;
  const commandLabel = (command: string) =>
    command === '*' ? m.settings_intentApps_scope_anyCommand() : command;
  const secretStatus = (name: string, entry: { provided: boolean; persisted?: boolean }) => {
    const state = intentAppSecretState(entry);
    if (state === 'saved') return m.intentApps_secret_saved_status({ name });
    if (state === 'memory') return m.intentApps_secret_memory_status({ name });
    return m.intentApps_secret_missing_status({ name });
  };
  const bindingTargets = (name: string) => {
    const binding = scopes.secrets?.bindings?.[name];
    if (!binding) return null;
    return [...binding.origins, ...binding.commands].join(', ') || null;
  };
</script>

{#snippet featureToggle(feature: string)}
  <div class="flex items-center gap-2">
    <Checkbox
      id={`intent-app-feature-${feature}`}
      checked={selection.features[feature] ?? false}
      onCheckedChange={(checked) => setFeature(feature, checked)}
      data-intent-app-feature={feature}
    />
    <label for={`intent-app-feature-${feature}`} class="type-caption font-medium!"
      >{featureLabels[feature]?.() ?? feature}</label
    >
  </div>
{/snippet}

{#snippet option(
  id: string,
  label: string,
  checked: boolean,
  onChange: (on: boolean) => void,
  disabled = false,
  mono = false,
)}
  <div class="flex min-w-0 items-center gap-2">
    <Checkbox {id} {checked} {disabled} onCheckedChange={onChange} />
    <label for={id} class={['type-caption min-w-0 break-all', mono && 'type-code']}>{label}</label>
  </div>
{/snippet}

{#snippet fsList(access: FsAccess, feature: string)}
  {@const list = selection.fs[access]}
  {@const enabled = selection.features[feature] ?? false}
  {#if list}
    <div class="space-y-1.5 ps-6" data-intent-app-fs={access}>
      {#each Object.keys(list.literals) as entry (entry)}
        {@render option(
          `intent-app-fs-${access}-${entry}`,
          entry,
          list.literals[entry] ?? false,
          (on) => setLiteral(access, entry, on),
          !enabled,
          true,
        )}
      {/each}
      {#each list.picks as picked (picked)}
        <div class="flex min-w-0 items-center gap-2" data-intent-app-picked={picked}>
          <span class="type-code min-w-0 flex-1 break-all">{picked}</span>
          <Button
            variant="ghost"
            size="sm"
            disabled={!enabled}
            aria-label={m.settings_intentApps_scope_removePick_label({ path: picked })}
            onclick={() => (selection = removePick(selection, access, picked))}
            >{m.settings_intentApps_scope_removePick_button()}</Button
          >
        </div>
      {/each}
      {#if list.userPick}
        {#if env.homeDir === null}
          <p class="type-caption text-muted-foreground">
            {m.settings_intentApps_scope_userPick_remote()}
          </p>
        {:else}
          <div class="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!enabled || pickBusy || list.picks.length >= MAX_USER_PICKS}
              onclick={() => chooseFolder(access)}
              data-intent-app-choose-folder={access}
              >{m.settings_intentApps_scope_userPick_label()}</Button
            >
            {#if list.picks.length === 0}
              <span class="type-caption text-muted-foreground"
                >{m.settings_intentApps_scope_userPick_hint()}</span
              >
            {/if}
          </div>
        {/if}
      {/if}
    </div>
  {/if}
{/snippet}

<FormDialog
  bind:open
  size={level === 3 ? 'lg' : 'default'}
  title={install
    ? m.settings_intentApps_installDialog_title({ name: app.name })
    : m.settings_intentApps_approveDialog_title({ name: app.name })}
  description={m.settings_intentApps_approveDialog_description({ version: app.version })}
  {submitLabel}
  submitVariant={flags.length > 0 ? 'destructive' : 'primary'}
  canSubmit={!levelUnavailable && approvable && !busy}
  submitBusy={busy}
  onSubmit={submit}
  onCancel={onClose}
  onCloseAutoFocus={() => {
    if (!busy) onClose();
  }}
>
  <div class="space-y-4" data-intent-app-approve data-risk-tier={app.risk?.tier ?? 'standard'}>
    <!-- Identity: who the app says it is and the exact bundle the approval binds to. -->
    <div class="flex items-start gap-3" data-intent-app-identity>
      <div
        class="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-(--radius-small) bg-muted/50 text-muted-foreground"
      >
        {#if iconUrl}
          <img src={iconUrl} alt="" class="size-10 object-cover" />
        {:else}
          <span class="type-body font-medium!" aria-hidden="true"
            >{app.name.slice(0, 1).toUpperCase()}</span
          >
        {/if}
      </div>
      <div class="min-w-0 flex-1 space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <span class="type-body font-medium!">{app.name}</span>
          <span class="type-caption text-muted-foreground">{app.version}</span>
          {#if privileged}
            <Badge variant="solid" color="amber" data-intent-app-unverified
              >{m.settings_intentApps_identity_unverified_badge()}</Badge
            >
          {/if}
        </div>
        <p class="type-caption text-muted-foreground" data-intent-app-source>{sourceLabel}</p>
        <div class="flex items-center gap-1">
          <span class="type-caption text-muted-foreground" data-intent-app-bundle
            >{m.settings_intentApps_approveDialog_bundle({ hash: shortHash })}</span
          >
          <CopyButton
            text={app.bundleHash}
            label={m.settings_intentApps_identity_copyHash_label()}
          />
        </div>
      </div>
    </div>

    {#if app.description}
      <p class="type-body text-foreground">{app.description}</p>
    {/if}

    {#if level === 1}
      <p class="type-body text-muted-foreground">{m.settings_intentApps_approveDialog_level1()}</p>
    {:else if levelUnavailable}
      <p class="type-body text-muted-foreground">{m.settings_intentApps_approveDialog_level3()}</p>
    {:else}
      <p class="type-body text-muted-foreground">
        {level === 3
          ? m.settings_intentApps_approveDialog_level3_description()
          : m.settings_intentApps_approveDialog_level2()}
      </p>

      {#if standardFeatures.length > 0}
        <section class="space-y-2" data-intent-app-tier="standard">
          {#if level === 3}
            <h3 class="type-caption font-medium! text-muted-foreground">
              {m.settings_intentApps_tier_standard_title()}
            </h3>
          {/if}
          {#each standardFeatures as feature (feature)}
            {@render featureToggle(feature)}
            {#if feature === 'openExternal' && selection.openExternal}
              <div class="flex flex-wrap gap-3 ps-6">
                {#each Object.keys(selection.openExternal.schemes) as scheme (scheme)}
                  {@render option(
                    `intent-app-scheme-${scheme}`,
                    scheme,
                    selection.openExternal.schemes[scheme] ?? false,
                    (on) => toggleIn('openExternal', 'schemes', scheme, on),
                    !selection.features.openExternal,
                    true,
                  )}
                {/each}
              </div>
            {/if}
          {/each}
        </section>
      {/if}

      {#if scopedFeatures.length > 0}
        <section
          class="space-y-3 rounded-(--radius-small) border border-warning/30 bg-warning/10 p-3"
          data-intent-app-tier="scoped"
        >
          <div>
            <h3 class="type-caption font-medium! text-warning-ink">
              {m.settings_intentApps_tier_scoped_title()}
            </h3>
            <p class="type-caption text-muted-foreground">
              {m.settings_intentApps_tier_scoped_description()}
            </p>
          </div>
          {#each scopedFeatures as feature (feature)}
            <div class="space-y-1.5">
              {@render featureToggle(feature)}
              {#if feature === 'network' && selection.network}
                <div class="space-y-1.5 ps-6" data-intent-app-network>
                  {#each Object.keys(selection.network.origins) as origin (origin)}
                    {@render option(
                      `intent-app-origin-${origin}`,
                      originLabel(origin),
                      selection.network.origins[origin] ?? false,
                      (on) => toggleIn('network', 'origins', origin, on),
                      !selection.features.network,
                      origin !== '*',
                    )}
                  {/each}
                  <div class="flex flex-wrap items-center gap-3">
                    <span class="type-caption text-muted-foreground"
                      >{m.settings_intentApps_scope_methods_label()}</span
                    >
                    {#each Object.keys(selection.network.methods) as method (method)}
                      {@render option(
                        `intent-app-method-${method}`,
                        method,
                        selection.network.methods[method] ?? false,
                        (on) => toggleIn('network', 'methods', method, on),
                        !selection.features.network,
                        true,
                      )}
                    {/each}
                  </div>
                  {#if scopes.network?.allowPrivateNet}
                    {@render option(
                      'intent-app-private-net',
                      m.settings_intentApps_scope_allowPrivateNet(),
                      selection.network.allowPrivateNet,
                      (on) => setFlag('network', 'allowPrivateNet', on),
                      !selection.features.network,
                    )}
                  {/if}
                </div>
              {:else if feature === 'fsRead'}
                {@render fsList('read', feature)}
              {:else if feature === 'fsWrite'}
                {@render fsList('write', feature)}
              {:else if feature === 'secrets' && selection.secrets}
                <div class="space-y-1.5 ps-6" data-intent-app-secrets>
                  {#each Object.keys(selection.secrets.names) as name (name)}
                    {@const targets = bindingTargets(name)}
                    {@const stored = app.secrets?.find((secret) => secret.name === name)}
                    <div>
                      {@render option(
                        `intent-app-secret-${name}`,
                        name,
                        selection.secrets.names[name] ?? false,
                        (on) => toggleIn('secrets', 'names', name, on),
                        !selection.features.secrets,
                        true,
                      )}
                      {#if targets}
                        <p class="type-caption ps-6 text-muted-foreground">
                          {m.settings_intentApps_scope_secretBinding({ targets })}
                        </p>
                      {/if}
                      {#if stored}
                        <p
                          class="type-caption ps-6 text-muted-foreground"
                          data-intent-app-secret-state={intentAppSecretState(stored)}
                        >
                          {secretStatus(name, stored)}
                        </p>
                      {/if}
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          {/each}
        </section>
      {/if}

      {#if criticalFeatures.length > 0 || flags.length > 0}
        <section
          class="space-y-3 rounded-(--radius-small) border border-danger/30 bg-danger-background/10 p-3"
          data-intent-app-tier="critical"
        >
          <div>
            <h3 class="type-caption font-medium! text-danger">
              {m.settings_intentApps_tier_critical_title()}
            </h3>
            <p class="type-caption text-muted-foreground">
              {m.settings_intentApps_tier_critical_description()}
            </p>
          </div>
          {#if criticalFeatures.includes('exec') && selection.exec}
            <div class="space-y-1.5">
              {@render featureToggle('exec')}
              <div class="space-y-1.5 ps-6" data-intent-app-exec>
                {#each Object.keys(selection.exec.commands) as command (command)}
                  {@render option(
                    `intent-app-command-${command}`,
                    commandLabel(command),
                    selection.exec.commands[command] ?? false,
                    (on) => toggleIn('exec', 'commands', command, on),
                    !selection.features.exec,
                    command !== '*',
                  )}
                {/each}
                {#if scopes.exec?.allowShell}
                  {@render option(
                    'intent-app-allow-shell',
                    m.settings_intentApps_scope_allowShell(),
                    selection.exec.allowShell,
                    (on) => setFlag('exec', 'allowShell', on),
                    !selection.features.exec,
                  )}
                {/if}
                {#if cwdModeChoices(app).length > 1}
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="type-caption text-muted-foreground" id="intent-app-cwd-label"
                      >{m.settings_intentApps_scope_cwdMode_label()}</span
                    >
                    <Select.Root
                      value={selection.exec.cwdMode}
                      disabled={!selection.features.exec}
                      onchange={(value: string) => {
                        if (selection.exec) {
                          selection = {
                            ...selection,
                            exec: { ...selection.exec, cwdMode: value as IntentAppCwdMode },
                          };
                        }
                      }}
                    >
                      <Select.Trigger
                        aria-labelledby="intent-app-cwd-label"
                        data-intent-app-cwd-mode
                        class="w-auto min-w-45"
                      >
                        {cwdLabels[selection.exec.cwdMode]()}
                      </Select.Trigger>
                      <Select.Content portal>
                        {#each cwdModeChoices(app) as mode (mode)}
                          <Select.Item value={mode}>{cwdLabels[mode]()}</Select.Item>
                        {/each}
                      </Select.Content>
                    </Select.Root>
                  </div>
                {/if}
              </div>
            </div>
            {#if execGranted}
              <div class="flex items-start gap-2" data-intent-app-ask-each>
                <Checkbox
                  id="intent-app-ask-each"
                  checked={ask}
                  onCheckedChange={(checked) =>
                    (selection = { ...selection, askBeforeEachCommand: checked })}
                />
                <div>
                  <label for="intent-app-ask-each" class="type-caption font-medium!"
                    >{m.settings_intentApps_askBeforeEachCommand_label()}</label
                  >
                  <p class="type-caption text-muted-foreground">
                    {m.settings_intentApps_askBeforeEachCommand_description()}
                  </p>
                </div>
              </div>
            {/if}
          {/if}
          {#if flags.length > 0}
            <div class="type-caption space-y-0.5 text-danger" role="list" data-intent-app-flags>
              {#each flags as flag (flag)}
                <p role="listitem" data-flag={flag}>{flagLabels[flag]()}</p>
              {/each}
            </div>
          {/if}
        </section>
      {/if}

      {#if needsAcknowledgement}
        <div class="flex items-start gap-2" data-intent-app-risk-ack>
          <Checkbox
            id="intent-app-risk-ack"
            checked={selection.riskAcknowledged}
            onCheckedChange={(checked) => (selection = { ...selection, riskAcknowledged: checked })}
          />
          <label for="intent-app-risk-ack" class="type-caption font-medium!"
            >{m.settings_intentApps_riskAcknowledge_label()}</label
          >
        </div>
      {/if}
    {/if}

    {#if install?.replace}
      <p class="type-body text-foreground" data-intent-app-replaces>
        {m.settings_intentApps_installDialog_exists()}
      </p>
    {/if}
    {#if app.publisher}
      <!-- Publisher data is never verified: it is only what the manifest says. -->
      <p class="type-caption text-muted-foreground" data-intent-app-publisher>
        {m.settings_intentApps_approveDialog_publisher({ name: app.publisher.name })}
      </p>
    {/if}
    {#if app.signature}
      <p class="type-caption text-muted-foreground" data-intent-app-signature>
        {m.settings_intentApps_approveDialog_signature()}
      </p>
    {/if}
    {#if failure}
      <p class="type-caption text-danger" role="alert">
        {m.settings_intentApps_actionFailed_error({ message: failure.message })}
      </p>
    {/if}
  </div>
</FormDialog>
