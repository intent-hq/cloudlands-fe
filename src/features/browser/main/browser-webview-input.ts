/**
 * Host-focus and keyboard isolation for Electron `<webview>` guests.
 *
 * Unlike `WebContentsView`, a `<webview>` is a Chromium `GuestView` embedded
 * inside the app renderer's `WebContents`:
 * - CDP `Input.dispatchKeyEvent` / `Input.insertText` on an unfocused guest
 *   routes keystrokes into the host renderer's focused input instead of the
 *   guest; `webContents.sendInputEvent` / `insertText` / `selectAll` deliver
 *   trusted events directly to the guest without touching the host.
 * - `Input.dispatchMouseEvent` (`mousePressed`) forces Chromium to focus the
 *   `<webview>` in the host DOM (even inside `<div inert>`), blurring any
 *   active host textbox; wrapping `<webview>` clicks with a host focus guard
 *   suppresses the spurious blur/focusin and preserves the user's input and
 *   selection.
 */

import type { WebContents } from 'electron';
import {
  runInputAction,
  type CdpSend,
  type InputAction,
  type InputKeyTarget,
} from './browser-input';

type ElectronModifier = 'shift' | 'control' | 'alt' | 'meta';

const ELECTRON_MODIFIER_MAP: Record<string, ElectronModifier> = {
  Shift: 'shift',
  Control: 'control',
  Alt: 'alt',
  Meta: 'meta',
};

const ELECTRON_KEYCODE_MAP: Record<string, string> = {
  Enter: 'Return',
  ArrowLeft: 'Left',
  ArrowUp: 'Up',
  ArrowRight: 'Right',
  ArrowDown: 'Down',
  ' ': 'Space',
};

function toElectronModifiers(modifiers: readonly string[]): ElectronModifier[] {
  const mapped: ElectronModifier[] = [];
  for (const mod of modifiers) {
    const next = ELECTRON_MODIFIER_MAP[mod];
    if (next) mapped.push(next);
  }
  return mapped;
}

function toElectronKeyCode(key: string): string {
  return ELECTRON_KEYCODE_MAP[key] ?? key;
}

/**
 * Create a host-isolated keyboard target for a `<webview>` guest, or
 * `undefined` for non-webview contents (which already isolate CDP input).
 */
function createWebviewKeyTarget(
  wc: Pick<WebContents, 'getType'> &
    Partial<Pick<WebContents, 'sendInputEvent' | 'insertText' | 'selectAll'>>,
): InputKeyTarget | undefined {
  if (wc.getType() !== 'webview' || typeof wc.sendInputEvent !== 'function') return undefined;
  const sendInputEvent = wc.sendInputEvent.bind(wc);
  const insertTextFn = typeof wc.insertText === 'function' ? wc.insertText.bind(wc) : undefined;
  const selectAllFn = typeof wc.selectAll === 'function' ? wc.selectAll.bind(wc) : undefined;

  return {
    async sendKey(key, modifiers, text) {
      const electronModifiers = toElectronModifiers(modifiers);
      const keyCode = toElectronKeyCode(key);
      sendInputEvent({
        type: 'keyDown',
        keyCode,
        ...(electronModifiers.length > 0 ? { modifiers: electronModifiers } : {}),
      });
      if (text !== undefined) {
        const charCode = key === 'Enter' ? 'Return' : text;
        sendInputEvent({
          type: 'char',
          keyCode: charCode,
          ...(electronModifiers.length > 0 ? { modifiers: electronModifiers } : {}),
        });
      }
      sendInputEvent({
        type: 'keyUp',
        keyCode,
        ...(electronModifiers.length > 0 ? { modifiers: electronModifiers } : {}),
      });
    },
    async insertText(text) {
      if (insertTextFn) {
        await insertTextFn(text);
        return;
      }
      for (const char of Array.from(text)) {
        sendInputEvent({ type: 'char', keyCode: char });
      }
    },
    ...(selectAllFn
      ? {
          async selectAll() {
            selectAllFn();
          },
        }
      : {}),
  };
}

let nextFocusGuardId = 1;

function installFocusGuardScript(token: string): string {
  return `(() => {
    const token = ${JSON.stringify(token)};
    const prev = document.activeElement;
    const isTextHost =
      prev instanceof HTMLElement &&
      prev !== document.body &&
      prev !== document.documentElement &&
      prev.tagName !== 'WEBVIEW';
    const isInput = prev instanceof HTMLInputElement || prev instanceof HTMLTextAreaElement;
    const inputSel = isInput
      ? [prev.selectionStart, prev.selectionEnd, prev.selectionDirection]
      : null;
    let editableRange = null;
    if (isTextHost && prev.isContentEditable) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        try { editableRange = sel.getRangeAt(0).cloneRange(); } catch {}
      }
    }
    const w = window;
    w.__intentSuppressWebviewFocusCount = (w.__intentSuppressWebviewFocusCount || 0) + 1;
    let userInteracted = false;
    let released = false;
    const restore = () => {
      if (userInteracted || !isTextHost || !prev.isConnected) return;
      if (document.activeElement !== prev) {
        prev.focus({ preventScroll: true });
      }
      if (isInput && inputSel && inputSel[0] !== null && inputSel[1] !== null) {
        try { prev.setSelectionRange(inputSel[0], inputSel[1], inputSel[2] || undefined); } catch {}
      } else if (editableRange && prev.isContentEditable) {
        try {
          const sel = window.getSelection();
          if (sel) {
            sel.removeAllRanges();
            sel.addRange(editableRange);
          }
        } catch {}
      }
    };
    const isWebviewFocusTransfer = (target, related) => {
      if (target && target.tagName === 'WEBVIEW') return true;
      if (related && related.tagName === 'WEBVIEW') return true;
      return !related && target === prev;
    };
    const onPointerDown = () => { userInteracted = true; };
    const onBlur = (e) => {
      if (userInteracted) return;
      if (isWebviewFocusTransfer(e.target, e.relatedTarget)) {
        e.stopImmediatePropagation();
        queueMicrotask(restore);
      }
    };
    const onFocusIn = (e) => {
      if (userInteracted) return;
      if (e.target && e.target.tagName === 'WEBVIEW') {
        e.stopImmediatePropagation();
        queueMicrotask(restore);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onBlur, true);
    document.addEventListener('focusout', onBlur, true);
    document.addEventListener('focusin', onFocusIn, true);
    const cleanup = () => {
      if (released) return;
      released = true;
      restore();
      const finish = () => {
        if (!userInteracted && document.activeElement && document.activeElement.tagName === 'WEBVIEW') {
          restore();
        }
        window.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('blur', onBlur, true);
        document.removeEventListener('focusout', onBlur, true);
        document.removeEventListener('focusin', onFocusIn, true);
        w.__intentSuppressWebviewFocusCount = Math.max(0, (w.__intentSuppressWebviewFocusCount || 1) - 1);
        if (w.__intentFocusGuards) delete w.__intentFocusGuards[token];
      };
      requestAnimationFrame(finish);
    };
    w.__intentFocusGuards = w.__intentFocusGuards || {};
    w.__intentFocusGuards[token] = cleanup;
    return token;
  })()`;
}

function releaseFocusGuardScript(token: string): string {
  return `(() => {
    const fn = window.__intentFocusGuards && window.__intentFocusGuards[${JSON.stringify(token)}];
    if (typeof fn === 'function') fn();
  })()`;
}

/**
 * Guard the host renderer's active element across a `<webview>` click so
 * Chromium's `GuestView` mouseDown focus transfer does not blur an active
 * Intent textbox.
 */
async function withWebviewHostFocusPreserved<T>(
  wc: Pick<WebContents, 'getType'> & { hostWebContents?: WebContents | null },
  run: () => Promise<T>,
): Promise<T> {
  if (wc.getType() !== 'webview') return run();
  const host = wc.hostWebContents;
  if (!host || host.isDestroyed() || typeof host.executeJavaScript !== 'function') {
    return run();
  }
  const token = `fg-${nextFocusGuardId++}`;
  let installed = false;
  try {
    await host.executeJavaScript(installFocusGuardScript(token));
    installed = true;
  } catch {
    // Best effort: proceed with input if the host renderer is unavailable.
  }
  try {
    return await run();
  } finally {
    if (installed && !host.isDestroyed()) {
      await host.executeJavaScript(releaseFocusGuardScript(token)).catch(() => undefined);
    }
  }
}

/**
 * Run a trusted browser input action with `<webview>` keyboard isolation and
 * host-textbox focus preservation.
 */
export async function runWebviewIsolatedInput(
  wc: WebContents,
  send: CdpSend,
  action: InputAction,
  platform: string = process.platform,
  scale = 1,
): Promise<unknown> {
  const keyTarget = createWebviewKeyTarget(wc);
  const execute = () => runInputAction(send, action, platform, scale, keyTarget);
  if (action.action === 'click') {
    return withWebviewHostFocusPreserved(wc, execute);
  }
  return execute();
}
