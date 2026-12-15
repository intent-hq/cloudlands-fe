/** @vitest-environment jsdom */
import hljs from 'highlight.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearHighlightCache,
  escapeCodeHtml,
  getCachedHighlight,
  highlightAsync,
  normalizeHighlightLanguage,
} from '../code-highlighter';

const CODE = 'const x: number = 42;';
const LANG = 'typescript';

afterEach(() => {
  clearHighlightCache();
  vi.restoreAllMocks();
});

describe('escapeCodeHtml', () => {
  it('escapes HTML entities', () => {
    expect(escapeCodeHtml(`<a href="x">&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&#039;&lt;/a&gt;',
    );
  });
});

describe('highlightAsync', () => {
  it('resolves with highlighted HTML', async () => {
    const html = await highlightAsync(CODE, LANG);
    expect(html).toContain('hljs-');
    expect(html).toContain('42');
  });

  it('does not invoke highlight.js synchronously', () => {
    const highlightSpy = vi.spyOn(hljs, 'highlight');
    const autoSpy = vi.spyOn(hljs, 'highlightAuto');
    void highlightAsync(CODE, LANG);
    expect(highlightSpy).not.toHaveBeenCalled();
    expect(autoSpy).not.toHaveBeenCalled();
  });

  it('caches results: second call skips highlight.js', async () => {
    await highlightAsync(CODE, LANG);
    const highlightSpy = vi.spyOn(hljs, 'highlight');
    const autoSpy = vi.spyOn(hljs, 'highlightAuto');
    const html = await highlightAsync(CODE, LANG);
    expect(html).toContain('hljs-');
    expect(highlightSpy).not.toHaveBeenCalled();
    expect(autoSpy).not.toHaveBeenCalled();
  });

  it('dedupes concurrent identical requests', async () => {
    const highlightSpy = vi.spyOn(hljs, 'highlight');
    const [a, b] = await Promise.all([highlightAsync(CODE, LANG), highlightAsync(CODE, LANG)]);
    expect(a).toBe(b);
    expect(highlightSpy).toHaveBeenCalledTimes(1);
  });

  it('falls back to escaped code without calling highlightAuto for unknown languages', async () => {
    const autoSpy = vi.spyOn(hljs, 'highlightAuto');
    const html = await highlightAsync('<b>hello & world</b>', 'not-a-language');
    expect(autoSpy).not.toHaveBeenCalled();
    expect(html).toBe('&lt;b&gt;hello &amp; world&lt;/b&gt;');
  });

  it('normalizes fence aliases and strips metadata without invoking highlightAuto', async () => {
    const highlightSpy = vi.spyOn(hljs, 'highlight');
    const autoSpy = vi.spyOn(hljs, 'highlightAuto');

    expect(normalizeHighlightLanguage('svelte')).toBe('xml');
    expect(normalizeHighlightLanguage('vue')).toBe('xml');
    expect(normalizeHighlightLanguage('tsx')).toBe('typescript');
    expect(normalizeHighlightLanguage('jsx')).toBe('javascript');
    expect(normalizeHighlightLanguage('toml')).toBe('ini');
    expect(normalizeHighlightLanguage('ts title="foo.ts" {1,3}')).toBe('ts');

    const svelteHtml = await highlightAsync('<div>{name}</div>', 'svelte');
    const tsxHtml = await highlightAsync('const el = <App />;', 'tsx title="App.tsx"');
    const tomlHtml = await highlightAsync('[section]\nkey = "val"', 'toml');

    expect(svelteHtml).toContain('hljs-');
    expect(tsxHtml).toContain('hljs-');
    expect(tomlHtml).toContain('hljs-');
    expect(autoSpy).not.toHaveBeenCalled();
    expect(highlightSpy).toHaveBeenCalledWith('<div>{name}</div>', { language: 'xml' });
    expect(highlightSpy).toHaveBeenCalledWith('const el = <App />;', { language: 'typescript' });
    expect(highlightSpy).toHaveBeenCalledWith('[section]\nkey = "val"', { language: 'ini' });
  });

  it('ignores inherited Object.prototype keys when normalizing fence languages', async () => {
    const autoSpy = vi.spyOn(hljs, 'highlightAuto');

    expect(normalizeHighlightLanguage('constructor')).toBe('constructor');
    expect(normalizeHighlightLanguage('toString')).toBe('tostring');
    expect(normalizeHighlightLanguage('valueOf')).toBe('valueof');
    expect(normalizeHighlightLanguage('__proto__')).toBe('__proto__');

    const html = await highlightAsync('<b>safe</b>', 'constructor');
    expect(autoSpy).not.toHaveBeenCalled();
    expect(html).toBe('&lt;b&gt;safe&lt;/b&gt;');
  });

  it('falls back to escaped code when highlight.js throws', async () => {
    vi.spyOn(hljs, 'highlight').mockImplementation(() => {
      throw new Error('boom');
    });
    const html = await highlightAsync('<b>&</b>', LANG);
    expect(html).toBe('&lt;b&gt;&amp;&lt;/b&gt;');
  });

  it('skips highlight.js when every requester reports stale', async () => {
    const highlightSpy = vi.spyOn(hljs, 'highlight');
    const html = await highlightAsync(CODE, LANG, () => true);
    expect(highlightSpy).not.toHaveBeenCalled();
    expect(html).toBe(escapeCodeHtml(CODE));
    // Stale results are never cached
    expect(getCachedHighlight(CODE, LANG)).toBeNull();
  });

  it('still highlights when at least one concurrent requester is live', async () => {
    const [stale, live] = await Promise.all([
      highlightAsync(CODE, LANG, () => true),
      highlightAsync(CODE, LANG, () => false),
    ]);
    expect(live).toContain('hljs-');
    expect(stale).toBe(live);
    expect(getCachedHighlight(CODE, LANG)).toBe(live);
  });

  it('does not cache oversize results', async () => {
    const huge = 'x'.repeat(200_000);
    await highlightAsync(huge, 'plaintext');
    expect(getCachedHighlight(huge, 'plaintext')).toBeNull();
  });

  it('in-flight resolution does not repopulate a cleared cache', async () => {
    const pending = highlightAsync(CODE, LANG);
    clearHighlightCache();
    await pending;
    expect(getCachedHighlight(CODE, LANG)).toBeNull();
  });
});

describe('getCachedHighlight', () => {
  it('returns null before highlighting and the HTML after', async () => {
    expect(getCachedHighlight(CODE, LANG)).toBeNull();
    const html = await highlightAsync(CODE, LANG);
    expect(getCachedHighlight(CODE, LANG)).toBe(html);
  });

  it('is keyed by language as well as code', async () => {
    await highlightAsync(CODE, LANG);
    expect(getCachedHighlight(CODE, 'plaintext')).toBeNull();
  });

  it('never invokes highlight.js', () => {
    const highlightSpy = vi.spyOn(hljs, 'highlight');
    const autoSpy = vi.spyOn(hljs, 'highlightAuto');
    getCachedHighlight(CODE, LANG);
    expect(highlightSpy).not.toHaveBeenCalled();
    expect(autoSpy).not.toHaveBeenCalled();
  });
});
