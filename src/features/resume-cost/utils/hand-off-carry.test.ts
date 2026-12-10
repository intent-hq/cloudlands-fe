import { describe, expect, it } from 'vitest';
import type { ContextItem } from '$lib/components/chat/input/context-api';
import { handOffCarryFrom, handOffCarryFromPrepared } from './hand-off-carry';

describe('handOffCarryFrom', () => {
  it('turns attachments into blocks and panels into context text', () => {
    const items = [
      {
        id: 'img',
        type: 'file',
        label: 'shot.png',
        imageData: 'aGVsbG8=',
        imageMimeType: 'image/png',
      },
      { id: 'doc', type: 'file', label: 'log.txt', attachmentId: 'file-1' },
    ] as ContextItem[];
    const carry = handOffCarryFrom(items, [{ type: 'file', filePath: 'src/a.ts' } as never]);
    expect(carry.imageBlocks).toEqual([{ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }]);
    expect(carry.fileBlocks).toEqual([
      { type: 'file', attachmentId: 'file-1', fileName: 'log.txt' },
    ]);
    expect(carry.contextText).toContain('src/a.ts');
  });

  it('is empty for a bare draft', () => {
    expect(handOffCarryFrom([])).toEqual({});
  });
});

describe('handOffCarryFromPrepared', () => {
  it('projects prepared evidence images, clips, notes and context text', () => {
    expect(
      handOffCarryFromPrepared({
        imageBlocks: [{ type: 'image', attachmentId: 'comp-1', mimeType: 'image/png' }],
        fileBlocks: [{ type: 'file', attachmentId: 'clip-1', fileName: 'clip.mp4' }],
        noteIds: ['note-1'],
        workspaceContextStr: '  [Screen evidence]  ',
      }),
    ).toEqual({
      imageBlocks: [{ type: 'image', attachmentId: 'comp-1', mimeType: 'image/png' }],
      fileBlocks: [{ type: 'file', attachmentId: 'clip-1', fileName: 'clip.mp4' }],
      noteIds: ['note-1'],
      contextText: '[Screen evidence]',
    });
  });

  it('omits empty fields', () => {
    expect(
      handOffCarryFromPrepared({
        imageBlocks: [],
        fileBlocks: [],
        noteIds: [],
        workspaceContextStr: '   ',
      }),
    ).toEqual({});
  });
});
