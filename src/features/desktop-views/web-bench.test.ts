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
