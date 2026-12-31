/** Standards-based OAuth flow for hosted MCP servers. */
import { createHash, randomBytes } from 'node:crypto';
import { openExternal } from '../../../main/open-external';
import {
  startLoopbackCallbackServer,
  type LoopbackCallbackServer,
} from '../../../main/oauth-loopback';
import { Logger } from '$shared/logger';
import { m } from '$shared/paraglide/messages.js';

const logger = new Logger('McpOAuth');
const CALLBACK_TIMEOUT_MS = 5 * 60 * 1_000;
const REQUEST_TIMEOUT_MS = 10_000;

interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported?: string[];
}

interface OAuthServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  scopes_supported?: string[];
  code_challenge_methods_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
  authorization_response_iss_parameter_supported?: boolean;
  client_id_metadata_document_supported?: boolean;
}

interface OAuthClient {
  client_id: string;
  client_secret?: string;
}

interface OAuthTokens {
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
  token_type: string;
  token_endpoint: string;
  client_id: string;
  client_secret?: string;
  scope?: string;
  issuer?: string;
  resource?: string;
}

export interface InitiateMcpOAuthOptions {
  /** Additional scopes required by a step-up `insufficient_scope` challenge. */
  requiredScopes?: string[];
  /** HTTPS Client ID Metadata Document URL when the user/app hosts one (MCP 2026-07-28). */
  clientIdMetadataUrl?: string;
}

type CallbackServer = LoopbackCallbackServer;

export interface InitiateOAuthResult {
  success: boolean;
  error?: string;
}

const tokenStore = new Map<string, OAuthTokens>();
/** Client registrations bound to `(serverId, issuer)` so an AS switch never reuses credentials. */
const clientRegistrationCache = new Map<
  string,
  { issuer: string; redirectUri: string; client: OAuthClient }
>();

function requestSignal(): AbortSignal {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}

function randomBase64Url(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

function codeChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

function resourceMetadataFromChallenge(header: string | null): string | null {
  const match = header?.match(/\bresource_metadata\s*=\s*"([^"]+)"/i);
  return match?.[1] ?? null;
}

function scopeFromChallenge(header: string | null): string[] {
  const match = header?.match(/\bscope\s*=\s*"([^"]+)"/i);
  if (!match?.[1]) return [];
  return match[1]
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function validateClientIdMetadataUrl(value: string): string {
  const url = requireHttpsUrl(value, 'client ID metadata document');
  if (url.pathname === '/' || url.search || url.hash) {
    throw new Error(
      // i18n-ignore (OAuth protocol diagnostic)
      'The OAuth client ID metadata URL must have a non-root path without query or fragment.',
    );
  }
  return url.toString();
}

function resolveRequestedScope(params: {
  serverId: string;
  issuer: string;
  challengeScopes: string[];
  requiredScopes?: string[];
  resourceScopes?: string[];
  serverScopes?: string[];
}): string | undefined {
  const ordered: string[] = [];
  const add = (scope: string) => {
    const trimmed = scope.trim();
    if (trimmed && !ordered.includes(trimmed)) ordered.push(trimmed);
  };

  // Step-up authorization preserves existing scopes granted by the SAME issuer.
  const existing = tokenStore.get(params.serverId);
  const steppingUp = (params.requiredScopes?.length ?? 0) > 0 || params.challengeScopes.length > 0;
  if (steppingUp && existing?.scope && existing.issuer === params.issuer) {
    for (const scope of existing.scope.split(/\s+/)) add(scope);
  }

  for (const scope of params.requiredScopes ?? []) add(scope);
  for (const scope of params.challengeScopes) add(scope);

  if (ordered.length === 0) {
    for (const scope of params.resourceScopes ?? params.serverScopes ?? []) add(scope);
  }

  // Request `offline_access` for refresh tokens when advertised as supported.
  const advertised = params.serverScopes ?? params.resourceScopes ?? [];
  if (ordered.length > 0 && advertised.includes('offline_access')) {
    add('offline_access');
  }

  return ordered.length > 0 ? ordered.join(' ') : undefined;
}

function protectedResourceWellKnown(serverUrl: string): string {
  const resource = new URL(serverUrl);
  const suffix = resource.pathname === '/' ? '' : resource.pathname;
  return new URL(`/.well-known/oauth-protected-resource${suffix}`, resource.origin).toString();
}

function authorizationServerWellKnown(issuer: string): string {
  const url = new URL(issuer);
  const suffix = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  return new URL(`/.well-known/oauth-authorization-server${suffix}`, url.origin).toString();
}

function openIdConfiguration(issuer: string): string {
  const url = new URL(issuer);
  const prefix = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  url.pathname = `${prefix}/.well-known/openid-configuration`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

function requireHttpsUrl(value: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`The OAuth ${field} is not a valid URL.`);
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error(`The OAuth ${field} must use a secure HTTPS URL.`);
  }
  return url;
}

function validateIssuer(issuer: string): void {
  const url = requireHttpsUrl(issuer, 'issuer');
  if (url.search || url.hash) {
    throw new Error('The OAuth issuer must not contain a query or fragment.');
  }
}

async function fetchJson<T>(url: string): Promise<{ response: Response; value?: T }> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: requestSignal(),
  });
  if (!response.ok) return { response };
  return { response, value: (await response.json()) as T };
}

async function discoverProtectedResource(
  serverUrl: string,
): Promise<{ metadata: ProtectedResourceMetadata; challengeScopes: string[] }> {
  const resourceUrl = requireHttpsUrl(serverUrl, 'protected resource').toString();
  const challenge = await fetch(resourceUrl, {
    method: 'POST',
    headers: { Accept: 'application/json, text/event-stream' },
    redirect: 'error',
    signal: requestSignal(),
  });
  const wwwAuth = challenge.headers.get('www-authenticate');
  const challengedUrl = resourceMetadataFromChallenge(wwwAuth);
  const challengeScopes = scopeFromChallenge(wwwAuth);
  const metadataUrl = challengedUrl ?? protectedResourceWellKnown(resourceUrl);
  requireHttpsUrl(metadataUrl, 'protected-resource metadata endpoint');
  const { response, value } = await fetchJson<ProtectedResourceMetadata>(metadataUrl);
  if (
    !response.ok ||
    typeof value?.resource !== 'string' ||
    !Array.isArray(value.authorization_servers) ||
    !value.authorization_servers.length ||
    value.authorization_servers.some((issuer) => typeof issuer !== 'string')
  ) {
    throw new Error('The MCP server did not provide valid OAuth protected-resource metadata.');
  }
  if (value.resource !== resourceUrl) {
    throw new Error('The OAuth protected-resource metadata did not match the MCP server URL.');
  }
  return { metadata: value, challengeScopes };
}

async function discoverAuthorizationServer(issuer: string): Promise<OAuthServerMetadata> {
  validateIssuer(issuer);
  const candidates = [authorizationServerWellKnown(issuer), openIdConfiguration(issuer)];
  for (const candidate of candidates) {
    const { response, value } = await fetchJson<OAuthServerMetadata>(candidate);
    if (
      response.ok &&
      typeof value?.issuer === 'string' &&
      typeof value.authorization_endpoint === 'string' &&
      typeof value.token_endpoint === 'string'
    ) {
      if (value.issuer !== issuer) {
        throw new Error('The OAuth authorization metadata issuer did not match discovery.');
      }
      validateIssuer(value.issuer);
      requireHttpsUrl(value.authorization_endpoint, 'authorization endpoint');
      requireHttpsUrl(value.token_endpoint, 'token endpoint');
      if (value.registration_endpoint !== undefined) {
        requireHttpsUrl(value.registration_endpoint, 'registration endpoint');
      }
      if (
        value.code_challenge_methods_supported &&
        !value.code_challenge_methods_supported.includes('S256')
      ) {
        throw new Error('The OAuth provider does not support PKCE S256.');
      }
      return value;
    }
  }
  throw new Error('The MCP server OAuth provider did not publish valid authorization metadata.');
}

async function registerClient(
  metadata: OAuthServerMetadata,
  redirectUri: string,
): Promise<OAuthClient> {
  if (!metadata.registration_endpoint) {
    throw new Error('The OAuth provider does not support automatic client registration.');
  }
  // Both the code exchange and daemon refresh support secrets in the form body, not Basic auth.
  // Keep the public-client fallback for providers that omit capability metadata.
  const supportedMethods = metadata.token_endpoint_auth_methods_supported;
  const tokenEndpointAuthMethod =
    supportedMethods === undefined
      ? 'none'
      : ['client_secret_post', 'none'].find(
          (method) => Array.isArray(supportedMethods) && supportedMethods.includes(method),
        );
  if (!tokenEndpointAuthMethod) {
    throw new Error(m.mcp_oauth_tokenAuthUnsupported_error());
  }
  const response = await fetch(metadata.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Intent',
      client_uri: 'https://intentapp.dev',
      application_type: 'native',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: tokenEndpointAuthMethod,
    }),
    redirect: 'error',
    signal: requestSignal(),
  });
  if (response.status === 403) {
    throw new Error(m.mcp_oauth_registrationRestricted_error());
  }
  if (!response.ok) throw new Error(`OAuth client registration failed (HTTP ${response.status}).`);
  const value = (await response.json()) as Partial<OAuthClient> & {
    token_endpoint_auth_method?: string;
  };
  const grantedAuthMethod = value.token_endpoint_auth_method ?? tokenEndpointAuthMethod;
  const authMethodAllowed =
    grantedAuthMethod === tokenEndpointAuthMethod ||
    (grantedAuthMethod === 'none' &&
      (supportedMethods === undefined ||
        (Array.isArray(supportedMethods) && supportedMethods.includes('none'))));
  if (
    !value.client_id ||
    !authMethodAllowed ||
    (grantedAuthMethod === 'client_secret_post' &&
      (typeof value.client_secret !== 'string' || !value.client_secret))
  ) {
    throw new Error('The OAuth provider returned an invalid client registration.');
  }
  return {
    client_id: value.client_id,
    client_secret: grantedAuthMethod === 'client_secret_post' ? value.client_secret : undefined,
  };
}

async function exchangeCode(
  metadata: OAuthServerMetadata,
  client: OAuthClient,
  code: string,
  redirectUri: string,
  verifier: string,
  resource: string,
  requestedScope?: string,
): Promise<OAuthTokens> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: client.client_id,
    code_verifier: verifier,
    resource,
  });
  if (client.client_secret) body.set('client_secret', client.client_secret);
  const response = await fetch(metadata.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    redirect: 'error',
    signal: requestSignal(),
  });
  if (!response.ok) throw new Error(`OAuth token exchange failed (HTTP ${response.status}).`);
  const value = (await response.json()) as Record<string, unknown>;
  const tokenIssuer =
    typeof value.issuer === 'string'
      ? value.issuer
      : typeof value.iss === 'string'
        ? value.iss
        : undefined;
  if (tokenIssuer !== undefined && tokenIssuer !== metadata.issuer) {
    // i18n-ignore (OAuth protocol diagnostic)
    throw new Error('The OAuth token response issuer did not match discovery.');
  }
  if (typeof value.access_token !== 'string' || !value.access_token) {
    throw new Error('The OAuth provider returned an invalid token response.');
  }
  const expiresIn = typeof value.expires_in === 'number' ? value.expires_in : undefined;
  const scope = typeof value.scope === 'string' ? value.scope : requestedScope;
  return {
    access_token: value.access_token,
    refresh_token: typeof value.refresh_token === 'string' ? value.refresh_token : undefined,
    expires_at: expiresIn === undefined ? undefined : Date.now() + expiresIn * 1_000,
    token_type: typeof value.token_type === 'string' ? value.token_type : 'Bearer',
    token_endpoint: metadata.token_endpoint,
    client_id: client.client_id,
    client_secret: client.client_secret,
    scope,
    issuer: metadata.issuer,
    resource,
  };
}

async function resolveClientCredentials(
  serverId: string,
  metadata: OAuthServerMetadata,
  redirectUri: string,
  options?: InitiateMcpOAuthOptions,
): Promise<OAuthClient> {
  if (metadata.client_id_metadata_document_supported && options?.clientIdMetadataUrl) {
    return { client_id: validateClientIdMetadataUrl(options.clientIdMetadataUrl) };
  }
  const cached = clientRegistrationCache.get(serverId);
  if (cached && cached.issuer === metadata.issuer && cached.redirectUri === redirectUri) {
    return cached.client;
  }
  if (cached && cached.issuer !== metadata.issuer) {
    clientRegistrationCache.delete(serverId);
  }
  const client = await registerClient(metadata, redirectUri);
  clientRegistrationCache.set(serverId, { issuer: metadata.issuer, redirectUri, client });
  return client;
}

async function persistTokensOnDaemon(serverId: string, tokens: OAuthTokens): Promise<void> {
  const { getBackendClient } = await import('../../backend/main/backend.ipc');
  await getBackendClient().request('mcp.oauth.set', { serverId, tokenBag: tokens });
}

async function deleteTokensOnDaemon(serverId: string): Promise<void> {
  const { getBackendClient } = await import('../../backend/main/backend.ipc');
  await getBackendClient().request('mcp.oauth.delete', { serverId });
}

export async function clearMcpOAuthTokens(serverId: string): Promise<void> {
  tokenStore.delete(serverId);
  clientRegistrationCache.delete(serverId);
  try {
    await deleteTokensOnDaemon(serverId);
  } catch (error) {
    logger.error('Failed to delete MCP OAuth tokens from the daemon', error);
  }
}

function startCallbackServer(
  handleCallback: (params: URLSearchParams) => Promise<void>,
): Promise<CallbackServer> {
  return startLoopbackCallbackServer(handleCallback, {
    successMessage: m.mcp_oauth_callbackComplete_message(),
    failureMessage: m.mcp_oauth_callbackFailed_message(),
    timeoutMs: CALLBACK_TIMEOUT_MS,
  });
}

export async function initiateMcpOAuth(
  serverId: string,
  serverUrl: string,
  options?: InitiateMcpOAuthOptions,
): Promise<InitiateOAuthResult> {
  let callbackServer: CallbackServer | undefined;
  try {
    const { metadata: resourceMetadata, challengeScopes } =
      await discoverProtectedResource(serverUrl);
    const metadata = await discoverAuthorizationServer(resourceMetadata.authorization_servers[0]);
    const callbackContext: {
      current?: {
        client: OAuthClient;
        verifier: string;
        state: string;
        redirectUri: string;
        scope?: string;
      };
    } = {};
    let tokens: OAuthTokens | undefined;
    callbackServer = await startCallbackServer(async (params) => {
      const context = callbackContext.current;
      if (!context) throw new Error('The OAuth callback was incomplete.');
      if (params.get('state') !== context.state) {
        throw new Error('OAuth state verification failed.');
      }
      const responseIssuer = params.get('iss');
      if (
        responseIssuer !== null
          ? responseIssuer !== metadata.issuer
          : metadata.authorization_response_iss_parameter_supported === true
      ) {
        throw new Error('OAuth authorization response issuer verification failed.');
      }
      const error = params.get('error');
      if (error) throw new Error(params.get('error_description') || 'OAuth authorization failed.');
      const code = params.get('code');
      if (!code) throw new Error('The OAuth callback was incomplete.');
      tokens = await exchangeCode(
        metadata,
        context.client,
        code,
        context.redirectUri,
        context.verifier,
        resourceMetadata.resource,
        context.scope,
      );
    });
    const redirectUri = `http://127.0.0.1:${callbackServer.port}/callback`;
    const client = await resolveClientCredentials(serverId, metadata, redirectUri, options);
    const verifier = randomBase64Url(32);
    const state = randomBase64Url(16);
    const scope = resolveRequestedScope({
      serverId,
      issuer: metadata.issuer,
      challengeScopes,
      requiredScopes: options?.requiredScopes,
      resourceScopes: resourceMetadata.scopes_supported,
      serverScopes: metadata.scopes_supported,
    });
    callbackContext.current = { client, verifier, state, redirectUri, scope };
    const authorizationUrl = new URL(metadata.authorization_endpoint);
    authorizationUrl.searchParams.set('response_type', 'code');
    authorizationUrl.searchParams.set('client_id', client.client_id);
    authorizationUrl.searchParams.set('redirect_uri', redirectUri);
    authorizationUrl.searchParams.set('state', state);
    authorizationUrl.searchParams.set('code_challenge', codeChallenge(verifier));
    authorizationUrl.searchParams.set('code_challenge_method', 'S256');
    authorizationUrl.searchParams.set('resource', resourceMetadata.resource);
    if (scope) authorizationUrl.searchParams.set('scope', scope);
    await Promise.all([openExternal(authorizationUrl.toString()), callbackServer.completion]);
    if (!tokens) throw new Error('OAuth sign-in did not return tokens.');
    await persistTokensOnDaemon(serverId, tokens);
    tokenStore.set(serverId, tokens);
    return { success: true };
  } catch (error) {
    logger.error('MCP OAuth sign-in failed', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : m.mcp_oauth_signInFailed_error(),
    };
  } finally {
    callbackServer?.close();
  }
}

export async function getMcpOAuthTokensAsync(serverId: string): Promise<OAuthTokens | null> {
  return tokenStore.get(serverId) ?? null;
}

export async function getMcpAuthHeaderAsync(serverId: string): Promise<string | null> {
  const tokens = tokenStore.get(serverId);
  if (!tokens) return null;
  const tokenType = tokens.token_type.toLowerCase() === 'bearer' ? 'Bearer' : tokens.token_type;
  return `${tokenType} ${tokens.access_token}`;
}
