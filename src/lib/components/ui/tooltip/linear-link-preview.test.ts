import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LinearIssueResult } from '$features/linear-auth/renderer/linear-auth.client';

vi.mock('$lib/client', () => ({
  appClient: { integrations: {} },
}));

import {
  classifyLinearLinkPreviewError,
  clearLinearLinkPreviewCache,
  loadLinearLinkPreview,
  type LinearLinkPreviewClient,
} from './linear-link-preview';

const ISSUE_URL = 'https://linear.app/acme/issue/ENG-123/dark-mode-toggle-flickers';

const ISSUE: LinearIssueResult = {
  id: 'linear-1',
  identifier: 'ENG-123',
  title: 'Dark mode toggle flickers on first paint',
  description: 'Theme is applied after hydration.',
  url: ISSUE_URL,
  teamName: 'Engineering',
  teamKey: 'ENG',
  state: 'In Progress',
  priority: 2,
  assignee: 'Mona Octocat',
  labels: ['bug'],
  project: 'Dark mode',
  creator: 'Alex',
  createdAt: '2026-01-02T09:00:00Z',
  updatedAt: '2026-01-02T14:00:00Z',
};

describe('classifyLinearLinkPreviewError', () => {
  it.each([
    { data: { code: 'not-configured' } },
    new Error('Linear is not configured.'),
    Object.assign(new Error('Internal error'), {
      data: 'linear not configured: linear: no API key found (set linear.token or LINEAR_API_KEY)',
    }),
    Object.assign(new Error('Internal error'), {
      data: {
        code: 'INTERNAL_ERROR',
        detail:
          'linear not configured: linear: no API key found (set linear.token or LINEAR_API_KEY)',
      },
    }),
  ])('classifies missing Linear credentials as not-configured: %j', (error) => {
    expect(classifyLinearLinkPreviewError(error)).toBe('not-configured');
  });

  it.each([
    { data: { code: 'rate-limited' } },
    new Error('linear rate limited: linear returned 429 Too Many Requests'),
    Object.assign(new Error('Internal error'), {
      data: {
        code: 'INTERNAL_ERROR',
        detail: 'linear rate limited: linear returned 429 Too Many Requests',
      },
    }),
  ])('classifies Linear rate limits as rate-limited: %j', (error) => {
    expect(classifyLinearLinkPreviewError(error)).toBe('rate-limited');
  });

  it.each([
    new Error('not found: issue LUL-10 not found'),
    Object.assign(new Error('Internal error'), {
      data: { code: 'INTERNAL_ERROR', detail: 'linear auth error: linear returned 401' },
    }),
    { data: { code: 'not-found' } },
    { data: { code: 'unauthorized' } },
    { data: 'rate-limited' },
    null,
    undefined,
  ])('leaves unclassified failures unavailable: %j', (error) => {
    expect(classifyLinearLinkPreviewError(error)).toBe('unavailable');
  });
});

function makeClient(): LinearLinkPreviewClient & {
  linearIssue: ReturnType<typeof vi.fn>;
} {
  return {
    linearIssue: vi.fn(async () => ISSUE),
  };
}

describe('loadLinearLinkPreview', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearLinearLinkPreviewCache();
  });
  afterEach(() => vi.useRealTimers());

  it('resolves null for non-Linear-issue URLs without touching the client', async () => {
    const client = makeClient();
    await expect(loadLinearLinkPreview('https://example.com/x', { client })).resolves.toBeNull();
    await expect(
      loadLinearLinkPreview('https://linear.app/acme/team/ENG/active', { client }),
    ).resolves.toBeNull();
    expect(client.linearIssue).not.toHaveBeenCalled();
  });

  it('routes a Linear issue URL to linearIssue with normalized identifier', async () => {
    const client = makeClient();
    const preview = await loadLinearLinkPreview('https://linear.app/acme/issue/eng-123/slug', {
      client,
    });
    expect(client.linearIssue).toHaveBeenCalledWith('ENG-123');
    expect(preview).toEqual(ISSUE);
  });

  it('does not share identical issues across workspaces or injected connections', async () => {
    const client = makeClient();
    let resolve!: (value: LinearIssueResult) => void;
    client.linearIssue.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const a = loadLinearLinkPreview(ISSUE_URL, { client, workspaceId: 'a' });
    const b = loadLinearLinkPreview(ISSUE_URL, { client, workspaceId: 'b' });
    await b;
    expect(client.linearIssue).toHaveBeenCalledTimes(2);
    expect(client.linearIssue).toHaveBeenNthCalledWith(1, 'ENG-123', 'a');
    expect(client.linearIssue).toHaveBeenNthCalledWith(2, 'ENG-123', 'b');
    const otherConnection = makeClient();
    await loadLinearLinkPreview(ISSUE_URL, { client: otherConnection, workspaceId: 'a' });
    expect(otherConnection.linearIssue).toHaveBeenCalledTimes(1);
    resolve(ISSUE);
    await a;
  });

  it('does not cache resolved previews: each settled hover asks the daemon again', async () => {
    const client = makeClient();
    await loadLinearLinkPreview(ISSUE_URL, { client });
    await loadLinearLinkPreview(ISSUE_URL, { client });
    expect(client.linearIssue).toHaveBeenCalledTimes(2);
  });

  it('de-dupes concurrent hovers for the same issue into one request', async () => {
    const client = makeClient();
    const [a, b] = await Promise.all([
      loadLinearLinkPreview('https://linear.app/acme/issue/ENG-123', { client }),
      loadLinearLinkPreview('https://linear.app/acme/issue/eng-123/slug', { client }),
    ]);
    expect(client.linearIssue).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it('propagates a failure, does not cache it, and retries on the next hover', async () => {
    const client = makeClient();
    client.linearIssue
      .mockRejectedValueOnce(new Error('Linear is not configured.'))
      .mockResolvedValueOnce(ISSUE);

    await expect(loadLinearLinkPreview(ISSUE_URL, { client })).rejects.toThrow(
      'Linear is not configured.',
    );
    await expect(loadLinearLinkPreview(ISSUE_URL, { client })).resolves.toEqual(ISSUE);
    expect(client.linearIssue).toHaveBeenCalledTimes(2);
  });

  it('aborting rejects the caller while the shared request resolves the other hover', async () => {
    const client = makeClient();
    let release!: (value: LinearIssueResult) => void;
    client.linearIssue.mockImplementationOnce(
      () => new Promise<LinearIssueResult>((resolve) => (release = resolve)),
    );
    const controller = new AbortController();

    const aborted = loadLinearLinkPreview(ISSUE_URL, { client, signal: controller.signal });
    const other = loadLinearLinkPreview(ISSUE_URL, { client });
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });

    release(ISSUE);
    await expect(other).resolves.toEqual(ISSUE);
    expect(client.linearIssue).toHaveBeenCalledTimes(1);
  });
});
