<script lang="ts">
  import { faSliders, faTerminal } from '@fortawesome/free-solid-svg-icons';
  import { DiffViewer } from '$features/file-tracking/components/diff';
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import type {
    ProposalDiffPreview,
    RpcCallProposal,
    RpcCallProposalCall,
  } from '$shared/types/proposal';
  import type { RpcProposalResolution } from '$shared/types/rpc-proposal';
  import ProposalCardHeader from './ProposalCardHeader.svelte';

  interface Props {
    proposal: RpcCallProposal;
    onResolve: (decision: 'approve' | 'reject') => Promise<RpcProposalResolution>;
  }

  let { proposal, onResolve }: Props = $props();
  let busy = $state<'approve' | 'reject' | null>(null);
  let error = $state<string | null>(null);

  const groups = $derived(groupByBackend(proposal.payload.calls ?? []));
  const allRulesUpdates = $derived(
    (proposal.payload.calls?.length ?? 0) > 0 &&
      (proposal.payload.calls ?? []).every((call) => call.method === 'rules.update'),
  );

  function groupByBackend(calls: RpcCallProposalCall[]) {
    const byId = new Map<string, { name: string; calls: RpcCallProposalCall[] }>();
    for (const call of calls) {
      const id = call.backend?.id ?? 'local';
      const group = byId.get(id) ?? { name: call.backend?.name || id, calls: [] };
      group.calls.push(call);
      byId.set(id, group);
    }
    return [...byId.entries()].map(([id, group]) => ({ id, ...group }));
  }

  function renderableDiff(call: RpcCallProposalCall): ProposalDiffPreview | null {
    const diff = call.diff;
    if (!diff) return null;
    if (diff.patch) return diff;
    if (
      diff.oldContent !== undefined &&
      diff.newContent !== undefined &&
      diff.oldContent !== diff.newContent
    ) {
      return diff;
    }
    return null;
  }

  function diffText(value: string | undefined): string | undefined {
    if (value === undefined || value === '' || value.endsWith('\n')) return value;
    return `${value}\n`;
  }

  function formatParams(params: unknown): string {
    return JSON.stringify(params ?? {}, null, 2) ?? '{}';
  }

  async function resolve(decision: 'approve' | 'reject'): Promise<void> {
    if (busy) return;
    busy = decision;
    error = null;
    const result = await onResolve(decision);
    busy = null;
    if (!result.success) error = m.chat_rpcProposal_resolveFailed_error({ error: result.error });
  }
</script>

<section
  class="min-w-0 w-full overflow-hidden rounded-(--radius-large) border border-border bg-card shadow-(--elevation-raised)"
  data-proposal-kind="rpc-call"
  data-apply-tool-call-id={proposal.applyToolCallId}
>
  <div class="px-5 pt-5">
    <ProposalCardHeader
      icon={allRulesUpdates ? faSliders : faTerminal}
      title={proposal.preview.title}
      summary={proposal.preview.summary}
    />
  </div>

  <div class="space-y-4 px-5 py-4">
    {#each groups as group (group.id)}
      <div class="space-y-2" data-rpc-backend={group.id}>
        {#if groups.length > 1}
          <p class="type-caption font-medium text-muted-foreground">{group.name}</p>
        {/if}
        <div class="space-y-2">
          {#each group.calls as call (call.index)}
            {@const diff = renderableDiff(call)}
            <div
              class="min-w-0 rounded-(--radius-large) border border-border bg-muted/20 px-3 py-2.5"
              data-rpc-call={call.index}
            >
              <div class="flex min-w-0 items-baseline gap-2">
                <code class="type-body font-mono font-medium text-foreground">{call.method}</code>
                {#if call.summary}
                  <span class="type-caption min-w-0 truncate text-muted-foreground">
                    {call.summary}
                  </span>
                {/if}
              </div>
              {#if diff}
                <div
                  class="mt-2 overflow-hidden rounded-(--radius-medium) border border-border"
                  data-rpc-diff
                >
                  {#if diff.patch}
                    <DiffViewer
                      patch={diff.patch}
                      fileName={diff.fileName ?? m.chat_proposalCard_proposalFile_fallback()}
                      language={diff.language}
                      viewMode="unified"
                      showHeader={true}
                      showStats={true}
                      maxHeight="280px"
                    />
                  {:else}
                    <DiffViewer
                      oldContent={diffText(diff.oldContent)}
                      newContent={diffText(diff.newContent)}
                      fileName={diff.fileName ?? m.chat_proposalCard_proposalFile_fallback()}
                      language={diff.language}
                      viewMode="unified"
                      showHeader={true}
                      showStats={true}
                      maxHeight="280px"
                    />
                  {/if}
                </div>
                <details class="mt-2">
                  <summary
                    class="type-caption cursor-pointer select-none text-muted-foreground hover:text-foreground"
                  >
                    {m.chat_rpcProposal_parameters_label()}
                  </summary>
                  <pre
                    class="type-caption mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-muted-foreground"
                    data-rpc-params>{formatParams(call.params)}</pre>
                </details>
              {:else}
                <pre
                  class="type-caption mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-foreground"
                  data-rpc-params>{formatParams(call.params)}</pre>
              {/if}
            </div>
          {/each}
        </div>
      </div>
    {/each}
  </div>

  {#if error}
    <p
      class="type-caption border-t border-border px-5 py-2 text-danger"
      role="status"
      aria-live="assertive"
    >
      {error}
    </p>
  {/if}

  <div class="flex items-center justify-end gap-2 border-t border-border bg-muted/30 px-5 py-4">
    <Button variant="outline" size="sm" disabled={busy !== null} onclick={() => resolve('reject')}>
      {m.chat_rpcProposal_reject_label()}
    </Button>
    <Button variant="primary" size="sm" disabled={busy !== null} onclick={() => resolve('approve')}>
      {busy === 'approve' ? m.chat_rpcProposal_running_label() : m.chat_rpcProposal_approve_label()}
    </Button>
  </div>
</section>
