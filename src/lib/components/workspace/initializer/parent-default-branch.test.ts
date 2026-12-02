import { describe, expect, it } from 'vitest';
import { createParentDefaultBranch } from './parent-default-branch';

const repo = '/repo';

describe('createParentDefaultBranch', () => {
  it('selects the default once the parent repository branch list arrives', () => {
    const pending = createParentDefaultBranch();
    pending.prefill({ repoPath: repo, parent: true });
    expect(pending.take(repo, 'main')).toBe('main');
    expect(pending.take(repo, 'main')).toBeNull();
  });

  it('keeps an explicit branch from a later prefill that arrives before the list', () => {
    const pending = createParentDefaultBranch();
    pending.prefill({ repoPath: repo, parent: true });
    pending.prefill({ repoPath: repo, branch: 'saved/topic', parent: false });
    expect(pending.take(repo, 'main')).toBeNull();
  });

  it('cancels on any later prefill, even one without a branch or a parent', () => {
    const pending = createParentDefaultBranch();
    pending.prefill({ repoPath: repo, parent: true });
    pending.prefill({ repoPath: repo, parent: false });
    expect(pending.take(repo, 'main')).toBeNull();
  });

  it('does not arm for a parent prefill that names a branch', () => {
    const pending = createParentDefaultBranch();
    pending.prefill({ repoPath: repo, branch: 'feat/x', parent: true });
    expect(pending.take(repo, 'main')).toBeNull();
  });

  it('keeps a branch the user picks before the list arrives', () => {
    const pending = createParentDefaultBranch();
    pending.prefill({ repoPath: repo, parent: true });
    pending.cancel();
    expect(pending.take(repo, 'main')).toBeNull();
  });

  it('waits for the parent repository: another repository list does not consume it', () => {
    const pending = createParentDefaultBranch();
    pending.prefill({ repoPath: repo, parent: true });
    expect(pending.take('/other', 'trunk')).toBeNull();
    expect(pending.take(repo, '')).toBeNull();
    expect(pending.take(repo, 'main')).toBe('main');
  });
});
