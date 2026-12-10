import { captureScrollAnchor, type ScrollAnchor } from '../../utils/smartScroll';

const scrollingSources = [
  '[data-message-id]:not([data-request-prompt-sticky], [data-request-prompt-sticky] *)',
  '[data-lazy-turn-key]:not([data-request-prompt-sticky] *)',
];
const liveReadingSelector = ['[data-request-background-group]', ...scrollingSources].join(', ');
const stableLiveReadingSelector = [
  '[data-request-background-group]',
  ...[
    '[data-live-request-section]:has([data-request-prompt])',
    '[data-request-background-group]',
  ].flatMap((scope) => scrollingSources.map((source) => `${scope} ${source}`)),
].join(', ');

/** Capture the reading position after the caller has released bottom following. */
export function captureChatReadingAnchor(
  container: HTMLElement,
  liveLayout: boolean,
): ScrollAnchor {
  // A leading assistant without its preceding input can fold into an automatic
  // update when the next page supplies that context. Prefer a visible source
  // in a loaded human section or update group that will survive the prepend.
  if (liveLayout) {
    const stable = captureScrollAnchor(container, stableLiveReadingSelector, {
      isFollowingBottom: false,
    });
    if (stable.element) return stable;
  }
  // Retain a leading source as the fallback when it is the only visible body.
  // Sticky prompts themselves cannot anchor scrolling content.
  return captureScrollAnchor(container, liveLayout ? liveReadingSelector : undefined, {
    isFollowingBottom: false,
  });
}
