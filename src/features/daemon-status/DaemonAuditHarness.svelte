<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { store } from '$store/renderer/store';
  import { connectionStatusChanged } from '$store/renderer/slices/daemon-health/daemon-health-slice';
  import {
    connectionsListReceived,
    authRejectedReceived,
  } from '$store/renderer/slices/connections/connections-slice';
  import { guestSessionsListReceived } from '$store/renderer/slices/guest-sessions/guest-sessions-slice';
  import { machineRailStateReceived } from '$store/renderer/slices/machine-rail/machine-rail-slice';
  import DaemonStoppedOverlay from './DaemonStoppedOverlay.svelte';
  import DaemonUpdatingOverlay from './DaemonUpdatingOverlay.svelte';

  let { state = 'external', children }: { state?: string; children?: Snippet } = $props();
  onMount(() => {
    store.dispatch(connectionStatusChanged('connected'));
    if (state.endsWith('-machines')) {
      store.dispatch(
        connectionsListReceived({
          connections: [
            { id: 'local', label: 'Local', host: '', port: 0, fingerprint: '', isLocal: true },
            ...[
              ['ip-172-26-7-249', '44.251.131.187'],
              ['shv-4090pc', '172.16.10.97'],
              ['Amelia Wattenberger', '192.168.1.138'],
            ].map(([hostname, host]) => ({
              id: hostname,
              label: hostname,
              hostname,
              host,
              port: 5181,
              fingerprint: 'AB:CD',
              isLocal: false,
            })),
          ],
          activeId: 'local',
          windowBackendId: 'local',
        }),
      );
    }
    const startupPhase = state.replace(/-machines$/, '');
    if (
      startupPhase === 'daemon-starting' ||
      startupPhase === 'daemon-preparing' ||
      startupPhase === 'daemon-finalizing' ||
      startupPhase === 'daemon-recovering' ||
      startupPhase === 'daemon-migrating' ||
      state === 'daemon-start-failed'
    ) {
      const transport = { mode: 'external-uds' as const, target: '/tmp/startup-preview.sock' };
      const base = {
        startupStatus: 1 as const,
        attemptId: 'preview',
        elapsedMs: startupPhase === 'daemon-preparing' ? 1_000 : 74_000,
        phaseElapsedMs: 1_000,
        progressAgeMs: 0,
        retryAfterMs: 1000,
      };
      const snapshot =
        startupPhase === 'daemon-preparing'
          ? { ...base, phase: 'preparing' as const }
          : startupPhase === 'daemon-recovering'
            ? {
                ...base,
                phase: 'preparing' as const,
                preparingStep: 'recoveringDatabase' as const,
                progressAgeMs: 3_000,
              }
            : startupPhase === 'daemon-migrating'
              ? {
                  ...base,
                  phase: 'preparing' as const,
                  preparingStep: 'migratingDatabase' as const,
                  progressAgeMs: 45_000,
                }
              : startupPhase === 'daemon-finalizing'
                ? { ...base, phase: 'finalizing' as const, finalizingStep: 'services' as const }
                : {
                    ...base,
                    phase: 'indexing' as const,
                    estimatedRemainingMs: 142_000,
                    progress: {
                      completedNotes: 420_000,
                      totalNotes: 1_824_000,
                      processedSourceBytes: 40_000_000,
                      totalSourceBytes: 116_000_000,
                    },
                  };
      store.dispatch(
        connectionStatusChanged(
          state === 'daemon-start-failed' ? 'disconnected' : 'connecting',
          transport,
          {
            daemonStartup:
              state !== 'daemon-start-failed'
                ? { state: 'starting', snapshot, available: true }
                : {
                    state: 'failed',
                    snapshot: null,
                    available: false,
                    message: 'Daemon startup failed. Check daemon logs.',
                  },
          },
        ),
      );
      return () => store.dispatch(connectionStatusChanged('connected'));
    }
    if (state.startsWith('guest-') || state.startsWith('auth-')) {
      const connection = {
        id: 'audit-host',
        label: 'Design team host',
        host: 'development.example.com',
        port: 4321,
        fingerprint: 'AB:CD',
        isLocal: false,
      };
      store.dispatch(
        connectionsListReceived({
          connections: [connection],
          activeId: connection.id,
          windowBackendId: connection.id,
        }),
      );
      if (state.startsWith('guest-')) {
        store.dispatch(
          guestSessionsListReceived({
            sessions: [
              {
                ...connection,
                hosts: [connection.host],
                tcAddress: connection.host,
                hostname: 'Design team host',
                principalId: 'audit-principal',
                login: 'reviewer',
                tokenEncrypted: true,
                workspaces: [],
                updatedAt: 1,
              },
            ],
            openIds: [connection.id],
            connectedIds: [],
          }),
        );
      }
      if (state === 'guest-offline-rail') {
        store.dispatch(
          machineRailStateReceived({
            enabled: true,
            machineIds: ['local', connection.id],
            selectedId: connection.id,
            shownId: connection.id,
            pendingId: '',
            degradedIds: [],
          }),
        );
      }
      if (!state.startsWith('guest-offline')) {
        store.dispatch(
          authRejectedReceived({
            id: connection.id,
            host: connection.host,
            port: connection.port,
            statusCode: state === 'auth-disabled' ? 403 : 401,
          }),
        );
      }
    }
    store.dispatch(
      connectionStatusChanged(
        'disconnected',
        {
          mode:
            state === 'startup' || state === 'updating' || state === 'sidecar-launching'
              ? 'sidecar-uds'
              : 'external-ws',
          target:
            state === 'long-host'
              ? 'workspace-development-server-with-a-very-long-unbroken-hostname.example.internal:4321'
              : 'development.example.com:4321',
        },
        state === 'updating'
          ? { daemonUpdateDisconnectedAt: Date.now() }
          : state === 'sidecar-launching'
            ? { sidecarStarting: true }
            : state === 'startup'
              ? {
                  sidecarStartupFailed: true,
                  reason: 'The intentd executable could not be started.',
                }
              : state === 'limited'
                ? { connectionLimited: true, connectionLimitRetryAfterMs: 30000 }
                : { reconnectAttempts: 3 },
      ),
    );
    return () => store.dispatch(connectionStatusChanged('connected'));
  });
</script>

{#if children}
  {@render children()}
{:else}
  <div class="fixed inset-0 flex bg-background text-foreground" aria-hidden="true">
    <div class="w-56 shrink-0 space-y-3 border-r border-border bg-muted/40 p-4">
      {#each [70, 55, 80, 45, 62] as width, index (index)}
        <div class="h-3 rounded bg-foreground/10" style:width="{width}%"></div>
      {/each}
    </div>
    <div class="flex-1 space-y-4 p-10">
      <div class="h-6 w-1/3 rounded bg-foreground/15"></div>
      {#each [92, 84, 88, 60, 90, 76] as width, index (index)}
        <div class="h-3 rounded bg-foreground/10" style:width="{width}%"></div>
      {/each}
      <div class="h-32 w-2/3 rounded-lg bg-primary/15"></div>
    </div>
  </div>
  <DaemonUpdatingOverlay />
  <DaemonStoppedOverlay />
{/if}
