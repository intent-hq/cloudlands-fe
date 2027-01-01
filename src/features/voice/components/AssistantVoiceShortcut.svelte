<script lang="ts">
  import { m } from '$shared/paraglide/messages.js';
  import { shortcutFromKeyboardEvent } from '$shared/keyboard-shortcut-bindings';
  import { dockShortcutAccelerator } from '$shared/dock-shortcut-settings';
  import { formatShortcut } from '$lib/utils/shortcuts';
  import { Button } from '$lib/components/patterns/settings/custom-controls';
  import { ShortcutChip } from '$lib/components/ui/kbd';
  import { saveAssistantShortcut } from '../assistant-voice-service';

  let { accelerator = $bindable(), error = $bindable() }: { accelerator: string; error: string } =
    $props();

  const isMac = navigator.platform.toUpperCase().includes('MAC');
  let capturing = $state(false);
  let saving = $state(false);
  const keys = $derived(
    formatShortcut(
      accelerator.replace(/^(CommandOrControl|CmdOrCtrl)/i, 'mod').replace('Command', 'cmd'),
    ),
  );

  async function save(next: string | null) {
    capturing = false;
    saving = true;
    try {
      // eslint-disable-next-line intent/no-component-async-data-fetch -- transient native shortcut preference; no daemon domain data
      const result = await saveAssistantShortcut(next);
      error = result.error
        ? m.settings_keyboardShortcuts_dockUnavailable_error()
        : result.available
          ? ''
          : m.bench_voice_text0();
      if (!error) accelerator = next ?? '';
    } catch {
      error = m.bench_voice_text1();
    } finally {
      saving = false;
    }
  }

  function capture(event: KeyboardEvent) {
    if (!capturing || event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      capturing = false;
      return;
    }
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    if (plain && (event.key === 'Backspace' || event.key === 'Delete')) return void save(null);
    const pressed = shortcutFromKeyboardEvent(event, isMac);
    if (!pressed) return;
    const next = dockShortcutAccelerator(pressed, isMac ? 'darwin' : 'other');
    if (next) void save(next);
    else error = m.settings_keyboardShortcuts_dockInvalid_error();
  }
</script>

<Button
  variant="ghost"
  size="xs"
  disabled={saving}
  aria-label={keys && !capturing ? `${m.bench_voice_text15()} ${keys}` : undefined}
  onclick={() => {
    capturing = true;
    error = '';
  }}
  onblur={() => (capturing = false)}
  onkeydown={capture}
>
  {#if capturing}
    {m.settings_keyboardShortcuts_capture_placeholder()}
  {:else if keys}
    <ShortcutChip>{keys}</ShortcutChip>
  {:else}
    {m.bench_voice_text15()}
  {/if}
</Button>
