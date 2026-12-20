/**
 * Tests for ContentBlock type and utilities
 */

import { describe, it, expect } from 'vitest';
import {
  isContentBlock,
  isPlanContentBlock,
  normalizeContentBlock,
  normalizeContentBlocks,
  type ContentBlock,
} from '../content-block';
import {
  isTextBlock,
  isCodeBlock,
  isToolUseBlock,
  isToolResultBlock,
  isThinkingBlock,
  isImageBlock,
  isAudioBlock,
  hasTextContent,
  getTextContent,
  isErrorBlock,
  isToolBlock,
  isMediaBlock,
  isFileBlock,
} from '../content-block.guards';
import {
  migrateFromLegacy,
  convertFromACP,
  convertToACP,
  migrateContentBlocks,
} from '../content-block.migration';

describe('ContentBlock Type', () => {
  describe('isContentBlock', () => {
    it('should identify valid text blocks', () => {
      const block: ContentBlock = { type: 'text', text: 'hello' };
      expect(isContentBlock(block)).toBe(true);
    });

    it('should identify valid tool_use blocks', () => {
      const block: ContentBlock = {
        type: 'tool_use',
        name: 'test',
        input: {},
      };
      expect(isContentBlock(block)).toBe(true);
    });

    it('should identify only bounded plan snapshots', () => {
      const block: ContentBlock = {
        type: 'plan',
        entries: [
          {
            content: 'Run focused tests',
            priority: 'high',
            status: 'in_progress',
          },
        ],
      };
      expect(isContentBlock(block)).toBe(true);
      expect(isPlanContentBlock(block)).toBe(true);
      expect(isContentBlock({ type: 'plan', entries: [] })).toBe(true);
      expect(
        isContentBlock({
          type: 'plan',
          entries: [{ content: 'Run tests', priority: 'urgent', status: 'pending' }],
        }),
      ).toBe(false);
      expect(
        isContentBlock({
          type: 'plan',
          entries: [{ content: 'Run tests', priority: 'high', status: 'cancelled' }],
        }),
      ).toBe(false);
      expect(isContentBlock({ type: 'plan' })).toBe(false);
      const entry = { content: 'Run tests', priority: 'high', status: 'pending' };
      expect(isPlanContentBlock({ type: 'plan', entries: Array(256).fill(entry) })).toBe(true);
      expect(isPlanContentBlock({ type: 'plan', entries: Array(257).fill(entry) })).toBe(false);
    });

    it('should reject invalid blocks', () => {
      expect(isContentBlock({ type: 'invalid' })).toBe(false);
      expect(isContentBlock(null)).toBe(false);
      expect(isContentBlock('not a block')).toBe(false);
    });

    it('should identify proposal blocks', () => {
      expect(
        isContentBlock({
          kind: 'settings-change',
          payload: { theme: 'dark' },
          preview: { title: 'Change theme' },
        }),
      ).toBe(true);
    });

    it('should identify standalone resource blocks and resource stubs', () => {
      expect(
        isContentBlock({
          id: 'msg-1:2',
          type: 'resource',
          resource: {
            uri: 'intent://question/1',
            mimeType: 'application/vnd.intent.question+json',
            text: '{"header":"Next step"}',
          },
        }),
      ).toBe(true);
      expect(isContentBlock({ id: 'msg-1:2', type: 'resource' })).toBe(true);
    });
  });

  describe('normalizeContentBlock', () => {
    it('should normalize text field', () => {
      const block = { type: 'text', content: 'hello' };
      const normalized = normalizeContentBlock(block);
      expect(normalized.text).toBe('hello');
    });

    it('should normalize toolName to name', () => {
      const block = { type: 'tool_use', toolName: 'test', input: {} };
      const normalized = normalizeContentBlock(block);
      expect(normalized.name).toBe('test');
    });

    it('should normalize isError to is_error', () => {
      const block = { type: 'tool_result', isError: true };
      const normalized = normalizeContentBlock(block);
      expect(normalized.is_error).toBe(true);
    });

    it('should throw on invalid block', () => {
      expect(() => normalizeContentBlock({ type: 'invalid' })).toThrow();
    });

    it('should normalize proposal kind blocks to proposal type', () => {
      const normalized = normalizeContentBlock({
        kind: 'workspace-create',
        payload: { name: 'Docs' },
        preview: { title: 'Create workspace' },
      });
      expect(normalized.type).toBe('proposal');
      expect(normalized.kind).toBe('workspace-create');
    });
  });

  describe('normalizeContentBlocks', () => {
    it('should return null/undefined as-is', () => {
      expect(normalizeContentBlocks(null as any)).toBe(null);
      expect(normalizeContentBlocks(undefined as any)).toBe(undefined);
    });

    it('should return empty array as-is', () => {
      const blocks: ContentBlock[] = [];
      expect(normalizeContentBlocks(blocks)).toBe(blocks);
    });

    it('should return single-element array as-is', () => {
      const blocks: ContentBlock[] = [{ type: 'text', text: 'hello' }];
      expect(normalizeContentBlocks(blocks)).toBe(blocks);
    });

    it('should merge adjacent text blocks', () => {
      const blocks: ContentBlock[] = [
        { type: 'text', text: 'Hello ' },
        { type: 'text', text: 'world' },
        { type: 'text', text: '!' },
      ];
      const result = normalizeContentBlocks(blocks);
      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('text');
      expect(result[0].text).toBe('Hello world!');
    });

    it('should not merge text blocks separated by non-text blocks', () => {
      const blocks: ContentBlock[] = [
        { type: 'text', text: 'Before tool' },
        { type: 'tool_use', name: 'read_file', input: { path: 'foo.ts' } },
        { type: 'text', text: 'After tool' },
      ];
      const result = normalizeContentBlocks(blocks);
      expect(result).toHaveLength(3);
      expect(result[0].text).toBe('Before tool');
      expect(result[1].type).toBe('tool_use');
      expect(result[2].text).toBe('After tool');
    });

    it('should merge multiple groups of adjacent text blocks around tool calls', () => {
      const blocks: ContentBlock[] = [
        { type: 'text', text: 'Part 1a ' },
        { type: 'text', text: 'Part 1b' },
        { type: 'tool_use', name: 'tool1', input: {} },
        { type: 'tool_result', tool_use_id: '1', content: 'result' },
        { type: 'text', text: 'Part 2a ' },
        { type: 'text', text: 'Part 2b ' },
        { type: 'text', text: 'Part 2c' },
        { type: 'tool_use', name: 'tool2', input: {} },
        { type: 'text', text: 'Part 3' },
      ];
      const result = normalizeContentBlocks(blocks);
      expect(result).toHaveLength(6);
      expect(result[0]).toEqual({ type: 'text', text: 'Part 1a Part 1b' });
      expect(result[1].type).toBe('tool_use');
      expect(result[2].type).toBe('tool_result');
      expect(result[3]).toEqual({ type: 'text', text: 'Part 2a Part 2b Part 2c' });
      expect(result[4].type).toBe('tool_use');
      expect(result[5]).toEqual({ type: 'text', text: 'Part 3' });
    });

    it('should handle text blocks with legacy content field', () => {
      const blocks: ContentBlock[] = [
        { type: 'text', content: 'Hello ' },
        { type: 'text', content: 'world' },
      ];
      const result = normalizeContentBlocks(blocks);
      expect(result).toHaveLength(1);
      expect(result[0].text).toBe('Hello world');
    });

    it('should handle mixed text and content fields', () => {
      const blocks: ContentBlock[] = [
        { type: 'text', text: 'Hello ' },
        { type: 'text', content: 'world' },
      ];
      const result = normalizeContentBlocks(blocks);
      expect(result).toHaveLength(1);
      expect(result[0].text).toBe('Hello world');
    });

    it('should handle text blocks with empty text', () => {
      const blocks: ContentBlock[] = [
        { type: 'text', text: '' },
        { type: 'text', text: 'hello' },
        { type: 'text', text: '' },
      ];
      const result = normalizeContentBlocks(blocks);
      expect(result).toHaveLength(1);
      expect(result[0].text).toBe('hello');
    });

    it('should not mutate the input array or blocks', () => {
      const blocks: ContentBlock[] = [
        { type: 'text', text: 'Hello ' },
        { type: 'text', text: 'world' },
      ];
      const originalBlocks = blocks.map((b) => ({ ...b }));
      normalizeContentBlocks(blocks);
      expect(blocks).toEqual(originalBlocks);
    });

    it('should pass through non-text blocks unchanged', () => {
      const blocks: ContentBlock[] = [
        { type: 'tool_use', name: 'tool1', input: { a: 1 } },
        { type: 'tool_result', tool_use_id: '1', content: 'result' },
        { type: 'thinking', text: 'hmm' },
      ];
      const result = normalizeContentBlocks(blocks);
      expect(result).toHaveLength(3);
      expect(result[0]).toEqual({ type: 'tool_use', name: 'tool1', input: { a: 1 } });
      expect(result[1]).toEqual({ type: 'tool_result', tool_use_id: '1', content: 'result' });
      expect(result[2]).toEqual({ type: 'thinking', text: 'hmm' });
    });

    it('should reproduce the exact bug scenario from logs (28 fragmented backend blocks)', () => {
      // Simulates the backend producing many small text blocks between tool calls
      const blocks: ContentBlock[] = [
        { type: 'text', text: 'Perfect' },
        { type: 'text', text: ', let me ' },
        { type: 'text', text: 'read the spec.' },
        { type: 'tool_use', name: 'read_note', id: 't1', input: { name: 'Spec' } },
        { type: 'tool_result', tool_use_id: 't1', content: 'spec content...' },
        { type: 'text', text: 'Now' },
        { type: 'text', text: ' I' },
        { type: 'text', text: "'ll implement this." },
        { type: 'tool_use', name: 'delegate_task', id: 't2', input: { task: 'build' } },
        { type: 'tool_result', tool_use_id: 't2', content: 'done' },
        { type: 'text', text: 'I' },
        { type: 'text', text: "'ve delegated the task." },
      ];
      const result = normalizeContentBlocks(blocks);
      // 12 blocks → 7: three text groups merge into 3 single text blocks
      expect(result).toHaveLength(7);
      expect(result[0]).toEqual({ type: 'text', text: 'Perfect, let me read the spec.' });
      expect(result[1].type).toBe('tool_use');
      expect(result[2].type).toBe('tool_result');
      expect(result[3]).toEqual({ type: 'text', text: "Now I'll implement this." });
      expect(result[4].type).toBe('tool_use');
      expect(result[5].type).toBe('tool_result');
      expect(result[6]).toEqual({ type: 'text', text: "I've delegated the task." });
    });
  });
});

describe('Type Guards', () => {
  it('isTextBlock should identify text blocks', () => {
    expect(isTextBlock({ type: 'text', text: 'hello' })).toBe(true);
    expect(isTextBlock({ type: 'code', text: 'hello' })).toBe(false);
  });

  it('isCodeBlock should identify code blocks', () => {
    expect(isCodeBlock({ type: 'code', language: 'ts' })).toBe(true);
    expect(isCodeBlock({ type: 'text' })).toBe(false);
  });

  it('isToolUseBlock should identify tool_use blocks', () => {
    expect(isToolUseBlock({ type: 'tool_use', name: 'test', input: {} })).toBe(true);
    expect(isToolUseBlock({ type: 'tool_result' })).toBe(false);
  });

  it('isToolResultBlock should identify tool_result blocks', () => {
    expect(isToolResultBlock({ type: 'tool_result', tool_use_id: '123' })).toBe(true);
    expect(isToolResultBlock({ type: 'tool_use' })).toBe(false);
  });

  it('isThinkingBlock should identify thinking blocks', () => {
    expect(isThinkingBlock({ type: 'thinking' })).toBe(true);
    expect(isThinkingBlock({ type: 'text' })).toBe(false);
  });

  it('isImageBlock should identify image blocks', () => {
    expect(isImageBlock({ type: 'image', data: 'base64', mimeType: 'image/png' })).toBe(true);
    expect(isImageBlock({ type: 'image' })).toBe(false);
  });

  it('isAudioBlock should identify audio blocks', () => {
    expect(isAudioBlock({ type: 'audio', data: 'base64', mimeType: 'audio/mp3' })).toBe(true);
    expect(isAudioBlock({ type: 'audio' })).toBe(false);
  });

  it('hasTextContent reads canonical PROTOCOL §7 `text` only (no legacy `content` alias)', () => {
    expect(hasTextContent({ type: 'text', text: 'hello' })).toBe(true);
    expect(hasTextContent({ type: 'text', content: 'hello' })).toBe(false);
    expect(hasTextContent({ type: 'code' })).toBe(false);
  });

  it('getTextContent reads canonical PROTOCOL §7 `text` only (no legacy `content` alias)', () => {
    expect(getTextContent({ type: 'text', text: 'hello' })).toBe('hello');
    expect(getTextContent({ type: 'text', content: 'world' })).toBeUndefined();
    expect(getTextContent({ type: 'code' })).toBeUndefined();
  });

  it('isErrorBlock reads canonical PROTOCOL §7 `is_error` only (no legacy `isError` alias)', () => {
    expect(isErrorBlock({ type: 'tool_result', is_error: true })).toBe(true);
    expect(isErrorBlock({ type: 'tool_result', isError: true })).toBe(false);
    expect(isErrorBlock({ type: 'tool_result' })).toBe(false);
  });

  it('isToolBlock should identify tool blocks', () => {
    expect(isToolBlock({ type: 'tool_use', name: 'test', input: {} })).toBe(true);
    expect(isToolBlock({ type: 'tool_result', tool_use_id: '123' })).toBe(true);
    expect(isToolBlock({ type: 'text' })).toBe(false);
  });

  it('isMediaBlock should identify media blocks', () => {
    expect(isMediaBlock({ type: 'image', data: 'base64', mimeType: 'image/png' })).toBe(true);
    expect(isMediaBlock({ type: 'audio', data: 'base64', mimeType: 'audio/mp3' })).toBe(true);
    expect(isMediaBlock({ type: 'image' })).toBe(false);
    expect(isMediaBlock({ type: 'file', attachmentId: 'att-1', fileName: 'a.pdf' })).toBe(true);
    // Inline file bytes are no longer a protocol file block: not a media block.
    expect(isMediaBlock({ type: 'file', data: 'base64', mimeType: 'text/plain' })).toBe(false);
  });

  it('isFileBlock accepts only attachment-reference file blocks', () => {
    expect(isFileBlock({ type: 'file', attachmentId: 'att-1', fileName: 'a.pdf' })).toBe(true);
    expect(
      isFileBlock({ type: 'file', attachmentId: 'att-1', fileName: 'a.pdf', mimeType: 'x/y' }),
    ).toBe(true);
    expect(isFileBlock({ type: 'file', attachmentId: '', fileName: 'a.pdf' })).toBe(false);
    expect(isFileBlock({ type: 'file', attachmentId: 'att-1' })).toBe(false);
    expect(isFileBlock({ type: 'file', attachmentId: 'att-1', fileName: '' })).toBe(false);
    expect(
      isFileBlock({ type: 'file', data: 'base64', mimeType: 'text/plain', fileName: 'a.txt' }),
    ).toBe(false);
    expect(isFileBlock({ type: 'image', attachmentId: 'att-1', fileName: 'a.png' })).toBe(false);
  });
});

describe('Strict Intake Utilities (AUDIT-P1-5)', () => {
  describe('image attachment references (PROTOCOL §5.5)', () => {
    const reference = { type: 'image', id: 'user:1', attachmentId: 'att-image' };

    it.each([{}, { mimeType: 'image/png' }])(
      'preserves a reference with optional MIME metadata %j',
      (metadata) => {
        const block = { ...reference, ...metadata };
        expect(migrateFromLegacy(block)).toEqual(block);
        expect(block).not.toHaveProperty('data');
      },
    );

    it.each([
      ...[undefined, null, '', ' ', 7].map((attachmentId) => ({ attachmentId })),
      ...[undefined, null, '', 'AAAA'].map((data) => ({ data })),
      { dataTruncated: true, dataBytes: 8192 },
      { dataIsThumbnail: true },
      { dataBytes: 0 },
      { mimeType: 7 },
      { mimeType: 'application/octet-stream' },
    ])('rejects malformed or mixed reference arms %j', (fields) => {
      expect(() => migrateFromLegacy({ ...reference, mimeType: 'image/png', ...fields })).toThrow();
    });
  });

  it('migrateFromLegacy passes canonical PROTOCOL §7 text blocks through unchanged', () => {
    const canonical = { type: 'text', text: 'hello' };
    const migrated = migrateFromLegacy(canonical);
    expect(migrated.text).toBe('hello');
    expect(migrated.type).toBe('text');
  });

  it('migrateFromLegacy throws when text block uses legacy `content` alias', () => {
    expect(() => migrateFromLegacy({ type: 'text', content: 'hello' })).toThrow(/content/);
  });

  it('migrateFromLegacy throws when tool_use block uses legacy `toolName` alias', () => {
    expect(() => migrateFromLegacy({ type: 'tool_use', toolName: 'test', input: {} })).toThrow(
      /toolName/,
    );
  });

  it('migrateFromLegacy throws when tool_result block uses legacy `toolCallId` alias', () => {
    expect(() => migrateFromLegacy({ type: 'tool_result', toolCallId: 't1' })).toThrow(
      /tool_use_id/,
    );
  });

  it('migrateFromLegacy throws when tool_result block uses legacy `isError` alias', () => {
    expect(() =>
      migrateFromLegacy({ type: 'tool_result', tool_use_id: 't1', isError: true }),
    ).toThrow(/isError/);
  });

  it('migrateFromLegacy throws when `type` discriminator is missing', () => {
    expect(() => migrateFromLegacy({ text: 'hello' })).toThrow(/type/);
  });

  it('convertFromACP should convert ACP format', () => {
    const acp = { type: 'text', text: 'hello' };
    const converted = convertFromACP(acp);
    expect(converted.text).toBe('hello');
  });

  it('convertFromACP strips provider metadata from plan entries', () => {
    expect(
      convertFromACP({
        type: 'plan',
        id: 'plan-1',
        entries: [
          {
            content: 'Run focused tests',
            priority: 'high',
            status: 'in_progress',
            _meta: { source: 'provider' },
            providerExtension: true,
          },
        ],
      }),
    ).toEqual({
      type: 'plan',
      id: 'plan-1',
      entries: [{ content: 'Run focused tests', priority: 'high', status: 'in_progress' }],
    });
  });

  it('convertFromACP throws when the ACP `type` discriminator is missing', () => {
    expect(() => convertFromACP({ text: 'hello' })).toThrow(/type/);
  });

  it('convertFromACP should convert proposal resources to proposal blocks', () => {
    const converted = convertFromACP({
      type: 'resource',
      resource: {
        uri: 'intent-proposal://settings-change/test',
        mimeType: 'application/vnd.intent.proposal+json',
        text: JSON.stringify({
          kind: 'settings-change',
          payload: { changes: [] },
          preview: { title: 'Change settings' },
        }),
      },
    });

    expect(converted.type).toBe('proposal');
    expect(converted.kind).toBe('settings-change');
  });

  it('convertToACP should convert to ACP format', () => {
    const block: ContentBlock = { type: 'text', text: 'hello' };
    const acp = convertToACP(block);
    expect(acp.type).toBe('text');
    expect(acp.text).toBe('hello');
  });

  it('convertToACP preserves only canonical plan entry fields', () => {
    const block = {
      type: 'plan',
      id: 'plan-1',
      entries: [
        {
          content: 'Run focused tests',
          priority: 'high',
          status: 'in_progress',
          _meta: { source: 'provider' },
        },
      ],
    } as unknown as ContentBlock;

    expect(convertToACP(block)).toEqual({
      type: 'plan',
      id: 'plan-1',
      entries: [{ content: 'Run focused tests', priority: 'high', status: 'in_progress' }],
    });
  });

  describe('file blocks are attachment references, never bytes (PROTOCOL §5.5)', () => {
    const reference = {
      type: 'file',
      attachmentId: 'att-1',
      fileName: 'a.txt',
      mimeType: 'text/plain',
      size: 5,
    };
    const legacyInline = {
      type: 'file',
      data: 'aGVsbG8=',
      mimeType: 'text/plain',
      fileName: 'a.txt',
    };

    it('migrateFromLegacy accepts a reference file block', () => {
      expect(migrateFromLegacy(reference)).toEqual(reference);
    });

    it('migrateFromLegacy rejects a file block without an attachmentId or fileName', () => {
      expect(() => migrateFromLegacy(legacyInline)).toThrow(/attachmentId/);
      expect(() =>
        migrateFromLegacy({ type: 'file', attachmentId: '', fileName: 'a.txt' }),
      ).toThrow(/attachmentId/);
      expect(() =>
        migrateFromLegacy({ type: 'file', attachmentId: 'att-1', fileName: '' }),
      ).toThrow(/fileName/);
    });

    it('convertFromACP carries the reference and never reads data off a file block', () => {
      expect(convertFromACP(reference)).toEqual(reference);
      const converted = convertFromACP({ ...reference, data: 'aGVsbG8=' });
      expect(converted).not.toHaveProperty('data');
      expect(converted.attachmentId).toBe('att-1');
      // Non-file media still carries bytes.
      expect(convertFromACP({ type: 'image', data: 'aW1n', mimeType: 'image/png' }).data).toBe(
        'aW1n',
      );
    });

    it('convertToACP emits the reference and never puts file bytes on the wire', () => {
      expect(convertToACP(reference as ContentBlock)).toEqual(reference);
      const acp = convertToACP({ ...reference, data: 'aGVsbG8=' } as ContentBlock);
      expect(acp).not.toHaveProperty('data');
      expect(JSON.stringify(acp)).not.toContain('aGVsbG8=');
      expect(convertToACP({ type: 'image', data: 'aW1n', mimeType: 'image/png' }).data).toBe(
        'aW1n',
      );
    });
  });

  it('migrateContentBlocks passes canonical PROTOCOL §7 blocks through unchanged', () => {
    const blocks = [
      { type: 'text', text: 'hello' },
      { type: 'tool_use', name: 'test', input: {} },
    ];
    const migrated = migrateContentBlocks(blocks);
    expect(migrated).toHaveLength(2);
    expect(migrated[0].text).toBe('hello');
    expect(migrated[1].name).toBe('test');
  });

  it('migrateContentBlocks throws on the first divergent block (no silent drop)', () => {
    const blocks = [
      { type: 'text', text: 'hello' },
      { type: 'tool_use', toolName: 'test', input: {} },
    ];
    expect(() => migrateContentBlocks(blocks)).toThrow(/toolName/);
  });

  it('migrateFromLegacy should preserve proposal fields', () => {
    const migrated = migrateFromLegacy({
      kind: 'bulk-op',
      payload: { action: 'archive' },
      preview: { title: 'Archive workspaces', bulkItems: [{ id: '1', title: 'One' }] },
      applyToolCallId: 'tool-1',
    });

    expect(migrated.type).toBe('proposal');
    expect(migrated.kind).toBe('bulk-op');
    expect(migrated.applyToolCallId).toBe('tool-1');
  });

  it("migrateFromLegacy converts the daemon's standalone proposal-resource block (PROTOCOL §7.1)", () => {
    // Exact wire shape from tool_block.rs::build_proposal_resource_block: the
    // tool-output resource item echoed verbatim with the stable block id
    // stamped on ({messageId}:{index}).
    const migrated = migrateFromLegacy({
      type: 'resource',
      id: 'msg_1:2',
      resource: {
        uri: 'intent-proposal://workspace-create/tc-1',
        name: 'Create workspace',
        mimeType: 'application/vnd.intent.proposal+json',
        text: JSON.stringify({
          kind: 'workspace-create',
          payload: { operation: 'workspace.create', params: { repositoryPath: '/repo' } },
          preview: { title: 'Create workspace' },
          applyToolCallId: 'tc-1',
        }),
      },
    });

    expect(migrated.type).toBe('proposal');
    expect(migrated.kind).toBe('workspace-create');
    expect(migrated.id).toBe('msg_1:2');
    expect(migrated.applyToolCallId).toBe('tc-1');
    expect(migrated.proposal?.payload).toEqual({
      operation: 'workspace.create',
      params: { repositoryPath: '/repo' },
    });
  });
});
