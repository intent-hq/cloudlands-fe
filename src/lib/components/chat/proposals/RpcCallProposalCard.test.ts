/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProposalDiffPreview, RpcCallProposal } from '$shared/types/proposal';
import type { RpcProposalResolution } from '$shared/types/rpc-proposal';
import { store } from '$store/renderer/store';
import RpcCallProposalCard from './RpcCallProposalCard.svelte';

vi.mock('$lib/utils/diff-highlighter-preloader', () => ({
  acquireDiffWorkerPool: vi.fn(() => undefined),
  getSafeDiffLanguage: (language?: string) => language ?? 'text',
  releaseDiffWorkerPool: vi.fn(),
}));

vi.mock('@pierre/diffs', () => {
  class MockFileDiff {
    render({ containerWrapper }: { containerWrapper?: HTMLElement }) {
      if (!containerWrapper) return;
      const host = document.createElement('diffs-container');
      containerWrapper.replaceChildren(host);
    }
    setOptions() {}
    setLineAnnotations() {}
    setThemeType() {}
    setSelectedLines() {}
    cleanUp() {}
    rerender() {}
    expandHunk() {}
  }

  return {
    FileDiff: MockFileDiff,
    VirtualizedFileDiff: MockFileDiff,
    parsePatchFiles: () => [{ files: [{ hunks: [], lang: 'text' }] }],
    parseDiffFromFile: () => ({ hunks: [], lang: 'text' }),
  };
});

const longNote = 'x'.repeat(5000);

function makeProposal(calls: RpcCallProposal['payload']['calls']): RpcCallProposal {
  return {
    kind: 'rpc-call',
    applyToolCallId: 'rpc-1',
    preview: { title: 'Archive stale workspaces', summary: 'On Studio, in order.' },
    payload: { operation: 'rpc.call', proposalId: 'rpc-1', calls },
  };
}

const call = (
  index: number,
  backend: string,
  method: string,
  params: unknown,
  diff?: ProposalDiffPreview,
) => ({
  index,
  backend: { id: backend, name: backend === 'local' ? 'Studio' : 'Home server' },
  method,
  summary: method === 'rules.update' ? 'Updates a rules file.' : 'Archives a workspace.',
  params,
  ...(diff ? { diff } : {}),
});

let stopStore: (() => void) | undefined;

beforeEach(() => {
  stopStore = store.init();
});

afterEach(() => {
  cleanup();
  stopStore?.();
  stopStore = undefined;
});

describe('RpcCallProposalCard', () => {
  it('shows every call with its full params, untruncated', () => {
    render(RpcCallProposalCard, {
      proposal: makeProposal([call(0, 'local', 'note.setContent', { content: longNote })]),
      onResolve: vi.fn(),
    });
    expect(screen.getByText('note.setContent')).toBeTruthy();
    const params = document.querySelector('[data-rpc-params]')!;
    expect(params.textContent).toContain(longNote);
    expect(document.querySelector('[data-rpc-diff]')).toBeNull();
  });

  it('renders a diff preview with collapsible raw parameters when a call includes diff changes', () => {
    const paramsObj = {
      workspaceId: 'global',
      ruleType: 'base-system-prompt',
      content: 'Be concise.\nPrefer TypeScript.',
      enabled: true,
    };
    render(RpcCallProposalCard, {
      proposal: makeProposal([
        call(0, 'local', 'rules.update', paramsObj, {
          fileName: 'Global instructions',
          language: 'markdown',
          oldContent: 'Be concise.',
          newContent: 'Be concise.\nPrefer TypeScript.',
        }),
      ]),
      onResolve: vi.fn(),
    });
    expect(screen.getByText('rules.update')).toBeTruthy();
    expect(document.querySelector('[data-rpc-diff]')).not.toBeNull();
    expect(screen.getByText('Global instructions')).toBeTruthy();
    expect(screen.getByText('Parameters')).toBeTruthy();
    const params = document.querySelector('[data-rpc-params]')!;
    expect(params.textContent).toContain('base-system-prompt');
    expect(params.textContent).toContain('Prefer TypeScript.');
  });

  it('falls back to raw parameters directly when diff oldContent and newContent are identical', () => {
    render(RpcCallProposalCard, {
      proposal: makeProposal([
        call(
          0,
          'local',
          'rules.update',
          {
            workspaceId: 'global',
            ruleType: 'base-system-prompt',
            content: 'Same',
            enabled: false,
          },
          {
            fileName: 'Global instructions',
            language: 'markdown',
            oldContent: 'Same',
            newContent: 'Same',
          },
        ),
      ]),
      onResolve: vi.fn(),
    });
    expect(document.querySelector('[data-rpc-diff]')).toBeNull();
    expect(screen.queryByText('Parameters')).toBeNull();
    expect(document.querySelector('[data-rpc-params]')?.textContent).toContain('"enabled": false');
  });

  it('groups calls by backend and names each backend only when there are several', () => {
    render(RpcCallProposalCard, {
      proposal: makeProposal([
        call(0, 'local', 'workspace.archive', { workspaceId: 'a' }),
        call(1, 'fp:AB', 'workspace.archive', { workspaceId: 'b' }),
      ]),
      onResolve: vi.fn(),
    });
    const groups = [...document.querySelectorAll('[data-rpc-backend]')];
    expect(groups.map((g) => g.getAttribute('data-rpc-backend'))).toEqual(['local', 'fp:AB']);
    expect(screen.getByText('Studio')).toBeTruthy();
    expect(screen.getByText('Home server')).toBeTruthy();
  });

  it('sends the decision once and shows a failure inline', async () => {
    let finish: (value: RpcProposalResolution) => void = () => {};
    const onResolve = vi.fn(
      () => new Promise<RpcProposalResolution>((resolve) => (finish = resolve)),
    );
    render(RpcCallProposalCard, {
      proposal: makeProposal([call(0, 'local', 'workspace.archive', { workspaceId: 'a' })]),
      onResolve,
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Running…' }));
    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(onResolve).toHaveBeenCalledWith('approve');
    finish({ success: false, error: 'Conflict' });
    expect(await screen.findByText('Could not finish: Conflict')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(onResolve).toHaveBeenLastCalledWith('reject');
  });
});
