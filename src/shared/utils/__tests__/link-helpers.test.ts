import { describe, expect, it } from 'vitest';

import {
  isAuthUrl,
  isCmdClickModifier,
  isLinearLinkDefaultAction,
  parseFilePathLineSuffix,
  parseGitHubIssueOrPrUrl,
  parseLinearIssueUrl,
} from '../link-helpers';

describe('link-helpers', () => {
  it('detects auth URLs by pathname without misclassifying Linear issue slugs', () => {
    expect(isAuthUrl('https://example.com/oauth/authorize')).toBe(true);
    expect(isAuthUrl('https://example.com/login/oauth/callback')).toBe(true);
    expect(isAuthUrl('https://linear.app/oauth/authorize')).toBe(true);
    expect(isAuthUrl('https://example.com/docs/authentication')).toBe(false);
    expect(isAuthUrl('https://linear.app/acme/issue/ENG-123/oauth-token-refresh')).toBe(false);
    expect(isAuthUrl('https://linear.app/acme/issue/ENG-123/authorize-webhooks')).toBe(false);
  });

  it('uses metaKey on mac platforms', () => {
    expect(isCmdClickModifier({ modifiers: { metaKey: true } }, 'MacIntel')).toBe(true);
    expect(isCmdClickModifier({ modifiers: { ctrlKey: true } }, 'MacIntel')).toBe(false);
  });

  it('uses ctrlKey on non-mac platforms', () => {
    expect(isCmdClickModifier({ modifiers: { ctrlKey: true } }, 'Win32')).toBe(true);
    expect(isCmdClickModifier({ modifiers: { metaKey: true } }, 'Linux x86_64')).toBe(false);
  });

  describe('parseFilePathLineSuffix', () => {
    it.each([
      ['docs/chl-spec.md:2471', { path: 'docs/chl-spec.md', line: 2471 }],
      ['src/a.ts:10:5', { path: 'src/a.ts', line: 10, column: 5 }],
      ['src/a.ts#L10', { path: 'src/a.ts', line: 10 }],
      ['src/a.ts#L10-20', { path: 'src/a.ts', line: 10 }],
      ['src/a.ts#L10-L20', { path: 'src/a.ts', line: 10 }],
      ['src/a.ts#L10C5', { path: 'src/a.ts', line: 10, column: 5 }],
      ['src/a.ts:L3-7', { path: 'src/a.ts', line: 3 }],
      ['src/a.ts:L3', { path: 'src/a.ts', line: 3 }],
      ['C:/repo/src/a.ts:10', { path: 'C:/repo/src/a.ts', line: 10 }],
    ])('parses %s', (path, expected) => {
      expect(parseFilePathLineSuffix(path)).toEqual(expected);
    });

    it.each([
      'foo:1',
      'foo:L3',
      ':1',
      '#L10',
      'C:/repo/src/a.ts',
      'src/a.ts:line',
      'src/a.ts:10:5:2',
    ])('leaves ambiguous or invalid path unchanged: %s', (path) => {
      expect(parseFilePathLineSuffix(path)).toEqual({ path });
    });
  });

  describe('parseGitHubIssueOrPrUrl', () => {
    it('parses issue URLs', () => {
      expect(parseGitHubIssueOrPrUrl('https://github.com/acme/widgets/issues/42')).toEqual({
        owner: 'acme',
        repo: 'widgets',
        number: 42,
        kind: 'issue',
      });
    });

    it('parses pull request URLs', () => {
      expect(parseGitHubIssueOrPrUrl('https://github.com/acme/widgets/pull/7')).toEqual({
        owner: 'acme',
        repo: 'widgets',
        number: 7,
        kind: 'pr',
      });
    });

    it('accepts www.github.com and tolerates extra segments, query, and hash', () => {
      expect(parseGitHubIssueOrPrUrl('https://www.github.com/acme/widgets/pull/7/files')).toEqual({
        owner: 'acme',
        repo: 'widgets',
        number: 7,
        kind: 'pr',
      });
      expect(
        parseGitHubIssueOrPrUrl('https://github.com/acme/widgets/issues/42?foo=bar#comment-1'),
      ).toMatchObject({ number: 42, kind: 'issue' });
    });

    it('returns null for non-issue/PR GitHub URLs', () => {
      expect(parseGitHubIssueOrPrUrl('https://github.com/acme/widgets')).toBeNull();
      expect(parseGitHubIssueOrPrUrl('https://github.com/acme/widgets/issues')).toBeNull();
      expect(parseGitHubIssueOrPrUrl('https://github.com/acme/widgets/pulls')).toBeNull();
      expect(parseGitHubIssueOrPrUrl('https://github.com/acme/widgets/issues/abc')).toBeNull();
      expect(parseGitHubIssueOrPrUrl('https://github.com/acme/widgets/commit/abc123')).toBeNull();
    });

    it('returns null for non-GitHub hosts and invalid URLs', () => {
      expect(parseGitHubIssueOrPrUrl('https://gitlab.com/acme/widgets/issues/42')).toBeNull();
      expect(
        parseGitHubIssueOrPrUrl('https://api.github.com/repos/acme/widgets/issues/42'),
      ).toBeNull();
      expect(parseGitHubIssueOrPrUrl('not a url')).toBeNull();
    });
  });

  describe('parseLinearIssueUrl', () => {
    it('parses workspace-scoped Linear issue URLs with or without a slug', () => {
      expect(parseLinearIssueUrl('https://linear.app/acme/issue/ENG-123')).toEqual({
        workspace: 'acme',
        identifier: 'ENG-123',
      });
      expect(
        parseLinearIssueUrl('https://linear.app/acme/issue/ENG-123/dark-mode-toggle-flickers'),
      ).toEqual({
        workspace: 'acme',
        identifier: 'ENG-123',
      });
    });

    it('parses short Linear issue URLs without a workspace slug', () => {
      expect(parseLinearIssueUrl('https://linear.app/issue/WEB-42')).toEqual({
        identifier: 'WEB-42',
      });
      expect(parseLinearIssueUrl('https://linear.app/issue/WEB-42/some-slug')).toEqual({
        identifier: 'WEB-42',
      });
    });

    it('accepts www.linear.app, normalizes lowercase identifiers, and tolerates query and hash', () => {
      expect(
        parseLinearIssueUrl('https://www.linear.app/acme/issue/eng-7/slug?view=full#comment-1'),
      ).toEqual({
        workspace: 'acme',
        identifier: 'ENG-7',
      });
      expect(parseLinearIssueUrl('https://linear.app/acme/issue/2FA-9')).toEqual({
        workspace: 'acme',
        identifier: '2FA-9',
      });
    });

    it('returns null for non-issue Linear URLs, UUIDs, other hosts, and invalid URLs', () => {
      expect(parseLinearIssueUrl('https://linear.app/acme/team/ENG/active')).toBeNull();
      expect(parseLinearIssueUrl('https://linear.app/acme/project/dark-mode-abc')).toBeNull();
      expect(parseLinearIssueUrl('https://linear.app/acme/inbox')).toBeNull();
      expect(parseLinearIssueUrl('https://linear.app/acme/issue')).toBeNull();
      expect(parseLinearIssueUrl('https://linear.app/acme/issue/new')).toBeNull();
      expect(
        parseLinearIssueUrl('https://linear.app/acme/issue/550e8400-e29b-41d4-a716-446655440000'),
      ).toBeNull();
      expect(parseLinearIssueUrl('https://linear.app/oauth/authorize')).toBeNull();
      expect(parseLinearIssueUrl('https://api.linear.app/acme/issue/ENG-123')).toBeNull();
      expect(parseLinearIssueUrl('https://example.com/acme/issue/ENG-123')).toBeNull();
      expect(parseLinearIssueUrl('mailto:eng@linear.app')).toBeNull();
      expect(parseLinearIssueUrl('not a url')).toBeNull();
    });
  });

  it('validates Linear link default actions', () => {
    expect(isLinearLinkDefaultAction('show-choices')).toBe(true);
    expect(isLinearLinkDefaultAction('open-in-browser')).toBe(true);
    expect(isLinearLinkDefaultAction('open-in-app')).toBe(true);
    expect(isLinearLinkDefaultAction('copy-link')).toBe(true);
    expect(isLinearLinkDefaultAction('start-workspace')).toBe(true);
    expect(isLinearLinkDefaultAction('invalid')).toBe(false);
  });
});
