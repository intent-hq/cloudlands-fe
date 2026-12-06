import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ROOT_WORKSPACE_ID, WorkspaceId } from '$shared/types/branded-ids';

const handleLinkMock = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('$features/navigation/link-handler', () => ({
  handleLink: handleLinkMock,
}));

import { handleTerminalLinkClick } from './terminal-link';

describe('handleTerminalLinkClick', () => {
  beforeEach(() => {
    handleLinkMock.mockClear();
  });

  it('routes primary clicks in a workspace terminal through handleLink with event and returnFocusElement', async () => {
    const container = document.createElement('div');
    const textarea = document.createElement('textarea');
    const event = new MouseEvent('mouseup', { button: 0, clientX: 120, clientY: 240 });
    const uri = 'https://github.com/intent-hq/cloudlands-fe/pull/5328';

    await handleTerminalLinkClick(event, uri, {
      workspaceId: 'ws-1',
      container,
      returnFocusElement: textarea,
      hasSelection: () => false,
    });

    expect(handleLinkMock).toHaveBeenCalledExactlyOnceWith(uri, {
      workspaceId: WorkspaceId('ws-1'),
      sourcePanelId: undefined,
      event,
      showActionMenuForWebLinks: true,
      returnFocusElement: textarea,
    });
  });

  it('resolves sourcePanelId from the closest [data-panel-id] ancestor', async () => {
    const panel = document.createElement('div');
    panel.dataset.panelId = 'panel-terminal';
    const container = document.createElement('div');
    panel.appendChild(container);
    const event = new MouseEvent('mouseup', { button: 0, clientX: 50, clientY: 80 });
    const uri = 'https://github.com/intent-hq/intent/issues/42';

    await handleTerminalLinkClick(event, uri, {
      workspaceId: 'ws-1',
      container,
    });

    expect(handleLinkMock).toHaveBeenCalledExactlyOnceWith(uri, {
      workspaceId: WorkspaceId('ws-1'),
      sourcePanelId: 'panel-terminal',
      event,
      showActionMenuForWebLinks: true,
      returnFocusElement: undefined,
    });
  });

  it.each([ROOT_WORKSPACE_ID, 'new', '', undefined])(
    'omits workspaceId for non-workspace terminal id %s so in-app browser is withheld',
    async (workspaceId) => {
      const event = new MouseEvent('mouseup', { button: 0, clientX: 10, clientY: 20 });
      const uri = 'https://github.com/intent-hq/cloudlands-fe/pull/5328';

      await handleTerminalLinkClick(event, uri, { workspaceId });

      expect(handleLinkMock).toHaveBeenCalledExactlyOnceWith(uri, {
        workspaceId: undefined,
        sourcePanelId: undefined,
        event,
        showActionMenuForWebLinks: true,
        returnFocusElement: undefined,
      });
    },
  );

  it('ignores middle clicks', () => {
    const event = new MouseEvent('mouseup', { button: 1, clientX: 10, clientY: 20 });

    const result = handleTerminalLinkClick(
      event,
      'https://github.com/intent-hq/cloudlands-fe/pull/5328',
      { workspaceId: 'ws-1' },
    );

    expect(result).toBeUndefined();
    expect(handleLinkMock).not.toHaveBeenCalled();
  });

  it('asks for link choices on a right-click on a web link, even with a selection', async () => {
    const event = new MouseEvent('mouseup', { button: 2, clientX: 10, clientY: 20 });
    const uri = 'https://github.com/intent-hq/cloudlands-fe/pull/5328';

    await handleTerminalLinkClick(event, uri, { workspaceId: 'ws-1', hasSelection: () => true });

    expect(handleLinkMock).toHaveBeenCalledExactlyOnceWith(uri, {
      workspaceId: WorkspaceId('ws-1'),
      sourcePanelId: undefined,
      event,
      showActionMenuForWebLinks: true,
      showLinkChoices: true,
      returnFocusElement: undefined,
    });
  });

  it.each(['file:///repo/src/main.rs', 'src/main.rs', 'intent://local/note/spec'])(
    'ignores right-clicks on non-web link %s',
    (uri) => {
      const event = new MouseEvent('mouseup', { button: 2, clientX: 10, clientY: 20 });

      const result = handleTerminalLinkClick(event, uri, { workspaceId: 'ws-1' });

      expect(result).toBeUndefined();
      expect(handleLinkMock).not.toHaveBeenCalled();
    },
  );

  it('ignores clicks when the terminal has an active selection', () => {
    const event = new MouseEvent('mouseup', { button: 0, clientX: 10, clientY: 20 });

    const result = handleTerminalLinkClick(
      event,
      'https://github.com/intent-hq/cloudlands-fe/pull/5328',
      {
        workspaceId: 'ws-1',
        hasSelection: () => true,
      },
    );

    expect(result).toBeUndefined();
    expect(handleLinkMock).not.toHaveBeenCalled();
  });

  it('preserves Cmd/Ctrl click modifier flags on the forwarded event', async () => {
    const event = new MouseEvent('mouseup', {
      button: 0,
      metaKey: true,
      ctrlKey: true,
      clientX: 40,
      clientY: 60,
    });
    const uri = 'https://example.com/docs';

    await handleTerminalLinkClick(event, uri, { workspaceId: 'ws-1' });

    expect(handleLinkMock).toHaveBeenCalledExactlyOnceWith(uri, {
      workspaceId: WorkspaceId('ws-1'),
      sourcePanelId: undefined,
      event,
      showActionMenuForWebLinks: true,
      returnFocusElement: undefined,
    });
  });
});
