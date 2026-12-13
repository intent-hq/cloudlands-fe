import { recordDaemonRequest } from './daemon-request-counter';
import {
  BackendError,
  type BackendErrorPayload,
  type BackendRequestOptions,
} from './backend-transport-types';
import type { BrowserWebSocketLike } from './browser-websocket-transport';

const BROWSER_TRANSFER_METHODS = new Set(['note.readAssetChunk']);

/** Whether `method` rides a short-lived transfer WebSocket in browser mode. */
export function isBrowserTransferMethod(method: string): boolean {
  return BROWSER_TRANSFER_METHODS.has(method);
}

interface BrowserTransferPoolOptions {
  url: string;
  webSocketFactory: (url: string) => BrowserWebSocketLike;
  connectTimeoutMs: number;
  transferRequestTimeoutMs?: number;
  toBackendErrorPayload: (error: {
    code: number;
    message: string;
    data?: unknown;
  }) => BackendErrorPayload;
  toTransportError: (error: unknown) => BackendError;
}

interface SlotWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
}

/**
 * Pool of short-lived request-only secondary WebSockets for bulk transfers in
 * `BrowserWebSocketTransport`, keeping large `note.readAssetChunk` frames off
 * the main control/event socket (mirroring `transfer-connections.ts`).
 */
export class BrowserTransferPool {
  static readonly MAX_CONNECTIONS = 4;
  static readonly DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

  private readonly url: string;
  private readonly webSocketFactory: (url: string) => BrowserWebSocketLike;
  private readonly connectTimeoutMs: number;
  private readonly transferRequestTimeoutMs: number;
  private readonly toBackendErrorPayload: BrowserTransferPoolOptions['toBackendErrorPayload'];
  private readonly toTransportError: BrowserTransferPoolOptions['toTransportError'];

  private activeCount = 0;
  private requestId = 0;
  private disposed = false;
  private disposeGeneration = 0;
  private slotWaiters: SlotWaiter[] = [];
  private readonly activeCancels = new Set<(error: Error) => void>();

  constructor(options: BrowserTransferPoolOptions) {
    this.url = options.url;
    this.webSocketFactory = options.webSocketFactory;
    this.connectTimeoutMs = options.connectTimeoutMs;
    this.transferRequestTimeoutMs =
      options.transferRequestTimeoutMs ?? BrowserTransferPool.DEFAULT_TIMEOUT_MS;
    this.toBackendErrorPayload = options.toBackendErrorPayload;
    this.toTransportError = options.toTransportError;
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    options?: BackendRequestOptions,
  ): Promise<T> {
    if (this.disposed) {
      return Promise.reject(
        new BackendError({ code: 'UNAVAILABLE', message: 'Backend transport disposed' }),
      );
    }

    const override = options?.timeoutMs;
    const timeoutMs =
      typeof override === 'number' && Number.isFinite(override) && override > 0
        ? override
        : this.transferRequestTimeoutMs;
    const id = ++this.requestId;
    const generation = this.disposeGeneration;

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      let slotHeld = false;
      let waiter: SlotWaiter | null = null;
      let socket: BrowserWebSocketLike | null = null;
      let connectTimer: ReturnType<typeof setTimeout> | null = null;

      const closeSocket = () => {
        if (!socket) return;
        const target = socket;
        socket = null;
        target.onopen = null;
        target.onmessage = null;
        target.onerror = null;
        target.onclose = null;
        try {
          target.close();
        } catch {
          // ignore teardown errors
        }
      };

      const clearTimers = () => {
        clearTimeout(requestTimer);
        if (connectTimer !== null) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
      };

      const cancel = (error: Error) => {
        finish(error);
      };

      const finish = (error?: Error, result?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimers();
        this.activeCancels.delete(cancel);
        closeSocket();
        if (slotHeld) {
          slotHeld = false;
          this.releaseSlot();
        }
        if (error) reject(error);
        else resolve(result as T);
      };

      const requestTimer = setTimeout(() => {
        timedOut = true;
        if (waiter) {
          const index = this.slotWaiters.indexOf(waiter);
          if (index !== -1) this.slotWaiters.splice(index, 1);
          waiter = null;
        }
        finish(
          new BackendError({
            code: 'TIMEOUT',
            message: `JSON-RPC request timed out: ${method}`,
            data: { code: 'TIMEOUT' },
          }),
        );
      }, timeoutMs);

      const startOnSocket = () => {
        if (settled || timedOut) {
          if (slotHeld) {
            slotHeld = false;
            this.releaseSlot();
          }
          return;
        }
        if (this.disposed || generation !== this.disposeGeneration) {
          finish(new BackendError({ code: 'UNAVAILABLE', message: 'Backend transport disposed' }));
          return;
        }
        this.activeCancels.add(cancel);
        try {
          socket = this.webSocketFactory(this.url);
        } catch (error) {
          finish(this.toTransportError(error));
          return;
        }

        const currentSocket = socket;
        connectTimer = setTimeout(() => {
          connectTimer = null;
          finish(
            new BackendError({
              code: 'TRANSPORT_ERROR',
              message: `WebSocket connect attempt timed out after ${this.connectTimeoutMs}ms`,
            }),
          );
        }, this.connectTimeoutMs);

        currentSocket.onopen = () => {
          if (settled || socket !== currentSocket) return;
          if (connectTimer !== null) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
          try {
            currentSocket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
            recordDaemonRequest(method);
          } catch (error) {
            finish(this.toTransportError(error));
          }
        };

        currentSocket.onmessage = (event) => {
          if (settled || socket !== currentSocket || typeof event.data !== 'string') return;
          let message: {
            id?: number | string | null;
            method?: string;
            result?: unknown;
            error?: { code: number; message: string; data?: unknown };
          };
          try {
            message = JSON.parse(event.data) as typeof message;
          } catch {
            return;
          }
          if (!message || typeof message !== 'object') return;
          const hasMethod = typeof message.method === 'string';
          const hasId = message.id != null;
          if (hasMethod && hasId) {
            try {
              currentSocket.send(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: message.id,
                  error: {
                    code: -32601,
                    message: `Method not found: ${String(message.method)}`,
                  },
                }),
              );
            } catch {
              // ignore send error on reverse-request decline
            }
            return;
          }
          if (!hasId || Number(message.id) !== id) return;
          if (message.error) {
            finish(new BackendError(this.toBackendErrorPayload(message.error)));
          } else {
            finish(undefined, message.result);
          }
        };

        const onTransportDrop = () => {
          if (socket !== currentSocket) return;
          finish(
            new BackendError({ code: 'TRANSPORT_ERROR', message: 'WebSocket connection closed' }),
          );
        };
        currentSocket.onerror = onTransportDrop;
        currentSocket.onclose = onTransportDrop;
      };

      if (this.activeCount < BrowserTransferPool.MAX_CONNECTIONS) {
        this.activeCount += 1;
        slotHeld = true;
        startOnSocket();
        return;
      }

      waiter = {
        resolve: () => {
          waiter = null;
          slotHeld = true;
          startOnSocket();
        },
        reject: (error) => {
          waiter = null;
          finish(error);
        },
      };
      this.slotWaiters.push(waiter);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeGeneration += 1;
    const error = new BackendError({ code: 'UNAVAILABLE', message: 'Backend transport disposed' });
    const waiters = this.slotWaiters;
    this.slotWaiters = [];
    for (const waiter of waiters) waiter.reject(error);
    for (const cancel of [...this.activeCancels]) cancel(error);
  }

  private releaseSlot(): void {
    const next = this.slotWaiters.shift();
    if (next) {
      queueMicrotask(() => next.resolve());
      return;
    }
    this.activeCount -= 1;
  }
}
