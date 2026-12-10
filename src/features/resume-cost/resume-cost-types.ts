import type { DockConversationPrompt } from '$store/renderer/slices/dock-conversation/dock-conversation-types';

/** Defaults of `agents.resumePromptEnabled` / `agents.resumePromptThresholdTokens` (PROTOCOL `methods/settings.md`). */
export const RESUME_PROMPT_DEFAULT_ENABLED = false;
export const RESUME_PROMPT_DEFAULT_THRESHOLD_TOKENS = 200_000;
/** Registered bounds of both `*ThresholdTokens` settings; the daemon's entry wins when it lists them. */
export const RESUME_COST_THRESHOLD_MIN_TOKENS = 10_000;
export const RESUME_COST_THRESHOLD_MAX_TOKENS = 10_000_000;

/** The user's choice in the resume prompt. `cancel` keeps the draft. */
export type ResumeChoice = 'handOff' | 'compact' | 'send' | 'cancel';

/** Outcome of a standalone `agent.compact` call from the context popover. */
export type AgentCompactOutcome =
  { ok: true; compactionId?: string } | { ok: false; busy?: boolean; error: string };

/** What the resume prompt shows and offers for one send. */
export interface ResumePromptInfo {
  agentId: string;
  /** Tokens the next message re-sends (`contextUsage.used`). */
  usedTokens: number;
  /** The model's context window (`contextUsage.size`). */
  sizeTokens: number;
  /** Time since the last model call (`now - contextUsage.updatedAt`), ms. */
  idleMs: number;
  /** The adapter advertised `compact` and the daemon serves `agent.compact`. */
  canCompact: boolean;
  /** A top-level agent on a daemon that serves `agent.handOff`. */
  canHandOff: boolean;
}

export interface ResumeCostState {
  /** `agents.resumePromptEnabled` from the settings snapshot; `null` until read (default applies). */
  promptEnabled: boolean | null;
  /** `agents.resumePromptThresholdTokens`; `null` until read (default applies). */
  promptThresholdTokens: number | null;
  /** A HUD dock send held for the resume prompt; the dock renders the prompt while set. */
  dockPrompt: { prompt: DockConversationPrompt; info: ResumePromptInfo } | null;
}
