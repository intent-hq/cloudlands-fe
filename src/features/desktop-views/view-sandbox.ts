import type { ViewBundle } from '$shared/installed-views';

export type ViewMessage = {
  channel: 'intent-view';
  id: number;
  method: 'listWorkspaces' | 'openWorkspace';
  workspaceId?: string;
};
export function parseViewMessage(value: unknown): ViewMessage | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (
    Object.keys(v).length > 4 ||
    v.channel !== 'intent-view' ||
    !Number.isSafeInteger(v.id) ||
    (v.id as number) < 1
  )
    return null;
  if (v.method === 'listWorkspaces' && v.workspaceId === undefined) return v as ViewMessage;
  if (
    v.method === 'openWorkspace' &&
    typeof v.workspaceId === 'string' &&
    v.workspaceId.length > 0 &&
    v.workspaceId.length <= 256
  )
    return v as ViewMessage;
  return null;
}

// Only this document enters srcdoc. Bundle bytes are encoded, never interpolated as HTML.
export function viewDocument(bundle: ViewBundle): string {
  const nonce = crypto.randomUUID().replaceAll('-', '');
  const encode = (s: string) => btoa(unescape(encodeURIComponent(s)));
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'none'; img-src data:; font-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-inline'"><meta name="referrer" content="no-referrer"></head><body><div id="app"></div><script nonce="${nonce}">
(() => {
const pending = new Map(); let next = 0;
const request = (method, workspaceId) => new Promise((resolve, reject) => {
 if (pending.size >= 16) return reject(new Error('Too many requests'));
 const id = ++next;
 const timer = setTimeout(() => { pending.delete(id); reject(new Error('Request timed out')); }, 60000);
 pending.set(id, {resolve, reject, timer});
 parent.postMessage({channel:'intent-view', id, method, ...(workspaceId === undefined ? {} : {workspaceId})}, '*');
});
addEventListener('message', event => {
 if(event.source===parent && event.data?.channel==='intent-view-changed')window.dispatchEvent(new Event('intent-workspaces-changed'));
 if (event.source !== parent || event.data?.channel !== 'intent-view-result') return;
 const item = pending.get(event.data.id); if (!item) return;
 pending.delete(event.data.id); clearTimeout(item.timer);
 event.data.error ? item.reject(new Error(event.data.error)) : item.resolve(event.data.result);
});
Object.defineProperty(window, 'intentView', {value:Object.freeze({listWorkspaces:()=>request('listWorkspaces'),openWorkspace:id=>request('openWorkspace',id)})});
const decode = s => new TextDecoder().decode(Uint8Array.from(atob(s), c => c.charCodeAt(0)));
const style = document.createElement('style'); style.textContent = decode('${encode(bundle.css)}'); document.head.append(style);
const script = document.createElement('script'); script.nonce = '${nonce}'; script.textContent = decode('${encode(bundle.js)}'); document.body.append(script);
})();<\/script></body></html>`;
}
