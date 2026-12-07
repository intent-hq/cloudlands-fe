/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { warmImport } from '../../../../test/warm-import';

const handleLink = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
const dispatch = vi.hoisted(() => vi.fn());

vi.mock('$features/navigation/link-handler', () => ({ handleLink }));
vi.mock('$lib/components/patterns/notify', () => ({
  notify: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    dispatch,
  }),
);
const liveTitles = vi.hoisted(() => {
  let titles: Record<string, string> = {};
  return {
    lookup: (ws: string, id: string) => titles[`${ws}/${id}`],
    set(next: Record<string, string>) {
      titles = next;
    },
  };
});
vi.mock('$lib/utils/store-note-title-lookup', () => ({
  storeNoteTitleLookup: (ws: string, id: string) => liveTitles.lookup(ws, id),
}));

warmImport(() => import('../MarkdownViewer.svelte'));

describe('MarkdownViewer panel navigation', () => {
  beforeEach(() => {
    handleLink.mockClear();
    dispatch.mockClear();
  });

  it('opens a file mention at its captured line', async () => {
    const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
    render(MarkdownViewer, {
      props: { content: 'see docs/chl-spec.md:2471 for details', workspaceId: 'ws-1' },
    });

    await fireEvent.click(await screen.findByText('docs/chl-spec.md:2471'));

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceNavigation/openWorkspaceFile',
        payload: [
          'ws-1',
          'docs/chl-spec.md',
          expect.objectContaining({ line: 2471, preferDiffIfChanged: true }),
        ],
      }),
    );
  });

  it('reveals and expands a folder mention in the Files sidebar', async () => {
    const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
    render(MarkdownViewer, {
      props: { content: 'see @src/lib/ for details', workspaceId: 'ws-1' },
    });

    await fireEvent.click(await screen.findByText('src/lib/'));

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'appLayout/locateItemInSidebarRequested',
        payload: ['ws-1', { sidebarTabId: 'files', type: 'file', filePath: 'src/lib/' }],
      }),
    );
  });

  it('shows a note chip with its current title, falling back to the saved one', async () => {
    liveTitles.set({ 'ws-1/n-1': 'Meeting (renamed)' });
    const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
    const view = render(MarkdownViewer, {
      props: { content: 'see @note[n-1:Meeting with Andre] now', workspaceId: 'ws-1' },
    });
    expect(await screen.findByText('Meeting (renamed)')).toBeTruthy();
    view.unmount();

    liveTitles.set({});
    render(MarkdownViewer, {
      props: { content: 'see @note[n-1:Meeting with Andre] now', workspaceId: 'ws-1' },
    });
    expect(await screen.findByText('Meeting with Andre')).toBeTruthy();
  });

  it('opens a same-workspace @note[id:title] chip in the viewer workspace', async () => {
    liveTitles.set({});
    const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
    render(MarkdownViewer, {
      props: { content: 'see @note[n-1:Meeting with Andre] now', workspaceId: 'ws-1' },
    });

    await fireEvent.click(await screen.findByText('Meeting with Andre'));

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceNavigation/openWorkspaceNote',
        payload: ['ws-1', 'n-1', expect.anything()],
      }),
    );
  });

  it('opens a cross-workspace @note chip through its workspace-qualified link', async () => {
    const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
    render(MarkdownViewer, {
      props: { content: 'see @note[ws-2/n-9:Other plan] now', workspaceId: 'ws-1' },
    });

    await fireEvent.click(await screen.findByText('Other plan'));

    expect(handleLink).toHaveBeenCalledWith(
      'intent://local/ws-2/note/n-9',
      expect.objectContaining({ workspaceId: 'ws-1' }),
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('opens a workspace-qualified @note chip for the viewer workspace in place', async () => {
    const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
    render(MarkdownViewer, {
      props: { content: 'see @note[ws-1/n-2:Own plan] now', workspaceId: 'ws-1' },
    });

    await fireEvent.click(await screen.findByText('Own plan'));

    expect(handleLink).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workspaceNavigation/openWorkspaceNote',
        payload: ['ws-1', 'n-2', expect.anything()],
      }),
    );
  });

  it('passes a captured line through the file-click callback', async () => {
    const onFileClick = vi.fn();
    const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
    render(MarkdownViewer, {
      props: { content: '@src/a.ts:10', workspaceId: 'ws-1', onFileClick },
    });

    await fireEvent.click(await screen.findByText('src/a.ts:10'));

    expect(onFileClick).toHaveBeenCalledWith('src/a.ts', expect.objectContaining({ line: 10 }));
  });

  it('uses the owning chat workspace and rendered source panel for markdown links', async () => {
    const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
    const { container } = render(MarkdownViewer, {
      props: { content: '[Open file](src/scoped.ts)', workspaceId: 'owning-workspace' },
    });
    container.setAttribute('data-panel-id', 'panel-chat');

    const link = await screen.findByRole('link', { name: 'Open file' });
    await fireEvent.click(link);

    await waitFor(() =>
      expect(handleLink).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          workspaceId: 'owning-workspace',
          sourcePanelId: 'panel-chat',
          rawHref: 'src/scoped.ts',
        }),
      ),
    );
    expect(handleLink.mock.calls[0]?.[1]).not.toHaveProperty('openInAdjacentPanel');
    expect(handleLink.mock.calls[0]?.[1]).not.toHaveProperty('openInNewAdjacentPanel');
  });

  it('forwards forceExternal for http(s) links when forceExternalLinks is set', async () => {
    const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
    render(MarkdownViewer, {
      props: {
        content: '[PR #1](https://github.com/intent-hq/cloudlands-fe/pull/1)',
        workspaceId: 'owning-workspace',
        forceExternalLinks: true,
      },
    });

    const link = await screen.findByRole('link', { name: 'PR #1' });
    await fireEvent.click(link);

    await waitFor(() =>
      expect(handleLink).toHaveBeenCalledWith(
        'https://github.com/intent-hq/cloudlands-fe/pull/1',
        expect.objectContaining({ forceExternal: true }),
      ),
    );
  });

  it('does not forward forceExternal by default', async () => {
    const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
    render(MarkdownViewer, {
      props: {
        content: '[PR #1](https://github.com/intent-hq/cloudlands-fe/pull/1)',
        workspaceId: 'owning-workspace',
      },
    });

    const link = await screen.findByRole('link', { name: 'PR #1' });
    await fireEvent.click(link);

    await waitFor(() => expect(handleLink).toHaveBeenCalled());
    expect(handleLink.mock.calls[0]?.[1]).not.toHaveProperty('forceExternal');
  });

  it('forwards modified Enter for a focused markdown link', async () => {
    const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
    render(MarkdownViewer, {
      props: { content: '[Open note](intent://local/note/spec)', workspaceId: 'owning-workspace' },
    });

    const link = await screen.findByRole('link', { name: 'Open note' });
    await fireEvent.keyDown(link, { key: 'Enter', ctrlKey: true });

    expect(handleLink).toHaveBeenCalledWith(
      expect.stringContaining('intent://local/note/spec'),
      expect.objectContaining({ event: expect.any(KeyboardEvent) }),
    );
  });

  it.each(['https://example.com/image.png', 'data:image/png;base64,iVBORw0KGgo='])(
    'keeps linked %s images navigating while offering their own actions',
    async (src) => {
      const MarkdownViewer = (await import('../MarkdownViewer.svelte')).default;
      const { container } = render(MarkdownViewer, {
        props: { content: `[![linked image](${src})](https://example.com/details)` },
      });
      const link = await screen.findByRole('link', { name: /linked image/i });
      link.focus();
      const trigger = await screen.findByRole('button', { name: /image options/i });
      const image = container.querySelector('img')!;
      expect(image.tabIndex).toBe(-1);
      await fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      expect(await screen.findByRole('menuitem', { name: /copy image/i })).toBeTruthy();
      expect(handleLink).not.toHaveBeenCalled();
      await fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      expect(await fireEvent.contextMenu(image)).toBe(false);
      expect(await screen.findByRole('menuitem', { name: /copy image/i })).toBeTruthy();
      expect(handleLink).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
      await fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await fireEvent.click(image);
      expect(handleLink).toHaveBeenCalledWith(
        'https://example.com/details',
        expect.objectContaining({ rawHref: 'https://example.com/details' }),
      );
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );
});
