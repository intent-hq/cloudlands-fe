// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { approveWebBench, approvedWebView, readWebShell, webBench } from './web-bench';
vi.mock('$lib/utils/platform-capabilities', () => ({ isElectronPlatform: () => false }));

it('binds web approval and script integrity to the deployed code', async () => {
  const meta = document.createElement('meta');
  meta.name = 'intent-web-bench';
  const digest = 'a'.repeat(64);
  meta.content = '0.4.9:' + digest;
  expect(webBench()).toBeUndefined();
  document.head.append(meta);
  try {
    expect(approvedWebView()).toBeUndefined();
    expect(webBench()?.name).toBe('Bench');
    meta.dataset.viewName = 'Research';
    expect(webBench()?.name).toBe('Research');
    approveWebBench(true);
    expect(approvedWebView()?.shellDigest).toBe(digest);
    const load = readWebShell(digest);
    const script = document.head.querySelector<HTMLScriptElement>('script[data-digest]')!;
    expect(script.integrity).toBe('sha256-' + btoa('\xaa'.repeat(32)));
    Object.assign(script, { intentCss: 'test' });
    script.dispatchEvent(new Event('load'));
    expect(await load).toEqual({ digest, css: 'test' });
    expect(script.isConnected).toBe(false);
    meta.content = '0.4.10:' + 'b'.repeat(64);
    expect(approvedWebView()).toBeUndefined();
    await expect(readWebShell(digest)).rejects.toThrow('Unapproved');
  } finally {
    approveWebBench(false);
    meta.remove();
  }
});

it('rejects changed browser code even when the stored digest still matches approval', async () => {
  const { installWebBench, removeWebBench } = await import('./web-bench');
  const digest = 'b'.repeat(64);
  try {
    installWebBench({ digest, script: 'changed', version: '0.4.9', github: false });
    await expect(readWebShell(digest)).rejects.toThrow('Modified shell');
    expect(document.querySelector('script[data-digest]')).toBeNull();
  } finally {
    removeWebBench();
  }
});

it('keeps separate approvals and removes only the selected installation', async () => {
  const { installWebBench, removeWebBench, selectWebView, webViews } = await import('./web-bench');
  const first = { script: 'first', version: '1.0.0', github: false, digest: 'a'.repeat(64) };
  const next = { ...first, id: 'team', name: 'Team', digest: 'b'.repeat(64) };
  try {
    installWebBench(first);
    installWebBench(next);
    expect(webViews().map((v) => v.id)).toEqual(['intent-bench', 'team']);
    expect(approvedWebView()?.id).toBe('team');
    selectWebView('intent-bench');
    expect(approvedWebView()?.shellDigest).toBe(first.digest);
    approveWebBench(false);
    selectWebView('team');
    expect(approvedWebView()?.shellDigest).toBe(next.digest);
    removeWebBench('intent-bench');
    expect(webViews().map((v) => v.id)).toEqual(['team']);
    removeWebBench('team');
    expect(webViews()).toEqual([]);
    expect(approvedWebView()).toBeUndefined();
  } finally {
    removeWebBench('team');
    removeWebBench('intent-bench');
  }
});
