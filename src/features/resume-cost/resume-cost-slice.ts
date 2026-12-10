import { createAction, createAsyncAction } from '@themislib/themis/utils/store/create-action';
import { createReducer } from '@themislib/themis/utils/store/create-reducer';
import type { DockConversationPrompt } from '$store/renderer/slices/dock-conversation/dock-conversation-types';
import {
  closeDockConversationRequested,
  selectDockConversationAgentRequested,
} from '$store/renderer/slices/dock-conversation/dock-conversation-slice';
import type {
  AgentCompactOutcome,
  ResumeChoice,
  ResumeCostState,
  ResumePromptInfo,
} from './resume-cost-types';
import type { HandOffOutcome, HandOffRequest } from './utils/hand-off';

const initialState: ResumeCostState = {
  promptEnabled: null,
  promptThresholdTokens: null,
  dockPrompt: null,
};

/** Hydrate `agents.resumePromptEnabled` from the settings snapshot or a `settings:changed` delta. */
export const resumePromptEnabledHydrated = createAction<[enabled: boolean | null]>(
  'resumeCost/promptEnabledHydrated',
);
/** Hydrate `agents.resumePromptThresholdTokens`; `null` falls back to the default. */
export const resumePromptThresholdHydrated = createAction<[tokens: number | null]>(
  'resumeCost/promptThresholdHydrated',
);

/** The dock held a send for the resume prompt. */
export const dockResumePromptOpened = createAction<
  [prompt: DockConversationPrompt, info: ResumePromptInfo]
>('resumeCost/dockPromptOpened');
/** The user answered the dock's resume prompt; the saga resends or keeps the draft. */
export const dockResumePromptResolved = createAction<[choice: Exclude<ResumeChoice, 'handOff'>]>(
  'resumeCost/dockPromptResolved',
);
/** Close the dock's resume prompt without sending (hand-off sent, or the dock moved on). */
export const dockResumePromptClosed = createAction('resumeCost/dockPromptClosed');

/**
 * Hand off to a fresh agent (`agent.handOff`, PROTOCOL `methods/agents.md`).
 * Resolves with the outcome; on success the saga opens the new agent's tab.
 */
export const agentHandOffRequested = createAsyncAction<
  [request: HandOffRequest, open?: { sourcePanelId?: string }],
  HandOffOutcome
>('resumeCost/handOff', 'resumeCost/handOffRequested');

/**
 * Compact an idle agent's context (`agent.compact`, PROTOCOL `methods/agents.md`)
 * directly from the composer context usage popover.
 */
export const agentCompactRequested = createAsyncAction<
  [workspaceId: string, agentId: string],
  AgentCompactOutcome
>('resumeCost/compact', 'resumeCost/compactRequested');

/**
 * Build the default hand-off kickoff for one agent from stored data
 * (`agent.get`, `agent.listUserMessages`, task link, monitors, watches,
 * hooks). Resolves with the text; the modal shows it for editing.
 */
export const handOffKickoffRequested = createAsyncAction<
  [workspaceId: string, agentId: string],
  string
>('resumeCost/handOffKickoff', 'resumeCost/handOffKickoffRequested');

export const resumeCostReducer = createReducer(initialState);

resumeCostReducer.with(resumePromptEnabledHydrated, (state, { payload: [enabled] }) => ({
  ...state,
  promptEnabled: enabled,
}));
resumeCostReducer.with(resumePromptThresholdHydrated, (state, { payload: [tokens] }) => ({
  ...state,
  promptThresholdTokens: tokens,
}));
resumeCostReducer.with(dockResumePromptOpened, (state, { payload: [prompt, info] }) => ({
  ...state,
  dockPrompt: { prompt, info },
}));
resumeCostReducer.with(dockResumePromptClosed, (state) => ({ ...state, dockPrompt: null }));
// A held dock send belongs to its pair: leaving the pair drops it (the draft stays).
resumeCostReducer.with(selectDockConversationAgentRequested, (state) =>
  state.dockPrompt ? { ...state, dockPrompt: null } : state,
);
resumeCostReducer.with(closeDockConversationRequested, (state) =>
  state.dockPrompt ? { ...state, dockPrompt: null } : state,
);
