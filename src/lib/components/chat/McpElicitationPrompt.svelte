<script lang="ts">
  import { untrack } from 'svelte';
  import { writable } from 'svelte/store';
  import Fa from 'svelte-fa';
  import { faArrowUpRightFromSquare, faPlug } from '@fortawesome/free-solid-svg-icons';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Select } from '$lib/components/ui/select';
  import { Switch } from '$lib/components/ui/switch';
  import { handleLink } from '$features/navigation/link-handler';
  import { formatSalientDuration } from '$lib/i18n/format';
  import { m } from '$shared/paraglide/messages.js';
  import type {
    McpElicitationAction,
    McpElicitationRequest,
    McpElicitationSchemaProperty,
  } from '$features/mcp-events/mcp-events-service';
  import {
    selectAgentMcpElicitations,
    selectMcpElicitationResponseState,
  } from '$store/renderer/slices/mcp-events/mcp-events-selectors';
  import {
    mcpEventsSubscribeRequested,
    mcpEventsUnsubscribeRequested,
    respondMcpElicitationRequested,
  } from '$store/renderer/slices/mcp-events/mcp-events-slice';
  import { store as appStore } from '$store/renderer/store';

  interface Props {
    workspaceId: string;
    agentId: string;
    isActive?: boolean;
    /** Optional preview override used in the component catalog. */
    previewElicitation?: McpElicitationRequest | null;
    onPreviewRespond?: (action: McpElicitationAction, content?: Record<string, unknown>) => void;
  }

  let {
    workspaceId,
    agentId,
    isActive = true,
    previewElicitation,
    onPreviewRespond,
  }: Props = $props();

  // svelte-ignore state_referenced_locally -- intentional initial snapshot for store construction.
  const workspaceIdStore = writable(workspaceId);
  // svelte-ignore state_referenced_locally -- intentional initial snapshot for store construction.
  const agentIdStore = writable(agentId);
  $effect(() => {
    workspaceIdStore.set(workspaceId);
    agentIdStore.set(agentId);
  });

  const liveElicitations$ = selectAgentMcpElicitations(workspaceIdStore, agentIdStore);

  $effect(() => {
    if (previewElicitation !== undefined || !workspaceId || !isActive) return;
    const currentWorkspaceId = workspaceId;
    untrack(() => appStore.dispatch(mcpEventsSubscribeRequested(currentWorkspaceId)));
    return () => {
      appStore.dispatch(mcpEventsUnsubscribeRequested(currentWorkspaceId));
    };
  });

  const activeElicitation = $derived<McpElicitationRequest | null>(
    previewElicitation !== undefined ? previewElicitation : ($liveElicitations$[0] ?? null),
  );

  const activeRequestIdStore = writable('');
  $effect(() => {
    activeRequestIdStore.set(activeElicitation?.requestId ?? '');
  });
  const responseState$ = selectMcpElicitationResponseState(workspaceIdStore, activeRequestIdStore);

  const isSubmitting = $derived(
    previewElicitation !== undefined ? false : $responseState$?.status === 'submitting',
  );
  const responseError = $derived.by((): string | null => {
    if (previewElicitation !== undefined) return null;
    if ($responseState$?.status !== 'failed') return null;
    return $responseState$.error || m.chat_mcpElicitation_respondFailed_error();
  });

  let formValues = $state<Record<string, string | boolean>>({});
  let validationError = $state<string | null>(null);
  let initializedRequestId = $state<string | null>(null);

  const displayError = $derived(validationError ?? responseError);

  const schemaEntries = $derived.by((): Array<[string, McpElicitationSchemaProperty]> => {
    const props = activeElicitation?.requestedSchema?.properties;
    if (!props || typeof props !== 'object') return [];
    return Object.entries(props);
  });

  const requiredFields = $derived(new Set(activeElicitation?.requestedSchema?.required ?? []));

  $effect(() => {
    const req = activeElicitation;
    if (!req) {
      initializedRequestId = null;
      validationError = null;
      return;
    }
    if (req.requestId === initializedRequestId) return;
    initializedRequestId = req.requestId;
    validationError = null;
    const next: Record<string, string | boolean> = {};
    for (const [key, prop] of Object.entries(req.requestedSchema?.properties ?? {})) {
      if (prop.type === 'boolean') {
        next[key] = typeof prop.default === 'boolean' ? prop.default : false;
      } else if (prop.default !== undefined && prop.default !== null) {
        next[key] = String(prop.default);
      } else {
        next[key] = '';
      }
    }
    formValues = next;
  });

  let now = $state(Date.now());
  $effect(() => {
    if (!activeElicitation?.expiresAt) return;
    now = Date.now();
    const interval = setInterval(() => {
      now = Date.now();
    }, 1000);
    return () => clearInterval(interval);
  });

  const expiresInLabel = $derived.by(() => {
    if (!activeElicitation?.expiresAt) return null;
    const ms = new Date(activeElicitation.expiresAt).getTime() - now;
    return m.chat_mcpElicitation_expiresIn_label({ duration: formatSalientDuration(ms) });
  });

  const safeExternalUrl = $derived.by((): string | null => {
    const raw = activeElicitation?.url;
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
    } catch {
      return null;
    }
  });

  function sendResponse(action: McpElicitationAction, content?: Record<string, unknown>) {
    const req = activeElicitation;
    if (!req || isSubmitting) return;
    validationError = null;
    if (onPreviewRespond) {
      onPreviewRespond(action, content);
      return;
    }
    appStore.dispatch(
      respondMcpElicitationRequested(req.workspaceId, req.requestId, action, content),
    );
  }

  function handleFormSubmit(event: SubmitEvent) {
    event.preventDefault();
    const req = activeElicitation;
    if (!req) return;
    const content: Record<string, unknown> = {};
    for (const [key, prop] of schemaEntries) {
      const raw = formValues[key];
      if (prop.type === 'boolean') {
        content[key] = Boolean(raw);
        continue;
      }
      const str = typeof raw === 'string' ? raw.trim() : '';
      if (!str) {
        if (requiredFields.has(key)) {
          validationError = m.chat_mcpElicitation_requiredField_error();
          return;
        }
        continue;
      }
      if (prop.type === 'integer' || prop.type === 'number') {
        const parsed = Number(str);
        if (!Number.isFinite(parsed) || (prop.type === 'integer' && !Number.isInteger(parsed))) {
          validationError = m.chat_mcpElicitation_invalidNumber_error();
          return;
        }
        content[key] = parsed;
      } else {
        content[key] = str;
      }
    }
    sendResponse('accept', content);
  }

  function setStringValue(key: string, value: string) {
    formValues = { ...formValues, [key]: value };
    if (validationError) validationError = null;
  }

  function setBooleanValue(key: string, value: boolean) {
    formValues = { ...formValues, [key]: value };
    if (validationError) validationError = null;
  }
</script>

{#if activeElicitation}
  <section
    class="mb-2 min-w-0 max-w-full rounded-lg border border-border bg-card px-4 py-3 shadow-sm"
    aria-label={m.chat_mcpElicitation_region_ariaLabel()}
    data-testid="mcp-elicitation-prompt"
    data-elicitation-mode={activeElicitation.mode}
  >
    <div class="flex min-w-0 items-baseline justify-between gap-3">
      <div class="flex min-w-0 items-center gap-2">
        <Fa icon={faPlug} size={13} class="shrink-0 text-muted-foreground" />
        <h3 class="truncate type-caption font-medium! text-foreground">
          {m.chat_mcpElicitation_heading_label({ server: activeElicitation.serverName })}
        </h3>
      </div>
      {#if expiresInLabel}
        <span class="shrink-0 type-caption text-subtle" data-testid="mcp-elicitation-expiry">
          {expiresInLabel}
        </span>
      {/if}
    </div>

    <p class="mt-1.5 break-words type-body text-foreground" data-testid="mcp-elicitation-message">
      {activeElicitation.message}
    </p>

    {#if activeElicitation.mode === 'form'}
      <form class="mt-3 space-y-3" onsubmit={handleFormSubmit}>
        {#each schemaEntries as [key, prop] (key)}
          {@const fieldId = `mcp-elicit-${activeElicitation.requestId}-${key}`}
          {@const labelText = prop.title || key}
          {@const isRequired = requiredFields.has(key)}
          {#if prop.type === 'boolean'}
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <label for={fieldId} class="block type-caption font-medium! text-foreground">
                  {labelText}
                </label>
                {#if prop.description}
                  <p class="type-caption text-muted-foreground">{prop.description}</p>
                {/if}
              </div>
              <Switch
                id={fieldId}
                size="sm"
                checked={Boolean(formValues[key])}
                disabled={isSubmitting}
                ariaLabel={labelText}
                onCheckedChange={(checked) => setBooleanValue(key, checked)}
              />
            </div>
          {:else if Array.isArray(prop.enum) && prop.enum.length > 0}
            {@const options = prop.enum.map((opt) => ({
              value: String(opt),
              label: String(opt),
            }))}
            <div class="space-y-1">
              <label for={fieldId} class="block type-caption font-medium! text-foreground">
                {labelText}{#if isRequired}<span class="ml-0.5 text-danger">*</span>{/if}
              </label>
              {#if prop.description}
                <p class="type-caption text-muted-foreground">{prop.description}</p>
              {/if}
              <Select.Root
                value={String(formValues[key] ?? '')}
                items={options}
                disabled={isSubmitting}
                required={isRequired}
                onchange={(value) => setStringValue(key, value)}
              >
                <Select.Trigger id={fieldId} class="w-full">
                  <Select.Value placeholder={m.chat_mcpElicitation_selectOption_placeholder()} />
                </Select.Trigger>
                <Select.Content>
                  {#each options as option (option.value)}
                    <Select.Item value={option.value} label={option.label} />
                  {/each}
                </Select.Content>
              </Select.Root>
            </div>
          {:else}
            <div class="space-y-1">
              <label for={fieldId} class="block type-caption font-medium! text-foreground">
                {labelText}{#if isRequired}<span class="ml-0.5 text-danger">*</span>{/if}
              </label>
              {#if prop.description}
                <p class="type-caption text-muted-foreground">{prop.description}</p>
              {/if}
              <Input
                id={fieldId}
                type={prop.type === 'number' || prop.type === 'integer' ? 'number' : 'text'}
                value={String(formValues[key] ?? '')}
                disabled={isSubmitting}
                required={isRequired}
                oninput={(event: Event) =>
                  setStringValue(key, (event.currentTarget as HTMLInputElement).value)}
              />
            </div>
          {/if}
        {/each}

        {#if displayError}
          <p class="type-caption text-danger" role="alert" data-testid="mcp-elicitation-error">
            {displayError}
          </p>
        {/if}

        <div class="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={isSubmitting}
            data-testid="mcp-elicitation-cancel"
            onclick={() => sendResponse('cancel')}
          >
            {m.chat_mcpElicitation_cancel_button()}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            type="button"
            disabled={isSubmitting}
            data-testid="mcp-elicitation-decline"
            onclick={() => sendResponse('decline')}
          >
            {m.chat_mcpElicitation_decline_button()}
          </Button>
          <Button
            variant="primary"
            size="sm"
            type="submit"
            disabled={isSubmitting}
            data-testid="mcp-elicitation-submit"
          >
            {m.chat_mcpElicitation_submit_button()}
          </Button>
        </div>
      </form>
    {:else}
      <div class="mt-3 space-y-3">
        {#if safeExternalUrl}
          <div
            class="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2"
          >
            <span
              class="min-w-0 truncate type-code text-muted-foreground"
              data-testid="mcp-elicitation-url">{safeExternalUrl}</span
            >
            <Button
              variant="secondary"
              size="sm"
              type="button"
              class="shrink-0"
              data-testid="mcp-elicitation-open-link"
              onclick={() => void handleLink(safeExternalUrl, { forceExternal: true })}
            >
              <Fa icon={faArrowUpRightFromSquare} class="h-3 w-3" />
              {m.chat_mcpElicitation_openLink_button()}
            </Button>
          </div>
        {/if}
        {#if displayError}
          <p class="type-caption text-danger" role="alert" data-testid="mcp-elicitation-error">
            {displayError}
          </p>
        {/if}
        <div class="flex flex-wrap items-center justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={isSubmitting}
            data-testid="mcp-elicitation-cancel"
            onclick={() => sendResponse('cancel')}
          >
            {m.chat_mcpElicitation_cancel_button()}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            type="button"
            disabled={isSubmitting}
            data-testid="mcp-elicitation-decline"
            onclick={() => sendResponse('decline')}
          >
            {m.chat_mcpElicitation_decline_button()}
          </Button>
          <Button
            variant="primary"
            size="sm"
            type="button"
            disabled={isSubmitting}
            data-testid="mcp-elicitation-continue"
            onclick={() => sendResponse('accept')}
          >
            {m.chat_mcpElicitation_continue_button()}
          </Button>
        </div>
      </div>
    {/if}
  </section>
{/if}
