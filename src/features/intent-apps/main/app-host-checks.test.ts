import { describe, expect, it } from 'vitest';
import {
  authorizeAppLink,
  checkOpenExternal,
  isBundlePath,
  isHttpsUrl,
  parseTraySpec,
  permissionClasses,
  RollingLimit,
} from './app-host-checks';
import { appChromePageHtml, chromeShowsSheet } from './app-chrome-page';

describe('host-local checks', () => {
  it('follows the https URL rule, including the repaired forms', () => {
    expect(isHttpsUrl('https://example.com/a?b=c')).toBe(true);
    for (const url of [
      'https:///path',
      'https://\\\\path',
      'HTTPS://example.com',
      'https://',
      'https://exa mple.com',
      `https://a.com/${'x'.repeat(2048)}`,
      'http://example.com',
    ]) {
      expect(isHttpsUrl(url)).toBe(false);
    }
  });

  it('checks openExternal schemes against the grant (default https)', () => {
    const grant = { level: 2, features: ['openExternal'] };
    expect(checkOpenExternal(grant, null, 'https://a.com')).toBe('https://a.com');
    expect(() => checkOpenExternal(grant, null, 'mailto:a@b.c')).toThrow(/not granted/);
    expect(() => checkOpenExternal({ level: 2, features: [] }, null, 'https://a.com')).toThrow(
      /not approved/,
    );
    const mail = { openExternal: { schemes: ['mailto'] } };
    expect(checkOpenExternal(grant, mail, 'mailto:a@b.c')).toBe('mailto:a@b.c');
    expect(() => checkOpenExternal(grant, mail, 'https://a.com')).toThrow(/not granted/);
    expect(() => checkOpenExternal(grant, mail, 'mailto:a b')).toThrow(/valid/);
  });

  it('validates tray specs', () => {
    expect(parseTraySpec(null)).toBeNull();
    expect(() => parseTraySpec({})).toThrow(/icon or title/);
    expect(() => parseTraySpec({ title: 'x'.repeat(33) })).toThrow(/title/);
    expect(() => parseTraySpec({ icon: '../icon.png' })).toThrow(/bundle path/);
    expect(() => parseTraySpec({ title: 'a', onClick: 'x' })).toThrow(/unknown key/);
    expect(() =>
      parseTraySpec({
        title: 'a',
        menu: [
          { id: 'x', label: 'A' },
          { id: 'x', label: 'B' },
        ],
      }),
    ).toThrow(/duplicate/);
    expect(() =>
      parseTraySpec({
        title: 'a',
        menu: Array.from({ length: 33 }, (_, i) => ({ id: `${i}`, label: 'A' })),
      }),
    ).toThrow(/at most 32/);
    expect(parseTraySpec({ icon: 'icons/tray.png', tooltip: 'Pomodoro' })).toEqual({
      icon: 'icons/tray.png',
      title: null,
      tooltip: 'Pomodoro',
      menu: [],
    });
  });

  it('accepts only bundle paths', () => {
    expect(isBundlePath('a/b.png')).toBe(true);
    for (const value of ['', '/a', 'a/../b', 'a\\\\b', 'a//b', './a']) {
      expect(isBundlePath(value)).toBe(false);
    }
  });

  it('limits calls in a rolling window', () => {
    let now = 0;
    const limit = new RollingLimit(2, 1000, () => now);
    expect(limit.take()).toBeNull();
    expect(limit.take()).toBeNull();
    now = 400;
    expect(limit.take()).toBe(600);
    now = 1000;
    expect(limit.take()).toBeNull();
  });

  it('names the permission classes of a level 3 grant only', () => {
    expect(permissionClasses({ level: 3, features: ['network', 'exec', 'fsWrite'] })).toEqual([
      'NET',
      'CLI',
      'FS',
    ]);
    expect(permissionClasses({ level: 2, features: ['network'] })).toEqual([]);
  });
});

describe('app window chrome page', () => {
  it('is static: no state in the markup, a locked CSP, textContent only', () => {
    const html = appChromePageHtml();
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|eval\(/);
    expect(html).toContain('data-intent-app-revoke-close');
  });

  it('shows a sheet for a prompt or a secret request', () => {
    expect(chromeShowsSheet({ prompt: null, secret: null })).toBe(false);
    expect(
      chromeShowsSheet({ prompt: null, secret: { requestId: 'r', name: 'A', reason: null } }),
    ).toBe(true);
  });
});

describe('app links (window.open, target links, navigation)', () => {
  it('open only with the openExternal grant, its schemes and the shared rate limit', () => {
    const limit = new RollingLimit(10, 60_000, () => 0);
    const without = { level: 2, features: [] };
    expect(authorizeAppLink(without, null, 'https://a.com', limit)).toBeNull();
    const grant = { level: 2, features: ['openExternal'] };
    expect(authorizeAppLink(grant, null, 'https://a.com', limit)).toBe('https://a.com');
    expect(authorizeAppLink(grant, null, 'http://a.com', limit)).toBeNull();
    expect(
      authorizeAppLink(grant, { openExternal: { schemes: ['mailto'] } }, 'https://a.com', limit),
    ).toBeNull();
    for (let index = 0; index < 9; index += 1)
      authorizeAppLink(grant, null, 'https://a.com', limit);
    expect(authorizeAppLink(grant, null, 'https://a.com', limit)).toBeNull();
  });
});
