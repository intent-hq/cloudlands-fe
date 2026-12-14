import { expect, it, vi } from 'vitest';
import { assistantPanelLayoutId } from '$shared/assistant-panel-layout';
import { loadPanelLayoutHistory, savePanelLayoutHistory } from './panel-layout-history.client';

it('keeps synthetic Assistant tabs out of workspace history IPC', async () => {
  const invoke = vi.fn(async () => true);
  vi.stubGlobal('electronAPI', { invoke });
  try {
    const workspaceId = assistantPanelLayoutId('agent-test');
    const data = { version: 1, workspaceId, history: [], historyIndex: 0, lastUpdated: '' };
    expect(await loadPanelLayoutHistory(workspaceId)).toBeNull();
    expect(await savePanelLayoutHistory(workspaceId, data)).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
    expect(
      await savePanelLayoutHistory('amber-forest', { ...data, workspaceId: 'amber-forest' }),
    ).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
