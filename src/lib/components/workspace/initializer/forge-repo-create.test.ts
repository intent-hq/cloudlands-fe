import { describe, expect, it } from 'vitest';
import {
  classifyRepoCreateError,
  normalizeRepoNameInput,
  repoNameIssue,
} from './forge-repo-create';

describe('repoNameIssue', () => {
  it('accepts names each forge allows', () => {
    for (const name of ['app', 'my-app', 'my_app', 'my.app', 'A1', '-x']) {
      expect(repoNameIssue('github', name)).toBeNull();
    }
    for (const name of ['app', 'my-app', 'my_app', 'my.app', 'A1']) {
      expect(repoNameIssue('gitlab', name)).toBeNull();
    }
  });

  it('reports an empty name without calling it invalid', () => {
    expect(repoNameIssue('github', '')).toBe('empty');
    expect(repoNameIssue('gitlab', '')).toBe('empty');
  });

  it('rejects characters outside the slug set', () => {
    for (const name of ['my app', 'a/b', 'émoji', 'a:b', 'a\\b']) {
      expect(repoNameIssue('github', name)).toBe('invalid');
      expect(repoNameIssue('gitlab', name)).toBe('invalid');
    }
  });

  it('rejects dot segments', () => {
    expect(repoNameIssue('github', '.')).toBe('invalid');
    expect(repoNameIssue('github', '..')).toBe('invalid');
    expect(repoNameIssue('gitlab', '..')).toBe('invalid');
  });

  it('applies GitLab-only path rules', () => {
    expect(repoNameIssue('gitlab', '-app')).toBe('invalid');
    expect(repoNameIssue('gitlab', 'app.git')).toBe('invalid');
    expect(repoNameIssue('gitlab', 'app.atom')).toBe('invalid');
    expect(repoNameIssue('gitlab', 'app.GIT')).toBe('invalid');
    expect(repoNameIssue('gitlab', 'app.Atom')).toBe('invalid');
    expect(repoNameIssue('github', 'app.atom')).toBeNull();
  });

  it('enforces each forge length limit', () => {
    expect(repoNameIssue('github', 'a'.repeat(100))).toBeNull();
    expect(repoNameIssue('github', 'a'.repeat(101))).toBe('too-long');
    expect(repoNameIssue('gitlab', 'a'.repeat(255))).toBeNull();
    expect(repoNameIssue('gitlab', 'a'.repeat(256))).toBe('too-long');
    expect(repoNameIssue('gitlab', 'app', 'g'.repeat(1020))).toBeNull();
    expect(repoNameIssue('gitlab', 'apps', 'g'.repeat(1020))).toBe('too-long');
  });
});

describe('normalizeRepoNameInput', () => {
  it('turns spaces into dashes as the user types', () => {
    expect(normalizeRepoNameInput('my new app')).toBe('my-new-app');
    expect(normalizeRepoNameInput('  padded ')).toBe('--padded-');
  });

  it('keeps other characters so validation can report them', () => {
    expect(normalizeRepoNameInput('a/b')).toBe('a/b');
  });
});

describe('classifyRepoCreateError', () => {
  it('reads the GitHub taken-name code from JSON-RPC error data', () => {
    expect(
      classifyRepoCreateError({ code: -32602, data: { code: 'repo-name-taken' }, message: 'x' }),
    ).toBe('name-taken');
  });

  it('reads the GitLab unavailable reason', () => {
    expect(classifyRepoCreateError({ status: 'unavailable', reason: 'name-taken' })).toBe(
      'name-taken',
    );
  });

  it('treats everything else as a generic failure', () => {
    expect(classifyRepoCreateError(new Error('boom'))).toBe('failed');
    expect(classifyRepoCreateError({ code: -32603, message: 'forbidden' })).toBe('failed');
    expect(classifyRepoCreateError({ status: 'unavailable', reason: 'access-denied' })).toBe(
      'failed',
    );
    expect(classifyRepoCreateError(null)).toBe('failed');
  });
});
