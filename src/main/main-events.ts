import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import type { JsonRpcClient } from '../features/backend/main/json-rpc-client';

/**
 * Internal Electron main-process notification events and their payload tuples.
 * Built-in Electron `app` lifecycle events stay on `app`.
 */
interface MainEventMap {
  'backend-client-disconnected': [client: JsonRpcClient];
  'backend-connection-changed': [];
  'connections-changed': [];
  'guest-sessions-changed': [];
  'machine-rail-updating-changed': [];
  'window-workspace-state-changed': [];
  'main-locale-changed': [];
  'dock-window-state-changed': [];
  'frame-layout-changed': [window: BrowserWindow];
  'machine-rail-shown-changed': [window: BrowserWindow];
}

type MainEventName = keyof MainEventMap;
type MainEventListener<K extends MainEventName> = (...args: MainEventMap[K]) => void;

interface MainEventBus {
  emit<K extends MainEventName>(event: K, ...args: MainEventMap[K]): boolean;
  on<K extends MainEventName>(event: K, listener: MainEventListener<K>): () => void;
  once<K extends MainEventName>(event: K, listener: MainEventListener<K>): () => void;
  off<K extends MainEventName>(event: K, listener: MainEventListener<K>): void;
  listenerCount(event: MainEventName): number;
  removeAllListeners(event?: MainEventName): void;
}

function createMainEventBus(): MainEventBus {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);

  return {
    emit<K extends MainEventName>(event: K, ...args: MainEventMap[K]): boolean {
      return emitter.emit(event, ...args);
    },
    on<K extends MainEventName>(event: K, listener: MainEventListener<K>): () => void {
      let disposed = false;
      emitter.on(event, listener);
      return () => {
        if (disposed) return;
        disposed = true;
        emitter.off(event, listener);
      };
    },
    once<K extends MainEventName>(event: K, listener: MainEventListener<K>): () => void {
      let disposed = false;
      const wrapped: MainEventListener<K> & { listener?: MainEventListener<K> } = (...args) => {
        if (disposed) return;
        disposed = true;
        emitter.off(event, wrapped);
        listener(...args);
      };
      wrapped.listener = listener;
      emitter.on(event, wrapped);
      return () => {
        if (disposed) return;
        disposed = true;
        emitter.off(event, wrapped);
      };
    },
    off<K extends MainEventName>(event: K, listener: MainEventListener<K>): void {
      emitter.off(event, listener);
    },
    listenerCount(event: MainEventName): number {
      return emitter.listenerCount(event);
    },
    removeAllListeners(event?: MainEventName): void {
      if (event === undefined) {
        emitter.removeAllListeners();
      } else {
        emitter.removeAllListeners(event);
      }
    },
  };
}

/** Singleton typed bus for internal main-process notifications. */
export const mainEvents: MainEventBus = createMainEventBus();
