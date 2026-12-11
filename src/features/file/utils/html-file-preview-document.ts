import { defaultTreeAdapter as tree, html, parse, serializeOuter } from 'parse5';
import type { DefaultTreeAdapterTypes as Ast } from 'parse5';

const MAX_NODES = 12_000;
const MAX_DEPTH = 128;
const BLOCKED_ELEMENTS = new Set([
  'animate',
  'animateMotion',
  'animateTransform',
  'applet',
  'base',
  'discard',
  'embed',
  'fencedframe',
  'frame',
  'frameset',
  'iframe',
  'meta',
  'object',
  'portal',
  'set',
  'webview',
]);
const BLOCKED_ATTRIBUTES = new Set([
  'action',
  'autofocus',
  'download',
  'formaction',
  'ping',
  'target',
]);

// Like a local file in a browser: scripts and https assets run in an opaque,
// sandboxed origin. Plain http and ws stay blocked, which keeps loopback
// services (the daemon, dev servers) out of reach. The preview shell
// (static/html-file-preview-sandbox.html) sets the same policy; a srcdoc
// frame would inherit the app policy instead, which blocks page scripts.
const HTML_FILE_PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https: blob:",
  "style-src 'unsafe-inline' https:",
  'img-src https: data: blob:',
  'font-src https: data:',
  'media-src https: data: blob:',
  'connect-src https: wss: blob:',
  'worker-src blob:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const isHttps = (value: string) => /^https:\/\//i.test(value.trim());

function keepElement(element: Ast.Element) {
  if (BLOCKED_ELEMENTS.has(element.tagName)) return false;
  if (element.tagName !== 'link') return true;
  const attribute = (name: string) => element.attrs.find((attr) => attr.name === name)?.value;
  return /(^|\s)stylesheet(\s|$)/i.test(attribute('rel') ?? '') && isHttps(attribute('href') ?? '');
}

function prepareElement(element: Ast.Element) {
  const isLink = element.tagName === 'a' || element.tagName === 'area';
  element.attrs = element.attrs.filter((attribute) => {
    const { name, value } = attribute;
    if (BLOCKED_ATTRIBUTES.has(name)) return false;
    if (name !== 'href') return true;
    if (value.startsWith('#')) {
      if (isLink) attribute.value = `about:srcdoc${value}`;
      return true;
    }
    if (element.tagName === 'link') return true;
    return (
      element.namespaceURI === html.NS.SVG &&
      element.tagName === 'image' &&
      (/^data:image\//i.test(value) || isHttps(value))
    );
  });
}

export function previewDocument(source: string): string | null {
  const document = parse(source, { scriptingEnabled: false });
  const root = document.childNodes.find(tree.isElementNode);
  if (!root) return null;
  const head = root.childNodes.find(
    (child): child is Ast.Element => tree.isElementNode(child) && child.tagName === 'head',
  );
  if (!head) return null;

  let remaining = MAX_NODES;
  function prepareChildren(parent: Ast.ParentNode, depth: number): boolean {
    remaining -= parent.childNodes.length;
    if (remaining < 0 || depth > MAX_DEPTH) return false;
    parent.childNodes = parent.childNodes.filter(
      (child) => !tree.isElementNode(child) || keepElement(child),
    );
    for (const child of parent.childNodes) {
      if (!tree.isElementNode(child)) continue;
      prepareElement(child);
      if (!prepareChildren(child, depth + 1)) return false;
      if ('content' in child && !prepareChildren(child.content, depth + 1)) return false;
    }
    return true;
  }
  if (!prepareChildren(document, 0)) return null;

  const policy = tree.createElement('meta', html.NS.HTML, [
    { name: 'http-equiv', value: 'Content-Security-Policy' },
    { name: 'content', value: HTML_FILE_PREVIEW_CSP },
  ]);
  const first = head.childNodes[0];
  if (first) tree.insertBefore(head, policy, first);
  else tree.appendChild(head, policy);
  return `<!doctype html>${serializeOuter(root)}`;
}
