/**
 * Tests for the shared loopback URL resolver (`loopback-url-resolver.ts`):
 * the rewrite → probe → tunnel pipeline behind both `browser.exec`
 * navigate/openTab and the `browser:resolve-url` IPC.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Logger } from '../../../shared/logger';
import { TC_ADDRESS_WITH_PSK } from '../../../test/fixtures/tc-address.fixture';
import { TunnelForbiddenError, TunnelNotSharedError } from '../../backend/main/tunnel-manager';
import { loopbackContextFromTransport } from '../main/loopback-rewrite';
import { resolveBrowserUrl } from '../main/loopback-url-resolver';

const remoteContext = { daemonIsRemote: true, daemonHost: '10.0.0.5' };
const localContext = { daemonIsRemote: false };
const tailcatContext = loopbackContextFromTransport(false, {
  transport: 'wss',
  host: TC_ADDRESS_WITH_PSK,
});

describe('resolveBrowserUrl', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let forwardPort: ReturnType<typeof vi.fn>;
  let tunnelProvider: () => { forwardPort: (port: number) => Promise<number> };

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    forwardPort = vi.fn().mockResolvedValue(45678);
    tunnelProvider = () => ({ forwardPort });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('passes non-loopback URLs through without probing', async () => {
    const result = await resolveBrowserUrl('https://example.com/x', remoteContext, tunnelProvider);
    expect(result).toEqual({ url: 'https://example.com/x', rewritten: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(forwardPort).not.toHaveBeenCalled();
  });

  it('passes unparseable URLs through with a reason instead of throwing', async () => {
    const result = await resolveBrowserUrl('not a url', remoteContext, tunnelProvider);
    expect(result.url).toBe('not a url');
    expect(result.rewritten).toBe(false);
    expect(result.reason).toContain('not a parseable URL');
  });

  it('rewrites daemon.localhost to 127.0.0.1 in local mode without probing', async () => {
    const result = await resolveBrowserUrl(
      'http://daemon.localhost:3000/a?b=1',
      localContext,
      tunnelProvider,
    );
    expect(result.url).toBe('http://127.0.0.1:3000/a?b=1');
    expect(result.rewritten).toBe(true);
    expect(result.requestedUrl).toBe('http://daemon.localhost:3000/a?b=1');
    expect(result.tunneled).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves bare loopback URLs unchanged in local mode', async () => {
    const result = await resolveBrowserUrl('http://localhost:5173/', localContext, tunnelProvider);
    expect(result).toEqual({ url: 'http://localhost:5173/', rewritten: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rewrites client.localhost to 127.0.0.1 in remote mode without probing', async () => {
    const result = await resolveBrowserUrl(
      'http://client.localhost:5173/',
      remoteContext,
      tunnelProvider,
    );
    expect(result.url).toBe('http://127.0.0.1:5173/');
    expect(result.rewritten).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rewrites daemon.localhost to the daemon host in remote mode when the probe succeeds', async () => {
    const result = await resolveBrowserUrl(
      'http://daemon.localhost:3000/x?q=1',
      remoteContext,
      tunnelProvider,
    );
    expect(result.url).toBe('http://10.0.0.5:3000/x?q=1');
    expect(result.rewritten).toBe(true);
    expect(result.requestedUrl).toBe('http://daemon.localhost:3000/x?q=1');
    expect(result.tunneled).toBeUndefined();
    expect(result.error).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith('http://10.0.0.5:3000', {
      signal: expect.any(AbortSignal),
    });
    expect(forwardPort).not.toHaveBeenCalled();
  });

  it('rewrites bare loopback URLs to the daemon host in remote mode with an ambiguity warning', async () => {
    const result = await resolveBrowserUrl(
      'http://127.0.0.1:3000/x',
      remoteContext,
      tunnelProvider,
    );
    expect(result.url).toBe('http://10.0.0.5:3000/x');
    expect(result.rewritten).toBe(true);
    expect(result.warning).toContain('daemon.localhost');
  });

  it('treats any HTTP response as reachable, including error statuses', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 502 });
    const result = await resolveBrowserUrl(
      'http://daemon.localhost:3000/',
      remoteContext,
      tunnelProvider,
    );
    expect(result.url).toBe('http://10.0.0.5:3000/');
    expect(result.error).toBeUndefined();
    expect(forwardPort).not.toHaveBeenCalled();
  });

  it('skips the client-loopback probe when saved remote daemon links require a tunnel', async () => {
    const result = await resolveBrowserUrl(
      'http://localhost:8080/page',
      {
        daemonIsRemote: true,
        daemonHost: 'localhost',
        daemonLinksRequireTunnel: true,
      },
      tunnelProvider,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(forwardPort).toHaveBeenCalledWith(8080);
    expect(result.url).toBe('http://127.0.0.1:45678/page');
    expect(result.tunneled).toBe(true);
    expect(result.requestedUrl).toBe('http://localhost:8080/page');
  });

  describe('Tailcat remote targets', () => {
    it('forwards when only tcAddress is configured without a direct host', async () => {
      const context = loopbackContextFromTransport(false, {
        transport: 'wss',
        tcAddress: TC_ADDRESS_WITH_PSK,
      });
      const result = await resolveBrowserUrl(
        'http://daemon.localhost:8080/page?q=1#frag',
        context,
        tunnelProvider,
      );
      expect(result.url).toBe('http://127.0.0.1:45678/page?q=1#frag');
      expect(result.tunneled).toBe(true);
      expect(result.error).toBeUndefined();
      expect(forwardPort).toHaveBeenCalledExactlyOnceWith(8080);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('still probes a normal direct host when a Tailcat fallback is configured', async () => {
      const context = loopbackContextFromTransport(false, {
        transport: 'wss',
        host: 'remote.example.test',
        tcAddress: TC_ADDRESS_WITH_PSK,
      });
      const result = await resolveBrowserUrl(
        'http://daemon.localhost:8080/page',
        context,
        tunnelProvider,
      );
      expect(result.url).toBe('http://remote.example.test:8080/page');
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith('http://remote.example.test:8080', {
        signal: expect.any(AbortSignal),
      });
      expect(forwardPort).not.toHaveBeenCalled();
    });

    it.each(['daemon.localhost', '127.0.0.1', 'localhost', '[::1]'])(
      'forwards %s without exposing its Tailcat address or probing DNS',
      async (host) => {
        const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
        const info = vi.spyOn(Logger.prototype, 'info').mockImplementation(() => {});
        const requestedUrl = `http://${host}:8080/a/b?q=1&r=2#frag`;
        const result = await resolveBrowserUrl(requestedUrl, tailcatContext, tunnelProvider);
        expect(result).toMatchObject({
          url: 'http://127.0.0.1:45678/a/b?q=1&r=2#frag',
          requestedUrl,
          rewritten: true,
          tunneled: true,
        });
        expect(result.error).toBeUndefined();
        expect(forwardPort).toHaveBeenCalledExactlyOnceWith(8080);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(
          JSON.stringify([result, warn.mock.calls, info.mock.calls]).toLowerCase(),
        ).not.toContain(TC_ADDRESS_WITH_PSK.toLowerCase());
      },
    );

    it.each([
      ['http', 80],
      ['https', 443],
    ])('forwards the default %s port', async (scheme, port) => {
      const result = await resolveBrowserUrl(
        `${scheme}://daemon.localhost/page`,
        tailcatContext,
        tunnelProvider,
      );
      expect(result.url).toBe(`${scheme}://127.0.0.1:45678/page`);
      expect(forwardPort).toHaveBeenCalledExactlyOnceWith(port);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('keeps client.localhost on the client without forwarding', async () => {
      const result = await resolveBrowserUrl(
        'http://client.localhost:8080/page',
        tailcatContext,
        tunnelProvider,
      );
      expect(result.url).toBe('http://127.0.0.1:8080/page');
      expect(forwardPort).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('retains a safe display URL in rewrite-only mode without forwarding', async () => {
      const result = await resolveBrowserUrl(
        'http://localhost:8080/page?q=1#frag',
        tailcatContext,
        tunnelProvider,
        { rewriteOnly: true },
      );
      expect(result.url).toBe('http://daemon.localhost:8080/page?q=1#frag');
      expect(result.error).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain(TC_ADDRESS_WITH_PSK);
      expect(forwardPort).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('passes existing local forwards through while keeping daemon aliases remote', async () => {
      const provider = () => ({
        forwardPort,
        activeForwards: () => [{ remotePort: 8080, localPort: 45678 }],
      });
      for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
        const result = await resolveBrowserUrl(
          `http://${host}:45678/page?q=1#frag`,
          tailcatContext,
          provider,
        );
        const expectedHost = host === '[::1]' ? '127.0.0.1' : host;
        expect(result.url).toBe(`http://${expectedHost}:45678/page?q=1#frag`);
        expect(result.error).toBeUndefined();
      }
      expect(forwardPort).not.toHaveBeenCalled();
      await resolveBrowserUrl('http://daemon.localhost:45678/page', tailcatContext, provider);
      expect(forwardPort).toHaveBeenCalledExactlyOnceWith(45678);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('falls back to the daemon tunnel when the probe fails and flags tunneled', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const result = await resolveBrowserUrl(
      'http://daemon.localhost:8080/page',
      remoteContext,
      tunnelProvider,
    );
    expect(forwardPort).toHaveBeenCalledWith(8080);
    expect(result.url).toBe('http://127.0.0.1:45678/page');
    expect(result.rewritten).toBe(true);
    expect(result.tunneled).toBe(true);
    expect(result.requestedUrl).toBe('http://daemon.localhost:8080/page');
    expect(result.reason).toContain('tunnel');
    expect(result.error).toBeUndefined();
  });

  it('keeps the ambiguity warning through the tunnel for bare-loopback rewrites', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const result = await resolveBrowserUrl(
      'http://127.0.0.1:3000/x?q=1',
      remoteContext,
      tunnelProvider,
    );
    expect(result.url).toBe('http://127.0.0.1:45678/x?q=1');
    expect(result.tunneled).toBe(true);
    expect(result.warning).toContain('daemon.localhost');
  });

  it('returns the rewritten URL plus an error when the probe fails with no tunnel provider', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const result = await resolveBrowserUrl('http://daemon.localhost:3000/x', remoteContext);
    expect(result.url).toBe('http://10.0.0.5:3000/x');
    expect(result.rewritten).toBe(true);
    expect(result.tunneled).toBeUndefined();
    expect(result.error).toContain('http://10.0.0.5:3000 is not reachable');
    expect(result.error).toContain('bind 0.0.0.0');
  });

  it('returns the rewritten URL plus an error when the probe fails and no provider is resolved', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const result = await resolveBrowserUrl(
      'http://daemon.localhost:3000/x',
      remoteContext,
      () => null,
    );
    expect(result.error).toContain('not reachable');
    expect(result.tunneled).toBeUndefined();
  });

  it('returns the rewritten URL plus an error when both the probe and the tunnel fail', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    forwardPort.mockRejectedValue(new Error('tunnel closed'));
    const result = await resolveBrowserUrl(
      'http://daemon.localhost:8080/page',
      remoteContext,
      tunnelProvider,
    );
    expect(forwardPort).toHaveBeenCalledWith(8080);
    expect(result.url).toBe('http://10.0.0.5:8080/page');
    expect(result.tunneled).toBeUndefined();
    expect(result.error).toContain('not reachable');
    expect(result.forbidden).toBeUndefined();
  });

  it('classifies a workspace-guest tunnel refusal as forbidden', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    forwardPort.mockRejectedValue(new TunnelForbiddenError());
    const result = await resolveBrowserUrl(
      'http://daemon.localhost:8080/page',
      remoteContext,
      tunnelProvider,
    );
    expect(result.url).toBe('http://10.0.0.5:8080/page');
    expect(result.tunneled).toBeUndefined();
    expect(result.forbidden).toBe(true);
    expect(result.error).toContain('cannot be forwarded');
  });

  it('classifies a guest service preview refusal as not shared', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    forwardPort.mockRejectedValue(new TunnelNotSharedError(5173));
    const result = await resolveBrowserUrl(
      'http://daemon.localhost:5173/page',
      remoteContext,
      tunnelProvider,
    );
    expect(result.url).toBe('http://10.0.0.5:5173/page');
    expect(result.tunneled).toBeUndefined();
    expect(result.notShared).toBe(true);
    expect(result.forbidden).toBeUndefined();
    expect(result.error).toContain('service script');
  });

  it('degrades to the error result when the tunnel provider getter throws', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const result = await resolveBrowserUrl('http://daemon.localhost:3000/x', remoteContext, () => {
      throw new Error('provider construction failed');
    });
    expect(result.url).toBe('http://10.0.0.5:3000/x');
    expect(result.rewritten).toBe(true);
    expect(result.tunneled).toBeUndefined();
    expect(result.error).toContain('not reachable');
  });

  it('surfaces the probe error cause detail in the error message', async () => {
    fetchMock.mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), { cause: new Error('ECONNREFUSED') }),
    );
    const result = await resolveBrowserUrl('http://daemon.localhost:3000/', remoteContext);
    expect(result.error).toContain('ECONNREFUSED');
  });

  describe('tunnel-local passthrough (intent-hq/monorepo#2404)', () => {
    let activeForwards: ReturnType<typeof vi.fn>;
    let forwardAwareProvider: () => {
      forwardPort: (port: number) => Promise<number>;
      activeForwards: () => Array<{ remotePort: number; localPort: number }>;
    };

    beforeEach(() => {
      activeForwards = vi.fn().mockReturnValue([{ remotePort: 8742, localPort: 50241 }]);
      forwardAwareProvider = () => ({ forwardPort, activeForwards });
    });

    it('passes a URL pointing at an active tunnel-local forward through untouched', async () => {
      const result = await resolveBrowserUrl(
        'http://127.0.0.1:50241/page?q=1',
        remoteContext,
        forwardAwareProvider,
      );
      expect(result.url).toBe('http://127.0.0.1:50241/page?q=1');
      expect(result.rewritten).toBe(false);
      expect(result.reason).toContain('127.0.0.1:50241');
      expect(result.reason).toContain('active daemon-tunnel forward');
      expect(result.error).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(forwardPort).not.toHaveBeenCalled();
    });

    it('passes a localhost-hostname tunnel URL through untouched too', async () => {
      const result = await resolveBrowserUrl(
        'http://localhost:50241/',
        remoteContext,
        forwardAwareProvider,
      );
      expect(result.url).toBe('http://localhost:50241/');
      expect(result.rewritten).toBe(false);
      expect(result.reason).toContain('localhost:50241');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('normalizes an IPv6-loopback tunnel URL to 127.0.0.1 (forward listener is IPv4-only)', async () => {
      const result = await resolveBrowserUrl(
        'http://[::1]:50241/page',
        remoteContext,
        forwardAwareProvider,
      );
      expect(result.url).toBe('http://127.0.0.1:50241/page');
      expect(result.rewritten).toBe(true);
      expect(result.reason).toContain('normalized to 127.0.0.1');
      expect(result.error).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(forwardPort).not.toHaveBeenCalled();
    });

    it('does not re-tunnel an executor-tunneled URL on second resolution (openTab handoff)', async () => {
      // First resolution: the executor resolves the daemon URL — probe fails,
      // a tunnel forward is created.
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));
      activeForwards.mockReturnValue([]);
      const first = await resolveBrowserUrl(
        'http://daemon.localhost:8742/',
        remoteContext,
        forwardAwareProvider,
      );
      expect(first.tunneled).toBe(true);
      expect(first.url).toBe('http://127.0.0.1:45678/');

      // Second resolution: the EmbeddedBrowser re-resolves the handed-off URL
      // while the forward is active — it must pass through, not tunnel again.
      activeForwards.mockReturnValue([{ remotePort: 8742, localPort: 45678 }]);
      const second = await resolveBrowserUrl(first.url, remoteContext, forwardAwareProvider);
      expect(second.url).toBe('http://127.0.0.1:45678/');
      expect(second.rewritten).toBe(false);
      expect(second.error).toBeUndefined();
      expect(forwardPort).toHaveBeenCalledTimes(1);
    });

    it('still rewrites daemon.localhost URLs whose port coincides with a local forward', async () => {
      const result = await resolveBrowserUrl(
        'http://daemon.localhost:50241/',
        remoteContext,
        forwardAwareProvider,
      );
      expect(result.url).toBe('http://10.0.0.5:50241/');
      expect(result.rewritten).toBe(true);
      expect(fetchMock).toHaveBeenCalled();
    });

    it('still rewrites bare-loopback URLs whose port matches no active forward', async () => {
      const result = await resolveBrowserUrl(
        'http://127.0.0.1:3000/x',
        remoteContext,
        forwardAwareProvider,
      );
      expect(result.url).toBe('http://10.0.0.5:3000/x');
      expect(result.rewritten).toBe(true);
    });

    it('resolves normally when activeForwards throws', async () => {
      activeForwards.mockImplementation(() => {
        throw new Error('forwards unavailable');
      });
      const result = await resolveBrowserUrl(
        'http://127.0.0.1:50241/',
        remoteContext,
        forwardAwareProvider,
      );
      expect(result.url).toBe('http://10.0.0.5:50241/');
      expect(result.rewritten).toBe(true);
    });
  });

  describe('tunnel forward stability (intent-hq/monorepo#2787)', () => {
    let activeForwards: ReturnType<typeof vi.fn>;
    let forwardAwareProvider: () => {
      forwardPort: (port: number) => Promise<number>;
      activeForwards: () => Array<{ remotePort: number; localPort: number }>;
    };

    beforeEach(() => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));
      // Mirror the real providers (TunnelManager, DirectRelay): forwardPort
      // is idempotent — a repeat call for an already-forwarded remote port
      // returns the existing forward's local port.
      const forwards = new Map<number, number>();
      let nextPort = 55001;
      forwardPort.mockImplementation(async (remotePort: number) => {
        let localPort = forwards.get(remotePort);
        if (localPort === undefined) {
          localPort = nextPort++;
          forwards.set(remotePort, localPort);
        }
        return localPort;
      });
      activeForwards = vi
        .fn()
        .mockImplementation(() =>
          [...forwards.entries()].map(([remotePort, localPort]) => ({ remotePort, localPort })),
        );
      forwardAwareProvider = () => ({ forwardPort, activeForwards });
    });

    it('repeated resolutions of the same requested URL yield an identical final URL', async () => {
      const first = await resolveBrowserUrl(
        'http://daemon.localhost:8080/page',
        remoteContext,
        forwardAwareProvider,
      );
      const second = await resolveBrowserUrl(
        'http://daemon.localhost:8080/page',
        remoteContext,
        forwardAwareProvider,
      );
      expect(first.tunneled).toBe(true);
      expect(second.tunneled).toBe(true);
      expect(first.url).toBe('http://127.0.0.1:55001/page');
      expect(second.url).toBe(first.url);
    });

    it('always calls forwardPort so the ownership wrapper seam records the caller', async () => {
      // The resolver must not shortcut via activeForwards: forwardPort is the
      // seam wrapTunnelProviderWithOwnership uses to record workspace
      // ownership refcounts (cloudlands-fe#1325), and it is idempotent on the
      // real providers anyway.
      await resolveBrowserUrl(
        'http://daemon.localhost:8080/page',
        remoteContext,
        forwardAwareProvider,
      );
      await resolveBrowserUrl(
        'http://daemon.localhost:8080/page',
        remoteContext,
        forwardAwareProvider,
      );
      expect(forwardPort).toHaveBeenCalledTimes(2);
      expect(forwardPort).toHaveBeenNthCalledWith(1, 8080);
      expect(forwardPort).toHaveBeenNthCalledWith(2, 8080);
    });

    it('forwards distinct remote ports independently', async () => {
      const a = await resolveBrowserUrl(
        'http://daemon.localhost:8080/page',
        remoteContext,
        forwardAwareProvider,
      );
      const b = await resolveBrowserUrl(
        'http://daemon.localhost:9090/page',
        remoteContext,
        forwardAwareProvider,
      );
      expect(a.url).toBe('http://127.0.0.1:55001/page');
      expect(b.url).toBe('http://127.0.0.1:55002/page');
    });
  });

  describe('rewriteOnly mode', () => {
    it('applies the remote rewrite with no probe and no tunnel', async () => {
      const result = await resolveBrowserUrl(
        'http://daemon.localhost:3000/a',
        remoteContext,
        tunnelProvider,
        { rewriteOnly: true },
      );
      expect(result.url).toBe('http://10.0.0.5:3000/a');
      expect(result.rewritten).toBe(true);
      expect(result.error).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(forwardPort).not.toHaveBeenCalled();
    });

    it('never tunnels an unreachable target in rewrite-only mode', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));
      const result = await resolveBrowserUrl(
        'http://localhost:8080/page',
        remoteContext,
        tunnelProvider,
        { rewriteOnly: true },
      );
      expect(result.url).toBe('http://10.0.0.5:8080/page');
      expect(result.tunneled).toBeUndefined();
      expect(result.error).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(forwardPort).not.toHaveBeenCalled();
    });

    it('passes non-loopback URLs through unchanged in rewrite-only mode', async () => {
      const result = await resolveBrowserUrl(
        'https://example.com/x',
        remoteContext,
        tunnelProvider,
        { rewriteOnly: true },
      );
      expect(result).toEqual({ url: 'https://example.com/x', rewritten: false });
    });
  });
});
