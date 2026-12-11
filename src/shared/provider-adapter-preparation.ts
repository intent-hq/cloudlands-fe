/** Best-effort onboarding operation, shared by web and Electron transports. */
export interface AdapterPreparationClient {
  request<T>(method: string, params: unknown): Promise<T>;
}

interface Discovery {
  providers: Array<{ id: string; installed: boolean; gatedOff?: string | null }>;
}

interface PreparationState {
  context: string;
  attempted: Set<string>;
  unsupported: boolean;
  discovery?: Promise<void>;
  refreshRequested?: boolean;
}

const eligibleIds = new Set(['claude-code', 'codex', 'pi']);

/** Each owner retains only the current generation of each captured client. */
export function createProviderAdapterPreparer(options?: {
  discover?: (client: AdapterPreparationClient, options: { force: boolean }) => Promise<Discovery>;
}) {
  const discover =
    options?.discover ??
    ((client: AdapterPreparationClient) => client.request<Discovery>('host.providerDiscovery', {}));
  const states = new WeakMap<AdapterPreparationClient, PreparationState>();
  return function prepare(client: AdapterPreparationClient, context: string): Promise<void> {
    const existing = states.get(client);
    const initialRun = !existing || existing.context !== context;
    const current: PreparationState = initialRun
      ? { context, attempted: new Set(), unsupported: false }
      : existing;
    if (initialRun) states.set(client, current);
    if (current.unsupported) return Promise.resolve();
    if (current.discovery) {
      current.refreshRequested = true;
      return current.discovery;
    }
    const run = async (force: boolean) => {
      try {
        const discovery = await discover(client, { force });
        if (states.get(client) !== current || current.unsupported) return;
        const providerIds = [
          ...new Set(
            discovery.providers
              .filter((row) => eligibleIds.has(row.id) && row.installed && !row.gatedOff)
              .map((row) => row.id),
          ),
        ].filter((id) => !current.attempted.has(id));
        if (!providerIds.length) return;
        for (const id of providerIds) current.attempted.add(id);
        // Acknowledgement is not readiness. Never await downloads, auth, or even
        // this optional method's reply before allowing subsequent discovery.
        void client
          .request<{ accepted: true }>('host.prepareProviderAdapters', { providerIds })
          .catch((error: { rpcCode?: number; code?: number }) => {
            if (error?.rpcCode === -32601 || error?.code === -32601) current.unsupported = true;
          });
      } catch {
        // Offline discovery/preparation is optional; an explicit later refresh
        // may discover new providers. Ordinary launches retain their fallback.
      }
    };
    const drainRefreshes = async () => {
      let force = !initialRun;
      do {
        // Coalesce refreshes received during a probe into one trailing probe.
        // Its snapshot can include CLIs installed after the current probe began.
        current.refreshRequested = false;
        await run(force);
        force = true;
      } while (current.refreshRequested && states.get(client) === current && !current.unsupported);
    };
    current.discovery = drainRefreshes().finally(() => {
      current.discovery = undefined;
    });
    return current.discovery;
  };
}
