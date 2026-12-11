// @verify-changed-triggers: ../NewSpaceModal.svelte, ../../ui/dialog/dialog-overlay.svelte,
//   ../../ui/select/select-content.svelte, ../../ui/MediaLightbox.svelte, ../../ui/Portal.svelte

import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import NewSpaceModal from '../NewSpaceModal.svelte';

vi.mock('$lib/components/workspace/CompactWorkspaceInitializer.svelte', async () => ({
  default: (await import('./mocks/MockCompactWorkspaceInitializer.svelte')).default,
}));

describe('NewSpaceModal shared modal layering', () => {
  it('scopes markers to its dialog content without adding a global <body> override marker', async () => {
    render(NewSpaceModal, { props: { open: true, onClose: vi.fn() } });
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'New Workspace' })).toBeTruthy();
    });
    const dialog = screen.getByRole('dialog', { name: 'New Workspace' });
    expect(dialog.hasAttribute('data-new-space-modal')).toBe(true);
    expect(dialog.hasAttribute('data-model-picker-collision-boundary')).toBe(true);
    expect(document.body.hasAttribute('data-new-space-modal-open')).toBe(false);

    await fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New Workspace' })).toBeNull();
    });
    expect(document.body.hasAttribute('data-new-space-modal-open')).toBe(false);
  });

  it('tracks per-instance content markers cleanly across overlapping modals', async () => {
    const props = { open: true, onClose: vi.fn() };
    const first = render(NewSpaceModal, { props });
    const second = render(NewSpaceModal, { props });
    await waitFor(() =>
      expect(document.querySelectorAll('[data-new-space-modal]')).toHaveLength(2),
    );
    expect(document.body.hasAttribute('data-new-space-modal-open')).toBe(false);

    await first.rerender({ ...props, open: false });
    await waitFor(() =>
      expect(document.querySelectorAll('[data-new-space-modal]')).toHaveLength(1),
    );

    await second.rerender({ ...props, open: false });
    await waitFor(() =>
      expect(document.querySelectorAll('[data-new-space-modal]')).toHaveLength(0),
    );
  });

  it('has one modal semantic owner and a separate canonical backdrop', async () => {
    render(NewSpaceModal, { props: { open: true, onClose: vi.fn() } });
    await waitFor(() => expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).toBeTruthy();
    expect(dialog.contains(overlay)).toBe(false);
  });
});
