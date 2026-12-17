import type { ActionKeyActionId } from '$features/hardware-console/actions/action-mapping';
import type {
  CycleScope,
  CycleScopeFamilyId,
} from '$features/hardware-console/actions/cycle-scope';
import type { HardwareDeviceModel } from '$features/hardware-console/input/types';
import type { PromptUsageEntry } from '$features/hardware-console/prompt-picker/curation';

/** One left-encoder preference shared by Codex Micro and Creator Micro 2. */
export type HardwareConsoleEncoderBehavior = 'agent-effort' | 'workspace-switch';

/** Captured identity and catalog for an editable encoder target. */
export interface EncoderEffortTarget {
  key: string;
  workspaceId: string;
  agentId: string;
  levels: string[];
}

export interface EncoderEffortFeedback {
  target: EncoderEffortTarget;
  effort: string | null;
}

/** Transient UI state of the joystick radial prompt picker overlay. */
export interface RadialPromptPickerState {
  /** True while the joystick is deflected and the overlay is showing. */
  open: boolean;
  /** Focused chat suggestions captured at engage (ring slots 0-2). */
  suggestions: string[];
  /** Top-N used prompts captured at engage; `buildRadialSlots` places both. */
  prompts: string[];
  /**
   * Highlighted slot index; `null` = centered. Release on Cancel, an empty
   * slot, or centered does nothing.
   */
  sector: number | null;
}

/** State for the hardware-console (Work Louder Micro) key assignments. */
/**
 * Surface that started a push-to-talk recording: the hardware voice key, the chat
 * composer mic, the new-workspace prompt mic, or a discussion mic.
 */
export type PttRecordingSource = 'key' | 'composer' | 'prompt' | 'discussion';

export interface HardwareConsoleState {
  /** Whether the hardware-console integration is enabled (device panel toggle). */
  enabled: boolean;
  /**
   * Whether this window owns the hardware console (the last-focused non-HUD
   * window, intent-hq/monorepo#1928). Only the owner acts on decoded
   * hardware input. Hydrated from `hardware-console:get-owner-status` at
   * saga start and updated by `hardware-console:owner-changed` pushes;
   * defaults to `true` so the web build (no Electron bridge) — where a
   * single page is always the owner — keeps its behavior. Electron windows
   * never act on this optimistic default: the device saga flips it to
   * `false` and settles the initial query before installing any device
   * handlers or starting the manager.
   */
  isConsoleOwner: boolean;
  /** True once the persisted enabled flag was read from the daemon settings bag. */
  enabledHydrated: boolean;
  /** False for failed reads that merely installed fallback defaults. */
  enabledHydrationSucceeded: boolean;
  /** Left rotary encoder behavior, shared by both supported models. */
  encoderBehavior: HardwareConsoleEncoderBehavior;
  encoderBehaviorHydrated: boolean;
  /** The latest choice could not be saved; the last confirmed choice is restored. */
  encoderBehaviorSaveFailed: boolean;
  /**
   * 6-slot pin array (slot 0 = key "1" = agent key AG02; see
   * `AGENT_KEY_IDS`). `null` = unpinned (auto-fills by workspace activity);
   * `UNASSIGNED_KEY_PIN` = sticky-unassigned (stays empty, never
   * auto-fills). Assignments are sticky: the persistence middleware
   * reconciles auto-filled slots back into pins so they survive activity
   * changes and are freed only on archive/delete. See the resolver in
   * `$features/hardware-console/assignment/key-assignment`.
   */
  keyPins: (string | null)[];
  /** True once the persisted pins were read from the daemon settings bag. */
  hydrated: boolean;
  /**
   * Workspaces auto-fill must never place on a key (manually unassigned).
   * Manually pinning a workspace removes it from this list. Persisted in
   * the daemon settings bag alongside `keyPins`.
   */
  excludedWorkspaceIds: string[];
  /** Normalized prompt-usage tracker (composer submissions), ranked for the radial picker. */
  promptUsage: PromptUsageEntry[];
  /** Top-N surface of the radial picker (device-panel setting; clamped 1–12). */
  promptPickerLimit: number;
  /** True once prompt usage + limit were read from the daemon settings bag. */
  promptsHydrated: boolean;
  /** Joystick radial prompt picker overlay state (transient, never persisted). */
  radialPrompt: RadialPromptPickerState;
  /** Workspace targeted by the encoder-rotate HUD; `null` = HUD hidden. */
  encoderHudWorkspaceId: string | null;
  encoderEffortFeedback: EncoderEffortFeedback | null;
  /** Label of the last-fired cycle action key shown by the action HUD; `null` = HUD hidden. */
  actionHudLabel: string | null;
  /** True while a push-to-talk recording is in progress (transient, never persisted). */
  pttRecording: boolean;
  /** Surface that started the live recording; `null` while idle (transient). */
  pttRecordingSource: PttRecordingSource | null;
  /** Epoch ms the live recording started; `null` while idle (transient). */
  pttRecordingStartedAt: number | null;
  /** Newest microphone bar levels (0–1, low → high frequency) of the live recording (transient). */
  pttInputLevels: number[];
  /** True while the live recording's microphone delivers only digital silence (transient). */
  pttInputSilent: boolean;
  /** True while a `voice.transcribe` request is in flight (transient, never persisted). */
  voiceTranscribing: boolean;
  /**
   * Per-model 7-slot action-key mappings (slot 0 = action key ACT06),
   * keyed by device model so a customized CM2 layout never bleeds into the
   * Codex Micro (different physical caps) and vice versa. Defaults per
   * model come from `DEFAULT_ACTION_MAPPINGS` in
   * `$features/hardware-console/actions/action-mapping`.
   */
  actionMappingByModel: Record<HardwareDeviceModel, ActionKeyActionId[]>;
  /** True once the persisted mapping was read from the daemon settings bag. */
  actionMappingHydrated: boolean;
  actionMappingHydrationSucceeded: boolean;
  /**
   * Per-family scope of the togglable agent-cycle actions: `all` includes
   * delegated sub-agents in the walk, `top-level` cycles foreground agents
   * only. Defaults per `DEFAULT_CYCLE_SCOPES` in
   * `$features/hardware-console/actions/cycle-scope`.
   */
  cycleScopeByFamily: Record<CycleScopeFamilyId, CycleScope>;
}
