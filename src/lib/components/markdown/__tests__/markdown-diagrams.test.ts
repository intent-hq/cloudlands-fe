/** @vitest-environment jsdom */
import { waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { patchHtml } from '$lib/utils/patch-html-dom';
import { markdownDiagrams } from '../markdown-diagrams';

const mountMock = vi.hoisted(() =>
  vi.fn((_component: unknown, options: { target: HTMLElement; props: Record<string, unknown> }) => {
    const marker = document.createElement('span');
    marker.dataset.mountedKind = String(options.props.kind);
    marker.textContent = String(options.props.source);
    options.target.appendChild(marker);
    return { target: options.target, props: options.props };
  }),
);
const unmountMock = vi.hoisted(() => vi.fn());

vi.mock('svelte', async (importOriginal) => {
  const actual = await importOriginal<typeof import('svelte')>();
  return {
    ...actual,
    mount: mountMock,
    unmount: unmountMock,
  };
});

vi.mock('../MarkdownDiagram.svelte', () => ({ default: {} }));

async function flushMutations(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('markdownDiagrams with in-place HTML patching', () => {
  beforeEach(() => {
    mountMock.mockClear();
    unmountMock.mockClear();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('reconciles a ws-block diagram when incomplete JSON completes via a text-only patch', async () => {
    const root = document.createElement('div');
    const content = document.createElement('div');
    root.appendChild(content);
    document.body.appendChild(root);

    const htmlAction = patchHtml(
      content,
      '<pre><code class="language-ws-block">{"type":"dia</code></pre>',
    );
    const diagramsAction = markdownDiagrams(root, {
      enabled: true,
      workspaceId: 'ws-1',
      context: new Map(),
    });
    await flushMutations();

    expect(root.querySelector('[data-markdown-diagram]')).toBeNull();
    expect(mountMock).not.toHaveBeenCalled();

    const codeElement = content.querySelector('pre > code')!;
    const textNode = codeElement.firstChild as Text;

    // Complete the JSON without adding or removing any elements.
    htmlAction.update(
      '<pre><code class="language-ws-block">{"type":"diagram","nodes":[]}</code></pre>',
    );
    expect(codeElement.firstChild).toBe(textNode);

    let host: HTMLElement | null = null;
    await waitFor(() => {
      host = root.querySelector<HTMLElement>('[data-markdown-diagram="diagram"]');
      expect(host).not.toBeNull();
    });
    expect(mountMock).toHaveBeenCalledTimes(1);
    expect(mountMock.mock.calls[0]?.[1].props).toEqual({
      kind: 'diagram',
      source: '{"type":"diagram","nodes":[]}',
      workspaceId: 'ws-1',
    });

    // Unrelated updates elsewhere leave the mounted diagram untouched.
    htmlAction.update(
      '<pre><code class="language-ws-block">{"type":"diagram","nodes":[]}</code></pre><p>Following text</p>',
    );
    await flushMutations();

    expect(root.querySelector('[data-markdown-diagram="diagram"]')).toBe(host);
    expect(mountMock).toHaveBeenCalledTimes(1);
    expect(unmountMock).not.toHaveBeenCalled();

    diagramsAction.destroy();
  });

  it('reconciles a code block when its language class becomes mermaid via an attribute-only patch', async () => {
    const root = document.createElement('div');
    const content = document.createElement('div');
    root.appendChild(content);
    document.body.appendChild(root);

    const htmlAction = patchHtml(content, '<pre><code>graph TD; A--&gt;B</code></pre>');
    const diagramsAction = markdownDiagrams(root, {
      enabled: true,
      workspaceId: 'ws-1',
      context: new Map(),
    });
    await flushMutations();

    expect(root.querySelector('[data-markdown-diagram]')).toBeNull();

    htmlAction.update('<pre><code class="language-mermaid">graph TD; A--&gt;B</code></pre>');

    await waitFor(() => {
      expect(root.querySelector('[data-markdown-diagram="mermaid"]')).not.toBeNull();
    });
    expect(mountMock).toHaveBeenCalledTimes(1);
    expect(mountMock.mock.calls[0]?.[1].props).toEqual({
      kind: 'mermaid',
      source: 'graph TD; A-->B',
      workspaceId: 'ws-1',
    });

    diagramsAction.destroy();
  });
});
