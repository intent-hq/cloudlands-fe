import { expect } from '@playwright/test';
import { test } from './root-browser-fixtures';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createBrowserAccessServer } from '../src/features/intent-web/main/browser-access-server';
import {
  HTML_FILE_PREVIEW_SANDBOX,
  HTML_FILE_PREVIEW_SHELL,
} from '../src/features/file/utils/html-file-preview';
import { previewDocument } from '../src/features/file/utils/html-file-preview-document';

const sample = `<!doctype html><html><head>
<script src="https://cdn.example/lib.js"></script>
</head><body>
<button id="add" onclick="document.body.dataset.clicked = 'yes'">Add</button>
<a id="jump" href="#part">Jump</a>
<div style="height: 3000px"></div>
<h2 id="part">Part</h2>
<script>
  document.body.dataset.inline = 'ran';
  document.body.dataset.cdn = String(window.cdnLoaded === true);
  try { window.top.document.title; document.body.dataset.top = 'reachable'; }
  catch { document.body.dataset.top = 'blocked'; }
  document.body.dataset.popup = window.open('https://example.com') ? 'opened' : 'blocked';
  fetch('http://127.0.0.1:9/leak').catch(() => {});
  try { new WebSocket('ws://127.0.0.1:9/leak'); } catch {}
</script></body></html>`;

test('runs preview scripts in the shell under the production app policy', async ({
  page: host,
}) => {
  const output = await mkdtemp(join(tmpdir(), 'intent-html-file-preview-'));
  const accessKey = 'html-file-preview-fixture-key';
  const web = createBrowserAccessServer({
    webRoot: output,
    getAccessKey: () => accessKey,
    listConnections: async () => [],
    openUpstream: async () => {
      throw new Error('Unexpected daemon request');
    },
    loginText: () => ({
      lang: 'en',
      title: 'Sign in',
      prompt: 'Access key',
      keyLabel: 'Access key',
      submit: 'Sign in',
      invalidKey: 'Invalid key',
      codeUsed: 'Expired code',
      codeReady: 'Ready',
      tooManyAttempts: 'Try again',
    }),
    handleAuthenticatedRequest: async () => false,
    log: { info() {}, warn() {} },
  });
  let loopbackRequests = 0;
  try {
    await copyFile(resolve('src/app.html'), join(output, 'index.html'));
    await copyFile(
      resolve(`static${HTML_FILE_PREVIEW_SHELL}`),
      join(output, HTML_FILE_PREVIEW_SHELL.slice(1)),
    );
    execFileSync(process.execPath, ['scripts/inject-production-i18n.mjs', output]);
    expect(await readFile(join(output, 'index.html'), 'utf8')).not.toContain(
      "script-src 'self' 'unsafe-inline'",
    );

    const baseUrl = `http://127.0.0.1:${await web.listen(0)}`;
    await host.request.get(`${baseUrl}/?key=${accessKey}`, { maxRedirects: 0 });
    const shell = await host.request.get(`${baseUrl}${HTML_FILE_PREVIEW_SHELL}`);
    expect(shell.headers()['x-frame-options']).toBe('SAMEORIGIN');
    expect(shell.headers()['content-security-policy']).toBe("frame-ancestors 'self'");

    await host.route('https://cdn.example/lib.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: 'window.cdnLoaded = true;' }),
    );
    await host.route('http://127.0.0.1:9/**', (route) => {
      loopbackRequests += 1;
      return route.fulfill({ body: 'leak' });
    });
    await host.goto(`${baseUrl}/index.html`);
    await host.evaluate(
      ({ sandbox, src, documentHtml }) => {
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', sandbox);
        frame.id = 'preview';
        addEventListener('message', (event) => {
          if (event.source !== frame.contentWindow || event.data?.type !== 'bootstrap') return;
          frame.contentWindow!.postMessage(
            { channel: 'c1', type: 'initialize', documentHtml },
            '*',
          );
        });
        frame.src = `${src}#c1`;
        document.body.append(frame);
      },
      {
        sandbox: HTML_FILE_PREVIEW_SANDBOX,
        src: HTML_FILE_PREVIEW_SHELL,
        documentHtml: previewDocument(sample)!,
      },
    );

    const preview = host.frameLocator('#preview');
    await expect(preview.locator('body')).toHaveAttribute('data-inline', 'ran');
    await expect(preview.locator('body')).toHaveAttribute('data-cdn', 'true');
    await expect(preview.locator('body')).toHaveAttribute('data-top', 'blocked');
    await expect(preview.locator('body')).toHaveAttribute('data-popup', 'blocked');
    // The bare app shell's splash covers the frame, so dispatch instead of a pointer click.
    await preview.getByRole('button', { name: 'Add' }).dispatchEvent('click');
    await expect(preview.locator('body')).toHaveAttribute('data-clicked', 'yes');
    await preview.locator('#jump').dispatchEvent('click');
    await expect
      .poll(() => preview.locator('#part').evaluate((part) => part.getBoundingClientRect().top))
      .toBeLessThan(150);
    await expect(preview.locator('body')).toHaveAttribute('data-inline', 'ran');
    expect(loopbackRequests).toBe(0);
  } finally {
    await web.close();
    await rm(output, { recursive: true, force: true });
  }
});
