import { afterEach, describe, expect, it, vi } from 'vitest';
import * as messageParser from '$lib/utils/messageParser';
import {
  createStreamingTextParser,
  createStreamingTextParseScheduler,
} from '../streaming-text-parse-cache';

const EMPTY_SET = new Set<string>();

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('streaming text parse cache & throttle', () => {
  it('skips caching intermediate streaming prefixes and caches finalized parses', () => {
    const parseSpy = vi.spyOn(messageParser, 'parseAgentMessage');
    const parser = createStreamingTextParser();
    const blocks = [{ type: 'text' as const, text: 'Hello world' }];

    // Streaming calls are never cached
    parser.parseGroupedBlocks(blocks, 'ws-1', true, EMPTY_SET);
    parser.parseGroupedBlocks(blocks, 'ws-1', true, EMPTY_SET);
    expect(parseSpy).toHaveBeenCalledTimes(2);

    // Finalized calls cache and reuse the parsed result
    parseSpy.mockClear();
    parser.parseGroupedBlocks(blocks, 'ws-1', false, EMPTY_SET);
    parser.parseGroupedBlocks(blocks, 'ws-1', false, EMPTY_SET);
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });

  it('throttles rapid append-only streaming deltas and flushes corrections/workspace changes immediately', () => {
    vi.useFakeTimers();
    const parser = createStreamingTextParser();
    const updates: string[] = [];
    const scheduler = createStreamingTextParseScheduler(parser, (map) => {
      const first = map.get('0')?.blocks[0];
      updates.push(first && 'content' in first ? String(first.content ?? '') : '');
    });

    // Leading edge parses immediately
    scheduler.schedule(
      {
        groupedBlocks: [{ type: 'text', text: 'Hello' }],
        workspaceId: 'ws-1',
        bulkProposalWorkspaceIds: EMPTY_SET,
      },
      false,
    );
    expect(updates).toEqual(['Hello']);

    // Rapid append-only chunks inside the throttle window coalesce to one trailing parse
    for (const text of ['Hello w', 'Hello wo', 'Hello wor', 'Hello world']) {
      vi.advanceTimersByTime(16);
      scheduler.schedule(
        {
          groupedBlocks: [{ type: 'text', text }],
          workspaceId: 'ws-1',
          bulkProposalWorkspaceIds: EMPTY_SET,
        },
        true,
      );
    }
    expect(updates).toEqual(['Hello']);

    vi.advanceTimersByTime(120);
    expect(updates).toEqual(['Hello', 'Hello world']);

    // Non-append correction flushes immediately without waiting for throttle window
    scheduler.schedule(
      {
        groupedBlocks: [{ type: 'text', text: 'Corrected answer' }],
        workspaceId: 'ws-1',
        bulkProposalWorkspaceIds: EMPTY_SET,
      },
      true,
    );
    expect(updates).toEqual(['Hello', 'Hello world', 'Corrected answer']);

    scheduler.cancel();
  });
});
