import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import type { ChatScreenshotPixels } from '$shared/dock-evidence';

/**
 * Browser pages the chat composer can screenshot: tabs whose page is on screen
 * in their panel (only a painting page can be captured). EmbeddedBrowser
 * registers its page while it is shown and removes it when hidden or closed.
 */
export interface BrowserPageCapture {
  tabId: string;
  workspaceId: string;
  /** Captures the page as it looks now; resolves with a PNG data URL. */
  capture: () => Promise<string>;
}

const pages = new SvelteMap<string, BrowserPageCapture>();
/** When each registered tab was last focused, so the newest one wins. */
const focusedAt = new SvelteMap<string, number>();
let focusClock = 0;

/**
 * Callers register from inside effects, so the registry's own reads stay untracked:
 * a tracked read followed by a write reruns the caller's effect without end.
 */
export function registerBrowserPageCapture(page: BrowserPageCapture): () => void {
  untrack(() => {
    pages.set(page.tabId, page);
    if (!focusedAt.has(page.tabId)) focusedAt.set(page.tabId, 0);
  });
  return () =>
    untrack(() => {
      if (pages.get(page.tabId) !== page) return;
      pages.delete(page.tabId);
      focusedAt.delete(page.tabId);
    });
}

/** The tab was focused: it becomes the workspace's preferred capture target. */
export function browserPageFocused(tabId: string): void {
  untrack(() => {
    if (pages.has(tabId)) focusedAt.set(tabId, ++focusClock);
  });
}

/**
 * The browser page a workspace's composer captures: the most recently focused
 * shown tab, else the first one registered.
 */
export function browserPageCaptureFor(
  workspaceId: string | undefined,
): BrowserPageCapture | undefined {
  if (!workspaceId) return undefined;
  let best: BrowserPageCapture | undefined;
  let bestAt = -1;
  for (const page of pages.values()) {
    if (page.workspaceId !== workspaceId) continue;
    const at = focusedAt.get(page.tabId) ?? 0;
    if (at > bestAt) {
      best = page;
      bestAt = at;
    }
  }
  return best;
}

/** A page that stops painting never settles its capture: give up after this long. */
const BROWSER_PAGE_CAPTURE_TIMEOUT_MS = 10_000;

const CAPTURE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

/**
 * Split a base64 PNG, JPEG or WebP data URL into its MIME type and payload.
 * @internal Exported for unit tests.
 */
export function parseImageDataUrl(
  dataUrl: string,
): Pick<ChatScreenshotPixels, 'base64' | 'mimeType'> {
  const match = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(dataUrl);
  const mimeType = CAPTURE_MIME_TYPES.find((type) => type === match?.[1]);
  if (!match || !mimeType) throw new Error('The capture is not a base64 PNG, JPEG or WebP image');
  return { mimeType, base64: match[2] };
}

async function imageSize(dataUrl: string): Promise<{ width: number; height: number }> {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  return { width: image.naturalWidth, height: image.naturalHeight };
}

/** Capture a browser page as composer screenshot pixels. */
export async function captureBrowserPage(
  page: BrowserPageCapture,
  signal: AbortSignal,
): Promise<ChatScreenshotPixels> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error('The browser page did not paint in time')),
      BROWSER_PAGE_CAPTURE_TIMEOUT_MS,
    );
  });
  try {
    const dataUrl = await Promise.race([page.capture(), timeout]);
    signal.throwIfAborted();
    const { base64, mimeType } = parseImageDataUrl(dataUrl);
    const { width, height } = await imageSize(dataUrl);
    if (!width || !height) throw new Error('The browser page drew nothing to capture');
    return { base64, mimeType, width, height };
  } finally {
    clearTimeout(timer);
  }
}
