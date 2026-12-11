// @verify-changed-triggers: static/html-file-preview-sandbox.html
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { previewDocument } from './html-file-preview-document';

function policyOf(doc: Document) {
  return doc.head.firstElementChild?.getAttribute('content') ?? '';
}

function parsed(source: string) {
  const output = previewDocument(source);
  expect(output).not.toBeNull();
  return new DOMParser().parseFromString(output!, 'text/html');
}

describe('previewDocument', () => {
  it('keeps inline and external scripts and event handlers', () => {
    const doc = parsed(
      `<html><head><script src="https://cdn.example/lib.js"></script></head>
      <body><button onclick="go()">Go</button><script>window.ran = true;</script></body></html>`,
    );
    const scripts = [...doc.querySelectorAll('script')];
    expect(scripts.map((script) => script.getAttribute('src'))).toEqual([
      'https://cdn.example/lib.js',
      null,
    ]);
    expect(scripts[1]?.textContent).toBe('window.ran = true;');
    expect(doc.querySelector('button')?.getAttribute('onclick')).toBe('go()');
  });

  it('puts the policy ahead of every source node, even a source policy', () => {
    const doc = parsed(
      `<head><meta http-equiv="Content-Security-Policy" content="default-src *"><script>1</script></head>`,
    );
    const first = doc.head.firstElementChild;
    expect(first?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(first?.getAttribute('content')).toBe(policyOf(parsed('<p>x</p>')));
    expect(doc.querySelectorAll('meta')).toHaveLength(1);
  });

  it('allows scripts and remote assets but no plain-http or form targets', () => {
    const directives = Object.fromEntries(
      policyOf(parsed('<p>x</p>'))
        .split(';')
        .map((part) => {
          const [name, ...sources] = part.trim().split(/\s+/);
          return [name, sources];
        }),
    );
    expect(directives['script-src']).toEqual(
      expect.arrayContaining(["'unsafe-inline'", "'unsafe-eval'", 'https:']),
    );
    expect(directives['default-src']).toEqual(["'none'"]);
    expect(directives['form-action']).toEqual(["'none'"]);
    expect(directives['base-uri']).toEqual(["'none'"]);
    for (const sources of Object.values(directives)) {
      expect(sources).not.toContain('http:');
      expect(sources).not.toContain('ws:');
      expect(sources).not.toContain('*');
    }
  });

  it('removes declarative navigation and nested frames, including inside templates', () => {
    const doc = parsed(
      `<head><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example"></head>
      <body><iframe src="https://evil.example"></iframe>
      <template><iframe src="https://evil.example"></iframe><p>kept</p></template>
      <a href="https://evil.example" target="_blank">out</a><a href="#part">in</a>
      <form action="https://evil.example"><button formaction="https://evil.example">x</button></form></body>`,
    );
    expect(doc.querySelector('base')).toBeNull();
    expect(doc.querySelector('iframe')).toBeNull();
    const template = doc.querySelector('template');
    expect(template?.content.querySelector('iframe')).toBeNull();
    expect(template?.content.querySelector('p')?.textContent).toBe('kept');
    const [outside, inside] = [...doc.querySelectorAll('a')];
    expect(outside?.hasAttribute('href')).toBe(false);
    expect(outside?.hasAttribute('target')).toBe(false);
    expect(inside?.getAttribute('href')).toBe('about:srcdoc#part');
    expect(doc.querySelector('form')?.hasAttribute('action')).toBe(false);
    expect(doc.querySelector('button')?.hasAttribute('formaction')).toBe(false);
  });

  it('keeps https stylesheets', () => {
    const doc = parsed(
      `<head><link rel="stylesheet" href="https://cdn.example/site.css"></head><body></body>`,
    );
    expect(doc.querySelector('link')?.getAttribute('href')).toBe('https://cdn.example/site.css');
  });

  it('matches the policy of the preview shell, so neither one narrows the other', () => {
    const shell = new DOMParser().parseFromString(
      readFileSync(resolve('static/html-file-preview-sandbox.html'), 'utf8'),
      'text/html',
    );
    const shellPolicy = shell
      .querySelector('meta[http-equiv="Content-Security-Policy"]')
      ?.getAttribute('content');
    expect(shellPolicy).toBe(parsed('<p>x</p>').head.firstElementChild?.getAttribute('content'));
  });

  it('refuses documents past the size limits', () => {
    expect(previewDocument('<div>'.repeat(200))).toBeNull();
  });
});
