import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Routing tests for DeepLinkHandler's pair-link handling: `intent://pair`
 * links go to the main-process pair handler (never the renderer via IPC),
 * park as pending on cold start, and their bearer token never reaches a log
 * line. Non-pair links are queued for the target window, which is nudged
 * over `deep-link` and pulls them via `deep-link:consume-pending`.
 */

const handlePairDeepLink = vi.fn();
vi.mock('../main/pair-deep-link', () => ({
  get handlePairDeepLink() {
    return handlePairDeepLink;
  },
}));

const logLines: string[] = [];
vi.mock('../../../shared/logger', () => ({
  Logger: class {
    debug(...args: unknown[]) {
      logLines.push(JSON.stringify(args));
    }
    info(...args: unknown[]) {
      logLines.push(JSON.stringify(args));
    }
    warn(...args: unknown[]) {
      logLines.push(JSON.stringify(args));
    }
    error(...args: unknown[]) {
      logLines.push(JSON.stringify(args));
    }
  },
}));

import type { BrowserWindow } from 'electron';
import { DeepLinkHandler } from '../deep-link-handler';
import { consumePendingDeepLinks } from '../main/pending-deep-links';
import { scrubToken } from '../utils/scrub-token';
import { TC_ADDRESS_WITH_PSK } from '../../../test/fixtures/tc-address.fixture';

const TOKEN = 'super-secret-token-value';
const PAIR_LINK = `intent://pair?v=1&host=192.168.1.10&port=8443&fp=AA:BB:CC&token=${TOKEN}&tc=${TC_ADDRESS_WITH_PSK}`;

let nextWebContentsId = 1;

function makeWindow() {
  return {
    webContents: { id: nextWebContentsId++, send: vi.fn(), once: vi.fn() },
    isMinimized: () => false,
    restore: vi.fn(),
    focus: vi.fn(),
  };
}

function asBrowserWindow(win: ReturnType<typeof makeWindow>): BrowserWindow {
  return win as unknown as BrowserWindow;
}

beforeEach(() => {
  vi.clearAllMocks();
  logLines.length = 0;
  handlePairDeepLink.mockResolvedValue(undefined);
});

describe('DeepLinkHandler pair-link routing', () => {
  it('routes a pair link to the main-process handler, never the renderer', async () => {
    const handler = new DeepLinkHandler();
    const win = makeWindow();
    await handler.handleDeepLink(PAIR_LINK, asBrowserWindow(win));
    expect(handlePairDeepLink).toHaveBeenCalledWith(PAIR_LINK);
    expect(win.webContents.send).not.toHaveBeenCalled();
  });

  it('parks a pair link on cold start and routes it on processPendingUrl', async () => {
    const handler = new DeepLinkHandler();
    await handler.handleDeepLink(PAIR_LINK, null);
    expect(handlePairDeepLink).not.toHaveBeenCalled();

    const win = makeWindow();
    await handler.processPendingUrl(asBrowserWindow(win));
    expect(handlePairDeepLink).toHaveBeenCalledTimes(1);
    expect(handlePairDeepLink).toHaveBeenCalledWith(PAIR_LINK);
    expect(win.webContents.send).not.toHaveBeenCalled();

    // The pending slot is consumed: a second pass does nothing.
    handlePairDeepLink.mockClear();
    await handler.processPendingUrl(asBrowserWindow(win));
    expect(handlePairDeepLink).not.toHaveBeenCalled();
  });

  it('queues non-pair links for the window and nudges its renderer', async () => {
    const handler = new DeepLinkHandler();
    const win = makeWindow();
    await handler.handleDeepLink('intent://open?id=workspace_123', asBrowserWindow(win));
    expect(win.webContents.send).toHaveBeenCalledWith('deep-link', { pending: true });
    expect(consumePendingDeepLinks(win.webContents.id).actions).toEqual([
      { type: 'open', params: { id: 'workspace_123' } },
    ]);
    expect(handlePairDeepLink).not.toHaveBeenCalled();
  });

  it('opens a view review without accepting download URLs or extra actions', () => {
    const handler = new DeepLinkHandler();
    const link = 'intent://install-view?repo=';
    expect(handler.parseDeepLink(link + 'intent-hq/intent-bench')).toEqual({
      type: 'settings',
      params: { installView: 'intent-hq/intent-bench' },
    });
    for (const invalid of [
      '',
      'https://example.com/a/b',
      'file:///tmp',
      'owner/..',
      'owner/repo&beta=true',
      'a/b&repo=c/d',
    ]) {
      expect(handler.parseDeepLink(link + invalid)).toBeNull();
    }
  });

  it('parses the CLI folder link and hands a parked URL to takePendingUrl once', async () => {
    const handler = new DeepLinkHandler();
    expect(handler.parseDeepLink('intent://open?path=%2FUsers%2Fme%2Fa%27b%20c')).toEqual({
      type: 'open',
      params: { path: "/Users/me/a'b c" },
    });
    await handler.handleDeepLink('intent://open?path=%2Ftmp', null);
    expect(handler.takePendingUrl()).toBe('intent://open?path=%2Ftmp');
    expect(handler.takePendingUrl()).toBeNull();
  });

  it('never logs pairing credentials across park, process, and parse paths', async () => {
    const handler = new DeepLinkHandler();
    await handler.handleDeepLink(PAIR_LINK, null);
    await handler.processPendingUrl(asBrowserWindow(makeWindow()));
    handler.parseDeepLink(PAIR_LINK);
    const allLogs = logLines.join('\n');
    expect(allLogs).not.toContain(TOKEN);
    expect(allLogs).not.toContain(TC_ADDRESS_WITH_PSK);
  });

  it('does not log the raw URL input carried by a parsing exception', () => {
    const handler = new DeepLinkHandler();
    expect(handler.parseDeepLink(`intent://pair:invalid?tc=${TC_ADDRESS_WITH_PSK}`)).toBeNull();
    expect(logLines.join('\n')).not.toContain(TC_ADDRESS_WITH_PSK);
  });
});

describe('pairing diagnostic scrubbing', () => {
  it.each([
    PAIR_LINK,
    PAIR_LINK.replace('intent://pair', 'INTENT://PAIR'),
    `intent://pair?%74oken=${TOKEN}&%74c=${TC_ADDRESS_WITH_PSK}`,
    `intent://pair?host=${TC_ADDRESS_WITH_PSK}&token=${TOKEN}`,
  ])('redacts complete pairing links in free-form text', (link) => {
    const scrubbed = scrubToken(`failed for "${link}"; retry later`);
    expect(scrubbed).not.toContain(TOKEN);
    expect(scrubbed).not.toContain(TC_ADDRESS_WITH_PSK);
    expect(scrubbed).toContain('retry later');
  });

  it('retains standalone token protection and redacts tc query fields', () => {
    const scrubbed = scrubToken(`token=${TOKEN}&tc=${TC_ADDRESS_WITH_PSK} retry later`);
    expect(scrubbed).not.toContain(TOKEN);
    expect(scrubbed).not.toContain(TC_ADDRESS_WITH_PSK);
    expect(scrubbed).toContain('token=REDACTED');
    expect(scrubToken('intent://settings?section=general')).toBe(
      'intent://settings?section=general',
    );
  });

  it('redacts a bare Tailcat address echoed by an error', () => {
    expect(scrubToken(`Connection to ${TC_ADDRESS_WITH_PSK} failed`)).not.toContain(
      TC_ADDRESS_WITH_PSK,
    );
  });
});
