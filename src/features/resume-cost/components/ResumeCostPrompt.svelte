<script lang="ts">
  /**
   * Resume prompt (resume cost, PROTOCOL `methods/agents.md`): before a user
   * send re-sends a large, cache-expired context, offer Hand off to a fresh
   * agent, Compact first or Send anyway. Cancel, Escape and the close button
   * answer `cancel`, which keeps the draft. Hand off shows only for top-level
   * agents on a daemon that serves it; Compact first only when the agent
   * advertised a compact command.
   */
  import { Button } from '$lib/components/ui/button';
  import { ContentDialog } from '$lib/components/patterns/confirm';
  import { formatCompactNumber, formatSalientDuration } from '$lib/i18n/format';
  import { m } from '$shared/paraglide/messages.js';
  import type { ResumeChoice, ResumePromptInfo } from '../resume-cost-types';

  interface Props {
    open?: boolean;
    static?: boolean;
    agentName: string;
    info: ResumePromptInfo;
    onChoice: (choice: ResumeChoice) => void;
  }

  let {
    open = $bindable(false),
    static: staticPosition = false,
    agentName,
    info,
    onChoice,
  }: Props = $props();

  let answered = false;
  $effect(() => {
    if (open) answered = false;
  });

  function choose(choice: ResumeChoice) {
    if (answered) return;
    answered = true;
    open = false;
    onChoice(choice);
  }

  const tokens = $derived(formatCompactNumber(info.usedTokens));
  const idle = $derived(formatSalientDuration(info.idleMs));
</script>

<ContentDialog
  bind:open
  static={staticPosition}
  size="lg"
  title={m.resumeCost_prompt_title()}
  closeLabel={m.resumeCost_prompt_cancel_label()}
  onClose={() => choose('cancel')}
>
  <div class="flex flex-col gap-2 type-body text-foreground" data-testid="resume-cost-prompt">
    <p>{m.resumeCost_prompt_idle_description({ name: agentName, idle, tokens })}</p>
    <p class="text-muted-foreground">
      {info.canHandOff && info.canCompact
        ? m.resumeCost_prompt_options_description()
        : info.canHandOff
          ? m.resumeCost_prompt_handOffOnly_description()
          : info.canCompact
            ? m.resumeCost_prompt_compactOnly_description()
            : m.resumeCost_prompt_sendOnly_description()}
    </p>
  </div>
  {#snippet footer()}
    <div class="flex w-full flex-wrap items-center justify-end gap-2">
      <Button variant="ghost" class="mr-auto" onclick={() => choose('cancel')}>
        {m.resumeCost_prompt_cancel_label()}
      </Button>
      <Button variant="outline" onclick={() => choose('send')}>
        {m.resumeCost_prompt_sendAnyway_label()}
      </Button>
      {#if info.canCompact}
        <Button variant={info.canHandOff ? 'outline' : 'primary'} onclick={() => choose('compact')}>
          {m.resumeCost_prompt_compactFirst_label()}
        </Button>
      {/if}
      {#if info.canHandOff}
        <Button variant="primary" onclick={() => choose('handOff')}>
          {m.resumeCost_prompt_handOff_label()}
        </Button>
      {/if}
    </div>
  {/snippet}
</ContentDialog>
