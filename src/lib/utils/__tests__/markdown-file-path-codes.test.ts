/** @vitest-environment jsdom */
import { describe, expect, it } from 'vitest';
import { decorateFilePathCodesInHtml } from '../markdown-file-path-codes';

describe('decorateFilePathCodesInHtml', () => {
  it('marks standalone inline code file paths (including line suffixes) as clickable buttons', () => {
    const input =
      '<p>Inspect <code>packages/cloudlands-fe/src/store/renderer/slices/workspace-navigation/sagas/workspace-navigation-tab-saga.ts:100</code> and <code>src/app.ts</code>.</p>';
    const output = decorateFilePathCodesInHtml(input, true);

    const template = document.createElement('template');
    template.innerHTML = output;
    const codes = Array.from(template.content.querySelectorAll('code'));
    expect(codes).toHaveLength(2);

    expect(codes[0]?.getAttribute('data-file-path')).toBe(
      'packages/cloudlands-fe/src/store/renderer/slices/workspace-navigation/sagas/workspace-navigation-tab-saga.ts:100',
    );
    expect(codes[0]?.getAttribute('role')).toBe('button');
    expect(codes[0]?.getAttribute('tabindex')).toBe('0');

    expect(codes[1]?.getAttribute('data-file-path')).toBe('src/app.ts');
    expect(codes[1]?.getAttribute('role')).toBe('button');
    expect(codes[1]?.getAttribute('tabindex')).toBe('0');
  });

  it('decorates bare filenames only when they include a line reference, ignoring bare code expressions', () => {
    const withLine = '<p>See <code>AGENTS.md:10</code> and <code>app.ts#L42</code>.</p>';
    const decorated = decorateFilePathCodesInHtml(withLine, true);
    const template = document.createElement('template');
    template.innerHTML = decorated;
    const buttons = Array.from(template.content.querySelectorAll('code[role="button"]'));
    expect(buttons.map((el) => el.getAttribute('data-file-path'))).toEqual([
      'AGENTS.md:10',
      'app.ts#L42',
    ]);

    const bareCodeExpressions =
      '<p><code>console.log</code> <code>process.env</code> <code>import.meta.env</code> <code>git.diff</code> <code>example.org</code></p>';
    expect(decorateFilePathCodesInHtml(bareCodeExpressions, true)).toBe(bareCodeExpressions);
  });

  it('skips code blocks, links, mentions, primitives, and non-file inline code', () => {
    const input = [
      '<pre class="code-block"><code>src/in-pre.ts:10</code></pre>',
      '<p><a href="src/in-link.ts"><code>src/in-link.ts:20</code></a></p>',
      '<p><span data-mention="true"><code>src/in-mention.ts</code></span></p>',
      '<div data-primitive-type="reference"><code>src/in-primitive.ts</code></div>',
      '<p><code>npm test</code> <code>localhost:3000</code> <code>v2.430.0</code></p>',
    ].join('');

    expect(decorateFilePathCodesInHtml(input, true)).toBe(input);
  });

  it('returns the input string unchanged when disabled or when no code tags are present', () => {
    const withCode = '<p><code>src/app.ts:12</code></p>';
    expect(decorateFilePathCodesInHtml(withCode, false)).toBe(withCode);

    const withoutCode = '<p>Plain text src/app.ts:12</p>';
    expect(decorateFilePathCodesInHtml(withoutCode, true)).toBe(withoutCode);
  });
});
