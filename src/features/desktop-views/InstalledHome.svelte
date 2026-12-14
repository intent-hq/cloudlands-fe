<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { m } from '$shared/paraglide/messages.js';
  import {
    selectPinnedWorkspaceIds,
    selectWorkspaceLabel,
  } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
  import { selectForegroundWorkspaceAgents } from '$store/renderer/slices/workspace-agents/workspace-agents-selectors';
  import { store } from '$store/renderer/store';
  import {
    selectWorkspaceItems,
    selectWindowBackendListedWorkspaces,
  } from '$store/renderer/slices/workspace/workspace-selectors';
  import { openAndShowWorkspace } from '$lib/utils/show-workspace';
  import { useDesktopView } from './context';
  import { loadViewFrame } from './view-loader';
  import { parseViewMessage, viewDocument } from './view-sandbox';
  import type { ViewBundle } from '$shared/installed-views';
  import { remoteDirectory } from './remote-workspaces';
  import type { RemoteRow } from '../../views/intent-bench/bench-remote';
  import { selectHomePersistenceScope } from './sdk/home';
  const scope = selectHomePersistenceScope();
  let directory: ReturnType<typeof remoteDirectory> | undefined;
  const view = useDesktopView();
  let revision = $state(0);
  let frame = $state<HTMLIFrameElement>();
  let bundle = $state<ViewBundle>();
  let error = $state('');
  let pending = $state<{
    id: number;
    workspaceId: string;
    title: string;
    backend: string;
    remote?: RemoteRow;
  }>();
  const source = $derived(bundle ? viewDocument(bundle) : '');
  const rows = () =>
    selectWindowBackendListedWorkspaces.select(store.state)
      ? selectWorkspaceItems.select(store.state).slice(0, 2000)
      : [];
  function reply(id: number, result?: unknown, failure?: string) {
    frame?.contentWindow?.postMessage(
      { channel: 'intent-view-result', id, result, error: failure },
      '*',
    );
  }
  $effect(() => {
    const id = view().id;
    revision;
    $scope;
    bundle = undefined;
    pending = undefined;
    error = '';
    return loadViewFrame(
      id,
      (value) => {
        bundle = value;
      },
      () => {
        error = m.installed_view_load_error();
      },
    );
  });
  $effect(() => {
    const loaded = bundle;
    if (!loaded) return;
    const permissions = loaded.manifest.permissions;
    if (permissions.includes('workspaces.read') && permissions.includes('workspaces.remote')) {
      directory = remoteDirectory(() =>
        frame?.contentWindow?.postMessage({ channel: 'intent-view-changed' }, '*'),
      );
    }
    let budget = 60;
    const timer = setInterval(() => {
      budget = 60;
    }, 1000);
    const receive = (event: MessageEvent) => {
      if (event.source !== frame?.contentWindow || event.origin !== 'null' || budget-- <= 0) return;
      const message = parseViewMessage(event.data);
      if (!message) return;
      const permission =
        message.method === 'listWorkspaces' ? 'workspaces.read' : 'workspaces.open';
      if (!loaded.manifest.permissions.includes(permission))
        return reply(message.id, undefined, 'Permission denied');
      if (message.method === 'listWorkspaces')
        return reply(message.id, [
          ...rows().map((w) => ({
            id: w.id,
            title: w.title.slice(0, 500),
            label: (selectWorkspaceLabel.select(store.state, w.id) ?? '').slice(0, 200),
            pinned: selectPinnedWorkspaceIds.select(store.state).includes(w.id),
            unread: selectForegroundWorkspaceAgents
              .select(store.state, w.id)
              .some(
                (agent) =>
                  !agent.retiredAt && !agent.notificationsMuted && agent.hasUnread === true,
              ),
          })),
          ...(directory?.list() ?? []),
        ]);
      const remote = directory?.target(message.workspaceId!);
      const workspace = remote ?? rows().find((w) => w.id === message.workspaceId);
      if (!workspace || pending) return reply(message.id, undefined, 'Workspace unavailable');
      pending = {
        id: message.id,
        workspaceId: workspace.id,
        remote,
        title: remote ? remote.host + ' · ' + remote.title : workspace.title,
        backend: store.state.connections.windowBackendId,
      };
    };
    window.addEventListener('message', receive);
    return () => {
      directory?.stop();
      directory = undefined;
      clearInterval(timer);
      window.removeEventListener('message', receive);
    };
  });
  async function open() {
    const request = pending;
    pending = undefined;
    if (!request) return;
    if (
      request.backend !== store.state.connections.windowBackendId ||
      !bundle?.manifest.permissions.includes('workspaces.open') ||
      (!request.remote && !rows().some((w) => w.id === request.workspaceId))
    )
      return reply(request.id, undefined, 'Workspace unavailable');
    try {
      const opened = request.remote
        ? await directory?.open(request.remote)
        : await openAndShowWorkspace(request.workspaceId);
      reply(request.id, undefined, opened ? undefined : 'Unable to open workspace');
    } catch {
      reply(request.id, undefined, 'Unable to open workspace');
    }
  }
</script>

<div class="flex h-full min-h-0 flex-col">
  <div class="flex items-center gap-2 p-2">
    <Button variant="ghost" onclick={() => revision++}
      >{m.browser_embedded_refresh_tooltip()}</Button
    >
    {#if pending}
      <span class="truncate">{pending.title}</span>
      <Button onclick={open}>{m.chat_proposalCard_openWorkspace_label()}</Button>
      <Button
        variant="ghost"
        onclick={() => {
          if (pending) reply(pending.id, undefined, 'Cancelled');
          pending = undefined;
        }}>{m.chat_backgroundHooks_cancel_label()}</Button
      >
    {/if}
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if bundle}
    <iframe
      bind:this={frame}
      name="intent-installed-view"
      title={bundle.manifest.name}
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      srcdoc={source}
      class="min-h-0 w-full flex-1 border-0"
    ></iframe>
  {/if}
</div>
