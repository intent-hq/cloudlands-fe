import { describe, it, expect } from 'vitest';
import { getScriptMonitorWakeAttribution } from './script-monitor-wake-attribution';
import { getAutomatedWakePresentation } from '$lib/components/chat/automated-wake-presentation';
import type { AgentMessage } from '$shared/types';
const metadata = {
  type: 'script_monitor_wake',
  source: 'system',
  monitorId: 'm',
  workspaceId: 'w',
  scriptId: 's',
  runId: 'r',
  scriptName: 'Tests',
  reason: 'output-match',
  trigger: { observedLineCount: 1, matchedLine: '' },
};
describe('script monitor wake metadata', () => {
  // Outcome summaries must not turn an expired/matched watch or an unrelated
  // run's result into success. Missing or malformed results stay neutral.
  it.each(['succeeded', 'failed', 'cancelled', 'interrupted'] as const)(
    'retains a canonical %s result without requiring an embedded run id',
    (outcome) => {
      expect(
        getScriptMonitorWakeAttribution({
          ...metadata,
          reason: 'finished',
          result: { outcome, stoppedAt: '2026-11-10T00:00:00Z' },
        })?.result,
      ).toEqual({ outcome });
    },
  );

  it('accepts an explicitly matching result run and preserves its integer exit code', () => {
    expect(
      getScriptMonitorWakeAttribution({
        ...metadata,
        reason: 'finished',
        result: { runId: 'r', outcome: 'failed', exitCode: 2, stoppedAt: '2026-11-10T00:00:00Z' },
      })?.result,
    ).toEqual({ outcome: 'failed', exitCode: 2 });
  });

  it.each([
    undefined,
    null,
    [],
    'succeeded',
    {},
    { outcome: 'unknown', stoppedAt: '2026-11-10T00:00:00Z' },
    { outcome: 'succeeded' },
    { outcome: 'succeeded', stoppedAt: 'invalid' },
    { outcome: 'succeeded', runId: 'different-run', stoppedAt: '2026-11-10T00:00:00Z' },
    { outcome: 'succeeded', runId: null, stoppedAt: '2026-11-10T00:00:00Z' },
    { outcome: 'failed', exitCode: '2', stoppedAt: '2026-11-10T00:00:00Z' },
    { outcome: 'failed', exitCode: 1.5, stoppedAt: '2026-11-10T00:00:00Z' },
    { outcome: 'failed', error: 123, stoppedAt: '2026-11-10T00:00:00Z' },
  ])('ignores an unavailable, malformed or mismatched terminal result: %j', (result) => {
    const attribution = getScriptMonitorWakeAttribution({
      ...metadata,
      reason: 'finished',
      result,
    });
    expect(attribution).toMatchObject({ scriptName: 'Tests', reason: 'finished' });
    expect(attribution?.result).toBeUndefined();
  });

  it.each(['ttl-expired', 'output-match', 'line-count'] as const)(
    'does not apply a terminal result to monitoring reason %s',
    (reason) => {
      expect(
        getScriptMonitorWakeAttribution({
          ...metadata,
          reason,
          result: { outcome: 'succeeded', stoppedAt: '2026-11-10T00:00:00Z' },
        })?.result,
      ).toBeUndefined();
    },
  );
  it('preserves an empty matched line and rejects missing identity or non-system attribution', () => {
    expect(getScriptMonitorWakeAttribution(metadata)?.matchedLine).toBe('');
    expect(getScriptMonitorWakeAttribution({ ...metadata, runId: '' })).toBeNull();
    expect(getScriptMonitorWakeAttribution({ ...metadata, source: 'user' })).toBeNull();
    expect(getScriptMonitorWakeAttribution({ ...metadata, reason: 'unknown' })).toBeNull();
  });
  it('recognizes restored block metadata, without text-only attribution spoofing', () => {
    const message: AgentMessage = {
      id: 'wake',
      role: 'user',
      timestamp: new Date(),
      contentBlocks: [{ type: 'text', text: '[Script monitor] output', messageMetadata: metadata }],
    };
    expect(getAutomatedWakePresentation(message)).toMatchObject({
      kind: 'script',
      state: 'delivered',
      attribution: { runId: 'r' },
    });
    expect(
      getAutomatedWakePresentation({
        ...message,
        contentBlocks: [{ type: 'text', text: '[Script monitor] output' }],
      }),
    ).toBeNull();
  });

  it("keeps a remote agent's machine run, and ignores a malformed one", () => {
    expect(
      getScriptMonitorWakeAttribution({ ...metadata, remoteAgentId: 'agent-1', nodeId: 'mac' })
        ?.remoteAgentId,
    ).toBe('agent-1');
    expect(getScriptMonitorWakeAttribution({ ...metadata, remoteAgentId: '' })).not.toHaveProperty(
      'remoteAgentId',
    );
    expect(getScriptMonitorWakeAttribution(metadata)).not.toHaveProperty('remoteAgentId');
  });
});
