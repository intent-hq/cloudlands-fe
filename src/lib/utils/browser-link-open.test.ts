import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastWarning: vi.fn(),
}));

vi.mock('$lib/components/patterns/notify', () => ({
  notify: { error: mocks.toastError, warning: mocks.toastWarning },
}));

import { m } from '$shared/paraglide/messages.js';
import { resolveBrowserLinkForOpen } from './browser-link-open';

describe('resolveBrowserLinkForOpen', () => {
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    invoke = vi.fn();
    vi.stubGlobal('window', { electronAPI: { invoke } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('resolves through browser:resolve-url and returns the resolved URL', async () => {
    invoke.mockResolvedValue({ url: 'http://10.0.0.5:3000/app', rewritten: true });

    const resolved = await resolveBrowserLinkForOpen('http://localhost:3000/app');

    expect(invoke).toHaveBeenCalledWith('browser:resolve-url', {
      url: 'http://localhost:3000/app',
    });
    expect(resolved.url).toBe('http://10.0.0.5:3000/app');
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastWarning).not.toHaveBeenCalled();
  });

  it('carries the requested URL for rewritten resolutions', async () => {
    invoke.mockResolvedValue({
      url: 'http://127.0.0.1:52345/app',
      rewritten: true,
      requestedUrl: 'http://daemon.localhost:3000/app',
      tunneled: true,
    });

    const resolved = await resolveBrowserLinkForOpen('http://daemon.localhost:3000/app');

    expect(resolved).toEqual({
      url: 'http://127.0.0.1:52345/app',
      requestedUrl: 'http://daemon.localhost:3000/app',
    });
  });

  it('omits the requested URL for non-rewritten resolutions', async () => {
    invoke.mockResolvedValue({ url: 'https://example.com/', rewritten: false });

    const resolved = await resolveBrowserLinkForOpen('https://example.com/');

    expect(resolved).toEqual({ url: 'https://example.com/' });
  });

  it('toasts the resolver error and still returns the rewritten URL', async () => {
    invoke.mockResolvedValue({
      url: 'http://10.0.0.5:3000/',
      rewritten: true,
      error: 'not reachable from this machine',
    });

    const resolved = await resolveBrowserLinkForOpen('http://localhost:3000/');

    expect(resolved.url).toBe('http://10.0.0.5:3000/');
    expect(mocks.toastError).toHaveBeenCalledWith(expect.any(String), {
      description: 'not reachable from this machine',
    });
  });

  it('shows localized copy instead of the agent-facing error for an owner-only forward refusal (collaborator, multiplayer w3)', async () => {
    invoke.mockResolvedValue({
      url: 'http://10.0.0.5:3000/',
      rewritten: true,
      forbidden: true,
      error:
        'Only the workspace owner can open forwarded ports: http://localhost:3000/ lives on the daemon...',
    });

    const resolved = await resolveBrowserLinkForOpen('http://localhost:3000/');

    expect(resolved.url).toBe('http://10.0.0.5:3000/');
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    const [title, options] = mocks.toastError.mock.calls[0];
    expect(typeof title).toBe('string');
    expect(options?.description).toBeUndefined();
    expect(JSON.stringify(mocks.toastError.mock.calls[0])).not.toContain('lives on the daemon');
  });

  it('tells a guest without the daemon capability that the host must update Intent', async () => {
    invoke.mockResolvedValue({
      url: 'http://10.0.0.5:3000/',
      rewritten: true,
      forbidden: true,
      error: 'Port forwarding requires access as the host owner or a host member: ...',
    });

    await resolveBrowserLinkForOpen('http://localhost:3000/', 'ws-guest');

    expect(mocks.toastError).toHaveBeenCalledWith(m.browser_linkOpen_ownerOnlyForward_error());
    expect(m.browser_linkOpen_ownerOnlyForward_error()).toContain('host must update Intent');
  });

  it('sends the workspace id and shows the not-shared message for an unserved guest port', async () => {
    invoke.mockResolvedValue({
      url: 'http://10.0.0.5:5173/',
      rewritten: true,
      notShared: true,
      forbidden: undefined,
      error: 'Port 5173 is not served by a running service script in this workspace: ...',
    });

    const resolved = await resolveBrowserLinkForOpen('http://localhost:5173/', 'ws-guest');

    expect(invoke).toHaveBeenCalledWith('browser:resolve-url', {
      url: 'http://localhost:5173/',
      workspaceId: 'ws-guest',
    });
    expect(resolved.url).toBe('http://10.0.0.5:5173/');
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledWith(m.browser_linkOpen_notShared_error());
    expect(m.browser_linkOpen_notShared_error()).toBe(
      "This port isn't served by a running service in this workspace. Start it as a service script to share it.",
    );
  });

  it('toasts the ambiguity warning for bare-loopback rewrites', async () => {
    invoke.mockResolvedValue({
      url: 'http://10.0.0.5:5173/',
      rewritten: true,
      warning: 'the URL used a bare loopback host',
    });

    const resolved = await resolveBrowserLinkForOpen('http://localhost:5173/');

    expect(resolved.url).toBe('http://10.0.0.5:5173/');
    expect(mocks.toastWarning).toHaveBeenCalledWith(expect.any(String), {
      description: 'the URL used a bare loopback host',
    });
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('passes the URL through silently when the invoke fails', async () => {
    invoke.mockRejectedValue(new Error('no handler'));

    const resolved = await resolveBrowserLinkForOpen('http://localhost:3000/');

    expect(resolved).toEqual({ url: 'http://localhost:3000/' });
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastWarning).not.toHaveBeenCalled();
  });
});
