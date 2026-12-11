import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/svelte';
import { faCodePullRequest } from '@fortawesome/free-solid-svg-icons';
import SidebarPrList from '../SidebarPrList.svelte';
import type { WorkspacePRPresentationRow } from '../workspace-pr-presentation';

afterEach(cleanup);

const row = (number: number, title: string): WorkspacePRPresentationRow => ({
  identity: `repo#${number}`,
  number,
  title,
  url: `https://github.com/owner/repo/pull/${number}`,
  repo: 'owner/repo',
  repoContext: undefined,
  status: 'open',
  queued: false,
  statusIcon: faCodePullRequest,
  foregroundClass: '',
  backgroundClass: '',
  accessibleStateLabel: 'Open',
  details: '',
  monitorAgentId: undefined,
  monitorOnly: false,
});

describe('SidebarPrList duplicate rows', () => {
  it('renders the first row per identity instead of throwing each_key_duplicate', () => {
    render(SidebarPrList, {
      rows: [row(12, 'First twelve'), row(13, 'Thirteen'), row(12, 'Second twelve')],
      onSelect: vi.fn(),
      interactive: false,
    });
    expect(screen.getByText('First twelve')).toBeTruthy();
    expect(screen.getByText('Thirteen')).toBeTruthy();
    expect(screen.queryByText('Second twelve')).toBeNull();
  });

  it('survives an update that introduces a duplicate, as on a workspace switch', async () => {
    const view = render(SidebarPrList, {
      rows: [row(1, 'One'), row(2, 'Two')],
      onSelect: vi.fn(),
      interactive: false,
    });
    await view.rerender({ rows: [row(3, 'Three'), row(3, 'Three again'), row(4, 'Four')] });
    expect(screen.getByText('Three')).toBeTruthy();
    expect(screen.getByText('Four')).toBeTruthy();
    expect(screen.queryByText('Three again')).toBeNull();
    expect(screen.queryByText('One')).toBeNull();
  });
});
