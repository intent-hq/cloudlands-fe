import { describe, expect, it } from 'vitest';
import type { ScriptListEntry } from '$features/scripts/types';
import {
  resolveRecoveredTabUrl,
  stepScriptRestartWait,
  type ScriptRestartWait,
} from './browser-script-recovery';

function scriptEntry(
  status: ScriptListEntry['runtime']['status'],
  overrides: Partial<ScriptListEntry['runtime']> = {},
): ScriptListEntry {
  return {
    id: 'dev',
    workspaceId: 'ws-1',
    name: 'dev',
    command: 'pnpm dev',
    mode: 'service',
    category: 'dev',
    runtime: {
      status,
      ...overrides,
    },
  } as ScriptListEntry;
}

describe('stepScriptRestartWait', () => {
  it('does not reload synchronously while an already-running script has not started restarting', () => {
    const wait: ScriptRestartWait = {
      scriptId: 'dev',
      prevStartedAt: '2026-12-11T18:00:00Z',
      sawTransition: false,
    };
    const runningOld = scriptEntry('running', {
      startedAt: '2026-12-11T18:00:00Z',
      detectedUrl: 'http://localhost:4321/',
    });

    expect(stepScriptRestartWait(wait, runningOld, { action: 'restart', pending: true })).toEqual({
      kind: 'wait',
      next: wait,
    });
  });

  it('waits through restarting and running-without-url, then reloads once a url is served', () => {
    const initial: ScriptRestartWait = {
      scriptId: 'dev',
      prevStartedAt: '2026-12-11T18:00:00Z',
      sawTransition: false,
    };

    const restartingStep = stepScriptRestartWait(initial, scriptEntry('restarting'), undefined);
    expect(restartingStep).toEqual({
      kind: 'wait',
      next: { ...initial, sawTransition: true },
    });
    if (restartingStep.kind !== 'wait') throw new Error('expected wait');

    const bootingStep = stepScriptRestartWait(
      restartingStep.next,
      scriptEntry('running', { startedAt: '2026-12-11T18:01:00Z' }),
      undefined,
    );
    expect(bootingStep).toEqual({
      kind: 'wait-for-url',
      next: { ...initial, sawTransition: true },
    });
    if (bootingStep.kind !== 'wait-for-url') throw new Error('expected wait-for-url');

    const readyStep = stepScriptRestartWait(
      bootingStep.next,
      scriptEntry('running', {
        startedAt: '2026-12-11T18:01:00Z',
        servedPorts: [4322],
      }),
      undefined,
    );
    expect(readyStep).toEqual({ kind: 'reload', targetUrl: 'http://localhost:4322/' });
  });

  it('reloads when a new startedAt and url arrive even if the intermediate restarting status was skipped', () => {
    const wait: ScriptRestartWait = {
      scriptId: 'dev',
      prevStartedAt: '2026-12-11T18:00:00Z',
      sawTransition: false,
    };
    expect(
      stepScriptRestartWait(
        wait,
        scriptEntry('running', {
          startedAt: '2026-12-11T18:01:00Z',
          detectedUrl: 'http://localhost:4321/',
        }),
        undefined,
      ),
    ).toEqual({ kind: 'reload', targetUrl: 'http://localhost:4321/' });
  });

  it('cancels if the restart fails or the script exits after transitioning', () => {
    const wait: ScriptRestartWait = {
      scriptId: 'dev',
      prevStartedAt: null,
      sawTransition: true,
    };
    expect(stepScriptRestartWait(wait, scriptEntry('exited'), undefined)).toEqual({
      kind: 'cancel',
    });
    expect(
      stepScriptRestartWait(
        { scriptId: 'dev', prevStartedAt: null, sawTransition: false },
        scriptEntry('idle'),
        { action: 'start', pending: false, error: 'boom' },
      ),
    ).toEqual({ kind: 'cancel' });
  });
});

describe('resolveRecoveredTabUrl', () => {
  it('rebases the tab path, query, and hash onto the restarted script port', () => {
    expect(
      resolveRecoveredTabUrl('http://localhost:4321/wiki?sort=all#top', 'http://localhost:4322/'),
    ).toBe('http://localhost:4322/wiki?sort=all#top');
  });

  it('preserves daemon.localhost alias when rebasing onto a new port', () => {
    expect(
      resolveRecoveredTabUrl('http://daemon.localhost:4321/docs', 'http://localhost:4322/'),
    ).toBe('http://daemon.localhost:4322/docs');
  });

  it('keeps the script base path when the tab is on root', () => {
    expect(resolveRecoveredTabUrl('http://localhost:4321/', 'http://localhost:4322/app/')).toBe(
      'http://localhost:4322/app/',
    );
  });
});
