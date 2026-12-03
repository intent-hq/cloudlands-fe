/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SentryIssueResult } from '$features/sentry-auth/types';

vi.unmock('$lib/electron-bridge');
const wire = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: wire.request,
    onBackendNotification: () => () => {},
    onBackendReconnected: () => () => {},
  }),
);

const sentryState = vi.hoisted(() => ({
  isAuthenticated: false,
  isConnecting: false,
}));

const clientMocks = vi.hoisted(() => ({
  fetchIssues: vi.fn(),
  getAuthState: vi.fn(async () => ({ isAuthenticated: sentryState.isAuthenticated })),
}));

const storeMocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
}));

vi.mock('$features/sentry-auth/renderer/sentry-auth.client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$features/sentry-auth/renderer/sentry-auth.client')>()),
  sentryAuthClient: clientMocks,
}));

vi.mock('$store/renderer/slices/sentry-auth/sentry-auth-selectors', async (importOriginal) => {
  const readable = <T>(getter: () => T) => ({
    subscribe(run: (value: T) => void) {
      run(getter());
      return () => {};
    },
  });
  return {
    ...(await importOriginal<
      typeof import('$store/renderer/slices/sentry-auth/sentry-auth-selectors')
    >()),
    selectSentryIsAuthenticated: vi.fn(() => readable(() => sentryState.isAuthenticated)),
    selectSentryIsConnecting: vi.fn(() => readable(() => sentryState.isConnecting)),
    selectSentryAuthConsumerOperation: Object.assign(
      vi.fn(() => readable(() => null)),
      {
        select: vi.fn(() => null),
      },
    ),
  };
});

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');

  return createAppStoreMockModule({
    state: () => ({ theme: { name: 'dark' } }),
    dispatch: storeMocks.dispatch,
  });
});

import SentryPicker from '../SentryPicker.svelte';
import LinearPicker from '../LinearPicker.svelte';
import { startLinearAuth } from '$store/renderer/slices/linear-auth/linear-auth-slice';
import { warmImport } from '../../../../../../test/warm-import';

// Protocol-shaped issue per SentryIssueResult (features/sentry-auth/types.ts).
function makeIssue(overrides: Partial<SentryIssueResult> = {}): SentryIssueResult {
  return {
    id: 'issue-1',
    shortId: 'PROJ-1',
    title: 'TypeError: cannot read properties of undefined',
    status: 'unresolved',
    level: 'error',
    count: '12',
    userCount: 4,
    firstSeen: '2026-05-01T00:00:00.000Z',
    lastSeen: '2026-05-05T00:00:00.000Z',
    projectName: 'Cloudlands',
    projectSlug: 'cloudlands',
    url: 'https://sentry.io/issues/issue-1',
    type: 'TypeError',
    value: 'cannot read properties of undefined',
    ...overrides,
  };
}

const baseProps = {
  workspaceId: 'ws-1',
  onSelect: vi.fn(),
  onClose: vi.fn(),
};

// Pre-warm the component module graph so the cold dynamic import is not
// billed to the first test's timeout (intent-hq/monorepo#1464).
warmImport(() => import('../SentryPicker.svelte'));

beforeEach(() => {
  sentryState.isAuthenticated = false;
  sentryState.isConnecting = false;
  clientMocks.fetchIssues.mockReset();
  clientMocks.fetchIssues.mockResolvedValue([]);
  storeMocks.dispatch.mockClear();
  baseProps.onSelect = vi.fn();
  baseProps.onClose = vi.fn();
});

afterEach(() => {
  vi.clearAllMocks();
});

it('closes the Linear context picker before opening connection settings', async () => {
  wire.request.mockResolvedValue({ authenticated: false });
  render(LinearPicker, { props: baseProps });

  await fireEvent.click(screen.getByRole('button', { name: 'Connect Linear' }));

  expect(baseProps.onClose).toHaveBeenCalledOnce();
  expect(storeMocks.dispatch).toHaveBeenCalledWith(startLinearAuth());
  expect(baseProps.onClose.mock.invocationCallOrder[0]).toBeLessThan(
    storeMocks.dispatch.mock.invocationCallOrder.at(-1)!,
  );
});

describe('SentryPicker direct-client fetch', () => {
  it('shows the connect prompt without fetching when unauthenticated', async () => {
    render(SentryPicker, { props: baseProps });

    expect(screen.getByText('Connect to Sentry to see your issues')).toBeTruthy();
    expect(clientMocks.fetchIssues).not.toHaveBeenCalled();
    expect(clientMocks.getAuthState).toHaveBeenCalledWith(baseProps.workspaceId);
  });

  it('fetches issues through the client once when authenticated and renders them', async () => {
    sentryState.isAuthenticated = true;
    clientMocks.fetchIssues.mockResolvedValue([
      makeIssue(),
      makeIssue({ id: 'issue-2', shortId: 'PROJ-2', title: 'Timeout in worker' }),
    ]);

    render(SentryPicker, { props: baseProps });

    await waitFor(() => expect(screen.getByText('PROJ-1')).toBeTruthy());
    expect(screen.getByText('PROJ-2')).toBeTruthy();
    expect(clientMocks.fetchIssues).toHaveBeenCalledTimes(1);
    expect(clientMocks.fetchIssues).toHaveBeenCalledWith({ workspaceId: baseProps.workspaceId });
  });

  it('renders the empty state when the client resolves no issues', async () => {
    sentryState.isAuthenticated = true;

    render(SentryPicker, { props: baseProps });

    await waitFor(() => expect(screen.getByText('No issues found')).toBeTruthy());
    expect(clientMocks.fetchIssues).toHaveBeenCalledTimes(1);
  });

  it('drops late issues when the picker changes workspace with the same issue IDs', async () => {
    sentryState.isAuthenticated = true;
    let resolveA!: (issues: SentryIssueResult[]) => void;
    clientMocks.fetchIssues.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveA = resolve;
        }),
    );
    const view = render(SentryPicker, { props: { ...baseProps, workspaceId: 'a' } });
    await waitFor(() => expect(clientMocks.fetchIssues).toHaveBeenCalledWith({ workspaceId: 'a' }));
    clientMocks.fetchIssues.mockResolvedValue([makeIssue({ title: 'Workspace B issue' })]);
    await view.rerender({ ...baseProps, workspaceId: 'b' });
    await waitFor(() => expect(screen.getByText('Workspace B issue')).toBeTruthy());
    resolveA([makeIssue({ title: 'Late workspace A issue' })]);
    await Promise.resolve();
    expect(screen.queryByText('Late workspace A issue')).toBeNull();
    expect(clientMocks.getAuthState).toHaveBeenLastCalledWith('b');
  });

  it('carries the rendered picker workspace through the real client and bridge to the wire', async () => {
    const { sentryAuthClient: realClient } = await vi.importActual<
      typeof import('$features/sentry-auth/renderer/sentry-auth.client')
    >('$features/sentry-auth/renderer/sentry-auth.client');
    await import('$store/renderer/seeders/integrations-bridge-seeder');
    wire.request.mockImplementation(async (method: string) =>
      method === 'sentry.authStatus'
        ? { authenticated: true }
        : { issues: [makeIssue()], nextToken: null },
    );
    clientMocks.getAuthState.mockImplementation(realClient.getAuthState);
    clientMocks.fetchIssues.mockImplementation(realClient.fetchIssues.bind(realClient));
    const view = render(SentryPicker, { props: { ...baseProps, workspaceId: 'a' } });
    await waitFor(() =>
      expect(wire.request).toHaveBeenCalledWith('sentry.listIssues', { workspaceId: 'a' }),
    );
    await view.rerender({ ...baseProps, workspaceId: 'b' });
    await waitFor(() =>
      expect(wire.request).toHaveBeenCalledWith('sentry.listIssues', { workspaceId: 'b' }),
    );
    expect(wire.request).toHaveBeenCalledWith('sentry.authStatus', { workspaceId: 'a' });
    expect(wire.request).toHaveBeenCalledWith('sentry.authStatus', { workspaceId: 'b' });
    clientMocks.getAuthState.mockImplementation(async () => ({
      isAuthenticated: sentryState.isAuthenticated,
    }));
  });

  it('reports the selected issue with sentry metadata and closes', async () => {
    sentryState.isAuthenticated = true;
    clientMocks.fetchIssues.mockResolvedValue([makeIssue()]);

    render(SentryPicker, { props: baseProps });
    await waitFor(() => expect(screen.getByText('PROJ-1')).toBeTruthy());

    screen.getByText('PROJ-1').closest('button')!.click();

    expect(baseProps.onSelect).toHaveBeenCalledWith({
      type: 'sentry-issue',
      title: 'TypeError: cannot read properties of undefined',
      url: 'https://sentry.io/issues/issue-1',
      identifier: 'PROJ-1',
      metadata: {
        project: 'cloudlands',
        projectName: 'Cloudlands',
        type: 'TypeError',
        value: 'cannot read properties of undefined',
        count: '12',
        userCount: 4,
      },
    });
    expect(baseProps.onClose).toHaveBeenCalledTimes(1);
  });
});

it('carries Linear picker auth and issue reads through its production client to the wire', async () => {
  await import('$store/renderer/seeders/integrations-bridge-seeder');
  wire.request.mockImplementation(async (method: string) =>
    method === 'linear.authStatus'
      ? { authenticated: true }
      : { issues: [{ id: 'same', identifier: 'APP-1', title: 'Linear issue' }], nextToken: null },
  );
  const view = render(LinearPicker, { props: { ...baseProps, workspaceId: 'linear-a' } });
  await waitFor(() =>
    expect(wire.request).toHaveBeenCalledWith('linear.listIssues', {
      filter: 'all',
      workspaceId: 'linear-a',
    }),
  );
  await view.rerender({ ...baseProps, workspaceId: 'linear-b' });
  await waitFor(() =>
    expect(wire.request).toHaveBeenCalledWith('linear.listIssues', {
      filter: 'all',
      workspaceId: 'linear-b',
    }),
  );
  expect(wire.request).toHaveBeenCalledWith('linear.authStatus', { workspaceId: 'linear-a' });
  expect(wire.request).toHaveBeenCalledWith('linear.authStatus', { workspaceId: 'linear-b' });
});
