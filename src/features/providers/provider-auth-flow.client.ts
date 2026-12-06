/**
 * Renderer RPC client for `providers.authFlow.*` (PROTOCOL §5.62).
 */
import { backendRequest, readBackendHello } from '$lib/client/live/backend-transport';
import {
  PROVIDER_AUTH_FLOW_METHODS,
  parseProviderAuthFlowSnapshot,
  type CancelProviderAuthFlowResponse,
  type DeliverProviderAuthFlowCallbackResponse,
  type ProviderAuthFlowSnapshot,
  type StartProviderAuthFlowParams,
  type SubmitProviderAuthFlowCodeResponse,
} from '$shared/provider-auth-flow';

export async function isProviderAuthFlowSupported(): Promise<boolean> {
  try {
    const hello = await readBackendHello<{
      server?: { capabilities?: { providerAuthFlow?: unknown } };
    }>();
    const version = hello?.server?.capabilities?.providerAuthFlow;
    return typeof version === 'number' && version >= 1;
  } catch {
    return false;
  }
}

export async function startProviderAuthFlow(
  params: StartProviderAuthFlowParams,
): Promise<ProviderAuthFlowSnapshot> {
  const raw = await backendRequest<unknown>(PROVIDER_AUTH_FLOW_METHODS.START, params);
  const parsed = parseProviderAuthFlowSnapshot(raw);
  if (!parsed) {
    throw new Error('Daemon returned an invalid auth flow snapshot');
  }
  return parsed;
}

export async function submitProviderAuthFlowCode(
  flowId: string,
  code: string,
): Promise<SubmitProviderAuthFlowCodeResponse> {
  return backendRequest<SubmitProviderAuthFlowCodeResponse>(
    PROVIDER_AUTH_FLOW_METHODS.SUBMIT_CODE,
    { flowId, code },
  );
}

export async function deliverProviderAuthFlowCallback(
  flowId: string,
  query: string,
): Promise<DeliverProviderAuthFlowCallbackResponse> {
  return backendRequest<DeliverProviderAuthFlowCallbackResponse>(
    PROVIDER_AUTH_FLOW_METHODS.DELIVER_CALLBACK,
    { flowId, query },
  );
}

export async function cancelProviderAuthFlow(
  flowId?: string,
): Promise<CancelProviderAuthFlowResponse> {
  return backendRequest<CancelProviderAuthFlowResponse>(
    PROVIDER_AUTH_FLOW_METHODS.CANCEL,
    flowId ? { flowId } : {},
  );
}
