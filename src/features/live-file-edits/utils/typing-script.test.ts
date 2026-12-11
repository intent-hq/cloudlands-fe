import { describe, expect, it } from 'vitest';
import {
  buildTypingScene,
  computeTypingFrame,
  resolvePreviewElapsedMs,
  tokenizeCodeLine,
} from './typing-script';

describe('typing-script engine', () => {
  it('choreographs finding -> deleting -> typing -> done for a targeted replacement', () => {
    const scene = buildTypingScene({
      filePath: 'src/demo.ts',
      oldContent: 'const a = 1;\nconst oldVal = 10;\nconst z = 9;\n',
      newContent: 'const a = 1;\nconst nextVal = 42;\nconst extra = true;\nconst z = 9;\n',
      oldSnippet: 'const oldVal = 10;',
      newSnippet: 'const nextVal = 42;\nconst extra = true;',
    });

    expect(scene.hasFindPhase).toBe(true);
    expect(scene.primaryFindQuery).toBe('const oldVal = 10;');
    expect(scene.hunkCount).toBe(1);

    const findingEarly = computeTypingFrame(scene, 50);
    expect(findingEarly.phase).toBe('finding');
    expect(findingEarly.findVisible).toBe(true);
    expect(findingEarly.findMatchLocked).toBe(false);

    const findingLocked = computeTypingFrame(scene, resolvePreviewElapsedMs(scene, 'finding'));
    expect(findingLocked.phase).toBe('finding');
    expect(findingLocked.findMatchLocked).toBe(true);
    expect(findingLocked.lines.some((line) => line.kind === 'find-match')).toBe(true);

    const deleting = computeTypingFrame(scene, resolvePreviewElapsedMs(scene, 'deleting'));
    expect(deleting.phase).toBe('deleting');
    expect(deleting.lines.some((line) => line.kind === 'deleting')).toBe(true);

    const typing = computeTypingFrame(scene, resolvePreviewElapsedMs(scene, 'typing'));
    expect(typing.phase).toBe('typing');
    expect(typing.findVisible).toBe(false);
    expect(typing.lines.some((line) => line.kind === 'typing-active' && line.hasCursor)).toBe(true);
    expect(typing.typedChars).toBeGreaterThan(0);
    expect(typing.typedChars).toBeLessThan(typing.totalChars);

    const done = computeTypingFrame(scene, scene.totalDurationMs + 10);
    expect(done.phase).toBe('done');
    expect(done.lines.some((line) => line.text === 'const extra = true;')).toBe(true);
  });

  it('skips the find phase when creating a brand new file and folds long unchanged spans', () => {
    const created = buildTypingScene({
      filePath: 'src/fresh.ts',
      oldContent: '',
      newContent: 'export const fresh = true;\n',
    });
    expect(created.hasFindPhase).toBe(false);
    expect(computeTypingFrame(created, 20).phase).toBe('typing');

    const filler = Array.from({ length: 20 }, (_, i) => `const line${i} = ${i};`).join('\n');
    const folded = buildTypingScene({
      filePath: 'src/big.ts',
      oldContent: `${filler}\nconst target = 1;\n`,
      newContent: `${filler}\nconst target = 2;\n`,
    });
    const frame = computeTypingFrame(folded, folded.totalDurationMs + 1);
    expect(frame.lines[0]?.kind).toBe('fold');
    expect(frame.lines[0]?.hiddenLines).toBeGreaterThan(10);
  });

  it('tokenizes syntax kinds and marks trailing fresh characters', () => {
    const tokens = tokenizeCodeLine('export const count = 42; // ok', 'ts', 20);
    expect(tokens.some((t) => t.kind === 'keyword' && t.text === 'export')).toBe(true);
    expect(tokens.some((t) => t.kind === 'number' && t.text === '42')).toBe(true);
    expect(tokens.some((t) => t.kind === 'comment')).toBe(true);
    expect(tokens.some((t) => t.fresh)).toBe(true);
  });
});
