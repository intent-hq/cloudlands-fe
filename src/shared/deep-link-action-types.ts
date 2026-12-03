/**
 * Deep-link action types main queues for a renderer. The main-side action,
 * the renderer payload and the `deep-link:consume-pending` schema all derive
 * from this list, so a new type cannot be accepted by one and rejected by
 * another (intent-hq/intent#10481).
 */
export const DEEP_LINK_ACTION_TYPES = [
  'open',
  'create',
  'clone',
  'settings',
  'node-link',
  'node-invite',
  'notification',
] as const;

export type DeepLinkActionType = (typeof DEEP_LINK_ACTION_TYPES)[number];

/** Types that never need daemon authority (navigation, the desktop updater). */
export const DESKTOP_ONLY_DEEP_LINK_TYPES = [
  'settings',
  'node-link',
  'node-invite',
] as const satisfies readonly DeepLinkActionType[];
