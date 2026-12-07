import { describe, expect, it } from 'vitest';
import type { ContextItem } from '$lib/components/chat/input/context-api';
import { handOffCarryFrom } from './hand-off-carry';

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
