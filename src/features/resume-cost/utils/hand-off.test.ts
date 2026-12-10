import { describe, expect, it } from 'vitest';
import { m } from '$shared/paraglide/messages.js';
import {
  appendHandOffContext,
  buildHandOffKickoff,
  composeHandOffMessage,
  handOffNotice,
  type HandOffResult,
} from './hand-off';

describe('buildHandOffKickoff', () => {
  it('points at the old conversation and carries requests, task, transfers and hooks', () => {
    const text = buildHandOffKickoff({
      agentId: 'agent-old',
      agentName: 'Backend Dev',
      userMessages: ['Fix the login bug', '  ', 'Also add a test'],
      lastResponse: 'Opened PR #12.',
      taskNoteId: 'task-1',
      prMonitors: [{ repo: 'acme/app', prNumber: 12, title: 'Fix login' }],
      watchedAgents: [{ id: 'agent-child', name: 'Reviewer' }],
      hooks: [{ name: 'Wait for CI', nextRunAt: '2026-12-06T12:00:00Z' }],
    });
    expect(text).toContain('ws.agent.readConversation("agent-old")');
    expect(text).toContain('Original request:\n> Fix the login bug');
    expect(text).toContain('- Also add a test');
    expect(text).toContain('> Opened PR #12.');
    expect(text).toContain('ws.note.read("task-1")');
    expect(text).toContain('PR monitor for acme/app#12 (Fix login)');
    expect(text).toContain('Completion watch on "Reviewer" (`agent-child`)');
    expect(text).toContain('"Wait for CI", next run was 2026-12-06T12:00:00Z');
    expect(text.endsWith('Resume the work where it stopped.')).toBe(true);
  });

  it('keeps only the latest later messages and trims long ones', () => {
    const later = Array.from({ length: 25 }, (_, i) => `message ${i}`);
    const text = buildHandOffKickoff({
      agentId: 'a',
      agentName: 'A',
      userMessages: ['x'.repeat(3_000), ...later],
    });
    expect(text).toContain('(latest 20 of 25)');
    expect(text).not.toContain('message 4\n');
    expect(text).toContain('message 24');
    expect(text).toContain('…');
  });

  it('does not call the earliest message read the original request when older ones were not read', () => {
    const text = buildHandOffKickoff({
      agentId: 'a',
      agentName: 'A',
      userMessages: ['Investigate the cache', 'Now fix it'],
      historyComplete: false,
      laterTotal: 4_000,
    });
    expect(text).not.toContain('Original request');
    expect(text).toContain('> Investigate the cache');
    expect(text).toContain('(latest 1 of 4000)');
  });

  it('omits empty sections', () => {
    const text = buildHandOffKickoff({ agentId: 'a', agentName: 'A', userMessages: [] });
    expect(text).not.toContain('Original request');
    expect(text).not.toContain('now belong to you');
    expect(text).not.toContain('hooks');
  });
});

describe('composeHandOffMessage', () => {
  it('appends the draft after the kickoff', () => {
    expect(composeHandOffMessage('Kickoff\n', ' Continue ')).toBe(
      "Kickoff\n\nThe user's new message:\n\nContinue",
    );
  });

  it("adds the draft's context after the draft", () => {
    expect(composeHandOffMessage('Kickoff', 'Continue', '[Currently viewing file: src/a.ts]')).toBe(
      "Kickoff\n\nThe user's new message:\n\nContinue\n\nContext attached to the user's message:\n\n[Currently viewing file: src/a.ts]",
    );
  });

  it('sends the kickoff alone without a draft', () => {
    expect(composeHandOffMessage('Kickoff', '  ')).toBe('Kickoff');
  });
});

describe('appendHandOffContext', () => {
  it('appends prepared screen-evidence context after the message', () => {
    expect(appendHandOffContext('Kickoff\n', '[Screen evidence]')).toBe(
      'Kickoff\n\n[Screen evidence]',
    );
  });

  it('leaves the message untouched when extra context is blank', () => {
    expect(appendHandOffContext('Kickoff', '   ')).toBe('Kickoff');
  });
});

describe('handOffNotice', () => {
  const ok: HandOffResult = {
    agentId: 'new',
    agentName: 'New',
    retired: true,
    transferred: { prMonitors: 1, watches: 0 },
  };

  it('is silent for a complete hand-off', () => {
    expect(handOffNotice(ok)).toBeNull();
  });

  it('names the failed transfer step', () => {
    expect(handOffNotice({ ...ok, retired: false, failedStep: 'transfer_pr_monitors' })).toBe(
      m.resumeCost_handOff_partialPrMonitors_warning(),
    );
    expect(handOffNotice({ ...ok, retired: false, failedStep: 'transfer_watches' })).toBe(
      m.resumeCost_handOff_partialWatches_warning(),
    );
    expect(handOffNotice({ ...ok, retired: false, failedStep: 'transfer_task' })).toBe(
      m.resumeCost_handOff_partialTask_warning(),
    );
    expect(
      handOffNotice({
        ...ok,
        retired: false,
        failedStep: 'future_step' as HandOffResult['failedStep'],
      }),
    ).toBe(m.resumeCost_handOff_partial_warning());
  });

  it('explains a skipped or failed retire', () => {
    expect(handOffNotice({ ...ok, retired: false, retireSkippedReason: 'active_children' })).toBe(
      m.resumeCost_handOff_retireSkippedChildren_warning(),
    );
    expect(handOffNotice({ ...ok, retired: false, failedStep: 'retire' })).toBe(
      m.resumeCost_handOff_retireFailed_warning(),
    );
    expect(handOffNotice({ ...ok, retired: false, retireSkippedReason: 'transfer_failed' })).toBe(
      m.resumeCost_handOff_retireFailed_warning(),
    );
  });
});
