import type { Component, Snippet } from 'svelte';
import type { TrustedShell } from '$shared/installed-views';
import type { FrameBenchAction, FrameBenchSnapshot } from '$shared/types/bench';

export type ShellProps = {
  workspaceId?: string;
  active?: boolean;
  loading?: boolean;
  children?: Snippet;
  showingWorkspace?: boolean;
};
type ShellExports = {
  BenchShell: Component<ShellProps, Record<never, never>, 'showingWorkspace'>;
  BenchAgentNavigation: Component<{ workspaceId: string; panelId: string }>;
  FrameBenchSidebar: Component<{
    snapshot: FrameBenchSnapshot;
    onAction: (action: FrameBenchAction) => void;
  }>;
};

export function shellLoader(importSdk: () => Promise<{ sdk: { frameOnly: boolean } }>) {
  let current:
    { digest: string; pending: Promise<{ components: ShellExports; css: string }> } | undefined;
  return (digest: string, read: (digest: string) => Promise<Omit<TrustedShell, 'js'>>) => {
    if (current?.digest === digest) return current.pending;
    const pending = Promise.all([read(digest), importSdk()])
      .then(([bundle, { sdk }]) => {
        if (bundle.digest !== digest || !/^[a-f0-9]{64}$/.test(digest))
          throw new Error('Invalid shell approval');
        const key = Symbol.for('intent.view.' + digest);
        const factory = Reflect.get(globalThis, key);
        Reflect.deleteProperty(globalThis, key);
        if (typeof factory !== 'function') throw new Error('Missing approved view');
        const components: ShellExports = factory(sdk);
        const required = sdk.frameOnly
          ? [components.FrameBenchSidebar]
          : [components.BenchShell, components.BenchAgentNavigation];
        if (required.some((component) => typeof component !== 'function'))
          throw new Error('Incompatible desktop shell');
        return { components, css: bundle.css };
      })
      .catch((error) => {
        if (current?.pending === pending) current = undefined;
        throw error;
      });
    current = { digest, pending };
    return pending;
  };
}
export type LoadedShell = Awaited<ReturnType<ReturnType<typeof shellLoader>>>;
