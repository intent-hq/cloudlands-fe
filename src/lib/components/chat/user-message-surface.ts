/** Request-layout prose shares the normal human bubble's text inset. */
const MESSAGE_INLINE_INSET_CLASS = 'px-3';

export const MESSAGE_PROSE_INSET_CLASS = `min-w-0 max-w-full ${MESSAGE_INLINE_INSET_CLASS}`;

export type AssistantProseInset = boolean | 'message';

/** Shared visual contract for normal and pinned human prompts. */
export const USER_MESSAGE_SURFACE_CLASS = `relative overflow-hidden rounded-lg bg-sidebar ${MESSAGE_INLINE_INSET_CLASS} py-2 shadow-sm`;

/** The condensed conversation's flat human prompt. */
export const REQUEST_USER_MESSAGE_SURFACE_CLASS = `relative overflow-hidden rounded-lg bg-sidebar ${MESSAGE_INLINE_INSET_CLASS} py-2`;

export const USER_MESSAGE_TEXT_CLASS =
  'type-body font-normal text-pretty text-secondary-foreground selection:bg-primary selection:text-primary-foreground';

/** Opaque prompt band with a short, non-interactive fade into the transcript. */
export const PINNED_PROMPT_BAND_CLASS =
  "bg-background after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-3 after:bg-linear-to-b after:from-background after:to-transparent after:content-['']";
