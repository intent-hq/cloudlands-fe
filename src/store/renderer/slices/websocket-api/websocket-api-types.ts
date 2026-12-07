type WebSocketApiStatusSnapshot = {
  enabled: boolean;
  port: number | null;
  discoveryEnabled: boolean;
  discoveryExpiresAt: number | null;
  localIps: string[];
  certFingerprint: string;
};

export type WebSocketApiState = WebSocketApiStatusSnapshot & {
  loading: boolean;
  regenerating: boolean;
  error: string | null;
  discoveryCountdownNow: number | null;
};

export type WebSocketApiIntent =
  | { kind: 'load'; connectionId: string }
  | { kind: 'loadMobile'; connectionId: string; context: string }
  /** Only the relay setting; with `context`, the connected (remote) backend's. */
  | { kind: 'loadRelay'; connectionId: string; context?: string }
  | { kind: 'toggle'; enabled: boolean; connectionId: string; context?: string }
  | { kind: 'port'; port: number; connectionId: string }
  | { kind: 'listen'; ips: string[]; tunnel: boolean; connectionId: string }
  | { kind: 'tunnel'; connectionId: string }
  /** With `context`, the connected (remote) backend's relay; else this machine's. */
  | { kind: 'relay'; url: string; connectionId: string; context?: string }
  | { kind: 'rotate'; connectionId: string }
  | { kind: 'publish'; connectionId: string }
  | { kind: 'unpublish'; connectionId: string }
  | {
      kind: 'copy';
      target: 'token' | 'fingerprint' | 'tc' | 'share';
      connectionId: string;
      context?: string;
    }
  | { kind: 'qr'; connectionId: string; context?: string }
  | { kind: 'closeQr'; connectionId: string };

export type WebSocketApiSnapshot = {
  enabled: boolean;
  persistedPort: number;
  port: number | null;
  certFingerprint: string;
  localIps: string[];
  availableIps: string[] | null;
  bindIps: string[];
  bindAddressSupported: boolean;
  tunnelEnabled: boolean;
  tunnelOnly: boolean;
  tunnelSupported: boolean;
  tcAddress: string;
  /** `server.tunnel.derpUrl` is a setting on this daemon. */
  relaySupported: boolean;
  /** The saved relay map URL; "" uses the default relays. */
  relayUrl: string;
};
