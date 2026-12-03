<script lang="ts">
  import type { RequestStatus } from './request-conversation';
  import { m } from '$shared/paraglide/messages.js';

  let { status, detail }: { status: RequestStatus; detail?: string } = $props();
  const label = $derived(
    status === 'waiting-on-you'
      ? m.chat_request_waitingOnYou_label()
      : status === 'done'
        ? m.chat_request_done_label()
        : m.chat_request_inProgress_label(),
  );
</script>

<span class="type-caption inline-flex min-w-0 items-baseline gap-2" data-testid="request-status">
  <span
    aria-hidden="true"
    class="size-1.5 shrink-0 self-center rounded-full {status === 'waiting-on-you'
      ? 'bg-warning'
      : status === 'done'
        ? 'bg-success'
        : 'bg-info'}"
  ></span>
  <span class:font-medium={status === 'waiting-on-you'}>{label}</span>
  {#if detail}<span class="min-w-0 text-muted-foreground">· {detail}</span>{/if}
</span>
