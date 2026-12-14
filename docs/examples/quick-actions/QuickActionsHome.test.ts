import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import { navigateToSettings } from '$features/desktop-views/sdk/navigation';
import QuickActionsHome from './QuickActionsHome.svelte';

vi.mock('$features/desktop-views/sdk/navigation', () => ({
  navigateToSettings: vi.fn(),
}));

afterEach(cleanup);

it('opens Settings through the host navigation API', async () => {
  render(QuickActionsHome);
  await fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  expect(navigateToSettings).toHaveBeenCalledOnce();
});
