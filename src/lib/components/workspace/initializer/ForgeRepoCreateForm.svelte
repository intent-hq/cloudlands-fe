<script lang="ts">
  /**
   * "Add GitHub/GitLab repo → Create": pick an owner, type a name (checked
   * against the forge as you type), choose visibility, create. The forge
   * adapter (`source`) owns every request and the selection after creation.
   */
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import * as Menu from '$lib/components/ui/menu';
  import { Switch } from '$lib/components/ui/switch';
  import { useDialogPortalTarget } from '$lib/components/ui/dialog';
  import { IntentMarkLoader } from '$lib/components/ui/indicators';
  import { m } from '$shared/paraglide/messages.js';
  import { faCheck, faChevronDown } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { onDestroy, untrack } from 'svelte';
  import {
    classifyRepoCreateError,
    normalizeRepoNameInput,
    repoNameIssue,
    type RepoCreateOwner,
    type RepoCreateSource,
    type RepoNameAvailability,
  } from './forge-repo-create';

  interface Props {
    source: RepoCreateSource;
    /** Seed for the name field, e.g. text typed in the picker search. */
    initialName?: string;
  }

  let { source, initialName = '' }: Props = $props();

  const dialogPortalTarget = useDialogPortalTarget();
  const id = `repo-create-${crypto.randomUUID()}`;

  let owners = $state<RepoCreateOwner[]>([]);
  let ownersStatus = $state<'loading' | 'ready' | 'failed'>('loading');
  let ownerId = $state('');
  // svelte-ignore state_referenced_locally - the seed is read once on mount
  let name = $state(normalizeRepoNameInput(initialName.trim()));
  let isPrivate = $state(true);
  let availability = $state<RepoNameAvailability | 'checking' | null>(null);
  let creating = $state(false);
  let failure = $state<{ kind: 'name-taken' | 'failed'; message: string } | null>(null);
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  let checkToken = 0;

  const owner = $derived(owners.find((candidate) => candidate.id === ownerId));
  const nameIssue = $derived(repoNameIssue(source.forge, name, ownerId));
  const taken = $derived(availability === 'taken' || failure?.kind === 'name-taken');
  const canCreate = $derived(
    !!owner && nameIssue === null && !taken && availability !== 'checking' && !creating,
  );

  let ownersToken = 0;
  async function loadOwners() {
    const token = ++ownersToken;
    ownersStatus = 'loading';
    try {
      const loaded = await source.loadOwners();
      if (token !== ownersToken) return;
      owners = loaded;
      ownerId = loaded.some((candidate) => candidate.id === ownerId)
        ? ownerId
        : (loaded[0]?.id ?? '');
      ownersStatus = loaded.length > 0 ? 'ready' : 'failed';
    } catch {
      if (token === ownersToken) ownersStatus = 'failed';
    }
  }

  $effect(() => {
    void source.forge;
    untrack(() => void loadOwners());
  });

  // Check the name after typing pauses; a later edit drops an older answer.
  $effect(() => {
    const currentOwner = ownerId;
    const currentName = name;
    const issue = nameIssue;
    const token = ++checkToken;
    clearTimeout(checkTimer);
    untrack(() => {
      failure = null;
      if (!currentOwner || issue !== null) {
        availability = null;
        return;
      }
      availability = 'checking';
      checkTimer = setTimeout(async () => {
        let result: RepoNameAvailability;
        try {
          result = await source.checkName(currentOwner, currentName);
        } catch {
          result = 'unknown';
        }
        if (token === checkToken) availability = result;
      }, 300);
    });
  });

  onDestroy(() => clearTimeout(checkTimer));

  async function handleCreate() {
    if (!canCreate || !owner) return;
    creating = true;
    failure = null;
    try {
      await source.create({ owner: owner.id, name, private: isPrivate });
    } catch (error) {
      const kind = classifyRepoCreateError(error);
      failure = {
        kind,
        message:
          kind === 'name-taken'
            ? m.workspace_repoCreate_taken_label({ repository: `${owner.label}/${name}` })
            : error instanceof Error && error.message
              ? error.message
              : m.workspace_repoCreate_failed_label(),
      };
    } finally {
      creating = false;
    }
  }

  const issueMessage = $derived(
    nameIssue === 'invalid'
      ? source.forge === 'gitlab'
        ? m.workspace_repoCreate_invalidGitLab_label()
        : m.workspace_repoCreate_invalid_label()
      : nameIssue === 'too-long'
        ? m.workspace_repoCreate_tooLong_label()
        : null,
  );
</script>

<div class="flex flex-col gap-3" data-testid="repo-create-form">
  <div class="flex items-center rounded-lg bg-sidebar focus-within:ring-1 focus-within:ring-ring">
    <!-- i18n-ignore (forge host prefix) -->
    <span class="shrink-0 select-none pl-3 text-sm text-subtle">{source.prefix}</span>
    <Menu.Root>
      <Menu.Trigger disabled={ownersStatus !== 'ready'}>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="plain"
            data-testid="repo-create-owner"
            aria-label={m.workspace_repoCreate_owner_ariaLabel()}
            class="h-auto min-w-0 shrink gap-1 rounded-none px-0.5 py-2.5 text-sm font-normal hover:underline focus:underline"
          >
            {#if ownersStatus === 'loading'}
              <IntentMarkLoader size={12} />
            {:else}
              <span class="truncate">{owner?.label ?? m.workspace_repoCreate_noOwner_label()}</span>
              <Fa icon={faChevronDown} size={10} class="shrink-0 opacity-50" />
            {/if}
          </Button>
        {/snippet}
      </Menu.Trigger>
      <Menu.Content
        portalProps={{ to: dialogPortalTarget() }}
        aria-label={m.workspace_repoCreate_owner_ariaLabel()}
      >
        <Menu.RadioGroup value={ownerId} onValueChange={(value) => (ownerId = value)}>
          {#each owners as candidate (candidate.id)}
            <Menu.RadioItem value={candidate.id} closeOnSelect>
              {candidate.label}
            </Menu.RadioItem>
          {/each}
        </Menu.RadioGroup>
      </Menu.Content>
    </Menu.Root>
    <span class="shrink-0 select-none text-sm text-subtle">/</span>
    <Input
      placeholder={/* i18n-ignore (example repository name placeholder) */ 'new-project'}
      type="text"
      value={name}
      oninput={(event) => (name = normalizeRepoNameInput(event.currentTarget.value))}
      onkeydown={(event) => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          void handleCreate();
        }
      }}
      class="h-auto min-w-0 flex-1 border-none bg-sidebar px-1 py-2.5! text-sm"
      noFocusStyle
      data-testid="repo-create-name"
      aria-label={m.workspace_repoCreate_name_ariaLabel()}
      aria-describedby={`${id}-status`}
      aria-invalid={!!issueMessage || taken}
    />
  </div>

  <div id={`${id}-status`} class="min-h-5 px-1 text-sm" aria-live="polite">
    {#if ownersStatus === 'failed'}
      <span class="flex items-center gap-2 text-danger">
        {m.workspace_repoCreate_ownersFailed_label()}
        <Button variant="link" size="sm" class="h-auto p-0" onclick={() => void loadOwners()}>
          {m.workspace_repoSelector_retrySuggestions_label()}
        </Button>
      </span>
    {:else if failure}
      <span class="text-danger">{failure.message}</span>
    {:else if issueMessage}
      <span class="text-danger">{issueMessage}</span>
    {:else if availability === 'checking'}
      <span class="flex items-center gap-2 text-subtle">
        <IntentMarkLoader size={12} />{m.workspace_repoSelector_checking_label()}
      </span>
    {:else if availability === 'taken' && owner}
      <span class="text-danger"
        >{m.workspace_repoCreate_taken_label({ repository: `${owner.label}/${name}` })}</span
      >
    {:else if availability === 'available'}
      <span class="flex items-center gap-1.5 text-subtle">
        <Fa
          icon={faCheck}
          size={12}
          class="text-success"
        />{m.workspace_repoCreate_available_label()}
      </span>
    {/if}
  </div>

  <div class="flex items-center justify-between gap-3 px-1">
    <div class="flex min-w-0 items-center gap-2.5">
      <Switch
        id={`${id}-private`}
        checked={isPrivate}
        size="sm"
        ariaLabelledby={`${id}-private-label`}
        onCheckedChange={(value) => (isPrivate = value)}
      />
      <label id={`${id}-private-label`} for={`${id}-private`} class="text-sm text-foreground">
        {m.workspace_repoCreate_private_label()}
      </label>
    </div>
    <Button
      size="sm"
      variant="primary"
      class="shrink-0"
      disabled={!canCreate}
      data-testid="repo-create-submit"
      onclick={() => void handleCreate()}
    >
      {#if creating}
        <IntentMarkLoader size={12} />{m.workspace_repoCreate_creating_label()}
      {:else}
        {m.workspace_repoSelector_create_label()}
      {/if}
    </Button>
  </div>
</div>
