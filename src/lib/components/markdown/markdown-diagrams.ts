import { mount, unmount } from 'svelte';
import { logger } from '$lib/utils/client-logger';
import { preservePatchedNodeIdentity } from '$lib/utils/patch-html-dom';

interface DiagramOptions {
  enabled: boolean;
  workspaceId?: string;
  context: Map<unknown, unknown>;
}

export function markdownDiagrams(node: HTMLElement, initialOptions: DiagramOptions) {
  let options = initialOptions;
  let renderer: typeof import('./MarkdownDiagram.svelte').default | undefined;
  let loading = false;
  let disposed = false;
  const mounted = new Map<
    HTMLElement,
    { component: ReturnType<typeof mount>; source: HTMLElement }
  >();

  function clear() {
    for (const [host, { component, source }] of mounted) {
      void unmount(component);
      if (node.contains(host)) {
        preservePatchedNodeIdentity(host, source);
        host.replaceWith(source);
      }
    }
    mounted.clear();
  }

  function reconcile() {
    if (disposed) return;
    for (const [host, { component }] of mounted) {
      if (!node.contains(host)) {
        void unmount(component);
        mounted.delete(host);
      }
    }
    if (!options.enabled) return;
    for (const code of node.querySelectorAll<HTMLElement>('pre > code')) {
      // Source disclosure inside a mounted diagram must remain literal.
      if (code.closest('[data-markdown-diagram]')) continue;
      const language = [...code.classList].find((name) => name.startsWith('language-'))?.slice(9);
      let kind: 'mermaid' | 'diagram';
      if (language === 'mermaid') kind = 'mermaid';
      else if (language === 'diagram' || language === 'ws-block:diagram') kind = 'diagram';
      else if (language === 'ws-block') {
        try {
          if (JSON.parse(code.textContent ?? '').type !== 'diagram') continue;
          kind = 'diagram';
        } catch {
          continue;
        }
      } else continue;

      const source = code.parentElement;
      if (!source) continue;
      if (!renderer) {
        if (!loading) {
          loading = true;
          void import('./MarkdownDiagram.svelte')
            .then((module) => {
              renderer = module.default;
              loading = false;
              reconcile();
            })
            .catch((error) => {
              loading = false;
              logger.error('Failed to load the Markdown diagram renderer', { error });
            });
        }
        return;
      }
      const host = document.createElement('div');
      host.dataset.markdownDiagram = kind;
      preservePatchedNodeIdentity(source, host);
      source.replaceWith(host);
      const component = mount(renderer, {
        target: host,
        context: options.context,
        props: { kind, source: code.textContent ?? '', workspaceId: options.workspaceId },
      });
      mounted.set(host, { component, source });
    }
  }

  function isRelevantMutation(record: MutationRecord): boolean {
    if (record.type === 'childList') return true;
    const target = record.target instanceof Element ? record.target : record.target.parentElement;
    if (!target || target.closest('[data-markdown-diagram]')) return false;
    return Boolean(target.closest('pre > code'));
  }

  const observer = new MutationObserver((records) => {
    if (records.some(isRelevantMutation)) reconcile();
  });
  observer.observe(node, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class'],
  });
  queueMicrotask(reconcile);

  return {
    update(nextOptions: DiagramOptions) {
      if (
        options.enabled !== nextOptions.enabled ||
        options.workspaceId !== nextOptions.workspaceId
      )
        clear();
      options = nextOptions;
      reconcile();
    },
    destroy() {
      disposed = true;
      observer.disconnect();
      clear();
    },
  };
}
