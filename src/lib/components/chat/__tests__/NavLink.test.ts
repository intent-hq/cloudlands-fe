/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { warmImport } from '../../../../test/warm-import';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  goto: vi.fn(() => Promise.resolve()),
  handleLink: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('$app/navigation', async (importOriginal) => {
  const { landingNavigation } =
    await import('$store/renderer/utils/test-helpers/landing-navigation');
  return {
    ...(await importOriginal<typeof import('$app/navigation')>()),
    goto: landingNavigation(mocks.goto),
  };
});
vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    dispatch: mocks.dispatch,
  }),
);
vi.mock('$features/navigation/link-handler', () => ({ handleLink: mocks.handleLink }));

beforeEach(() => {
  mocks.dispatch.mockClear();
  mocks.goto.mockClear();
  mocks.handleLink.mockClear();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
});

// Pre-warm the component module graph so the cold dynamic import is not
// billed to the first test's timeout (intent-hq/monorepo#1464).
warmImport(() => import('../NavLink.svelte'));

describe('NavLink', () => {
  it('dispatches the canonical registry target for known hash aliases', async () => {
    const NavLink = (await import('../NavLink.svelte')).default;
    render(NavLink, { props: { target: '/settings#default-model', label: 'Default model' } });

    await fireEvent.click(screen.getByRole('link', { name: /Default model/ }));

    await waitFor(() => expect(mocks.goto).toHaveBeenCalledWith('/settings#default-model'));
    await waitFor(() =>
      expect(mocks.dispatch).toHaveBeenCalledWith({
        type: 'uiHighlight/requestUiHighlight',
        payload: ['utility-default-model'],
      }),
    );
  });

  it('falls back to the raw hash on a resolvable path when no registry target matches', async () => {
    // /workspace/{id} passes the resolvable check (dynamic route); the hash
    // itself isn't in the registry, so we expect the raw-hash fallback.
    const NavLink = (await import('../NavLink.svelte')).default;
    render(NavLink, {
      props: { target: '/workspace/abc-123#unknown-target', label: 'Workspace anchor' },
    });

    await fireEvent.click(screen.getByRole('link', { name: /Workspace anchor/ }));

    await waitFor(() =>
      expect(mocks.dispatch).toHaveBeenCalledWith({
        type: 'uiHighlight/requestUiHighlight',
        payload: ['unknown-target'],
      }),
    );
    // A workspace route keeps its hash and also opens the workspace's tab.
    expect(mocks.goto).toHaveBeenCalledWith('/workspace/abc-123#unknown-target');
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'tabState/openWorkspaceTab', payload: ['abc-123'] }),
    );
  });

  it('routes intent:// targets through the workspaces link handler instead of goto', async () => {
    const NavLink = (await import('../NavLink.svelte')).default;
    const target = 'intent://local/ws-123/note/note-456';
    const { container } = render(NavLink, {
      props: { target, label: 'Open note', workspaceId: 'ws-123' },
    });
    container.firstElementChild?.setAttribute('data-panel-id', 'panel-chat');

    await fireEvent.click(screen.getByRole('link', { name: /Open note/ }));

    await waitFor(() =>
      expect(mocks.handleLink).toHaveBeenCalledWith(
        target,
        expect.objectContaining({ workspaceId: 'ws-123', event: expect.any(MouseEvent) }),
      ),
    );
    expect(mocks.goto).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('routes short-form intent:// note targets through the workspaces link handler', async () => {
    const NavLink = (await import('../NavLink.svelte')).default;
    const target = 'intent://local/note/spec';
    render(NavLink, { props: { target, label: 'Spec' } });

    await fireEvent.click(screen.getByRole('link', { name: /Spec/ }));

    await waitFor(() =>
      expect(mocks.handleLink).toHaveBeenCalledWith(
        target,
        expect.objectContaining({ event: expect.any(MouseEvent) }),
      ),
    );
    expect(mocks.goto).not.toHaveBeenCalled();
  });

  it('renders as plain text (no anchor) when the target does not resolve', async () => {
    const NavLink = (await import('../NavLink.svelte')).default;
    render(NavLink, { props: { target: '/specialists', label: 'Open Specialists' } });

    expect(screen.queryByRole('link')).toBeNull();
    const fallback = screen.getByText('Open Specialists');
    expect(fallback.tagName).toBe('SPAN');
    expect(fallback.hasAttribute('data-nav-link-unresolved')).toBe(true);

    await fireEvent.click(fallback);
    expect(mocks.goto).not.toHaveBeenCalled();
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('renders nothing when both target and label are empty/unresolvable without a label', async () => {
    const NavLink = (await import('../NavLink.svelte')).default;
    const { container } = render(NavLink, { props: { target: '', label: '' } });

    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('[data-nav-link-unresolved]')).toBeNull();
  });
});
