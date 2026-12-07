import type { AgentMessage } from '$shared/types';
import { extractAllContent } from '$shared/types';
import { m } from '$shared/paraglide/messages.js';
import { getPrMonitorWakeSummary } from '$lib/utils/pr-monitor-wake-summary';
import { getAutomatedWakePresentation } from './automated-wake-presentation';
import {
  getAgentEventWakeSummary,
  getEventWakeSummary,
  getTaskEventWakeSummary,
  isEventWakeMessage,
} from './event-wake-summary';

export type AutomaticInputRowKind = 'hook' | 'script' | 'pr' | 'agent' | 'event';

/** One-line summary of a queued or past automatic input for a watch tray row. */
export function automaticInputRow(message: AgentMessage): {
  kind: AutomaticInputRowKind;
  title: string;
} {
  const wake = getAutomatedWakePresentation(message);
  if (wake?.kind === 'hook') return { kind: 'hook', title: wake.attribution.displayName };
  if (wake?.kind === 'script') return { kind: 'script', title: wake.attribution.scriptName };
  if (wake?.kind === 'pr')
    return { kind: 'pr', title: getPrMonitorWakeSummary(wake.attribution, wake.bodyText) };
  const agent = getAgentEventWakeSummary(message);
  if (agent) return { kind: 'agent', title: agent.agentName ?? m.chat_shared_agentName_fallback() };
  const title =
    getTaskEventWakeSummary(message) ??
    getEventWakeSummary(message) ??
    [message.metadata?.hookName, message.metadata?.scriptName, message.metadata?.name].find(
      (label): label is string => typeof label === 'string' && !!label.trim(),
    ) ??
    (isEventWakeMessage(message)
      ? m.chat_eventWakeup_subscriptionUpdate_label()
      : extractAllContent(message)
          .replace(/^\[SYSTEM (?:NOTICE|NOTE)\]\s*/, '')
          .split('\n')[0]
          .trim() || m.chat_watchDetails_notice_label());
  return { kind: 'event', title };
}
