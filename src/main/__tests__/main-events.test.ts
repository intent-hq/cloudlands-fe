import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import type { JsonRpcClient } from '../../features/backend/main/json-rpc-client';
import { mainEvents } from '../main-events';

describe('mainEvents', () => {
  beforeEach(() => {
    mainEvents.removeAllListeners();
  });

  afterEach(() => {
    mainEvents.removeAllListeners();
  });

  it('delivers typed payloads and zero-arg notifications in registration order', () => {
    const order: string[] = [];
    const client = { id: 'client-1' } as unknown as JsonRpcClient;
    const win = { id: 7 } as unknown as BrowserWindow;

    mainEvents.on('backend-client-disconnected', (received) => {
      order.push(`disconnect:${(received as unknown as { id: string }).id}`);
    });
    mainEvents.on('backend-client-disconnected', () => {
      order.push('disconnect:second');
    });
    mainEvents.on('frame-layout-changed', (received) => {
      order.push(`layout:${received.id}`);
    });
    mainEvents.on('connections-changed', () => {
      order.push('connections');
    });

    expect(mainEvents.emit('backend-client-disconnected', client)).toBe(true);
    expect(mainEvents.emit('frame-layout-changed', win)).toBe(true);
    expect(mainEvents.emit('connections-changed')).toBe(true);
    expect(mainEvents.emit('guest-sessions-changed')).toBe(false);

    expect(order).toEqual(['disconnect:client-1', 'disconnect:second', 'layout:7', 'connections']);
  });

  it('detaches listeners via the returned disposer or off() without disturbing siblings', () => {
    const first = vi.fn();
    const second = vi.fn();

    const disposeFirst = mainEvents.on('backend-connection-changed', first);
    mainEvents.on('backend-connection-changed', second);
    expect(mainEvents.listenerCount('backend-connection-changed')).toBe(2);

    disposeFirst();
    disposeFirst();
    expect(mainEvents.listenerCount('backend-connection-changed')).toBe(1);

    // A second dispose of an earlier handle must not detach another active
    // registration of the same listener function.
    const disposeDuplicate = mainEvents.on('backend-connection-changed', second);
    disposeDuplicate();
    disposeDuplicate();
    expect(mainEvents.listenerCount('backend-connection-changed')).toBe(1);

    mainEvents.emit('backend-connection-changed');
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    mainEvents.off('backend-connection-changed', second);
    expect(mainEvents.listenerCount('backend-connection-changed')).toBe(0);
    mainEvents.emit('backend-connection-changed');
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('fires once() listeners at most once and allows cancellation via disposer or off()', () => {
    const fired = vi.fn();
    const cancelledByDisposer = vi.fn();
    const cancelledByOff = vi.fn();

    const disposeFired = mainEvents.once('main-locale-changed', fired);
    const cancel = mainEvents.once('main-locale-changed', cancelledByDisposer);
    mainEvents.once('main-locale-changed', cancelledByOff);
    cancel();
    cancel();
    mainEvents.off('main-locale-changed', cancelledByOff);

    mainEvents.emit('main-locale-changed');
    const disposePersistent = mainEvents.on('main-locale-changed', fired);
    // Disposing an already-fired once() handle must not detach a later registration.
    disposeFired();
    mainEvents.emit('main-locale-changed');
    disposePersistent();

    expect(fired).toHaveBeenCalledTimes(2);
    expect(cancelledByDisposer).not.toHaveBeenCalled();
    expect(cancelledByOff).not.toHaveBeenCalled();
    expect(mainEvents.listenerCount('main-locale-changed')).toBe(0);
  });

  it('clears listeners for a single event or across all events with removeAllListeners', () => {
    const onDock = vi.fn();
    const onWorkspace = vi.fn();

    mainEvents.on('dock-window-state-changed', onDock);
    mainEvents.on('window-workspace-state-changed', onWorkspace);

    mainEvents.removeAllListeners('dock-window-state-changed');
    expect(mainEvents.listenerCount('dock-window-state-changed')).toBe(0);
    expect(mainEvents.listenerCount('window-workspace-state-changed')).toBe(1);

    mainEvents.removeAllListeners();
    expect(mainEvents.listenerCount('window-workspace-state-changed')).toBe(0);
  });

  it('enforces event names and payload shapes at compile time', () => {
    const listener = vi.fn();
    mainEvents.on('machine-rail-updating-changed', listener);
    mainEvents.emit('machine-rail-updating-changed');
    expect(listener).toHaveBeenCalledTimes(1);

    if (false as boolean) {
      // @ts-expect-error unknown event name must be rejected
      mainEvents.emit('unknown-event');
      // @ts-expect-error unknown event name must be rejected on listener registration
      mainEvents.on('unknown-event', () => {});
      // @ts-expect-error missing required BrowserWindow payload
      mainEvents.emit('frame-layout-changed');
      // @ts-expect-error wrong payload type for frame-layout-changed
      mainEvents.emit('frame-layout-changed', 'not-a-window');
      // @ts-expect-error unexpected argument on zero-arg event
      mainEvents.emit('connections-changed', 'unexpected');
      // @ts-expect-error missing required JsonRpcClient payload
      mainEvents.emit('backend-client-disconnected');
      // @ts-expect-error incompatible listener parameter type
      mainEvents.on('machine-rail-shown-changed', (_window: string) => {});
    }
  });
});
