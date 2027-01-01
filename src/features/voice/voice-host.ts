import type { deliverChatMessage } from '$features/agent/deliver-chat-message';
import type { AssistantVoiceContext } from './assistant-voice-context';

/** What the screen with the voice button gives to the one panel of the app. */
export interface VoiceHost {
  captureContext: () => AssistantVoiceContext | null;
  currentContext: () => AssistantVoiceContext | null;
  validateContext: (context: AssistantVoiceContext | null) => Promise<boolean>;
  send: (text: string, context: AssistantVoiceContext | null) => Promise<void>;
  deliverMessage: typeof deliverChatMessage;
  readonly available: boolean;
}

interface VoicePanel {
  start: () => void;
  /** The screen in view changed; null while there is none. */
  onHost: (host: VoiceHost | null) => void;
}

const hosts: VoiceHost[] = [];
let panel: VoicePanel | null = null;
const publish = () => panel?.onHost(hosts.at(-1) ?? null);

/** Each workspace has its own screen, so the host changes while the panel stays. */
export function addVoiceHost(host: VoiceHost): () => void {
  hosts.push(host);
  publish();
  return () => {
    hosts.splice(hosts.indexOf(host), 1);
    publish();
  };
}

export function connectVoicePanel(next: VoicePanel): () => void {
  panel = next;
  publish();
  return () => {
    if (panel === next) panel = null;
  };
}

export const openVoicePanel = () => panel?.start();
