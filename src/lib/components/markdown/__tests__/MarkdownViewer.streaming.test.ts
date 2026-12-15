/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MarkdownViewer from '../MarkdownViewer.svelte';

const processMarkdown = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/markdown-processor', () => ({ processMarkdownToHTML: processMarkdown }));

async function settle() {
  await vi.advanceTimersByTimeAsync(0);
  await tick();
}

function deferred() {
  let resolve!: (html: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'performance',
      'requestAnimationFrame',
      'cancelAnimationFrame',
    ],
  });
  vi.advanceTimersByTime(1000);
  processMarkdown.mockReset().mockImplementation(async (content: string) => `<p>${content}</p>`);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('streaming Markdown scheduling', () => {
  it('renders immediately, then coalesces to the latest input every 150 ms', async () => {
    const view = render(MarkdownViewer, { content: 'first', isStreaming: true });
    await settle();
    expect(view.container.textContent?.trim()).toBe('first');
    await vi.advanceTimersByTimeAsync(50);
    await view.rerender({ content: 'second' });
    await vi.advanceTimersByTimeAsync(50);
    await view.rerender({ content: 'third' });
    await vi.advanceTimersByTimeAsync(49);
    expect(processMarkdown.mock.calls.map(([content]) => content)).toEqual(['first']);
    await vi.advanceTimersByTimeAsync(1);
    expect(view.container.textContent?.trim()).toBe('third');
    expect(processMarkdown.mock.calls.map(([content]) => content)).toEqual(['first', 'third']);
  });

  it('flushes final content immediately and cancels the pending streaming update', async () => {
    const view = render(MarkdownViewer, { content: 'first', isStreaming: true });
    await settle();
    await vi.advanceTimersByTimeAsync(50);
    await view.rerender({ content: 'pending' });
    await view.rerender({ content: '**complete**', isStreaming: false });
    await settle();
    expect(view.container.textContent?.trim()).toBe('**complete**');
    expect(processMarkdown.mock.calls.map(([content]) => content)).toEqual([
      'first',
      '**complete**',
    ]);
    expect(processMarkdown.mock.lastCall?.[1]).toMatchObject({ renderMath: true });
    await vi.advanceTimersByTimeAsync(300);
    expect(processMarkdown).toHaveBeenCalledTimes(2);
  });

  it.each(['resolve', 'reject'] as const)(
    'ignores an obsolete render that later %ss',
    async (outcome) => {
      const old = deferred();
      processMarkdown.mockImplementationOnce(() => old.promise);
      const view = render(MarkdownViewer, { content: '**old**', isStreaming: true });
      await settle();
      await view.rerender({ content: '**new**', isStreaming: false });
      await settle();
      if (outcome === 'resolve') old.resolve('<p>obsolete result</p>');
      else old.reject(new Error('obsolete failure'));
      await settle();
      expect(view.container.textContent?.trim()).toBe('**new**');
    },
  );

  it('invalidates in-flight work as soon as a newer input is queued', async () => {
    const old = deferred();
    processMarkdown.mockImplementationOnce(() => old.promise);
    const view = render(MarkdownViewer, { content: 'first', isStreaming: true });
    await settle();
    await vi.advanceTimersByTimeAsync(50);
    await view.rerender({ content: 'latest' });
    old.resolve('<p>obsolete result</p>');
    await settle();
    expect(view.container.textContent?.trim()).not.toContain('obsolete result');
    await vi.advanceTimersByTimeAsync(100);
    expect(view.container.textContent?.trim()).toBe('latest');
  });

  it('uses the latest rendering context when the trailing update starts', async () => {
    const view = render(MarkdownViewer, {
      content: '**same**',
      isStreaming: true,
      workspaceId: 'old',
    });
    await settle();
    await vi.advanceTimersByTimeAsync(50);
    await view.rerender({
      workspaceId: 'new',
      renderRichFencesAsCode: true,
      taskBlockRenderMode: 'content',
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(processMarkdown.mock.lastCall?.[1]).toMatchObject({
      workspaceId: 'new',
      renderRichFencesAsCode: true,
      taskBlockRenderMode: 'content',
      renderMath: false,
    });
  });

  it('clears empty content and starts the next streaming session immediately', async () => {
    const view = render(MarkdownViewer, { content: '**first**', isStreaming: true });
    await settle();
    await view.rerender({ content: '' });
    await vi.advanceTimersByTimeAsync(150);
    expect(view.container.textContent?.trim()).toBe('');
    await view.rerender({ content: '**complete**', isStreaming: false });
    await settle();
    await view.rerender({ content: 'new session', isStreaming: true });
    await settle();
    expect(view.container.textContent?.trim()).toBe('new session');
  });

  it('escapes a failed render and can publish subsequent content', async () => {
    const unsafe = '<img src=x onerror="alert(1)">';
    processMarkdown.mockRejectedValueOnce(new Error('processing failed'));
    const view = render(MarkdownViewer, { content: unsafe, isStreaming: true });
    await settle();
    expect(view.container.textContent?.trim()).toBe(unsafe);
    expect(view.container.querySelector('img')).toBeNull();
    await view.rerender({ content: 'recovered' });
    await vi.advanceTimersByTimeAsync(150);
    expect(view.container.textContent?.trim()).toBe('recovered');
  });

  it('cancels queued work on unmount', async () => {
    const view = render(MarkdownViewer, { content: 'first', isStreaming: true });
    await settle();
    await vi.advanceTimersByTimeAsync(50);
    await view.rerender({ content: 'pending' });
    view.unmount();
    await vi.advanceTimersByTimeAsync(300);
    expect(processMarkdown.mock.calls.map(([content]) => content)).toEqual(['first']);
  });
});

describe('pending Markdown media provenance', () => {
  for (const isStreaming of [false, true]) {
    it(`checks current file authority after processing (streaming=${isStreaming})`, async () => {
      const pending = deferred();
      processMarkdown.mockImplementationOnce(() => pending.promise);
      let local = true;
      const view = render(MarkdownViewer, {
        content: '![preview](intent://local/file/output.png)',
        isStreaming,
        canOpenFile: () => local,
      });
      await settle();
      pending.resolve(
        '<img src="workspace-file://workspace/output.png" alt="preview"><video src="workspace-file://workspace/output.mp4"></video>',
      );
      local = false;
      await settle();
      expect(view.container.querySelectorAll('[src^="workspace-file:"]')).toHaveLength(0);
      expect(view.container.querySelector('[data-testid="media-unavailable"]')).not.toBeNull();
    });
  }
});

describe('streaming text selection stability', () => {
  function selectTextIn(node: Text, needle: string): Selection {
    const start = node.data.indexOf(needle);
    expect(start).toBeGreaterThanOrEqual(0);
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + needle.length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection;
  }

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
  });

  it('keeps text selected across streaming updates in both earlier and active paragraphs', async () => {
    processMarkdown.mockImplementation(async (content: string) =>
      content
        .split('\n\n')
        .map((paragraph) => `<p>${paragraph}</p>`)
        .join(''),
    );

    const view = render(MarkdownViewer, {
      content: 'First paragraph stays here.\n\nSecond paragraph starts',
      isStreaming: true,
    });
    await settle();

    const [firstP, secondP] = view.container.querySelectorAll('p');
    const secondText = secondP!.firstChild as Text;
    const activeSelection = selectTextIn(secondText, 'Second paragraph');

    await vi.advanceTimersByTimeAsync(150);
    await view.rerender({
      content: 'First paragraph stays here.\n\nSecond paragraph starts streaming more words',
      isStreaming: true,
    });
    await settle();

    expect(view.container.querySelectorAll('p')[0]).toBe(firstP);
    expect(view.container.querySelectorAll('p')[1]).toBe(secondP);
    expect(activeSelection.isCollapsed).toBe(false);
    expect(activeSelection.toString()).toBe('Second paragraph');

    const firstSelection = selectTextIn(firstP!.firstChild as Text, 'paragraph stays');
    await vi.advanceTimersByTimeAsync(150);
    await view.rerender({
      content:
        'First paragraph stays here.\n\nSecond paragraph starts streaming more words.\n\nThird paragraph.',
      isStreaming: true,
    });
    await settle();

    expect(firstSelection.isCollapsed).toBe(false);
    expect(firstSelection.toString()).toBe('paragraph stays');
  });

  it('keeps text selected when streaming finishes for both markdown and plain text', async () => {
    for (const content of ['Plain streamed reply without syntax', '**Formatted** streamed reply']) {
      processMarkdown.mockImplementation(async (value: string) => `<p>${value}</p>`);
      const view = render(MarkdownViewer, { content, isStreaming: true });
      await settle();

      const viewerRoot = view.container.querySelector('.markdown-viewer')!;
      const paragraph = view.container.querySelector('p')!;
      const selection = selectTextIn(paragraph.firstChild as Text, 'streamed reply');

      await view.rerender({ content, isStreaming: false });
      await settle();

      expect(view.container.querySelector('.markdown-viewer')).toBe(viewerRoot);
      expect(view.container.querySelector('p')).toBe(paragraph);
      expect(selection.isCollapsed).toBe(false);
      expect(selection.toString()).toBe('streamed reply');
      view.unmount();
    }
  });

  it('splits workspace-relative mp4 embeds into ChatVideoBlock once finalized', async () => {
    const view = render(MarkdownViewer, {
      content: '![Demo](videos/demo.mp4)',
      workspaceId: 'workspace-1',
      isStreaming: true,
      skipVideoSplit: true,
    });
    await settle();
    expect(view.container.querySelector('[data-chat-video]')).toBeNull();

    await view.rerender({
      content: '![Demo](videos/demo.mp4)',
      workspaceId: 'workspace-1',
      isStreaming: false,
      skipVideoSplit: false,
    });
    await settle();
    expect(view.container.querySelector('[data-chat-video]')).toBeTruthy();
  });
});
