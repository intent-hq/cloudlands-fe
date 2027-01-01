<script module lang="ts">
  /** Distance from the right and bottom window edges; kept while the app runs. */
  let lastPlace = { right: 16, bottom: 48 };
</script>

<script lang="ts">
  import { flushSync, onDestroy, onMount, tick } from 'svelte';
  import Fa from 'svelte-fa';
  import { faGripVertical } from '@fortawesome/free-solid-svg-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { Input } from '$lib/components/ui/input';
  import { Textarea } from '$lib/components/ui/textarea';
  import {
    installAssistantVoiceShortcut,
    moveToShownMachine,
    saveAssistantShortcut,
    type MovedVoicePanel,
  } from '../assistant-voice-service';
  import { connectVoicePanel, type VoiceHost } from '../voice-host';
  import { Button } from '$lib/components/patterns/settings/custom-controls';
  import DictationMeter from './DictationMeter.svelte';
  import { createHandsFreeDictation, type HandsFreeState } from '../hands-free-dictation';
  import { voiceCommandPhrases } from '../spoken-phrases';
  import { getActiveLocale } from '$lib/i18n/locale';
  import { selectVoiceLanguage } from '$store/renderer/slices/voice-settings/voice-settings-selectors';
  import { loadVoiceInputDevicePreference } from '../voice-input-device-preference';
  import type { AssistantVoiceContext } from '../assistant-voice-context';
  import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
  import { isMachineShown } from '$lib/utils/machine-toast-forward';
  import { agentName, openAssistantChat } from '../open-agent';

  /** The user chose the global Assistant instead of the open agent. */
  let cleared = $state(false);
  const POLL_MS = 300;
  /** A screen that changes names no agent for a moment; only after this is there none. */
  const SETTLE_MS = 5_000;
  const EDGE = 8;
  const KEY_STEP = 24;

  /** The screen in view; null while it changes and on screens without a voice button. */
  let host: VoiceHost | null = null;
  /** The last one, which can still reach the global Assistant. */
  let lastHost = $state.raw<VoiceHost | null>(null);
  const available = $derived(lastHost?.available ?? false);
  let open = $state(false);
  /** The open agent, which gets the text; null for the global Assistant. */
  let target = $state<AssistantVoiceContext | null>(null);
  /** Set while the screen changes and its agent is not known yet. */
  let settleUntil = $state(0);
  let listening = $state<HandsFreeState>({ phase: 'idle' });
  let text = $state('');
  let error = $state('');
  let sending = $state(false);
  let sent = $state(false);
  /** Send was clicked while the last words were still on their way. */
  let sendWhenReady = false;
  /** Cleared when the user stops recording, so that a failed send does not reopen the microphone. */
  let handsFree = false;
  let shortcut = $state('');
  let shortcutError = $state('');
  let savingShortcut = $state(false);
  async function saveShortcut() {
    if (savingShortcut) return;
    savingShortcut = true;
    try {
      // eslint-disable-next-line intent/no-component-async-data-fetch -- transient native shortcut preference; no daemon domain data
      const result = await saveAssistantShortcut(shortcut.trim() || null);
      shortcutError = result.error
        ? m.settings_keyboardShortcuts_dockUnavailable_error()
        : result.available
          ? ''
          : m.bench_voice_text0();
    } catch {
      shortcutError = m.bench_voice_text1();
    } finally {
      savingShortcut = false;
    }
  }
  let reviewInput = $state<HTMLTextAreaElement | null>(null);
  let restoreSource: (() => void) | undefined;
  function captureSource() {
    const source = document.activeElement;
    if (!(source instanceof HTMLElement)) return;
    const selection = window.getSelection();
    const range =
      source.isContentEditable &&
      selection?.rangeCount &&
      source.contains(selection.anchorNode) &&
      source.contains(selection.focusNode)
        ? selection.getRangeAt(0).cloneRange()
        : null;
    const backwards =
      range &&
      selection?.anchorNode === range.endContainer &&
      selection.anchorOffset === range.endOffset;
    return () => {
      if (
        !source.isConnected ||
        !source.getClientRects().length ||
        source.closest('[inert], [aria-hidden="true"]')
      )
        return;
      source.focus({ preventScroll: true });
      if (
        !range ||
        document.activeElement !== source ||
        !source.contains(range.commonAncestorContainer)
      )
        return;
      const { startContainer, startOffset, endContainer, endOffset } = range;
      if (backwards)
        window
          .getSelection()
          ?.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset);
      else
        window
          .getSelection()
          ?.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
    };
  }
  function closeReview() {
    open = false;
    const restore = restoreSource;
    restoreSource = undefined;
    restore?.();
  }
  const voiceLanguage = selectVoiceLanguage();
  const phrases = $derived(voiceCommandPhrases($voiceLanguage?.trim() || getActiveLocale()));
  /** Add spoken words at the end without moving a caret that is inside the text. */
  function appendSpoken(spoken: string) {
    const field = reviewInput;
    const caret =
      field && document.activeElement === field && field.selectionEnd < field.value.length
        ? ([field.selectionStart, field.selectionEnd] as const)
        : null;
    const before = text.trim();
    // Chinese and Japanese are written without spaces.
    const joined = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}。、，！？]$/u.test(
      before,
    );
    text = before && !joined ? `${before} ${spoken}` : before + spoken;
    if (!caret) return;
    flushSync();
    field?.setSelectionRange(...caret);
  }
  const recording = createHandsFreeDictation({
    deviceId: loadVoiceInputDevicePreference,
    phrases: () => phrases,
    text: () => text,
    onState: (next) => {
      listening = next;
      if (!sendWhenReady || pending) return;
      sendWhenReady = false;
      if (next.phase !== 'error') submit();
    },
    onText: appendSpoken,
    onCommand: (command) => {
      if (command === 'send') return void deliver();
      text = '';
      error = '';
      sent = false;
    },
  });
  /** Words are still on their way into the text. */
  const pending = $derived(
    listening.phase === 'listening'
      ? listening.speaking || listening.transcribing
      : listening.phase === 'starting' || listening.phase === 'transcribing',
  );
  function openAgent(): AssistantVoiceContext | null {
    if (cleared) return null;
    const context = host?.currentContext();
    return context?.agentId ? context : openAssistantChat();
  }
  function updateTarget() {
    const next = openAgent();
    if (!next && !cleared && (target || settleUntil)) {
      settleUntil ||= Date.now() + SETTLE_MS;
      if (Date.now() < settleUntil) return;
    }
    settleUntil = 0;
    target = next;
  }
  let panel = $state<HTMLElement | null>(null);
  let place = $state(lastPlace);
  /** Move the panel, but keep all of it in the window. */
  function movePanel(right: number, bottom: number) {
    if (!panel) return;
    const fit = (value: number, room: number) => Math.max(EDGE, Math.min(value, room - EDGE));
    place = {
      right: fit(right, window.innerWidth - panel.offsetWidth),
      bottom: fit(bottom, window.innerHeight - panel.offsetHeight),
    };
    lastPlace = place;
  }
  $effect(() => {
    if (!panel) return;
    const observer = new ResizeObserver(() => movePanel(place.right, place.bottom));
    observer.observe(panel);
    return () => observer.disconnect();
  });
  let drag: { x: number; y: number; right: number; bottom: number } | null = null;
  function startDrag(event: PointerEvent & { currentTarget: HTMLElement }) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, y: event.clientY, ...place };
  }
  function moveDrag(event: PointerEvent) {
    if (drag) movePanel(drag.right + drag.x - event.clientX, drag.bottom + drag.y - event.clientY);
  }
  function moveByKey(event: KeyboardEvent) {
    const [left, up] =
      { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key] ??
      [];
    if (left === undefined || up === undefined) return;
    event.preventDefault();
    movePanel(place.right + left * KEY_STEP, place.bottom + up * KEY_STEP);
  }
  $effect(() => {
    if (!open) return;
    const timer = setInterval(() => {
      if (sending) return;
      // eslint-disable-next-line intent/no-component-async-data-fetch -- hands transient text to another view, not domain data
      if (!isMachineShown()) void moveAway();
      else if (leaving) {
        leaving = false;
        if (handsFree) listen();
      } else updateTarget();
    }, POLL_MS);
    return () => clearInterval(timer);
  });
  /** The window shows another machine, whose page has its own panel. */
  let leaving = false;
  let moving = false;
  async function moveAway() {
    if (!leaving) {
      leaving = true;
      recording.stop();
    }
    if (pending || moving) return;
    moving = true;
    try {
      // eslint-disable-next-line intent/no-component-async-data-fetch -- hands transient text to another view, not domain data
      if (await moveToShownMachine({ text, cleared, listen: handsFree, place: { ...place } })) {
        open = false;
        leaving = false;
        restoreSource = undefined;
      }
    } catch {
      // The text stays here for the next try.
    } finally {
      moving = false;
    }
  }
  function start(moved?: MovedVoicePanel) {
    if (open || (!lastHost && !moved)) return;
    restoreSource = captureSource();
    host?.captureContext();
    cleared = moved?.cleared ?? false;
    target = openAgent();
    settleUntil = moved && !target && !cleared ? Date.now() + SETTLE_MS : 0;
    text = moved?.text ?? '';
    error = '';
    sent = false;
    sendWhenReady = false;
    handsFree = false;
    if (moved) place = lastPlace = moved.place;
    open = true;
    void tick().then(() => {
      if (open) reviewInput?.focus({ preventScroll: true });
    });
    if (moved ? moved.listen : available) listen();
  }
  function listen() {
    handsFree = true;
    void recording.start();
  }
  function stopListening() {
    handsFree = false;
    recording.stop();
  }
  function cancel() {
    if (sending) return;
    sendWhenReady = false;
    leaving = false;
    recording.cancel();
    closeReview();
  }
  function submit() {
    if (sending) return;
    if (pending) {
      sendWhenReady = true;
      recording.stop();
    } else if (text.trim()) void deliver();
    else if (handsFree) listen();
  }
  async function deliver() {
    if (sending) return;
    const request = text;
    sending = true;
    sent = false;
    error = '';
    try {
      updateTarget();
      while (settleUntil) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        updateTarget();
      }
      if (!lastHost) throw new Error('No screen can send the message');
      const { validateContext, send, deliverMessage } = lastHost;
      const { workspaceId, agentId } = target ?? {};
      const known = workspaceId === CHIEF_WORKSPACE_ID ? null : target;
      if (!(await validateContext(known))) {
        error = m.bench_voice_text2();
        return;
      }
      const message = request.trim();
      if (!workspaceId || !agentId) await send(message, null);
      else {
        const payload = { wsId: workspaceId, text: message, agentName: agentName(agentId) };
        if (!(await deliverMessage(agentId, payload))) throw new Error('The message was not sent');
      }
      // Words spoken during the send belong to the next request.
      if (text.startsWith(request)) text = text.slice(request.length).trimStart();
      sent = true;
    } catch {
      error = m.bench_voice_text3();
    } finally {
      sending = false;
    }
    if (open && handsFree && !leaving) listen();
  }
  onMount(() => {
    const disconnect = connectVoicePanel({
      start: () => start(),
      onHost(next) {
        host = next;
        if (!next) return;
        lastHost = next;
        // The host checks a request against what it captured.
        if (open) next.captureContext();
      },
    });
    // eslint-disable-next-line intent/no-component-async-data-fetch -- installs a transient native event listener, not domain data
    const uninstall = installAssistantVoiceShortcut(start, (key, unavailable) => {
      if (open && shortcut) return;
      shortcut = key;
      if (unavailable) shortcutError = m.dock_shortcut_unavailable();
    });
    return () => {
      uninstall();
      disconnect();
    };
  });
  onDestroy(() => recording.cancel());
</script>

<svelte:window
  onresize={() => movePanel(place.right, place.bottom)}
  onkeydown={(event) => {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }}
/>
{#if open}
  <section
    bind:this={panel}
    aria-label={m.bench_voice_text9()}
    class="assistant-voice"
    style:right="{place.right}px"
    style:bottom="{place.bottom}px"
  >
    <!-- svelte-ignore a11y_no_static_element_interactions (the button inside moves the panel by key) -->
    <div
      class="flex cursor-grab touch-none items-center gap-2 select-none active:cursor-grabbing"
      onpointerdown={startDrag}
      onpointermove={moveDrag}
      onpointerup={() => (drag = null)}
      onpointercancel={() => (drag = null)}
    >
      <Button
        variant="ghost"
        size="icon-compact"
        class="cursor-grab"
        aria-label={m.bench_voice_move_ariaLabel()}
        onkeydown={moveByKey}><Fa icon={faGripVertical} /></Button
      >
      <p class="min-w-0 break-words" aria-live="polite">
        {m.bench_voice_text5()}
        {settleUntil ? '…' : (target?.label ?? m.layout_chiefCard_title())}
      </p>
    </div>
    {#if target || cleared}
      <Button
        disabled={sending}
        onclick={() => {
          cleared = !cleared;
          settleUntil = 0;
          target = openAgent();
          error = '';
        }}>{cleared ? m.bench_voice_retarget() : m.bench_voice_text10()}</Button
      >
    {/if}
    {#if listening.phase === 'listening'}
      <p class="flex items-center justify-between gap-2">
        <span role="status">
          {listening.transcribing ? m.bench_voice_text8() : m.bench_voice_text11()}
        </span>
        <DictationMeter levels={listening.waveform} startedAt={listening.startedAt} />
      </p>
      <p class="text-muted-foreground">
        {m.bench_voice_sendHint({
          command: phrases.send[0],
          restart: phrases.cancel[0],
        })}
      </p>
      {#if listening.incomplete}<p role="alert">{m.bench_voice_incomplete()}</p>{/if}
      <Button onclick={stopListening}>{m.bench_voice_text12()}</Button>
    {:else if listening.phase === 'starting' || listening.phase === 'transcribing'}
      <p role="status">
        {listening.phase === 'starting' ? m.bench_voice_text7() : m.bench_voice_text8()}
      </p>
    {:else if listening.phase === 'error'}
      <p role="alert">{m.bench_voice_recording_error()}</p>
    {:else if lastHost && !available}
      <p role="status">{m.bench_voice_text13()}</p>
    {:else if listening.phase === 'empty' && !text.trim()}
      <p role="status">{m.bench_voice_text14()}</p>
    {/if}
    {#if available && ['idle', 'empty', 'error'].includes(listening.phase)}
      <Button onclick={listen} disabled={sending}>{m.bench_voice_retry()}</Button>
    {/if}
    <details>
      <summary>{m.bench_voice_text15()}</summary><label
        >{m.bench_voice_text16()}<Input
          bind:value={shortcut}
          disabled={savingShortcut}
          placeholder="CommandOrControl+Shift+Space"
        /></label
      ><Button onclick={saveShortcut} disabled={savingShortcut}>{m.bench_voice_text17()}</Button>
      <p>{m.bench_voice_text18()}</p>
      {#if shortcutError}<p role="alert">{shortcutError}</p>{/if}
    </details>
    <label
      >{m.bench_voice_text19()}<Textarea
        bind:ref={reviewInput}
        bind:value={text}
        disabled={sending}
      /></label
    >
    {#if error}<p role="alert">{error}</p>{/if}
    {#if sent && !text.trim()}<p role="status">{m.bench_voice_sent()}</p>{/if}
    <Button
      onclick={submit}
      disabled={sending || listening.phase === 'starting' || (!text.trim() && !pending)}
      >{m.bench_voice_text20()}</Button
    >
    <Button onclick={cancel} disabled={sending}>{m.bench_voice_text21()}</Button>
  </section>
{/if}

<style>
  .assistant-voice {
    position: fixed;
    z-index: 1000;
    -webkit-app-region: no-drag;
    width: min(420px, calc(100vw - 32px));
    max-height: calc(100vh - 16px);
    overflow: auto;
    background: hsl(var(--background));
    color: hsl(var(--foreground));
    border: 1px solid hsl(var(--border));
    border-radius: 8px;
    padding: 12px;
    display: grid;
    gap: 8px;
  }
  p {
    margin: 0;
  }
</style>
