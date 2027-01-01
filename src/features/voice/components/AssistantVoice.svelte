<script lang="ts">
  import { flushSync, onDestroy, onMount, tick } from 'svelte';
  import Fa from 'svelte-fa';
  import { faMicrophone } from '@fortawesome/free-solid-svg-icons';
  import { m } from '$shared/paraglide/messages.js';
  import { Input } from '$lib/components/ui/input';
  import { Textarea } from '$lib/components/ui/textarea';
  import { installAssistantVoiceShortcut, saveAssistantShortcut } from '../assistant-voice-service';
  import { Button } from '$lib/components/patterns/settings/custom-controls';
  import DictationMeter from './DictationMeter.svelte';
  import { createHandsFreeDictation, type HandsFreeState } from '../hands-free-dictation';
  import { voiceCommandPhrases } from '../spoken-phrases';
  import { getActiveLocale } from '$lib/i18n/locale';
  import { selectVoiceLanguage } from '$store/renderer/slices/voice-settings/voice-settings-selectors';
  import { loadVoiceInputDevicePreference } from '../voice-input-device-preference';
  import type { AssistantVoiceContext } from '../assistant-voice-context';

  let {
    captureContext,
    currentContext,
    validateContext,
    send,
    available = true,
    shortcutOnly = false,
  }: {
    captureContext: () => AssistantVoiceContext | null;
    currentContext?: () => AssistantVoiceContext | null;
    validateContext: (context: AssistantVoiceContext | null) => Promise<boolean>;
    send: (text: string, context: AssistantVoiceContext | null) => Promise<void>;
    available?: boolean;
    shortcutOnly?: boolean;
  } = $props();
  let open = $state(false);
  let context = $state<AssistantVoiceContext | null>(null);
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
  export function start(lastActive = false) {
    if (open) return;
    restoreSource = captureSource();
    context = captureContext();
    if (context) context = { ...context, lastActive };
    text = '';
    error = '';
    sent = false;
    sendWhenReady = false;
    open = true;
    void tick().then(() => {
      if (open) reviewInput?.focus({ preventScroll: true });
    });
    if (available) listen();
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
      if (!(await validateContext(context))) {
        error = m.bench_voice_text2();
        return;
      }
      await send(request.trim(), context);
      // Words spoken during the send belong to the next request.
      if (text.startsWith(request)) text = text.slice(request.length).trimStart();
      sent = true;
    } catch {
      error = m.bench_voice_text3();
    } finally {
      sending = false;
    }
    // The send showed the Assistant in another window: do not listen behind it.
    if (sent && document.hidden) cancel();
    else if (open && handsFree) listen();
  }
  onMount(() =>
    // eslint-disable-next-line intent/no-component-async-data-fetch -- installs a transient native event listener, not domain data
    installAssistantVoiceShortcut(start, (key, unavailable) => {
      if (open && shortcut) return;
      shortcut = key;
      if (unavailable) shortcutError = m.dock_shortcut_unavailable();
    }),
  );
  onDestroy(() => recording.cancel());
</script>

<svelte:window
  onkeydown={(event) => {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }}
/>
{#if !shortcutOnly}
  <Button
    variant="ghost"
    size="icon-compact"
    onmousedown={(event) => {
      // Keep the editor selection intact until start captures it on click.
      if (
        event.button === 0 &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement.isContentEditable
      )
        event.preventDefault();
    }}
    onclick={() => start()}
    aria-label={m.bench_voice_text9()}
    title={m.bench_voice_text9()}><Fa icon={faMicrophone} /></Button
  >
{/if}
{#if open}
  <section aria-label={m.bench_voice_text9()} class="assistant-voice">
    <p class="break-words" aria-live="polite">
      {context?.lastActive ? m.bench_voice_text4() : m.bench_voice_text5()}
      {context?.label ?? m.bench_voice_text6()}
    </p>
    <div class="flex flex-wrap gap-2">
      {#if currentContext}
        <Button
          disabled={sending}
          onclick={() => {
            const next = currentContext?.();
            if (!next) {
              error = m.bench_voice_text2();
              return;
            }
            context = next;
            error = '';
          }}>{m.bench_voice_retarget()}</Button
        >
      {/if}
      {#if context}
        <Button
          onclick={() => {
            context = null;
            error = '';
          }}
          disabled={sending}>{m.bench_voice_text10()}</Button
        >
      {/if}
    </div>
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
    {:else if !available}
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
    inset: auto 16px 48px auto;
    width: min(420px, calc(100vw - 32px));
    max-height: calc(100vh - 64px);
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
