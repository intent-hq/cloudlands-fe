/**
 * Singleton link tooltip state.
 * Call `showLinkTooltip` / `hideLinkTooltip` from anywhere to control it.
 */
import { captureIntegrationContext } from '$features/integrations-request-context';
import { parseGitHubIssueOrPrUrl, parseLinearIssueUrl } from '$shared/utils/link-helpers';
import {
  classifyGitHubLinkPreviewError,
  createPreviewRequest,
  loadGitHubLinkPreview,
  observeGitLabLinkPreview,
  type GitLabPreviewUpdate,
  type GitHubLinkPreview,
  type GitHubLinkPreviewFailure,
} from './github-link-preview';
import {
  classifyLinearLinkPreviewError,
  loadLinearLinkPreview,
  type LinearPreviewUpdate,
} from './linear-link-preview';

/**
 * Hover-card preview for GitHub, GitLab, and Linear links. `idle` keeps every
 * other URL on the plain tooltip; failures retain the card and its reference.
 */
export type LinkTooltipPreview =
  | GitLabPreviewUpdate
  | LinearPreviewUpdate
  | { status: 'idle' }
  | { status: 'loading'; provider?: undefined; resource?: undefined }
  | { status: 'ready'; data: GitHubLinkPreview; provider?: undefined; resource?: undefined }
  | {
      status: 'error';
      reason: GitHubLinkPreviewFailure;
      provider?: undefined;
      resource?: undefined;
    };

export interface LinkTooltipState {
  visible: boolean;
  url: string;
  /** Horizontal center of the hovered anchor (viewport px). */
  x: number;
  /** Top edge of the hovered anchor (viewport px); the tooltip sits above it. */
  y: number;
  /** Bottom edge of the hovered anchor; used when the card must flip below. */
  anchorBottom: number;
  copied: boolean;
  preview: LinkTooltipPreview;
}

export const state = $state<LinkTooltipState>({
  visible: false,
  url: '',
  x: 0,
  y: 0,
  anchorBottom: 0,
  copied: false,
  preview: { status: 'idle' },
});

const INTERACTIVE_HIDE_DELAY_MS = 180;

let showTimeout: ReturnType<typeof setTimeout> | null = null;
let hideTimeout: ReturnType<typeof setTimeout> | null = null;
let copiedTimeout: ReturnType<typeof setTimeout> | null = null;
const previewRequest = createPreviewRequest();
let closeResource: (() => void) | undefined;
let stopAnchor: (() => void) | undefined;
let activeAnchor: HTMLAnchorElement | null = null;

function isInteractivePreview(preview: LinkTooltipPreview): boolean {
  return (
    preview.status === 'error' &&
    !('resource' in preview && preview.resource !== undefined) &&
    preview.reason === 'not-configured'
  );
}

function clearHideTimeout(): void {
  if (hideTimeout) {
    clearTimeout(hideTimeout);
    hideTimeout = null;
  }
}

/**
 * Start loading the GitHub hover card for `url`. A newer hover (or a hide)
 * retires the ticket so a late response never overwrites the current tooltip.
 */
function startPreview(url: string, workspaceId?: string): void {
  const context = captureIntegrationContext(workspaceId);
  closeResource?.();
  closeResource = undefined;
  const ticket = previewRequest.next();
  if (parseGitHubIssueOrPrUrl(url)) {
    state.preview = { status: 'loading' };
    loadGitHubLinkPreview(url, { workspaceId }).then(
      (data) => {
        if (!ticket.isCurrent || !context.isCurrent()) return;
        state.preview = data ? { status: 'ready', data } : { status: 'idle' };
      },
      (error: unknown) => {
        if (!ticket.isCurrent || !context.isCurrent()) return;
        state.preview = { status: 'error', reason: classifyGitHubLinkPreviewError(error) };
      },
    );
    return;
  }
  const linearRef = parseLinearIssueUrl(url);
  if (linearRef) {
    state.preview = { status: 'loading', provider: 'linear', ref: linearRef };
    loadLinearLinkPreview(url, { workspaceId }).then(
      (data) => {
        if (!ticket.isCurrent || !context.isCurrent()) return;
        state.preview = data
          ? { status: 'ready', provider: 'linear', ref: linearRef, data }
          : { status: 'idle' };
      },
      (error: unknown) => {
        if (!ticket.isCurrent || !context.isCurrent()) return;
        state.preview = {
          status: 'error',
          provider: 'linear',
          ref: linearRef,
          reason: classifyLinearLinkPreviewError(error),
        };
      },
    );
    return;
  }
  state.preview = { status: 'idle' };
  closeResource = observeGitLabLinkPreview(url, workspaceId, (update) => {
    if (ticket.isCurrent) state.preview = update;
  });
}

/**
 * Format a URL for display in the tooltip.
 * Strips protocol, truncates long paths to ~50 chars.
 */
export function formatUrlForDisplay(url: string): string {
  try {
    const parsed = new URL(url);
    const display = parsed.host + parsed.pathname;
    // Remove trailing slash
    const cleaned = display.endsWith('/') ? display.slice(0, -1) : display;
    if (cleaned.length <= 50) return cleaned;
    // Truncate: keep domain + first part of path + ellipsis
    const parts = cleaned.split('/');
    let result = parts[0]; // domain
    for (let i = 1; i < parts.length; i++) {
      const next = result + '/' + parts[i];
      if (next.length > 47) {
        return result + '/…';
      }
      result = next;
    }
    return result;
  } catch {
    // Not a valid URL, just truncate
    return url.length > 50 ? url.slice(0, 47) + '…' : url;
  }
}

/**
 * Show the link tooltip near the given anchor element after a delay.
 */
export function showLinkTooltip(
  anchor: HTMLAnchorElement,
  url: string,
  workspaceId?: string,
): void {
  // Re-entering the same anchor during an interactive hover card's hide grace period keeps it open
  if (state.visible && activeAnchor === anchor && state.url === url && hideTimeout) {
    clearHideTimeout();
    return;
  }

  // Clear any pending show or hide
  if (showTimeout) clearTimeout(showTimeout);
  clearHideTimeout();
  previewRequest.invalidate();
  closeResource?.();
  closeResource = undefined;
  stopAnchor?.();
  activeAnchor = anchor;
  state.preview = { status: 'idle' };

  const surface = anchor.closest<HTMLElement>('[data-workspace-surface]');
  const originalWorkspace = workspaceId ?? surface?.dataset.workspaceSurface;
  const originalHref = anchor.href;
  const current = () =>
    anchor.isConnected &&
    anchor.href === originalHref &&
    (!surface ||
      (surface.contains(anchor) && surface.dataset.workspaceSurface === originalWorkspace));
  const observer = new MutationObserver(() => {
    if (!current()) hideLinkTooltip();
  });
  observer.observe(anchor.ownerDocument.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-workspace-surface', 'href'],
  });
  stopAnchor = () => observer.disconnect();

  // Cancel any active "Copied!" flash so the new tooltip starts clean
  if (copiedTimeout) {
    clearTimeout(copiedTimeout);
    copiedTimeout = null;
  }
  state.copied = false;

  showTimeout = setTimeout(() => {
    if (!current()) {
      hideLinkTooltip();
      return;
    }
    const rect = anchor.getBoundingClientRect();
    state.visible = true;
    state.url = url;
    state.x = rect.left + rect.width / 2;
    state.y = rect.top;
    state.anchorBottom = rect.bottom;
    startPreview(url, originalWorkspace);
  }, 300);
}

/**
 * Hide the link tooltip immediately.
 * No-ops while a "Copied!" flash is active — the flash has its own auto-hide timer.
 */
export function hideLinkTooltip(): void {
  clearHideTimeout();
  activeAnchor = null;
  stopAnchor?.();
  stopAnchor = undefined;
  closeResource?.();
  closeResource = undefined;
  if (showTimeout) {
    clearTimeout(showTimeout);
    showTimeout = null;
  }
  if (state.copied) {
    state.preview = { status: 'idle' };
    previewRequest.invalidate();
    return;
  }
  state.visible = false;
  previewRequest.invalidate();
  state.preview = { status: 'idle' };
}

/**
 * Hide the tooltip after a brief grace delay when the active preview offers an
 * inline action (such as connecting Linear), so moving the pointer from the link
 * onto the card does not dismiss it. Non-interactive tooltips hide immediately.
 */
export function scheduleHideLinkTooltip(): void {
  if (!state.visible || !isInteractivePreview(state.preview)) {
    hideLinkTooltip();
    return;
  }
  clearHideTimeout();
  hideTimeout = setTimeout(() => {
    hideTimeout = null;
    hideLinkTooltip();
  }, INTERACTIVE_HIDE_DELAY_MS);
}

/** Keep an interactive hover card open while the pointer or focus is inside it. */
export function cancelHideLinkTooltip(): void {
  clearHideTimeout();
}
