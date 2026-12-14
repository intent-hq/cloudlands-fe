/** References only: never capture drafts, terminal output, URLs or screen contents. */
export interface AssistantVoiceContext {
  connectionId: string;
  workspaceId?: string;
  agentId?: string;
  panelId?: string;
  tabId?: string;
  label: string;
  lastActive?: boolean;
}
