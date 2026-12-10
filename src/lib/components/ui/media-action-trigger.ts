import './media-action-trigger.css';

/**
 * Shared overlay and floating trigger styling for ImageActionsMenu and
 * VideoActionsMenu so image and video controls keep one visual treatment.
 */
export const MEDIA_ACTIONS_OVERLAY_TRIGGER_CLASS =
  'media-actions-overlay-trigger flex h-7 w-7 items-center justify-center rounded-md';

export const MEDIA_ACTIONS_LIGHTBOX_TRIGGER_CLASS = 'media-actions-lightbox-trigger h-9 w-9';

export const MEDIA_ACTIONS_FLOATING_TRIGGER_CLASS =
  'absolute right-1.5 top-1.5 opacity-0 transition-opacity duration-spring-fast ease-spring-fast motion-reduce:transition-none focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100';
