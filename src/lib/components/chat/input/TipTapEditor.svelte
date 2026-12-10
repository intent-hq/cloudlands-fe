<script lang="ts">
  import { getOwnedPopupContext } from '$lib/components/ui/owned-popup-context';
  /* eslint-disable max-lines */
  import { onMount, onDestroy, mount, unmount, untrack } from 'svelte';
  import { readMentionChip } from '$lib/services/mentions/chip';
  import { isTextEntryTarget } from '$lib/utils/text-entry';
  import { Popover } from 'bits-ui';

  import {
    createDocument,
    Editor,
    getTextBetween,
    getTextSerializersFromSchema,
  } from '@tiptap/core';
  import { PluginKey, TextSelection } from '@tiptap/pm/state';
  import StarterKit from '@tiptap/starter-kit';
  import Placeholder from '@tiptap/extension-placeholder';
  import Mention from '@tiptap/extension-mention';
  import Image from '@tiptap/extension-image';
  import { NoteVideo } from '$lib/components/tiptap/NoteVideo';
  import {
    ContextMention,
    type ContextMentionAttributes,
  } from '$lib/components/tiptap/ContextMention';
  import { PasteChip } from '$lib/components/tiptap/PasteChip';
  import { ScreenReference } from '$lib/components/tiptap/ScreenReference';
  import type {
    EditorScreenReference,
    DockEvidenceInsertion,
    DockInsertionPart,
    DockReferenceEdit,
  } from '$shared/dock-evidence';
  import { ScreenInterimExtension, screenInterimKey } from './screen-interim-extension';
  import {
    hydrateScreenReferences,
    hydrateScreenTokens,
    synchronizeScreenReferences,
    screenReferenceEdit,
    insertScreenEvidence,
    SCREEN_EVIDENCE_INSERTION,
    SCREEN_REFERENCE_SYNC,
  } from './screen-reference-editor';
  import { SkillCommand } from '$lib/components/tiptap/SkillCommand';
  import { createLogger } from '$lib/utils/client-logger';
  import { m } from '$shared/paraglide/messages.js';
  import type { ContextItem } from './context-api';
  import { isFileDragEvent, isFilePasteEvent } from '$lib/utils/drop-guard';
  import MentionHoverPreview from './MentionHoverPreview.svelte';
  import { createMentionSuggestionRenderer } from './mention-suggestion-renderer';
  import { getMentionSystem, type SearchContext } from '$lib/services/mentions';
  import type { Workspace } from '$shared/types';
  import { toPromptToken } from '$lib/services/mentions/registry';
  import { mentionChipDisplayLabel } from '$lib/utils/note-mention-label';
  import { storeNoteTitleLookup } from '$lib/utils/store-note-title-lookup';
  import { noteUrl } from '$shared/constants/intent-links';
  import { createIntentLink } from '$lib/utils/tiptap-link-extension';
  import { Slice, Fragment } from '@tiptap/pm/model';
  import {
    plainTextToEditorHTML,
    serializeEditorText,
    isPlainSingleParagraphHtml,
    pastedTextToParagraphNodes,
  } from './editor-text-serialization';
  import {
    TrailingHintExtension,
    trailingHintPluginKey,
    type TrailingHint,
  } from './trailing-hint-extension';
  import SlashSkillSuggestionList from './SlashSkillSuggestionList.svelte';
  import {
    AUTOCOMPLETE_GHOST_ACCEPTED,
    AutocompleteGhostExtension,
    getAutocompleteGhost,
    handleAutocompleteGhostKeyDown,
    isCaretAtDocEnd,
    setAutocompleteGhost,
  } from './autocomplete-ghost-extension';
  import { AutocompleteController } from '$features/autocomplete/utils/autocomplete-controller';
  import { requestAutocompletion } from '$features/autocomplete/autocomplete-client';
  import {
    findSlashCommandContext,
    rankSlashBuiltins,
    rankSlashSkills,
    withoutShadowedSkills,
    type SlashBuiltinCommand,
    type SlashCommandContext,
  } from './slash-skill-command';
  import type { SkillInfo } from '$store/renderer/slices/skills/skills-types';
  import { getEffectiveShortcut } from '$lib/utils/effective-shortcuts';
  import { matchesShortcut, type ShortcutId } from '$lib/utils/shortcut-bindings';
  import { pushEscapeLayer } from '$lib/utils/escapeLayers';

  /** Represents an inline image in the editor content */
  export interface InlineImage {
    src: string; // data URL
    alt?: string;
  }

  // Extend Mention to parse our span[data-mention] chips back into nodes
  const MentionFromSpan = Mention.extend({
    parseHTML() {
      return [
        {
          tag: 'span[data-mention]',
          getAttrs: (el: HTMLElement) => {
            // Extract all attributes from the HTML element
            const metaRaw = el.getAttribute('data-meta');
            let meta = {};
            if (metaRaw) {
              try {
                meta = JSON.parse(metaRaw);
              } catch {
                meta = {};
              }
            }
            const attrs = {
              id: el.getAttribute('data-id') || el.textContent?.replace(/^@/, '') || null,
              label: el.getAttribute('data-label') || el.textContent?.replace(/^@/, '') || null,
              type: el.getAttribute('data-type') || 'file',
              uri: el.getAttribute('data-uri') || '',
              meta,
            };
            return attrs;
          },
        },
      ];
    },
    addAttributes() {
      return {
        id: {
          default: null,
          parseHTML: (el: any) =>
            el.getAttribute?.('data-id') || el.textContent?.replace(/^@/, '') || null,
          renderHTML: (attrs: any) => (attrs.id ? { 'data-id': attrs.id } : {}),
        },
        label: {
          default: null,
          parseHTML: (el: any) =>
            el.getAttribute?.('data-label') || el.textContent?.replace(/^@/, '') || null,
          renderHTML: (attrs: any) => (attrs.label ? { 'data-label': attrs.label } : {}),
        },
        type: {
          default: 'file',
          parseHTML: (el: any) => el.getAttribute?.('data-type') || 'file',
          renderHTML: (attrs: any) => ({ 'data-type': attrs.type || 'file' }),
        },
        uri: {
          default: '',
          parseHTML: (el: any) => el.getAttribute?.('data-uri') || '',
          renderHTML: (attrs: any) => (attrs.uri ? { 'data-uri': attrs.uri } : {}),
        },
        meta: {
          default: {},
          parseHTML: (el: any) => {
            const raw = el.getAttribute?.('data-meta');
            if (!raw) return {};
            try {
              return JSON.parse(raw);
            } catch {
              return {};
            }
          },
          renderHTML: (attrs: any) => ({ 'data-meta': JSON.stringify(attrs.meta || {}) }),
        },
      } as any;
    },
  });

  const logger = createLogger('TipTapEditor');
  const mentionSystem = getMentionSystem();

  interface Props {
    value?: string;
    ariaLabel?: string;
    placeholder?: string;
    /**
     * Opt-in: follow later `placeholder` changes (state-dependent hints). By
     * default the placeholder is fixed when the editor is created.
     */
    reactivePlaceholder?: boolean;
    class?: string;
    disabled?: boolean;
    editableWhileDisabled?: boolean;
    /**
     * Transient lock (e.g. an in-flight draft restore): rejects focus/typing
     * without the `disabled` styling path, so the placeholder stays visible.
     */
    inputLocked?: boolean;
    workspace?: Workspace;
    repoPath?: string;
    editorClassName?: string;
    autoFocus?: boolean;
    /** `programmatic`: a screen-reference sync (renumber/removal), not a user edit. */
    onUpdate?: (content: string, change?: { programmatic: boolean }) => void;
    onSubmit?: () => void;
    onForceSubmit?: () => void; // ⌘Enter - interrupt streaming and send immediately
    onEscape?: () => void; // Escape key - for cancel in edit mode
    onHistoryPrev?: () => string | null; // Arrow up - get previous history item
    onHistoryNext?: () => string | null; // Arrow down - get next history item
    onMentionStart?: (query: string) => void;
    onMentionSelect?: (item: any) => void;
    onSelectionChange?: (selectedText: string | null) => void;
    contextItems?: ContextItem[];
    trailingHint?: TrailingHint | null;
    /**
     * Composer autocomplete (ghost text): returns the conversation context for
     * `input.autocomplete`. `null`/absent turns suggestions off.
     */
    autocompleteContext?: (() => string) | null;
    skills?: readonly SkillInfo[];
    skillsLoading?: boolean;
    skillsError?: string | null;
    onSkillsRetry?: () => void;
    /** Built-in commands listed above skills when the slash token starts the prompt. */
    slashCommands?: readonly SlashBuiltinCommand[];
    /** A remote agent's `/` menu: shown when its machine offers nothing. */
    slashEmptyLabel?: string;
    /** A remote agent's `/` menu: a muted row under the list. */
    slashNotice?: string;
    /** The tooltip of a `/name` chip its machine lacks; `undefined` when it has it. */
    unavailableSkillTitle?: (name: string) => string | undefined;
    screenReferences?: readonly EditorScreenReference[];
    screenInsertions?: readonly DockEvidenceInsertion[];
    screenInterim?: readonly DockInsertionPart[];
    /** Dictation is live: its words keep landing at one speech point captured at the start. */
    screenSpeechActive?: boolean;
    onScreenInsertionApplied?: (id: string, text: string) => void;
    onCompositionChange?: (composing: boolean) => void;
    onUserTextInput?: () => void;
    /** A user edit deleted or brought back reference chips (marks follow their chips). */
    onScreenReferencesEdited?: (edit: DockReferenceEdit) => void;
    minHeight?: number;
    maxHeight?: number;
  }

  let {
    value = '',
    ariaLabel = m.chat_richInput_editor_ariaLabel(),
    placeholder = m.chat_richInput_askAnything_placeholder(),
    reactivePlaceholder = false,
    disabled = false,
    editableWhileDisabled = false,
    inputLocked = false,
    class: className = '',
    editorClassName = '',
    workspace,
    repoPath,
    autoFocus = false,
    onUpdate,
    onSubmit,
    onForceSubmit,
    onEscape,
    onHistoryPrev,
    onHistoryNext,
    onMentionStart,
    onMentionSelect,
    onSelectionChange,

    contextItems: _contextItems = [],
    trailingHint = null,
    autocompleteContext = null,
    skills = [],
    skillsLoading = false,
    skillsError = null,
    onSkillsRetry,
    slashCommands = [],
    slashEmptyLabel,
    slashNotice,
    unavailableSkillTitle,
    screenReferences,
    screenInsertions = [],
    screenInterim = [],
    screenSpeechActive = false,
    onScreenInsertionApplied,
    onCompositionChange,
    onUserTextInput,
    onScreenReferencesEdited,
    minHeight = 80,
    maxHeight = 300,
  }: Props = $props();

  // `inputLocked` is an editability-only lock — it never routes through the
  // `disabled` styling, so the placeholder keeps rendering while it is on.
  const popupOwner = getOwnedPopupContext();
  let slashContent = $state<HTMLDivElement | null>(null);
  $effect(() => {
    if (!slashContent || !popupOwner) return;
    return popupOwner.register(slashContent, () => dismissSlashMenu());
  });
  const isEditable = $derived((!disabled || editableWhileDisabled) && !inputLocked);
  // Placeholder is configured with `showOnlyWhenEditable: false` for the lock,
  // which would otherwise also surface it in the plain-disabled state. The
  // extension options are fixed at editor creation, so suppression is CSS-side.
  const placeholderSuppressed = $derived(!isEditable && !inputLocked);

  let element = $state<HTMLDivElement>();
  let editor: Editor | null = $state(null);
  let composing = $state(false);
  const appliedScreenInsertions = new Set<string>();

  export function flushScreenEvidence(): boolean {
    const current = editor;
    if (!current || composing || current.view.composing) return false;
    if (!screenReferences) return true;
    synchronizeScreenReferences(current, screenReferences);
    // A restored draft's tokens may have arrived before its references: chip them now.
    hydrateScreenTokens(current, screenReferences);
    // One commit advances the draft revision. Let the controlled owner echo that
    // revision before attempting the next event in the queue.
    for (const insertion of screenInsertions.slice(0, 1)) {
      if (appliedScreenInsertions.has(insertion.id)) {
        if (!onScreenInsertionApplied) return false;
        onScreenInsertionApplied(insertion.id, serializeEditorText(current));
        continue;
      }
      const speechPoint = screenInterimKey.getState(current.state)?.anchor;
      if (
        !onScreenInsertionApplied ||
        !insertScreenEvidence(current, insertion, screenReferences, speechPoint)
      )
        return false;
      appliedScreenInsertions.add(insertion.id);
      onScreenInsertionApplied(insertion.id, serializeEditorText(current));
    }
    return screenInsertions.length <= 1;
  }

  // Placeholder decorations redraw only on a transaction; nudge one when the hint changes.
  $effect(() => {
    void placeholder;
    const current = editor;
    if (!reactivePlaceholder || !current || current.isDestroyed) return;
    untrack(() => current.view.dispatch(current.state.tr.setMeta('placeholder-refresh', true)));
  });
  $effect(() => {
    void screenReferences;
    void screenInsertions;
    if (!editor || composing || !isEditable) return;
    untrack(() => flushScreenEvidence());
  });
  $effect(() => {
    const current = editor;
    const parts = screenInterim;
    const references = screenReferences;
    // The speech point lives while dictation runs or its words are still landing.
    const keepPoint = screenSpeechActive || screenInsertions.length > 0;
    if (!current || !references || composing || current.view.composing) return;
    untrack(() => {
      const previous = screenInterimKey.getState(current.state);
      const tr = current.state.tr.setMeta(
        screenInterimKey,
        parts.length || keepPoint
          ? {
              parts,
              references,
              anchor: previous?.anchor ?? current.state.selection.from,
              ariaLabel: m.hardwareConsole_ptt_listening_label(),
            }
          : null,
      );
      // Keep the caret (just after the live words) in view as they grow.
      current.view.dispatch(parts.length ? tr.scrollIntoView() : tr);
      // "Before" and "after" the live words are the same document position, so the
      // editor keeps whichever DOM caret it had. Draw it after the words explicitly.
      const live = current.view.dom.querySelector('[data-screen-interim]');
      const { selection } = current.state;
      if (
        live?.parentNode &&
        current.view.hasFocus() &&
        selection.empty &&
        selection.from === screenInterimKey.getState(current.state)?.anchor
      ) {
        const index = Array.prototype.indexOf.call(live.parentNode.childNodes, live);
        window.getSelection()?.collapse(live.parentNode, index + 1);
      }
    });
  });
  let hoverPreview: any = null;
  let hoverPreviewContainer: HTMLDivElement | null = null;
  let unregisterHoverPreview: (() => void) | undefined;
  function closeOwnedHoverPreview(): void {
    unregisterHoverPreview?.();
    unregisterHoverPreview = undefined;
    if (hoverPreview) unmount(hoverPreview);
    hoverPreviewContainer?.remove();
    hoverPreview = null;
    hoverPreviewContainer = null;
  }
  let isClearing = false;
  $effect(() => {
    if (editor) editor.view.dom.setAttribute('aria-label', ariaLabel);
  });

  let editorFocused = $state(false);
  let slashContext = $state<SlashCommandContext | null>(null);
  let dismissedSlashContext = $state<string | null>(null);
  let dismissedSlashFrom = $state<number | null>(null);
  let slashSuggestionList: { onKeyDown: (props: { event: KeyboardEvent }) => boolean } | null =
    $state(null);
  const componentId = $props.id();
  const slashListboxId = `slash-skill-listbox-${componentId}`;
  let slashActiveOptionId = $state<string | undefined>();

  // The prompt text the active slash context was read from (built-ins need its start).
  let slashPromptText = $state('');
  const applicableCommands = $derived(
    slashContext ? rankSlashBuiltins(slashCommands, slashPromptText, slashContext) : [],
  );
  // A fully typed command (`/goal`) leaves the menu so Enter sends it at once;
  // it still shadows a same-named skill.
  const filteredCommands = $derived(
    applicableCommands.filter((command) => command.name !== slashContext?.query),
  );
  const filteredSkills = $derived(
    slashContext
      ? rankSlashSkills(withoutShadowedSkills(skills, applicableCommands), slashContext.query)
      : [],
  );
  const slashContextKey = $derived(
    slashContext ? `${slashContext.from}:${slashContext.to}:${slashContext.query}` : null,
  );
  const slashMenuOpen = $derived(
    editorFocused &&
      slashContext !== null &&
      slashContextKey !== dismissedSlashContext &&
      slashContext.from !== dismissedSlashFrom &&
      (filteredCommands.length > 0 ||
        filteredSkills.length > 0 ||
        (slashEmptyLabel !== undefined && slashContext.query === '' && !skillsLoading)) &&
      isEditable,
  );

  // A remote agent's machine may lack a `/name` chip's skill: mark it (it
  // still sends) with the reason as its tooltip.
  $effect(() => {
    const activeEditor = editor;
    const root = element;
    const title = unavailableSkillTitle;
    if (!activeEditor || !root) return;
    const mark = () => {
      for (const chip of root.querySelectorAll<HTMLElement>('[data-type="skill-command"]')) {
        const reason = title?.(chip.dataset.skillName ?? '');
        chip.classList.toggle('skill-command-chip--unavailable', reason !== undefined);
        if (reason) chip.title = reason;
        else chip.removeAttribute('title');
      }
    };
    mark();
    activeEditor.on('update', mark);
    return () => {
      activeEditor.off('update', mark);
    };
  });

  $effect(() => {
    if (!slashMenuOpen) return;
    return pushEscapeLayer(dismissSlashMenu);
  });

  // Slash detection reads the doc through a dedicated serialization that
  // renders the paste chip as a single-space token boundary, so pasted chip
  // content can never form a slash token. Submit serialization
  // (serializeEditorText) is unaffected and still carries the full content.
  function slashDetectionSerializers(activeEditor: Editor) {
    return {
      ...getTextSerializersFromSchema(activeEditor.schema),
      hardBreak: () => '\n',
      pasteChip: () => ' ',
    };
  }

  function slashDetectionText(activeEditor: Editor, to: number): string {
    const text = getTextBetween(
      activeEditor.state.doc,
      { from: 0, to },
      { blockSeparator: '\n\n', textSerializers: slashDetectionSerializers(activeEditor) },
    );
    return text.replace(/\u00A0/g, ' ');
  }

  function slashPrompt(activeEditor: Editor): string {
    return slashDetectionText(activeEditor, activeEditor.state.doc.content.size);
  }

  function slashTextBeforeCursor(activeEditor: Editor): string {
    return slashDetectionText(activeEditor, activeEditor.state.selection.from);
  }

  function refreshSlashContext(activeEditor: Editor, options?: { dismissNewContext?: boolean }) {
    const prompt = slashPrompt(activeEditor);
    const nextContext = findSlashCommandContext(prompt, slashTextBeforeCursor(activeEditor).length);
    if (!nextContext || nextContext.from !== slashContext?.from) {
      dismissedSlashContext = null;
      dismissedSlashFrom = null;
    }
    slashPromptText = prompt;
    slashContext = nextContext;
    if (nextContext && options?.dismissNewContext) dismissedSlashContext = slashContextKey;
  }

  function dismissSlashMenu() {
    dismissedSlashFrom = slashContext?.from ?? null;
  }

  function preserveEditorFocus(event: Event) {
    event.preventDefault();
  }

  function selectSlashSkill(skill: SkillInfo) {
    if (!editor || !slashContext) return;
    // Same serialization as refreshSlashContext so the offsets line up.
    const prompt = slashPrompt(editor);
    const cursorOffset = slashTextBeforeCursor(editor).length;
    const range = {
      from: editor.state.selection.from - slashContext.query.length - 1,
      to: editor.state.selection.from + slashContext.to - cursorOffset,
    };
    const needsSpace =
      slashContext.to === prompt.length || !/^\s/u.test(prompt.slice(slashContext.to));
    const content = [
      { type: 'skillCommand', attrs: { name: skill.name } },
      ...(needsSpace ? [{ type: 'text', text: ' ' }] : []),
    ];
    editor
      .chain()
      .focus()
      .insertContentAt(range, content)
      .setTextSelection(range.from + 2)
      .run();
  }

  function selectSlashCommand(command: SlashBuiltinCommand) {
    if (!editor || !slashContext) return;
    // Same serialization as refreshSlashContext so the offsets line up.
    const prompt = slashPrompt(editor);
    const cursorOffset = slashTextBeforeCursor(editor).length;
    const range = {
      from: editor.state.selection.from - slashContext.query.length - 1,
      to: editor.state.selection.from + slashContext.to - cursorOffset,
    };
    const needsSpace =
      slashContext.to === prompt.length || !/^\s/u.test(prompt.slice(slashContext.to));
    const text = `/${command.name}`;
    // Plain text, not a skill chip: the daemon reads the leading token.
    editor
      .chain()
      .focus()
      .insertContentAt(range, { type: 'text', text: needsSpace ? `${text} ` : text })
      .setTextSelection(range.from + text.length + 1)
      .run();
  }

  function editorHTML(text: string): string {
    const html = plainTextToEditorHTML(
      text,
      skills.map((skill) => skill.name),
    );
    return screenReferences ? hydrateScreenReferences(html, screenReferences) : html;
  }

  // Composer autocomplete: request scheduling lives in the controller, the
  // ghost itself in the ProseMirror plugin (autocomplete-ghost-extension.ts).
  const autocomplete = new AutocompleteController({
    readSnapshot: () => {
      const current = editor;
      if (!current || current.isDestroyed || !autocompleteContext || !isEditable) return null;
      if (!editorFocused) return null;
      return {
        text: serializeEditorText(current),
        caretAtEnd: isCaretAtDocEnd(current.state),
        composing: composing || current.view.composing,
        menuOpen:
          slashMenuOpen || mentionSuggestion.pluginKey.getState(current.state)?.active === true,
      };
    },
    readContext: () => autocompleteContext?.() ?? '',
    request: requestAutocompletion,
    showGhost: (ghost) => {
      if (editor && !editor.isDestroyed) setAutocompleteGhost(editor.view, ghost);
    },
  });

  function clearAutocomplete() {
    autocomplete.cancel();
    if (editor && !editor.isDestroyed && getAutocompleteGhost(editor.state)) {
      setAutocompleteGhost(editor.view, null);
    }
  }

  /** After a user edit: a live (consumed) ghost needs no request; otherwise ask again. */
  function afterAutocompleteEdit(current: Editor, accepted: boolean) {
    if (accepted || getAutocompleteGhost(current.state)) autocomplete.cancel();
    else autocomplete.schedule();
  }

  $effect(() => {
    if (!autocompleteContext || !isEditable) untrack(clearAutocomplete);
  });

  /** Show (or clear with `null`) a ghost suggestion directly, e.g. in previews. */
  export function showAutocompleteSuggestion(ghost: string | null): void {
    autocomplete.cancel();
    if (editor && !editor.isDestroyed) setAutocompleteGhost(editor.view, ghost);
  }

  function handleSlashMenuKeyDown(event: KeyboardEvent): boolean {
    if (!slashMenuOpen || !slashSuggestionList) return false;
    const isPlainNavigationKey =
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      ['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key);
    if (event.key !== 'Escape' && !isPlainNavigationKey) return false;

    const handled = slashSuggestionList.onKeyDown({ event });
    if (handled) return true;

    // An open loading/error menu still owns plain Enter so `/` cannot
    // accidentally submit while the user is trying to select a command.
    if (event.key === 'Enter') {
      event.preventDefault();
      return true;
    }
    return false;
  }

  // Export method to insert @ symbol
  export function insertAtSymbol() {
    if (editor && editor.view) {
      editor.chain().focus().insertContent('@').run();
    }
  }

  // Export method to insert plain text at the current cursor position
  export function insertText(text: string): boolean {
    if (editor && editor.view) {
      editor.chain().focus().insertContent(text).run();
      return true;
    }
    return false;
  }

  /** Insert plain text at the cursor the way a paste does: one hard break per newline. */
  export function insertPlainText(text: string): boolean {
    if (inputLocked || !editor?.view) return false;
    const { state, dispatch } = editor.view;
    const paragraphs = pastedTextToParagraphNodes(state.schema, text);
    if (paragraphs.length === 0) return false;
    dispatch(
      state.tr.replaceSelection(new Slice(Fragment.from(paragraphs), 1, 1)).scrollIntoView(),
    );
    editor.view.focus();
    return true;
  }

  /** Append plain text at the end of the composer (separated by a blank line when non-empty) and focus at the end. */
  export function appendPlainText(text: string): boolean {
    if (inputLocked || !editor?.view) return false;
    const { state, dispatch } = editor.view;
    const existingText = serializeEditorText(editor);
    let hasRichAtom = false;
    state.doc.descendants((node) => {
      if (node.isAtom && !node.isText && node.type.name !== 'hardBreak') {
        hasRichAtom = true;
        return false;
      }
      return true;
    });

    if (existingText.trim().length === 0 && !hasRichAtom) {
      const paragraphs = pastedTextToParagraphNodes(state.schema, text);
      if (paragraphs.length === 0) return false;
      const tr = state.tr.replaceWith(0, state.doc.content.size, paragraphs);
      tr.setSelection(TextSelection.atEnd(tr.doc));
      dispatch(tr.scrollIntoView());
      editor.view.focus();
      return true;
    }

    const separator = existingText.endsWith('\n\n')
      ? ''
      : existingText.endsWith('\n')
        ? '\n'
        : '\n\n';
    const paragraphs = pastedTextToParagraphNodes(state.schema, `${separator}${text}`);
    if (paragraphs.length === 0) return false;
    const tr = state.tr.setSelection(TextSelection.atEnd(state.doc));
    tr.replaceSelection(new Slice(Fragment.from(paragraphs), 1, 1));
    tr.setSelection(TextSelection.atEnd(tr.doc));
    dispatch(tr.scrollIntoView());
    editor.view.focus();
    return true;
  }

  // Export focus method for parent components
  export function focus(): boolean {
    if (inputLocked) return false;
    if (editor && editor.view) {
      try {
        if (editor.view.hasFocus()) return true;
        const focusEditor = editor;
        const focusOwner = document.activeElement;
        // Tiptap's focus command queues an unguarded animation frame. Apply
        // focus here instead so a newer Find/editor interaction wins even
        // when it happens after the parent's reveal check (#6395).
        requestAnimationFrame(() => {
          if (editor !== focusEditor || focusEditor.isDestroyed || inputLocked) return;
          // Native caret movement can precede ProseMirror's selectionchange.
          // Re-focusing an editor the user already entered would restore stale selection.
          if (focusEditor.view.hasFocus()) return;
          const activeElement = document.activeElement;
          if (
            activeElement !== focusOwner &&
            activeElement instanceof HTMLElement &&
            isTextEntryTarget(activeElement) &&
            !focusEditor.view.dom.contains(activeElement)
          ) {
            return;
          }
          focusEditor.view.focus();
          focusEditor.commands.scrollIntoView();
        });
        if (typeof editor.view.hasFocus === 'function') {
          return editor.view.hasFocus();
        }
        return true;
      } catch (e) {
        // Silently ignore if editor is not ready
        logger.debug('[TipTapEditor] Editor not ready for focus:', e);
      }
    }
    return false;
  }

  // Focus at the end of the content
  export function focusEnd(): boolean {
    if (inputLocked) return false;
    if (editor && editor.view) {
      try {
        editor.chain().focus('end').run();
        return true;
      } catch (e) {
        logger.debug('[TipTapEditor] Editor not ready for focusEnd:', e);
      }
    }
    return false;
  }

  // Focus and select all content
  export function focusAndSelectAll(): boolean {
    if (inputLocked) return false;
    if (editor && editor.view) {
      try {
        editor.chain().focus().selectAll().run();
        return true;
      } catch (e) {
        logger.debug('[TipTapEditor] Editor not ready for focusAndSelectAll:', e);
      }
    }
    return false;
  }

  // Export HTML getter and clear method for parent components
  export function getHTML() {
    try {
      return editor?.getHTML?.() ?? '';
    } catch (error) {
      logger.error('[TipTapEditor] Error getting HTML:', error);
      // Return the text content as fallback if HTML serialization fails
      return editor?.getText?.() ?? '';
    }
  }
  export function clear() {
    if (editor) {
      isClearing = true;
      editor.commands.clearContent(true);
      isClearing = false;
    }
  }

  /**
   * Set the editor content programmatically without changing DOM focus.
   * Callers that represent an explicit user focus action must call focus()
   * separately after updating the content.
   * @param text - The text content to set
   */
  export async function setContent(text: string) {
    if (!editor) return;
    const html = editorHTML(text || '');
    // Replacing a document with an identical one would only collapse the
    // user's selection (e.g. a deferred draft hydration echo,
    // intent-hq/intent#7479). Compare whole documents, not serialized text,
    // so rich-only differences (images, links, chips) still get replaced.
    if (createDocument(html, editor.schema).eq(editor.state.doc)) return;
    editor
      .chain()
      .command(({ tr }) => {
        tr.setMeta('external-update', true);
        return true;
      })
      .setContent(html)
      .run();
  }

  /**
   * Insert an image inline at the current cursor position
   * @param dataUrl - Base64 data URL of the image
   * @param alt - Optional alt text for the image
   */
  export function insertImage(dataUrl: string, alt?: string) {
    if (editor && editor.view) {
      editor
        .chain()
        .focus()
        .setImage({ src: dataUrl, alt: alt || '' })
        .createParagraphNear()
        .focus()
        .run();
    }
  }

  /**
   * Extract all inline images from the editor content
   * Returns array of images with their data URLs and optional alt text
   */
  export function getInlineImages(): InlineImage[] {
    if (!editor) {
      logger.warn('TipTapEditor: getInlineImages called but editor is not initialized');
      return [];
    }

    const images: InlineImage[] = [];
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'image') {
        const src = node.attrs.src;
        // Only include data URLs (inline images), not external URLs
        if (src && src.startsWith('data:')) {
          images.push({
            src,
            alt: node.attrs.alt || undefined,
          });
        }
      }
      return true; // Continue traversing
    });

    logger.debug('TipTapEditor: Extracted inline images', {
      imageCount: images.length,
      imageSources: images.map((img) => ({
        alt: img.alt,
        srcLength: img.src?.length || 0,
      })),
    });

    return images;
  }

  /**
   * Get text content without images (for the message text)
   * Images are extracted separately via getInlineImages()
   */
  export function getTextContent(): string {
    return serializeEditorText(editor);
  }

  /**
   * Insert a context mention (Linear issue, GitHub issue, etc.) at the current cursor position
   * @param attrs - The context mention attributes
   */
  export function insertContextMention(attrs: ContextMentionAttributes): boolean {
    logger.debug('TipTapEditor: insertContextMention called', {
      hasEditor: !!editor,
      hasEditorView: !!editor?.view,
      attrs: { itemType: attrs.itemType, identifier: attrs.identifier, title: attrs.title },
    });
    if (editor && editor.view) {
      const result = editor.chain().focus().insertContextMention(attrs).run();
      logger.debug('TipTapEditor: insertContextMention result', { result });
      return result;
    }
    logger.warn('TipTapEditor: insertContextMention failed - no editor');
    return false;
  }

  /**
   * Insert a mention (file, note, folder, etc.) at the current cursor position
   * @param attrs - The mention attributes (id, label, type, uri, meta)
   */
  export function insertMention(attrs: {
    id: string;
    label: string;
    type: string;
    uri: string;
    meta?: Record<string, unknown>;
  }): boolean {
    if (!editor || !editor.view) {
      logger.warn('TipTapEditor: insertMention called but editor is not initialized');
      return false;
    }

    try {
      editor
        .chain()
        .focus()
        .insertContent({
          type: 'mention',
          attrs: {
            id: attrs.id,
            label: attrs.label,
            type: attrs.type,
            uri: attrs.uri,
            meta: attrs.meta || {},
          },
        })
        .insertContent(' ') // Add a space after the mention
        .run();
      return true;
    } catch (e) {
      logger.error('TipTapEditor: insertMention failed', e);
      return false;
    }
  }

  /** Represents a file/folder/note mention in the editor content */
  export interface MentionData {
    id: string;
    label: string;
    type: string; // 'file', 'folder', 'note', etc.
    uri: string;
    meta?: Record<string, unknown>;
  }

  /**
   * Extract all regular mentions from the editor content
   * Returns array of mention data for files, folders, notes, etc.
   */
  export function getMentions(): MentionData[] {
    if (!editor) {
      logger.warn('TipTapEditor: getMentions called but editor is not initialized');
      return [];
    }

    const mentions: MentionData[] = [];
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'mention') {
        mentions.push({
          id: node.attrs.id,
          label: node.attrs.label,
          type: node.attrs.type || 'file',
          uri: node.attrs.uri || '',
          meta: node.attrs.meta || {},
        });
      }
      return true; // Continue traversing
    });

    logger.debug('TipTapEditor: Extracted mentions', {
      mentionCount: mentions.length,
      types: mentions.map((m) => m.type),
    });

    return mentions;
  }

  /**
   * Extract all context mentions from the editor content
   * Returns array of context mention attributes for Linear issues, GitHub issues, etc.
   */
  export function getContextMentions(): ContextMentionAttributes[] {
    if (!editor) {
      logger.warn('TipTapEditor: getContextMentions called but editor is not initialized');
      return [];
    }

    const mentions: ContextMentionAttributes[] = [];
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'contextMention') {
        const attrs = node.attrs as ContextMentionAttributes;
        mentions.push({
          itemType: attrs.itemType,
          provider: attrs.provider,
          title: attrs.title,
          url: attrs.url,
          identifier: attrs.identifier,
          contextId: attrs.contextId,
          description: attrs.description,
          metadata: attrs.metadata,
        });
      }
      return true; // Continue traversing
    });

    logger.debug('TipTapEditor: Extracted context mentions', {
      mentionCount: mentions.length,
    });

    return mentions;
  }

  // Create mention suggestion configuration
  const mentionSuggestion = {
    char: '@',
    pluginKey: new PluginKey('mention'),
    items: async ({ query }: { query: string }) => {
      logger.debug('Mention query:', query);
      onMentionStart?.(query);

      // If no workspace but we have a repoPath, use async search with the repo context
      if (!workspace && repoPath) {
        logger.debug('No workspace but repoPath available, using async search:', repoPath);
        const context: SearchContext = {
          workspaceId: undefined,
          repoPath: repoPath,
          currentFile: undefined,
          currentNote: undefined,
          recentFiles: [],
        };
        try {
          const results = await mentionSystem.search(query, context);
          logger.debug('Mention search results from repoPath:', results.length);
          return results;
        } catch (error) {
          logger.error('Failed to search mentions with repoPath:', error);
          // Fall back to sync search with defaults
          const syncResults = mentionSystem.searchSync(query, context);
          logger.debug('Fallback sync search results:', syncResults.length);
          return syncResults;
        }
      }

      // If no workspace and no repoPath, return empty (no random defaults)
      if (!workspace) {
        logger.debug('No workspace and no repoPath - returning empty results');
        return [];
      }

      // Use the enhanced mention system for search with workspace context
      const context: SearchContext = {
        workspaceId: workspace.id,
        currentFile: undefined, // Could be set if we're editing a file
        currentNote: undefined, // Could be set if we're in a note
        recentFiles: [], // Could track recent files
      };

      try {
        const results = await mentionSystem.search(query, context);
        logger.debug('Mention search results:', results.length);
        return results;
      } catch (error) {
        logger.error('Failed to search mentions:', error);
        return [];
      }
    },

    render: () => {
      // Use the new renderer that handles updates more efficiently
      return createMentionSuggestionRenderer(popupOwner);
    },

    command: ({ editor, range, props }: any) => {
      // Insert the enhanced mention with all metadata
      const mentionAttrs = {
        id: props.id,
        label: props.label,
        type: props.type,
        uri: props.uri,
        meta: props.meta || {},
      };

      // Check if editor view is available before focusing
      if (editor.view) {
        editor
          .chain()
          .focus()
          .deleteRange(range)
          .insertContent({
            type: 'mention',
            attrs: mentionAttrs,
          })
          .run();
      }

      onMentionSelect?.(props);
    },
  };

  onMount(() => {
    let cancelled = false;
    (async () => {
      // Rehydrate any @-tokens (or bare filenames) into mention spans before creating the editor
      const initialHTML = editorHTML(value || '');
      if (cancelled) return;
      const editorElement = element;
      if (!editorElement) return;

      editor = new Editor({
        element: editorElement,
        extensions: [
          ...(screenReferences
            ? [
                ScreenReference.configure({ references: () => screenReferences ?? [] }),
                ScreenInterimExtension,
              ]
            : []),
          StarterKit.configure({
            heading: false,
            codeBlock: false,
            horizontalRule: false,
            // Disable link autodetection - StarterKit v3 includes Link with autolink
            // enabled by default, which incorrectly detects bare filenames like
            // "healthcheck.rs" or "claim.rs" as URLs (since .rs is a valid TLD)
            link: false,
            // Disable list formatting to make it more plaintext-like
            bulletList: false,
            orderedList: false,
            listItem: false,
            // Disable markdown formatting so special characters appear literally
            // The input should be raw text, not rendered markdown
            code: false, // backticks ` remain literal
            bold: false, // asterisks ** remain literal
            italic: false, // asterisks * and underscores _ remain literal
            strike: false, // tildes ~~ remain literal
            blockquote: false, // > remains literal
            // Disable the drop cursor - dropped files become attachments (via
            // SimpleRichInput's container-level drop handler), not inline
            // content, so the horizontal insertion line is misleading
            dropcursor: false,
          }),
          // Re-add Link extension with custom autolink filtering.
          // StarterKit v3's default Link autolinks aggressively — bare words like
          // "healthcheck.rs" get detected as URLs (.rs is Serbia's TLD) and the
          // link mark can propagate across spaces to swallow entire paragraphs.
          // shouldAutoLink ensures only URLs with an explicit protocol are autolinked.
          createIntentLink({
            openOnClick: false,
            linkOnPaste: true,
            shouldAutoLink: (url: string) => {
              // Only autolink URLs that have an explicit protocol
              // This prevents bare TLD matches like "healthcheck.rs" or "claim.rs"
              return /^https?:\/\//.test(url) || url.startsWith('intent://');
            },
            HTMLAttributes: {
              class: 'text-primary-ink underline',
            },
          }),
          Placeholder.configure({
            // A function is read on every redraw, so it sees the current prop.
            // Live dictation words count as content: the hint never sits under them.
            placeholder: reactivePlaceholder
              ? ({ editor: current }) =>
                  screenInterimKey.getState(current.state)?.parts.length ? '' : placeholder
              : placeholder,
            emptyEditorClass: 'is-editor-empty text-subtle',
            // `inputLocked` turns editability off; the placeholder must survive
            // it, otherwise a gated draft restore blanks the composer.
            showOnlyWhenEditable: false,
          }),
          Image.configure({
            inline: false,
            allowBase64: true,
            HTMLAttributes: {
              class: 'chat-inline-image',
            },
          }),
          NoteVideo.configure({ workspaceId: workspace?.id }),
          MentionFromSpan.configure({
            HTMLAttributes: {
              class: 'mention-chip',
            },
            suggestion: mentionSuggestion,
            renderHTML({ node }: any) {
              // Note chips show the note's live title; data-label and the
              // saved token keep the original.
              const displayLabel = mentionChipDisplayLabel(
                node.attrs,
                workspace?.id,
                storeNoteTitleLookup,
              );
              return [
                'span',
                {
                  'data-mention': 'true',
                  'data-type': node.attrs.type || 'file',
                  'data-uri': node.attrs.uri || '',
                  'data-meta': JSON.stringify(node.attrs.meta || {}),
                  'data-id': node.attrs.id,
                  'data-label': node.attrs.label,
                  class: 'mention-chip',
                  tabindex: '0',
                },
                displayLabel,
              ];
            },
            // Ensure mentions serialize to canonical @-tokens when extracting text
            renderText: ({ node }) => {
              const data = node.attrs || {};
              try {
                return toPromptToken({
                  type: data.type,
                  id: data.id,
                  label: data.label,
                  meta: data.meta,
                });
              } catch {
                // Fallback to @label if formatter not available
                return `@${data?.meta?.fullPath || data?.meta?.path || data?.label || data?.id || 'item'}`;
              }
            },
          }),
          // Context mentions for Linear issues, GitHub issues, Sentry issues, etc.
          // Extended with renderText to serialize mentions into the text content
          ContextMention.extend({
            renderText: ({ node }) => {
              const attrs = node.attrs || {};
              // Serialize all attributes as JSON, then base64 encode to avoid regex issues
              // with special characters like }] in descriptions
              const json = JSON.stringify({
                provider: attrs.provider || 'browser',
                identifier: attrs.identifier || '',
                title: attrs.title || '',
                url: attrs.url || '',
                description: attrs.description || '',
                metadata: attrs.metadata || '',
                itemType: attrs.itemType || '',
              });
              const encoded = btoa(unescape(encodeURIComponent(json)));
              // Format: @context[base64data]
              // This allows us to parse it back out and restore the full pill appearance
              return `@context[${encoded}]`;
            },
          }),
          // Paste chip for multi-line pasted text (5+ lines)
          PasteChip,
          SkillCommand,
          TrailingHintExtension,
          AutocompleteGhostExtension,
        ],
        content: initialHTML,
        editable: isEditable,
        // Disable the buggy 'delete' core extension that emits delete events.
        // It has a bug where it calls nodeAt(newStart - 1) without checking if newStart is 0,
        // causing "Position -1 outside of fragment" errors.
        enableCoreExtensions: {
          delete: false,
        },
        onCreate: ({ editor }) => {
          refreshSlashContext(editor);
          if (autoFocus) {
            // Defer the focus out of the mount flush: a synchronous focus()
            // here forces style/layout mid-flush. rAF still runs pre-paint,
            // so focus lands in the same frame without a forced reflow.
            requestAnimationFrame(() => {
              if (editor.isDestroyed) return;
              // Focus the DOM element directly with preventScroll to avoid scroll jank
              const editorElement = editor.view.dom as HTMLElement;
              editorElement?.focus({ preventScroll: true });
            });
          }
        },
        onTransaction: ({ transaction }) => {
          // Removing a chip does not emit mouseout. Include silent content updates
          // so its preview cannot survive a clear or describe a replacement chip.
          if (transaction.docChanged && hoverPreview && hoverPreviewContainer) {
            unmount(hoverPreview);
            unregisterHoverPreview?.();
            unregisterHoverPreview = undefined;
            hoverPreviewContainer.remove();
            hoverPreview = null;
            hoverPreviewContainer = null;
          }
        },
        onUpdate: ({ editor, transaction }) => {
          // Don't call onUpdate if this is an external update (from $effect) or if we're clearing
          if (
            transaction.getMeta('external-update') ||
            transaction.getMeta(SCREEN_EVIDENCE_INSERTION) ||
            isClearing
          ) {
            return;
          }
          const referenceEdit = onScreenReferencesEdited ? screenReferenceEdit(transaction) : null;
          if (referenceEdit) onScreenReferencesEdited?.(referenceEdit);
          const text = serializeEditorText(editor);
          // A paste must not pop the slash menu even when it leaves the cursor
          // in a "/"-leading token; typing afterwards changes the context key
          // and re-enables it.
          refreshSlashContext(editor, {
            dismissNewContext: transaction.getMeta('uiEvent') === 'paste',
          });
          if (transaction.getMeta(SCREEN_REFERENCE_SYNC)) onUpdate?.(text, { programmatic: true });
          else onUpdate?.(text);
          afterAutocompleteEdit(editor, transaction.getMeta(AUTOCOMPLETE_GHOST_ACCEPTED) === true);
        },
        onSelectionUpdate: ({ editor, transaction }) => {
          refreshSlashContext(editor, {
            dismissNewContext: transaction.getMeta('uiEvent') === 'paste',
          });
          // Get the selected text from the editor
          const { from, to, empty } = editor.state.selection;
          if (empty) {
            onSelectionChange?.(null);
          } else {
            const selectedText = editor.state.doc.textBetween(from, to, ' ');
            onSelectionChange?.(selectedText.trim() || null);
          }
        },
        // TipTap emits focus/blur synchronously from native DOM events, which
        // can fire mid-flush inside a Svelte reaction (e.g. an ancestor
        // flipping `inert` in a template expression blurs the focused editor).
        // untrack() the $state writes so the state_unsafe_mutation guard does
        // not reject that reentry.
        onFocus: ({ editor }) => {
          untrack(() => {
            editorFocused = true;
            refreshSlashContext(editor);
          });
        },
        onBlur: () => {
          untrack(() => {
            editorFocused = false;
          });
          clearAutocomplete();
        },
        editorProps: {
          handleDOMEvents: {
            compositionstart: () => {
              untrack(() => {
                composing = true;
              });
              onCompositionChange?.(true);
              return false;
            },
            compositionend: () => {
              // ProseMirror schedules its final DOM-observer flush after this handler.
              // A second microtask lets that transaction commit before inserting evidence.
              queueMicrotask(() => {
                queueMicrotask(() => {
                  if (!editor || editor.isDestroyed) return;
                  untrack(() => {
                    composing = false;
                  });
                  onCompositionChange?.(false);
                  flushScreenEvidence();
                });
              });
              return false;
            },
            beforeinput: () => {
              onUserTextInput?.();
              return false;
            },
          },
          attributes: {
            class: `tiptap-editor ${editorClassName}`,
            role: 'textbox',
            'aria-multiline': 'true',
            'aria-label': ariaLabel,
            autocomplete: 'off',
            spellcheck: 'false',
            autocorrect: 'off',
            autocapitalize: 'off',
          },
          handlePaste: (view, event) => {
            // Block ProseMirror's default handling for file-bearing pastes
            // (mirrors handleDrop below): a clipboard pairing the file with
            // text/html (browser "Copy image") would otherwise insert an
            // inline image node synchronously. Returning true (without
            // stopPropagation) lets the event bubble to the container-level
            // paste handler, which attaches the files as context items.
            if (isFilePasteEvent(event)) {
              return true;
            }
            const text = event.clipboardData?.getData('text/plain');
            if (text) {
              const normalizedText = text.replace(/\r\n?/g, '\n');
              const lines = normalizedText.split('\n');
              if (lines.length >= 5) {
                // Insert a paste chip node instead of raw text
                const { state, dispatch } = view;
                const node = state.schema.nodes.pasteChip.create({
                  content: normalizedText,
                  lineCount: lines.length,
                });
                // Mirror ProseMirror's own paste meta so slash detection can
                // tell this transaction came from a paste.
                const tr = state.tr.replaceSelectionWith(node).setMeta('uiEvent', 'paste');
                dispatch(tr);
                return true;
              }
              const html = event.clipboardData?.getData('text/html');
              if (html && isPlainSingleParagraphHtml(html, text)) {
                // A plain one-line copy (select all + copy on Linux) carries a
                // closed-paragraph HTML slice; insert it inline so repeated
                // pastes stay on one line.
                view.dispatch(
                  view.state.tr.insertText(text).scrollIntoView().setMeta('uiEvent', 'paste'),
                );
                return true;
              }
              if (/\r|\n/.test(text)) {
                // Multi-line paste below the chip threshold: insert following the
                // WYSIWYG convention (every \n → one hardBreak, no paragraph
                // splitting) instead of ProseMirror's default one-<p>-per-line,
                // which would serialize each single break as \n\n (#1151)
                const { state, dispatch } = view;
                const paragraphs = pastedTextToParagraphNodes(state.schema, text);
                if (paragraphs.length > 0) {
                  const slice = new Slice(Fragment.from(paragraphs), 1, 1);
                  dispatch(
                    state.tr.replaceSelection(slice).scrollIntoView().setMeta('uiEvent', 'paste'),
                  );
                  return true;
                }
              }
            }
            return false;
          },
          handleDrop: (_view, event) => {
            // Block ProseMirror's default handling for file drops so dropped
            // images are never inserted inline. Returning true (without
            // stopPropagation) lets the event bubble to SimpleRichInput's
            // container-level drop handler, which attaches the files as
            // context items. Text/content drags still use the default path.
            return isFileDragEvent(event);
          },
          handleKeyDown: (view, event) => {
            // IME confirmation belongs to text composition, not app shortcuts.
            // Safari may report the final composing key only through keyCode 229.
            if (view.composing || event.isComposing || event.keyCode === 229) return false;
            // Tab accepts / Esc dismisses a ghost suggestion before any other binding.
            if (handleAutocompleteGhostKeyDown(view, event)) return true;
            if (handleSlashMenuKeyDown(event)) {
              return true;
            }

            // Handle Escape for cancel (in edit mode)
            if (event.key === 'Escape' && onEscape) {
              event.preventDefault();
              onEscape();
              return true;
            }

            const isMac =
              typeof navigator !== 'undefined' && navigator.platform.toUpperCase().includes('MAC');
            const matches = (id: ShortcutId) =>
              matchesShortcut(event, getEffectiveShortcut(id), isMac);
            if (
              matches('chat.mention-context') &&
              getEffectiveShortcut('chat.mention-context') !== '@'
            ) {
              event.preventDefault();
              editor?.chain().focus().insertContent('@').run();
              return true;
            }

            // Emacs-style shortcuts (Ctrl+key on macOS)
            // Only intercept if Ctrl is pressed without Meta (Cmd), and only on macOS.
            // On Windows/Linux, Ctrl+A/E/K/... should fall through to native behavior
            // (e.g. Ctrl+A selects all).
            if (isMac && event.ctrlKey && !event.metaKey) {
              // Ctrl+A: Move to beginning of current line
              if (event.key === 'a') {
                event.preventDefault();
                const { state, dispatch } = view;
                const head = state.selection.$head;
                // Find the start of the current line (after any block start)
                const lineStart = head.start();
                dispatch(state.tr.setSelection(TextSelection.create(state.doc, lineStart)));
                return true;
              }

              // Ctrl+E: Move to end of current line
              if (event.key === 'e') {
                event.preventDefault();
                const { state, dispatch } = view;
                const head = state.selection.$head;
                // Find the end of the current line (before any block end)
                const lineEnd = head.end();
                dispatch(state.tr.setSelection(TextSelection.create(state.doc, lineEnd)));
                return true;
              }

              // Ctrl+K: Kill (delete) from cursor to end of line
              if (event.key === 'k') {
                event.preventDefault();
                const { state, dispatch } = view;
                const head = state.selection.$head;
                const from = head.pos;
                const to = head.end();
                if (from < to) {
                  dispatch(state.tr.delete(from, to));
                }
                return true;
              }

              // Ctrl+P: Move cursor up (like ArrowUp)
              if (event.key === 'p') {
                event.preventDefault();
                // Use browser's native selection to move cursor up
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                  // Move selection up by modifying the range
                  (selection as any).modify('move', 'backward', 'line');
                }
                return true;
              }

              // Ctrl+N: Move cursor down (like ArrowDown)
              if (event.key === 'n') {
                event.preventDefault();
                // Use browser's native selection to move cursor down
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                  // Move selection down by modifying the range
                  (selection as any).modify('move', 'forward', 'line');
                }
                return true;
              }

              // Ctrl+F: Move cursor forward one character (like ArrowRight)
              if (event.key === 'f') {
                event.preventDefault();
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                  (selection as any).modify('move', 'forward', 'character');
                }
                return true;
              }

              // Ctrl+B: Move cursor backward one character (like ArrowLeft)
              if (event.key === 'b') {
                event.preventDefault();
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                  (selection as any).modify('move', 'backward', 'character');
                }
                return true;
              }
            }

            // Handle Cmd+Arrow for cursor navigation (macOS standard shortcuts)
            // Cmd+Left/Right: move to beginning/end of line
            // Cmd+Up/Down: move to beginning/end of document
            if (event.metaKey && !event.ctrlKey && !event.altKey) {
              if (event.key === 'ArrowLeft') {
                event.preventDefault();
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                  // Move to beginning of line, with or without extending selection
                  (selection as any).modify(
                    event.shiftKey ? 'extend' : 'move',
                    'backward',
                    'lineboundary',
                  );
                }
                return true;
              }
              if (event.key === 'ArrowRight') {
                event.preventDefault();
                const selection = window.getSelection();
                if (selection && selection.rangeCount > 0) {
                  // Move to end of line, with or without extending selection
                  (selection as any).modify(
                    event.shiftKey ? 'extend' : 'move',
                    'forward',
                    'lineboundary',
                  );
                }
                return true;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                // Move to beginning of document using ProseMirror's selection API
                const { state, dispatch } = view;
                const docStart = 1; // Position 1 is the start of content (after doc node)
                if (event.shiftKey) {
                  // Extend selection to start
                  const { from } = state.selection;
                  dispatch(state.tr.setSelection(TextSelection.create(state.doc, docStart, from)));
                } else {
                  // Move cursor to start
                  dispatch(state.tr.setSelection(TextSelection.create(state.doc, docStart)));
                }
                return true;
              }
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                // Move to end of document using ProseMirror's selection API
                const { state, dispatch } = view;
                const docEnd = state.doc.content.size - 1; // Position before closing doc node
                if (event.shiftKey) {
                  // Extend selection to end
                  const { to } = state.selection;
                  dispatch(state.tr.setSelection(TextSelection.create(state.doc, to, docEnd)));
                } else {
                  // Move cursor to end
                  dispatch(state.tr.setSelection(TextSelection.create(state.doc, docEnd)));
                }
                return true;
              }
            }

            // Handle ⌘Enter / Ctrl+Enter for force submit (interrupt + send)
            if (matches('chat.force-send')) {
              event.preventDefault();
              onForceSubmit?.();
              return true;
            }

            // Handle Shift+Enter for new line (plaintext mode - no list continuation)
            if (matches('chat.new-line')) {
              // Insert a hard break and scroll to keep cursor visible
              event.preventDefault();
              editor?.chain().setHardBreak().scrollIntoView().run();
              return true;
            }

            // Handle Up Arrow for history navigation (like terminal)
            // Only trigger when cursor is at the very beginning of the content
            if (
              event.key === 'ArrowUp' &&
              onHistoryPrev &&
              !event.shiftKey &&
              !event.metaKey &&
              !event.ctrlKey
            ) {
              // If the mention dropdown is active, let it handle arrow keys
              const mentionStateUp = mentionSuggestion.pluginKey.getState(view.state);
              if (mentionStateUp?.active) {
                return false;
              }

              const { state } = view;
              const { from } = state.selection;
              // Check if cursor is at the start (position 1 is start of first paragraph content)
              const isAtStart = from <= 1;
              // Also allow if the entire document is empty
              const isEmpty = state.doc.textContent.length === 0;

              if (isAtStart || isEmpty) {
                const prevValue = onHistoryPrev();
                if (prevValue !== null) {
                  event.preventDefault();
                  // Set the content and move cursor to end
                  editor?.chain().setContent(editorHTML(prevValue)).focus('end').run();
                  // Notify parent of the change
                  onUpdate?.(prevValue);
                  return true;
                }
              }
            }

            // Handle Down Arrow for history navigation (like terminal)
            // Only trigger when cursor is at the very end of the content
            if (
              event.key === 'ArrowDown' &&
              onHistoryNext &&
              !event.shiftKey &&
              !event.metaKey &&
              !event.ctrlKey
            ) {
              // If the mention dropdown is active, let it handle arrow keys
              const mentionStateDown = mentionSuggestion.pluginKey.getState(view.state);
              if (mentionStateDown?.active) {
                return false;
              }

              const { state } = view;
              const { to } = state.selection;
              const docEnd = state.doc.content.size - 1;
              // Check if cursor is at the end
              const isAtEnd = to >= docEnd;
              // Also allow if the entire document is empty
              const isEmpty = state.doc.textContent.length === 0;

              if (isAtEnd || isEmpty) {
                const nextValue = onHistoryNext();
                if (nextValue !== null) {
                  event.preventDefault();
                  // Set the content and move cursor to end
                  editor?.chain().setContent(editorHTML(nextValue)).focus('end').run();
                  // Notify parent of the change
                  onUpdate?.(nextValue);
                  return true;
                }
              }
            }

            // Handle Enter key for submit (queues if streaming)
            if (matches('chat.send')) {
              // Check if the mention suggestion is active
              // The mention plugin uses a PluginKey to track its state
              const mentionState = mentionSuggestion.pluginKey.getState(view.state);

              // If mention dropdown is active, let it handle the Enter key
              if (mentionState?.active) {
                return false; // Let the mention plugin handle it
              }

              // If onSubmit is provided, submit; otherwise let Enter create a newline
              if (onSubmit) {
                event.preventDefault();
                onSubmit();
                return true;
              }
              return false;
            }
            return false;
          },
        },
      });

      // Add hover and click listeners for mentions
      editorElement.addEventListener('mouseover', handleMentionHover);
      editorElement.addEventListener('mouseout', handleMentionMouseOut);
      editorElement.addEventListener('click', handleMentionClick);

      // Add keydown handler directly to the ProseMirror editor element (not the container)
      // This is the actual contenteditable element that receives keyboard events
      const editorDom = editor.view.dom as HTMLElement;
      editorDom.addEventListener('keydown', handleCmdArrowNavigation);
    })();
    return () => {
      cancelled = true;
    };
  });

  function handleMentionHover(event: MouseEvent) {
    const target = event.target as HTMLElement;
    const chip = readMentionChip(target);
    if (chip) {
      const position = target.getBoundingClientRect();

      // Show hover preview
      if (!hoverPreviewContainer) {
        hoverPreviewContainer = document.createElement('div');
        (popupOwner?.target() ?? document.body).appendChild(hoverPreviewContainer);

        const type = (chip.type as any) || 'file';
        const label = chip.label || target.textContent || '';

        // Choose appropriate icon based on type
        const iconMap: Record<string, string> = {
          file: '📄',
          folder: '📁',
          note: '📝',
          rule: '⚙️',
          personality: '🎭',
          command: '⌘',
          terminal: '💻',
          member: '👤',
        };

        hoverPreview = mount(MentionHoverPreview, {
          target: hoverPreviewContainer,
          props: {
            mention: {
              id: chip.id,
              type,
              label,
              uri: chip.uri,
              meta: chip.meta,
              icon: iconMap[type] || '📄',
            },
            position: {
              x: position.left,
              y: position.bottom + 5,
            },
            onClose: () => {
              if (hoverPreview && hoverPreviewContainer) {
                unmount(hoverPreview);
                unregisterHoverPreview?.();
                unregisterHoverPreview = undefined;
                hoverPreviewContainer.remove();
                hoverPreview = null;
                hoverPreviewContainer = null;
              }
            },
          },
        });

        const previewElement = hoverPreviewContainer.firstElementChild;
        if (previewElement instanceof HTMLElement)
          unregisterHoverPreview = popupOwner?.register(previewElement, closeOwnedHoverPreview);

        // Add mouseout listener to preview container for immediate dismiss
        hoverPreviewContainer.addEventListener('mouseout', handlePreviewMouseOut);
      }
    }
  }

  function handleMentionMouseOut(event: MouseEvent) {
    const target = event.target as HTMLElement;
    const relatedTarget = event.relatedTarget as HTMLElement;

    // Don't hide if moving to the preview itself
    if (relatedTarget?.closest('.mention-hover-preview')) {
      return;
    }

    if (target.hasAttribute('data-mention')) {
      // Hide hover preview immediately
      if (hoverPreview && hoverPreviewContainer) {
        unmount(hoverPreview);
        unregisterHoverPreview?.();
        unregisterHoverPreview = undefined;
        hoverPreviewContainer.remove();
        hoverPreview = null;
        hoverPreviewContainer = null;
      }
    }
  }

  function handlePreviewMouseOut(event: MouseEvent) {
    const relatedTarget = event.relatedTarget as HTMLElement;

    // Don't hide if moving back to the mention pill
    if (relatedTarget?.closest('[data-mention]')) {
      return;
    }

    // Hide preview immediately when mouse leaves
    if (hoverPreview && hoverPreviewContainer) {
      unmount(hoverPreview);
      unregisterHoverPreview?.();
      unregisterHoverPreview = undefined;
      hoverPreviewContainer.remove();
      hoverPreview = null;
      hoverPreviewContainer = null;
    }
  }

  /**
   * Handle click on mention chips to navigate to the referenced resource
   * Supports intent:// URLs and note references
   */
  async function handleMentionClick(event: MouseEvent) {
    const chip = readMentionChip(event.target as HTMLElement);
    if (!chip) return;
    // A person is an inline reference, not a file or a navigable context attachment.
    if (chip.type === 'member') return;

    // Handle intent:// URLs (stored in data-uri or meta.fullUrl)
    if (chip.intentUrl) {
      event.preventDefault();
      event.stopPropagation();
      const { handleIntentLink } = await import('$lib/utils/workspaces-link-handler');
      await handleIntentLink(chip.intentUrl);
      return;
    }

    if (chip.type === 'note' && chip.note) {
      event.preventDefault();
      event.stopPropagation();
      if (chip.note.workspaceId) {
        // A note in another workspace: navigate through its intent link.
        const { handleIntentLink } = await import('$lib/utils/workspaces-link-handler');
        await handleIntentLink(noteUrl(chip.note.id, chip.note.workspaceId));
      } else {
        const { navigateToNote } = await import('$lib/utils/workspace-navigation');
        await navigateToNote(chip.note.id);
      }
      return;
    }

    // Handle file references - open file in main content area
    if (chip.type === 'file' && chip.filePath) {
      event.preventDefault();
      event.stopPropagation();
      const { navigateToFile } = await import('$lib/utils/workspace-navigation');
      await navigateToFile(chip.filePath);
      return;
    }
  }

  /**
   * Handle Cmd+Arrow navigation in capture phase
   * This ensures standard macOS cursor navigation works even when global handlers
   * are registered on window. We stop propagation to prevent those handlers
   * from interfering.
   */
  function handleCmdArrowNavigation(event: KeyboardEvent) {
    // Only handle Cmd+Arrow (no Ctrl, no Alt)
    if (!event.metaKey || event.ctrlKey || event.altKey) return;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    if (!editor) return;

    const { state, dispatch } = editor.view;

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      event.stopPropagation();
      // Move to beginning of line
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0) {
        (selection as any).modify(event.shiftKey ? 'extend' : 'move', 'backward', 'lineboundary');
      }
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      // Move to end of line
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0) {
        (selection as any).modify(event.shiftKey ? 'extend' : 'move', 'forward', 'lineboundary');
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      // Move to beginning of document and scroll into view
      const docStart = 1;
      if (event.shiftKey) {
        const { from } = state.selection;
        dispatch(
          state.tr.setSelection(TextSelection.create(state.doc, docStart, from)).scrollIntoView(),
        );
      } else {
        dispatch(state.tr.setSelection(TextSelection.create(state.doc, docStart)).scrollIntoView());
      }
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      // Move to end of document and scroll into view
      const docEnd = state.doc.content.size - 1;
      if (event.shiftKey) {
        const { to } = state.selection;
        dispatch(
          state.tr.setSelection(TextSelection.create(state.doc, to, docEnd)).scrollIntoView(),
        );
      } else {
        dispatch(state.tr.setSelection(TextSelection.create(state.doc, docEnd)).scrollIntoView());
      }
    }
  }

  onDestroy(() => {
    autocomplete.dispose();
    // Clean up keydown handler from editor DOM before destroying
    if (editor) {
      const editorDom = editor.view.dom as HTMLElement;
      editorDom.removeEventListener('keydown', handleCmdArrowNavigation);
      editor.destroy();
    }

    // Clean up event listeners
    if (element) {
      element.removeEventListener('mouseover', handleMentionHover);
      element.removeEventListener('mouseout', handleMentionMouseOut);
      element.removeEventListener('click', handleMentionClick);
    }

    // Clean up hover preview and its listeners
    if (hoverPreviewContainer) {
      hoverPreviewContainer.removeEventListener('mouseout', handlePreviewMouseOut);
    }
    if (hoverPreview && hoverPreviewContainer) {
      unmount(hoverPreview);
      unregisterHoverPreview?.();
      unregisterHoverPreview = undefined;
      hoverPreviewContainer.remove();
    }
  });

  // PERF: Track pending async update to prevent race conditions
  let valueUpdateRequestId = 0;

  // Update editor when value changes externally (preserve caret when focused)
  $effect(() => {
    if (!editor) return;

    const currentText = serializeEditorText(editor);
    if (value === currentText) {
      return;
    }

    // Local editor transactions are authoritative while the user is typing.
    // Under main-thread pressure, an older controlled-value echo can arrive
    // after a newer transaction and must not replace it. Intentional focused
    // updates use the exported setContent/clear/history commands instead.
    if (editor.view.hasFocus()) {
      valueUpdateRequestId += 1;
      return;
    }

    const hadFocus = editor.view.hasFocus();
    const { from } = editor.state.selection;

    // PERF: Track this request to handle race conditions
    const requestId = ++valueUpdateRequestId;

    (async () => {
      const html = editorHTML(value || '');

      // PERF: Check if this is still the latest request and editor still exists
      // This prevents race conditions when value changes rapidly
      if (!editor || requestId !== valueUpdateRequestId) {
        return;
      }
      // A local transaction (e.g. committed dictation) landed meanwhile: this echo
      // is older than the editor and must not overwrite it; a newer value re-runs.
      if (serializeEditorText(editor) !== currentText) return;

      editor
        .chain()
        .command(({ tr }) => {
          tr.setMeta('external-update', true);
          return true;
        })
        .setContent(html)
        .command(({ tr, state }) => {
          if (hadFocus) {
            try {
              const maxPos = state.doc.content.size;
              const newPos = Math.min(from, maxPos);
              tr.setSelection(TextSelection.create(state.doc, newPos, newPos));
            } catch {
              // ignore restore errors
            }
          }
          return true;
        })
        .run();
    })();
  });

  // Update editable state. Pass emitUpdate=false: TipTap's default emits a
  // doc-less `update` that reaches onUpdate as if the user had edited, which
  // cancelled every in-flight Enhance prompt request (intent-hq/intent#5758).
  $effect(() => {
    if (editor) {
      editor.setEditable(isEditable, false);
    }
  });

  $effect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(trailingHintPluginKey, trailingHint));
  });

  $effect(() => {
    const editorElement = editor?.view.dom;
    if (!editorElement) return;

    editorElement.setAttribute('aria-haspopup', 'listbox');
    if (slashMenuOpen && slashActiveOptionId) {
      editorElement.setAttribute('aria-controls', slashListboxId);
      editorElement.setAttribute('aria-activedescendant', slashActiveOptionId);
    } else {
      editorElement.removeAttribute('aria-controls');
      editorElement.removeAttribute('aria-activedescendant');
    }
  });
</script>

<div class="tiptap-root">
  <Popover.Root bind:open={() => slashMenuOpen, (open) => !open && dismissSlashMenu()}>
    <Popover.Portal to={popupOwner?.target()}>
      <Popover.Content
        bind:ref={slashContent}
        customAnchor={element ?? null}
        side="top"
        align="start"
        sideOffset={4}
        trapFocus={false}
        onOpenAutoFocus={preserveEditorFocus}
        onCloseAutoFocus={preserveEditorFocus}
        class="z-(--layer-popover) w-96 max-w-full"
        data-testid="slash-skill-menu"
      >
        <SlashSkillSuggestionList
          bind:this={slashSuggestionList}
          listboxId={slashListboxId}
          commands={filteredCommands}
          items={filteredSkills}
          loading={skillsLoading}
          error={skillsError}
          emptyLabel={slashEmptyLabel}
          notice={slashNotice}
          onRetry={onSkillsRetry}
          onSelect={selectSlashSkill}
          onSelectCommand={selectSlashCommand}
          onDismiss={dismissSlashMenu}
          onActiveOptionChange={(optionId) => (slashActiveOptionId = optionId)}
        />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
  <div
    bind:this={element}
    class="tiptap-container {className}"
    class:placeholder-suppressed={placeholderSuppressed}
    style={`--tt-min-height:${minHeight}px;--tt-max-height:${maxHeight}px`}
  ></div>
</div>

<style>
  :global(.tiptap-editor .screen-interim) {
    color: hsl(var(--muted-foreground));
    pointer-events: none;
    white-space: pre-wrap;
  }

  :global(.tiptap-editor .screen-reference-chip) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    vertical-align: baseline;
    min-width: 18px;
    height: 18px;
    padding-inline: 2px;
    border-radius: var(--radius-full);
    background: var(--color-primary);
    color: var(--color-primary-foreground);
    font-size: var(--text-caption-size);
    line-height: 1;
    font-variant-numeric: tabular-nums;
  }
  /* A recording's start or end point reads as a short label pill, not a number disc. */
  :global(.tiptap-editor .screen-reference-chip[data-reference-kind]) {
    padding-inline: 6px;
  }
  .tiptap-root {
    position: relative;
    width: 100%;
  }

  .tiptap-container {
    width: 100%;
    min-height: var(--tt-min-height, 80px);
    max-height: var(--tt-max-height, 300px);
    overflow-y: auto;
    overflow-x: hidden;
  }

  /* Scope styles to chat input editor only - don't use :global(.tiptap-editor)
     as that affects all tiptap editors including notes which have their own font-size */
  .tiptap-container :global(.tiptap-editor) {
    min-height: var(--tt-min-height, 80px);
    height: 100%;
    padding: 0.25rem 1rem 0.5rem;
    outline: none;
    font-family: var(--font-ui);
    font-size: var(--text-body-size);
    line-height: var(--text-body-line-height);
    font-weight: var(--text-body-weight);
    letter-spacing: var(--text-body-tracking);
    overflow-wrap: break-word;
    word-wrap: break-word;
    word-break: break-word;
  }

  .tiptap-container :global(.tiptap-editor p) {
    margin: 0;
    overflow-wrap: break-word;
    word-wrap: break-word;
  }

  .tiptap-container :global(.tiptap-editor p.is-editor-empty:first-child::before) {
    content: attr(data-placeholder);
    color: var(--color-muted-foreground);
    opacity: 0.7;
    pointer-events: none;
    opacity: 0.85;
    float: left;
    height: 0;
  }

  /* Composer autocomplete ghost text: muted suggestion after the caret. */
  .tiptap-container :global(.composer-autocomplete-ghost) {
    color: var(--color-muted-foreground);
    pointer-events: none;
    user-select: none;
    -webkit-user-select: none;
    white-space: pre-wrap;
  }

  .tiptap-container :global(.composer-autocomplete-ghost-text) {
    opacity: 0.75;
  }

  .tiptap-container :global(.composer-autocomplete-ghost kbd) {
    display: inline-block;
    margin-inline-start: 0.375rem;
    padding: 0 0.3125rem;
    border-radius: var(--radius-small);
    background: var(--color-background);
    font: inherit;
    font-size: 0.75em;
    line-height: 1.5;
    vertical-align: 1px;
    white-space: nowrap;
  }

  .tiptap-container :global(.prompt-trailing-hint) {
    display: inline-flex;
    position: relative;
    z-index: 2;
    align-items: baseline;
    gap: 0.25rem;
    margin-inline-start: 0.5rem;
    border: 0;
    background: transparent;
    padding: 0;
    color: var(--color-muted-foreground);
    font: inherit;
    opacity: 0.4;
    user-select: none;
    -webkit-user-select: none;
    white-space: nowrap;
    vertical-align: baseline;
    transition: opacity var(--spring-fast) var(--spring-fast-ease);
  }

  .tiptap-container :global(.prompt-trailing-hint[data-state='ready']) {
    cursor: pointer;
  }

  .tiptap-container :global(.prompt-trailing-hint:hover) {
    opacity: 0.7;
  }

  .tiptap-container :global(.prompt-trailing-hint kbd) {
    font: inherit;
    opacity: 0.75;
  }

  .tiptap-container :global(.prompt-trailing-hint-action) {
    display: inline-flex;
    width: 1em;
    height: 1em;
    cursor: pointer;
    align-items: center;
    justify-content: center;
    border: 0;
    background: transparent;
    padding: 0;
    color: inherit;
  }

  .tiptap-container :global(.prompt-trailing-hint-action svg) {
    width: 0.75em;
    height: 0.75em;
    fill: currentColor;
  }

  :global(.prompt-trailing-hint-tooltip) {
    position: fixed;
    z-index: var(--layer-tooltip);
    max-width: 20rem;
    pointer-events: none;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-medium);
    padding: var(--space-1) var(--space-2);
    background: var(--color-popover);
    color: var(--color-popover-foreground);
    box-shadow: var(--elevation-overlay);
    font-family: var(--font-ui);
    font-size: var(--text-caption-size);
    line-height: var(--text-caption-line-height);
    white-space: nowrap;
    animation: prompt-trailing-tooltip-in var(--spring-fast) var(--spring-fast-ease);
  }

  :global(.prompt-trailing-hint-tooltip[data-side='top']) {
    transform: translate(-50%, -100%);
  }

  :global(.prompt-trailing-hint-tooltip[data-side='bottom']) {
    transform: translateX(-50%);
  }

  .tiptap-container :global(.prompt-trailing-hint[data-state='enhanced']) {
    animation: prompt-enhanced var(--spring-slow) var(--spring-slow-ease) both;
  }

  @keyframes prompt-enhanced {
    0% {
      opacity: 0.15;
      transform: translateY(2px) scale(0.98);
    }
    100% {
      opacity: 0.4;
      transform: translateY(0) scale(1);
    }
  }

  @keyframes -global-prompt-trailing-tooltip-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

  @container style(--motion-reduced: 1) {
    .tiptap-container :global(.prompt-trailing-hint[data-state='enhanced']) {
      animation: none;
    }

    :global(.prompt-trailing-hint-tooltip) {
      animation: none;
    }
  }

  /* `showOnlyWhenEditable: false` keeps the placeholder alive for `inputLocked`;
     the plain-disabled state must stay placeholder-free as before. */
  .tiptap-container.placeholder-suppressed
    :global(.tiptap-editor p.is-editor-empty:first-child::before),
  .tiptap-container.placeholder-suppressed :global(.tiptap-editor p.is-empty:first-child::before) {
    content: none;
  }

  /* Mention chip styles are defined in tiptap-editor.css */

  /* Inline image styles for chat input */
  :global(.chat-inline-image) {
    max-width: 100%;
    max-height: 200px;
    border-radius: 6px;
    margin: 4px 0;
    object-fit: contain;
    border: 1px solid hsl(var(--border) / 0.5);
  }

  :global(.mention-popup) {
    margin: 0;
    padding: 0;
    box-sizing: border-box;
  }
</style>
