/**
 * @vitest-environment jsdom
 */
import { render, fireEvent, cleanup, screen, within } from '@testing-library/svelte';
import { describe, it, expect, vi, afterEach } from 'vitest';

import SidebarBrowserRows from '../SidebarBrowserRows.svelte';
import type { SidebarBrowserEntry } from '../sidebar-browser-tabs';
import type { PanelTab } from '$store/renderer/slices/panel-layout/panel-layout-types';

const browserTab = (id: string, title: string, ownerAgentId?: string): PanelTab =>
  ({
    id,
    type: 'browser',
    title,
    browserUrl: `http://example.test/${id}`, // i18n-ignore (test fixture URL)
    ...(ownerAgentId ? { ownerAgentId } : {}),
  }) as PanelTab;

function renderRows(
  entries: SidebarBrowserEntry[],
  overrides: {
    onOpenTab?: () => void;
    onRestoreTab?: (id: string) => void;
    onCloseTab?: (entry: SidebarBrowserEntry) => void;
  } = {},
) {
  const onOpenTab = overrides.onOpenTab ?? vi.fn();
  const onRestoreTab = overrides.onRestoreTab ?? vi.fn();
  const onCloseTab = overrides.onCloseTab ?? vi.fn();
  render(SidebarBrowserRows, { entries, onOpenTab, onRestoreTab, onCloseTab });
  return { onOpenTab, onRestoreTab, onCloseTab };
}

afterEach(cleanup);

describe('SidebarBrowserRows', () => {
  it('renders a flat list without group headers and marks only agent-controlled rows with an agent icon', () => {
    renderRows([
      {
        tab: browserTab('user-1', 'Docs'),
        panelId: 'p1',
        active: true,
        hidden: false,
        ownerAgentId: null,
        ownerName: null,
      },
      {
        tab: browserTab('agent-tab-1', 'Preview', 'agent-1'),
        panelId: 'p1',
        active: false,
        hidden: false,
        ownerAgentId: 'agent-1',
        ownerName: 'Web Layout Designer',
      },
    ]);

    expect(document.body.textContent).not.toContain('Unclaimed');
    const userButton = document.querySelector('[data-sidebar-browser-tab="user-1"]') as HTMLElement;
    const agentButton = document.querySelector(
      '[data-sidebar-browser-tab="agent-tab-1"]',
    ) as HTMLElement;
    const userRow = userButton.parentElement as HTMLElement;
    const agentRow = agentButton.parentElement as HTMLElement;

    expect(userRow.querySelector('[data-sidebar-browser-agent]')).toBeNull();
    const agentIcon = agentRow.querySelector('[data-sidebar-browser-agent="agent-1"]');
    expect(agentIcon).not.toBeNull();
    expect(agentIcon?.querySelector('[data-agent-avatar]')).not.toBeNull();
    expect(agentIcon?.getAttribute('title')).toBe('Controlled by Web Layout Designer');
  });

  it('opens visible tabs and restores hidden tabs on whole-row click', async () => {
    const onOpenTab = vi.fn();
    const onRestoreTab = vi.fn();
    renderRows(
      [
        {
          tab: browserTab('visible-1', 'Docs'),
          panelId: 'p1',
          active: true,
          hidden: false,
          ownerAgentId: null,
          ownerName: null,
        },
        {
          tab: browserTab('hidden-1', 'Preview', 'agent-1'),
          active: false,
          hidden: true,
          ownerAgentId: 'agent-1',
          ownerName: 'Helper',
        },
      ],
      { onOpenTab, onRestoreTab },
    );

    await fireEvent.click(
      document.querySelector('[data-sidebar-browser-tab="visible-1"]') as HTMLElement,
    );
    expect(onOpenTab).toHaveBeenCalledExactlyOnceWith('visible-1', 'p1');

    const hiddenButton = document.querySelector(
      '[data-sidebar-browser-hidden-tab="hidden-1"]',
    ) as HTMLElement;
    expect(hiddenButton.tagName).toBe('BUTTON');
    expect(hiddenButton).toBe(screen.getByRole('button', { name: 'Restore hidden tab Preview' }));
    expect(
      hiddenButton.parentElement?.querySelector('[data-sidebar-browser-agent="agent-1"]'),
    ).not.toBeNull();

    await fireEvent.click(within(hiddenButton).getByText('Preview'));
    expect(onRestoreTab).toHaveBeenCalledExactlyOnceWith('hidden-1');
  });

  it('closes visible and hidden tabs via the row close button without opening or restoring them', async () => {
    const onOpenTab = vi.fn();
    const onRestoreTab = vi.fn();
    const onCloseTab = vi.fn();
    const visibleEntry: SidebarBrowserEntry = {
      tab: browserTab('visible-1', 'Docs'),
      panelId: 'p1',
      active: true,
      hidden: false,
      ownerAgentId: null,
      ownerName: null,
    };
    const hiddenEntry: SidebarBrowserEntry = {
      tab: browserTab('hidden-1', 'Preview', 'agent-1'),
      active: false,
      hidden: true,
      ownerAgentId: 'agent-1',
      ownerName: 'Helper',
    };
    renderRows([visibleEntry, hiddenEntry], { onOpenTab, onRestoreTab, onCloseTab });

    await fireEvent.click(
      document.querySelector('[data-sidebar-browser-close-tab="visible-1"]') as HTMLElement,
    );
    await fireEvent.click(
      document.querySelector('[data-sidebar-browser-close-tab="hidden-1"]') as HTMLElement,
    );

    expect(onCloseTab).toHaveBeenCalledTimes(2);
    expect(onCloseTab).toHaveBeenNthCalledWith(1, visibleEntry);
    expect(onCloseTab).toHaveBeenNthCalledWith(2, hiddenEntry);
    expect(onOpenTab).not.toHaveBeenCalled();
    expect(onRestoreTab).not.toHaveBeenCalled();
  });
});
