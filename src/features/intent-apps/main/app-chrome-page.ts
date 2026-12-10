/**
 * The host-owned chrome of a level 3 app window (`docs/protocol/methods/apps.md`
 * → "Install approval dialog (host contract)", "Window chrome"). It is the
 * window's own web contents; the app runs in a child view under it, so the app
 * cannot draw over it or remove it. It shows:
 *
 * - a strip with the permission pill (`NET`, `CLI`, `FS`) and **Revoke & Close**
 *   (which opens a host-owned confirmation sheet before revoking and closing);
 * - an app permission prompt (`app:permission-request`) or a masked secret
 *   input (`app:secret-requested`) as a sheet over the whole window. While a
 *   sheet shows, main hides the app view, so the app cannot cover or click it.
 *
 * The page is one static document (a `data:` URL, no network, no Node). Main
 * pushes the state with every string already localized; the page renders it
 * with `textContent` only, so no daemon or app text becomes markup.
 *
 * No Electron imports, so a Playwright test can load the page with a stub bridge.
 */
import type { IntentAppPermissionRequest } from '../../../shared/intent-apps/intent-apps-types';

/** Height of the strip above the app view, in CSS px. */
export const APP_CHROME_STRIP_HEIGHT = 36;

interface AppChromeLabels {
  pillLabel: string;
  revokeAndClose: string;
  revoking: string;
  revokeConfirmHeading: string;
  revokeConfirmDetail: string;
  promptHeading: string;
  secretHeading: string;
  secretReason: string;
  secretPlaceholder: string;
  secretSubmit: string;
  secretDismiss: string;
  confirmHeading: string;
  confirmAllow: string;
  confirmCancel: string;
}

/** What main pushes on `intent-app-chrome:state`. */
export interface AppChromeState {
  appName: string;
  classes: string[];
  labels: AppChromeLabels;
  /** Whether the user clicked Revoke & Close and must confirm in the host-owned sheet. */
  revokeConfirm: boolean;
  /** The oldest open exec prompt of the app, or null. */
  prompt: IntentAppPermissionRequest | null;
  /**
   * A picked folder that needs the user's confirmation before the grant
   * (fs-sensitive or fs-write-broad; Session path grants), or null. It shows
   * before prompts and secret inputs.
   */
  confirm: { requestId: string; path: string; detail: string; flags: string[] } | null;
  /** The oldest pending secret request, or null. */
  secret: { requestId: string; name: string; reason: string | null } | null;
  busy: boolean;
  error: string | null;
  /** A short status in the strip, such as where a provided secret is kept. */
  notice: string | null;
}

/** Whether the chrome shows a sheet over the window (main then hides the app view). */
export function chromeShowsSheet(
  state: Pick<AppChromeState, 'revokeConfirm' | 'prompt' | 'secret' | 'confirm'>,
): boolean {
  return (
    state.revokeConfirm || state.confirm !== null || state.prompt !== null || state.secret !== null
  );
}

// The page script. It runs in the chrome contents only and talks only to the
// `intentAppChrome` preload API. Plain DOM, `textContent` for every string.
const PAGE_SCRIPT = `
(() => {
  const api = window.intentAppChrome;
  const $ = (id) => document.getElementById(id);
  let state = null;
  const el = (tag, attrs, text) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, value);
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  };
  const send = (action, payload) => {
    api.invoke(action, payload).catch(() => {});
  };
  function renderStrip() {
    $('pill').replaceChildren();
    $('pill').setAttribute('aria-label', state.labels.pillLabel + ': ' + state.classes.join(', '));
    for (const name of state.classes) $('pill').append(el('span', { class: 'class', 'data-class': name }, name));
    const button = $('revoke');
    button.textContent = state.busy ? state.labels.revoking : state.labels.revokeAndClose;
    button.disabled = state.busy;
    $('title').textContent = state.appName;
    $('notice').textContent = state.notice || '';
  }
  function renderSheet() {
    const sheet = $('sheet');
    sheet.replaceChildren();
    const revokeConfirm = state.revokeConfirm === true;
    const confirm = revokeConfirm ? null : state.confirm;
    const prompt = revokeConfirm || confirm ? null : state.prompt;
    const secret = revokeConfirm || confirm || prompt ? null : state.secret;
    document.body.dataset.sheet = revokeConfirm ? 'revoke-confirm' : confirm ? 'confirm' : prompt ? 'prompt' : secret ? 'secret' : '';
    if (!revokeConfirm && !confirm && !prompt && !secret) return;
    const panel = el('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sheet-title' });
    if (revokeConfirm) {
      panel.append(el('p', { class: 'eyebrow' }, state.labels.revokeConfirmHeading));
      panel.append(el('h2', { id: 'sheet-title' }, state.appName));
      panel.append(el('p', { class: 'detail', 'data-revoke-confirm-detail': '' }, state.labels.revokeConfirmDetail));
      const row = el('div', { class: 'actions' });
      const cancel = el('button', { type: 'button', class: 'secondary', 'data-revoke-cancel': '' }, state.labels.confirmCancel);
      cancel.disabled = state.busy;
      cancel.addEventListener('click', () => {
        if (!state || state.busy) return;
        send('cancel-revoke-and-close');
      });
      const submit = el('button', { type: 'button', class: 'primary', 'data-revoke-confirm': '' }, state.busy ? state.labels.revoking : state.labels.revokeAndClose);
      submit.disabled = state.busy;
      submit.addEventListener('click', () => {
        if (!state || state.busy) return;
        send('revoke-and-close');
      });
      row.append(cancel, submit);
      panel.append(row);
      queueMicrotask(() => cancel.focus());
    } else if (confirm) {
      panel.dataset.confirmId = confirm.requestId;
      panel.append(el('p', { class: 'eyebrow' }, state.labels.confirmHeading));
      panel.append(el('h2', { id: 'sheet-title', 'data-confirm-path': '' }, confirm.path));
      panel.append(el('p', { class: 'detail' }, confirm.detail));
      for (const flag of confirm.flags) panel.append(el('p', { class: 'error', 'data-confirm-flag': '' }, flag));
      const row = el('div', { class: 'actions' });
      const cancel = el('button', { type: 'button', class: 'primary', 'data-confirm-cancel': '' }, state.labels.confirmCancel);
      cancel.addEventListener('click', () => send('confirm-grant', { requestId: confirm.requestId, accept: false }));
      const allow = el('button', { type: 'button', class: 'secondary', 'data-confirm-allow': '' }, state.labels.confirmAllow);
      allow.addEventListener('click', () => send('confirm-grant', { requestId: confirm.requestId, accept: true }));
      row.append(allow, cancel);
      panel.append(row);
      queueMicrotask(() => cancel.focus());
    } else if (prompt) {
      panel.dataset.requestId = prompt.requestId;
      panel.append(el('p', { class: 'eyebrow' }, state.labels.promptHeading));
      panel.append(el('h2', { id: 'sheet-title' }, prompt.title));
      if (prompt.description) panel.append(el('pre', { class: 'detail', 'data-prompt-description': '' }, prompt.description));
      const row = el('div', { class: 'actions' });
      for (const option of prompt.options) {
        const button = el('button', { type: 'button', 'data-option': option.id, class: option.destructive ? 'secondary' : 'primary' }, option.label);
        button.disabled = state.busy;
        button.addEventListener('click', () => send('respond-permission', { requestId: prompt.requestId, optionId: option.id }));
        row.append(button);
      }
      panel.append(row);
    } else {
      panel.append(el('p', { class: 'eyebrow' }, state.labels.secretHeading));
      panel.append(el('h2', { id: 'sheet-title' }, secret.name));
      if (secret.reason) panel.append(el('p', { class: 'detail' }, state.labels.secretReason + ' ' + secret.reason));
      const form = el('form', { autocomplete: 'off' });
      const input = el('input', { type: 'password', id: 'secret-value', 'aria-label': secret.name, placeholder: state.labels.secretPlaceholder, spellcheck: 'false', autocomplete: 'off' });
      form.append(input);
      const row = el('div', { class: 'actions' });
      const dismiss = el('button', { type: 'button', class: 'secondary', 'data-secret-dismiss': '' }, state.labels.secretDismiss);
      dismiss.addEventListener('click', () => send('dismiss-secret', { requestId: secret.requestId }));
      const submit = el('button', { type: 'submit', class: 'primary', 'data-secret-submit': '' }, state.labels.secretSubmit);
      submit.disabled = state.busy;
      row.append(dismiss, submit);
      form.append(row);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const value = input.value;
        if (!value) return;
        input.value = '';
        send('provide-secret', { requestId: secret.requestId, value });
      });
      panel.append(form);
      queueMicrotask(() => input.focus());
    }
    if (state.error) panel.append(el('p', { class: 'error', role: 'alert' }, state.error));
    sheet.append(panel);
  }
  let shownSheet = '';
  api.onState((next) => {
    state = next;
    renderStrip();
    // Keep a typed secret when only the busy flag or the error changes.
    const key = next.revokeConfirm ? 'r' : next.confirm ? 'c:' + next.confirm.requestId : next.prompt ? 'p:' + next.prompt.requestId : next.secret ? 's:' + next.secret.requestId : '';
    if (key !== shownSheet || !key.startsWith('s:') || next.error) {
      shownSheet = key;
      renderSheet();
    }
  });
  $('revoke').addEventListener('click', () => {
    if (!state || state.busy || state.revokeConfirm) return;
    send('request-revoke-and-close');
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !state) return;
    if (state.revokeConfirm) {
      if (!state.busy) send('cancel-revoke-and-close');
    }
    else if (state.confirm) send('confirm-grant', { requestId: state.confirm.requestId, accept: false });
    else if (state.prompt) send('respond-permission', { requestId: state.prompt.requestId, optionId: null });
    else if (state.secret) send('dismiss-secret', { requestId: state.secret.requestId });
  });
})();
`;

// System colors only: the chrome follows the OS light or dark appearance.
const PAGE_STYLE = `
:root { color-scheme: light dark; font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: Canvas; color: CanvasText; overflow: hidden; user-select: none; }
#strip { height: ${APP_CHROME_STRIP_HEIGHT}px; display: flex; align-items: center; gap: 8px; padding: 0 8px;
  border-bottom: 1px solid color-mix(in srgb, CanvasText 15%, transparent); }
#notice { opacity: .8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 40%; }
#title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .7; }
#pill { display: inline-flex; gap: 2px; padding: 2px; border-radius: 999px;
  background: color-mix(in srgb, Mark 30%, Canvas); }
#pill .class { font: 600 10px/1 ui-monospace, monospace; letter-spacing: .04em; padding: 3px 6px; border-radius: 999px;
  background: Canvas; }
button { font: inherit; border-radius: 6px; padding: 4px 10px; cursor: default;
  border: 1px solid color-mix(in srgb, CanvasText 25%, transparent); background: ButtonFace; color: ButtonText; }
button.primary { background: AccentColor; color: AccentColorText; border-color: transparent; }
button:disabled { opacity: .5; }
#revoke { border-color: color-mix(in srgb, CanvasText 30%, transparent); }
#sheet { display: none; }
body[data-sheet="revoke-confirm"] #sheet, body[data-sheet="prompt"] #sheet, body[data-sheet="secret"] #sheet, body[data-sheet="confirm"] #sheet { display: flex; position: fixed;
  inset: ${APP_CHROME_STRIP_HEIGHT}px 0 0 0; align-items: center; justify-content: center; padding: 16px;
  background: color-mix(in srgb, CanvasText 8%, Canvas); }
.panel { width: min(440px, 100%); max-height: 100%; overflow: auto; padding: 16px; border-radius: 10px; background: Canvas;
  border: 1px solid color-mix(in srgb, CanvasText 20%, transparent); }
.eyebrow { margin: 0 0 4px; opacity: .7; }
h2 { margin: 0 0 8px; font-size: 14px; overflow-wrap: anywhere; }
.detail { margin: 0 0 12px; white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.4 ui-monospace, monospace;
  user-select: text; }
.actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
input { width: 100%; font: inherit; padding: 6px 8px; border-radius: 6px; background: Field; color: FieldText;
  border: 1px solid color-mix(in srgb, CanvasText 25%, transparent); }
.error { margin: 12px 0 0; color: color-mix(in srgb, CanvasText 40%, red); }
`;

/**
 * The chrome document (static: the state arrives over IPC).
 * @internal Exported for the component tests.
 */
export function appChromePageHtml(): string {
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>${PAGE_STYLE}</style></head>
<body data-sheet="">
<div id="strip" data-intent-app-chrome>
  <span id="title"></span>
  <span id="notice" role="status" data-intent-app-chrome-notice></span>
  <span id="pill" role="status" data-intent-app-permission-pill></span>
  <button id="revoke" type="button" data-intent-app-revoke-close></button>
</div>
<div id="sheet" data-intent-app-chrome-sheet></div>
<script>${PAGE_SCRIPT}</script>
</body></html>`;
}

/** The `data:` URL the chrome contents loads. */
export function appChromePageUrl(): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(appChromePageHtml())}`;
}
