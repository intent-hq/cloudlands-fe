/**
 * Wire contract for the daemon-owned guided provider sign-in flow
 * (`providers.authFlow.*`, PROTOCOL §5.62).
 */

export const PROVIDER_AUTH_FLOW_CHANGED_EVENT = 'providers:auth-flow-changed';

export const PROVIDER_AUTH_FLOW_METHODS = {
  START: 'providers.authFlow.start',
  STATUS: 'providers.authFlow.status',
  SUBMIT_CODE: 'providers.authFlow.submitCode',
  DELIVER_CALLBACK: 'providers.authFlow.deliverCallback',
  CANCEL: 'providers.authFlow.cancel',
} as const;

type ProviderAuthFlowMode = 'authLogin' | 'setupToken';

type ProviderAuthFlowPhase =
  | 'preparing'
  | 'awaiting_browser'
  | 'verifying'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

interface ProviderAuthFlowIdentity {
  email?: string;
  orgName?: string;
  subscriptionType?: string;
  authMethod?: string;
}

interface ProviderAuthFlowError {
  code: string;
  message: string;
  diagnostic?: string;
}

export interface ProviderAuthFlowSnapshot {
  flowId: string;
  providerId: string;
  mode: ProviderAuthFlowMode;
  phase: ProviderAuthFlowPhase;
  startedAt: string;
  expiresAt: string;
  browserAuthUrl?: string;
  manualAuthUrl?: string;
  callbackPort?: number;
  acceptsCode: boolean;
  profileId?: string;
  providerRef?: string;
  identity?: ProviderAuthFlowIdentity;
  error?: ProviderAuthFlowError;
}

export interface StartProviderAuthFlowParams {
  providerId: string;
  mode: ProviderAuthFlowMode;
  profileId?: string;
  profileName?: string;
  backup?: boolean;
  remoteCompatible?: boolean;
  email?: string;
  sso?: boolean;
}

export interface SubmitProviderAuthFlowCodeResponse {
  ok: boolean;
  accepted: boolean;
}

export interface DeliverProviderAuthFlowCallbackResponse {
  ok: boolean;
  delivered: boolean;
}

export interface CancelProviderAuthFlowResponse {
  ok: boolean;
  cancelled: boolean;
}

export interface ProviderAuthCallbackRelayResult {
  ok: boolean;
  query?: string;
  unsupported?: boolean;
  reason?: 'stopped' | 'port-in-use' | 'timeout' | 'invalid-port' | 'error';
}

const VALID_MODES = new Set<string>(['authLogin', 'setupToken']);
const VALID_PHASES = new Set<string>([
  'preparing',
  'awaiting_browser',
  'verifying',
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
]);

export function isProviderAuthFlowTerminal(phase: ProviderAuthFlowPhase): boolean {
  return (
    phase === 'succeeded' || phase === 'failed' || phase === 'cancelled' || phase === 'timed_out'
  );
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function parseIdentity(raw: unknown): ProviderAuthFlowIdentity | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const identity: ProviderAuthFlowIdentity = {};
  const email = optionalString(obj.email);
  const orgName = optionalString(obj.orgName);
  const subscriptionType = optionalString(obj.subscriptionType);
  const authMethod = optionalString(obj.authMethod);
  if (email) identity.email = email;
  if (orgName) identity.orgName = orgName;
  if (subscriptionType) identity.subscriptionType = subscriptionType;
  if (authMethod) identity.authMethod = authMethod;
  return Object.keys(identity).length > 0 ? identity : undefined;
}

function parseError(raw: unknown): ProviderAuthFlowError | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const code = optionalString(obj.code);
  const message = optionalString(obj.message);
  if (!code || !message) return undefined;
  const diagnostic = optionalString(obj.diagnostic);
  return diagnostic ? { code, message, diagnostic } : { code, message };
}

export function parseProviderAuthFlowSnapshot(raw: unknown): ProviderAuthFlowSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const flowId = optionalString(obj.flowId);
  const providerId = optionalString(obj.providerId);
  const mode =
    typeof obj.mode === 'string' && VALID_MODES.has(obj.mode)
      ? (obj.mode as ProviderAuthFlowMode)
      : null;
  const phase =
    typeof obj.phase === 'string' && VALID_PHASES.has(obj.phase)
      ? (obj.phase as ProviderAuthFlowPhase)
      : null;
  const startedAt = optionalString(obj.startedAt);
  const expiresAt = optionalString(obj.expiresAt);
  if (!flowId || !providerId || !mode || !phase || !startedAt || !expiresAt) return null;

  const callbackPort =
    typeof obj.callbackPort === 'number' &&
    Number.isInteger(obj.callbackPort) &&
    obj.callbackPort >= 1 &&
    obj.callbackPort <= 65535
      ? obj.callbackPort
      : undefined;

  const snapshot: ProviderAuthFlowSnapshot = {
    flowId,
    providerId,
    mode,
    phase,
    startedAt,
    expiresAt,
    acceptsCode: obj.acceptsCode === true,
  };
  const browserAuthUrl = optionalString(obj.browserAuthUrl);
  const manualAuthUrl = optionalString(obj.manualAuthUrl);
  const profileId = optionalString(obj.profileId);
  const providerRef = optionalString(obj.providerRef);
  const identity = parseIdentity(obj.identity);
  const error = parseError(obj.error);

  if (browserAuthUrl) snapshot.browserAuthUrl = browserAuthUrl;
  if (manualAuthUrl) snapshot.manualAuthUrl = manualAuthUrl;
  if (callbackPort !== undefined) snapshot.callbackPort = callbackPort;
  if (profileId) snapshot.profileId = profileId;
  if (providerRef) snapshot.providerRef = providerRef;
  if (identity) snapshot.identity = identity;
  if (error) snapshot.error = error;

  return snapshot;
}
