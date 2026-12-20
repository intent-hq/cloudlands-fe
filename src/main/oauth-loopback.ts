/**
 * One-shot loopback listener for OAuth redirects (RFC 8252 §7.3).
 *
 * Listens on `127.0.0.1` on a port the OS picks, accepts exactly one
 * `GET /callback`, hands its query to `handleCallback`, and closes. The
 * handler throwing (for example on a `state` mismatch) answers `400` and
 * rejects `completion`; nothing else is accepted after that. Shared by MCP
 * OAuth and the Intent account sign-in.
 */
import { createServer, type Server } from 'node:http';

export interface LoopbackCallbackServer {
  server: Server;
  port: number;
  /** Resolves after one accepted callback; rejects on a refused one or the timeout. */
  completion: Promise<void>;
  close(): void;
}

export interface LoopbackCallbackOptions {
  /** Plain-text page shown in the browser after an accepted callback. */
  successMessage: string;
  /** Plain-text page shown in the browser after a refused callback. */
  failureMessage: string;
  timeoutMs: number;
  /** Error raised when no callback arrives in time. */
  timeoutError?: () => Error;
}

export function startLoopbackCallbackServer(
  handleCallback: (params: URLSearchParams) => Promise<void>,
  options: LoopbackCallbackOptions,
): Promise<LoopbackCallbackServer> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let resolveCompletion!: () => void;
    let rejectCompletion!: (error: Error) => void;
    const completion = new Promise<void>((done, failed) => {
      resolveCompletion = done;
      rejectCompletion = failed;
    });
    // Callers may close before awaiting completion; never leave it unhandled.
    completion.catch(() => {});
    const server = createServer((request, response) => {
      void (async () => {
        try {
          const url = new URL(request.url ?? '/', 'http://127.0.0.1');
          if (url.pathname !== '/callback' || request.method !== 'GET' || settled) {
            response.statusCode = 404;
            response.end();
            return;
          }
          // Claim the attempt before awaiting, so a second request cannot race in.
          settled = true;
          await handleCallback(url.searchParams);
          response.statusCode = 200;
          response.setHeader('Content-Type', 'text/plain; charset=utf-8');
          response.end(options.successMessage);
          resolveCompletion();
        } catch (error) {
          response.statusCode = 400;
          response.setHeader('Content-Type', 'text/plain; charset=utf-8');
          response.end(options.failureMessage);
          rejectCompletion(error instanceof Error ? error : new Error('OAuth callback failed.'));
        } finally {
          if (settled) server.close();
        }
      })();
    });
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      server.close();
      rejectCompletion(options.timeoutError?.() ?? new Error('OAuth sign-in timed out.'));
    }, options.timeoutMs);
    timeout.unref?.();
    server.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        clearTimeout(timeout);
        server.close();
        reject(new Error('Could not start the OAuth callback server.'));
        return;
      }
      resolve({
        server,
        port: address.port,
        completion: completion.finally(() => clearTimeout(timeout)),
        close: () => {
          clearTimeout(timeout);
          server.close();
        },
      });
    });
  });
}
