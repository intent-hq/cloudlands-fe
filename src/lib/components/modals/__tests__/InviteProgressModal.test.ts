/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import type { InviteProgressShowPayload } from '$shared/ipc/invite-progress';
import { windowScrimColors } from '$lib/utils/window-scrim';
import InviteProgressModal from '../InviteProgressModal.svelte';

vi.mock('svelte-fa', async () => ({
  default: (await import('../../workspace/sidebar/__tests__/mocks/Fa.svelte')).default,
}));

const CONNECTING: InviteProgressShowPayload = {
  requestId: 'req-1',
  phase: 'connecting',
  hostLabel: 'host.example',
};

describe('InviteProgressModal', () => {
  it('is a window scrim while open, and stops when it closes', async () => {
    const view = render(InviteProgressModal, { props: { open: true, payload: CONNECTING } });
    await screen.findByRole('alertdialog');
    expect(windowScrimColors()).toHaveLength(1);

    await view.rerender({ open: false, payload: CONNECTING });
    expect(windowScrimColors()).toHaveLength(0);
  });
});
