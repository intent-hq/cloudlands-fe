import * as Diff from 'diff';

type SyntaxTokenKind =
  'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'type' | 'function' | 'punctuation';

export interface SyntaxToken {
  text: string;
  kind: SyntaxTokenKind;
  /** True for the most recently typed few characters right behind the live caret. */
  fresh?: boolean;
}

type TypingPhase = 'finding' | 'deleting' | 'typing' | 'done';

export interface RenderedCodeLine {
  id: string;
  kind: 'context' | 'fold' | 'find-match' | 'deleting' | 'typing-active' | 'added';
  lineNumber?: number;
  text: string;
  tokens: SyntaxToken[];
  hasCursor?: boolean;
  hiddenLines?: number;
  isScanTarget?: boolean;
  findMatchStart?: number;
  findMatchEnd?: number;
}

interface ContextBlock {
  kind: 'context';
  startLine: number;
  lines: string[];
}

interface FoldBlock {
  kind: 'fold';
  hiddenLines: number;
}

interface HunkBlock {
  kind: 'hunk';
  hunkIndex: number;
  startLine: number;
  removedLines: string[];
  addedLines: string[];
  addedCharCount: number;
  findQuery: string;
  /** Start/end durations in ms for this hunk's phases. */
  findStartMs: number;
  findDurationMs: number;
  deleteStartMs: number;
  deleteDurationMs: number;
  typeStartMs: number;
  typeDurationMs: number;
  endMs: number;
}

type SceneBlock = ContextBlock | FoldBlock | HunkBlock;

export interface TypingScene {
  filePath: string;
  language: string;
  blocks: SceneBlock[];
  totalDurationMs: number;
  totalAddedChars: number;
  totalRemovedLines: number;
  totalAddedLines: number;
  hasFindPhase: boolean;
  primaryFindQuery: string;
  hunkCount: number;
}

export interface TypingFrame {
  phase: TypingPhase;
  progress: number;
  lines: RenderedCodeLine[];
  activeLineIndex: number;
  activeLineNumber: number;
  /** Current text typed into the floating interactive Find bar. */
  findVisible: boolean;
  findFullQuery: string;
  findTypedQuery: string;
  findMatchLocked: boolean;
  findMatchIndex: number;
  findMatchTotal: number;
  /** Live typing speed estimate in chars/sec while typing. */
  charsPerSecond: number;
  typedChars: number;
  totalChars: number;
}

const CONTEXT_RADIUS = 4;
const MIN_FOLD_LINES = 4;
const FIND_BASE_MS = 560;
const DELETE_BASE_MS = 230;
const FRESH_CHAR_TRAIL = 7;

const KEYWORDS = new Set([
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'def',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'fn',
  'for',
  'from',
  'function',
  'if',
  'impl',
  'import',
  'in',
  'interface',
  'let',
  'loop',
  'match',
  'mod',
  'mut',
  'new',
  'null',
  'of',
  'pub',
  'readonly',
  'return',
  'self',
  'static',
  'struct',
  'super',
  'switch',
  'this',
  'throw',
  'trait',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'use',
  'var',
  'void',
  'where',
  'while',
  'yield',
]);

function detectLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
    case 'svelte':
      return 'ts';
    case 'rs':
      return 'rs';
    case 'py':
      return 'py';
    case 'json':
      return 'json';
    case 'css':
    case 'scss':
      return 'css';
    default:
      return 'plain';
  }
}

function splitCleanLines(text: string): string[] {
  if (!text) return [];
  const normalized = text.replaceAll('\r\n', '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function pickFindQuery(removedLines: readonly string[], explicitOldSnippet?: string): string {
  const candidates = explicitOldSnippet ? splitCleanLines(explicitOldSnippet) : removedLines;
  for (const line of candidates) {
    const trimmed = line.trim();
    if (trimmed.length >= 3) {
      return trimmed.length > 64 ? trimmed.slice(0, 64) : trimmed;
    }
  }
  const first = candidates[0]?.trim() ?? '';
  return first.length > 64 ? first.slice(0, 64) : first;
}

function computeTypingDurationMs(charCount: number, speedMultiplier: number): number {
  if (charCount <= 0) return 0;
  // Adaptive velocity: crisp 150-380 chars/sec so short edits feel tactile and large edits stay snappy.
  const baseMs = Math.min(2_600, Math.max(260, Math.round((charCount / 190) * 1_000)));
  return Math.max(120, Math.round(baseMs / Math.max(0.4, speedMultiplier)));
}

/**
 * Lightweight single-pass syntax tokenizer so every newly typed character renders
 * with instant syntax tinting at 60fps without async worker lag.
 */
/** @internal */
export function tokenizeCodeLine(
  text: string,
  language = 'ts',
  freshFromIndex?: number,
): SyntaxToken[] {
  if (!text) return [];
  const raw: SyntaxToken[] = [];
  let i = 0;
  const len = text.length;

  const push = (slice: string, kind: SyntaxTokenKind) => {
    if (!slice) return;
    const prev = raw[raw.length - 1];
    if (prev && prev.kind === kind) {
      prev.text += slice;
    } else {
      raw.push({ text: slice, kind });
    }
  };

  while (i < len) {
    const ch = text[i] ?? '';
    const next = text[i + 1];

    // Line comments (// or # in python)
    if ((ch === '/' && next === '/') || (language === 'py' && ch === '#')) {
      push(text.slice(i), 'comment');
      break;
    }

    // Block comment start
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? len : end + 2;
      push(text.slice(i, stop), 'comment');
      i = stop;
      continue;
    }

    // Strings ('...', "...", `...`)
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < len) {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (text[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      push(text.slice(i, j), 'string');
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z_$]/.test(text[i - 1] ?? ''))) {
      let j = i + 1;
      while (j < len && /[0-9_a-fA-FxXoObB.]/.test(text[j] ?? '')) j += 1;
      push(text.slice(i, j), 'number');
      i = j;
      continue;
    }

    // Identifiers / keywords / types / functions
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$]/.test(text[j] ?? '')) j += 1;
      const word = text.slice(i, j);
      if (KEYWORDS.has(word)) {
        push(word, 'keyword');
      } else if (text[j] === '(') {
        push(word, 'function');
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
        push(word, 'type');
      } else {
        push(word, 'plain');
      }
      i = j;
      continue;
    }

    // Punctuation / operators
    if (/[{}()[\].,:;?!=<>+\-*/%&|^~]/.test(ch)) {
      push(ch, 'punctuation');
      i += 1;
      continue;
    }

    push(ch, 'plain');
    i += 1;
  }

  if (freshFromIndex === undefined || freshFromIndex >= len) return raw;

  // Split tokens at `freshFromIndex` so the trailing freshly-typed characters can carry a subtle glow.
  const out: SyntaxToken[] = [];
  let cursor = 0;
  for (const token of raw) {
    const end = cursor + token.text.length;
    if (end <= freshFromIndex) {
      out.push(token);
    } else if (cursor >= freshFromIndex) {
      out.push({ ...token, fresh: true });
    } else {
      const splitAt = freshFromIndex - cursor;
      out.push({ text: token.text.slice(0, splitAt), kind: token.kind });
      out.push({ text: token.text.slice(splitAt), kind: token.kind, fresh: true });
    }
    cursor = end;
  }
  return out;
}

/**
 * Build a choreographed typing scene from before/after file content and optional
 * `oldSnippet` / `newSnippet` captured directly from an agent edit tool call.
 */
export function buildTypingScene(input: {
  filePath: string;
  oldContent?: string;
  newContent?: string;
  oldSnippet?: string;
  newSnippet?: string;
  speedMultiplier?: number;
}): TypingScene {
  const { filePath, oldSnippet, newSnippet, speedMultiplier = 1 } = input;
  const language = detectLanguage(filePath);

  const hasFullPair = input.oldContent !== undefined || input.newContent !== undefined;
  const beforeText = hasFullPair ? (input.oldContent ?? '') : (oldSnippet ?? '');
  const afterText = hasFullPair ? (input.newContent ?? '') : (newSnippet ?? '');

  const rawParts = Diff.diffLines(beforeText, afterText);
  const rawSegments: Array<
    | { kind: 'context'; startLine: number; lines: string[] }
    | { kind: 'hunk'; startLine: number; removedLines: string[]; addedLines: string[] }
  > = [];

  let lineNum = 1;
  let idx = 0;
  while (idx < rawParts.length) {
    const part = rawParts[idx];
    if (!part) break;
    if (!part.added && !part.removed) {
      const lines = splitCleanLines(part.value);
      if (lines.length > 0) {
        rawSegments.push({ kind: 'context', startLine: lineNum, lines });
        lineNum += lines.length;
      }
      idx += 1;
      continue;
    }

    const startLine = lineNum;
    const removedLines: string[] = [];
    const addedLines: string[] = [];
    while (idx < rawParts.length) {
      const cur = rawParts[idx];
      if (!cur || (!cur.added && !cur.removed)) break;
      const lines = splitCleanLines(cur.value);
      if (cur.removed) {
        removedLines.push(...lines);
      } else if (cur.added) {
        addedLines.push(...lines);
      }
      idx += 1;
    }
    rawSegments.push({ kind: 'hunk', startLine, removedLines, addedLines });
    lineNum += addedLines.length;
  }

  // Fold large unchanged regions so the code canvas stays focused around edits.
  const blocks: SceneBlock[] = [];
  let cursorMs = 0;
  let hunkIndex = 0;
  let totalAddedChars = 0;
  let totalRemovedLines = 0;
  let totalAddedLines = 0;
  let primaryFindQuery = '';

  const hasAnyHunk = rawSegments.some((seg) => seg.kind === 'hunk');

  for (let s = 0; s < rawSegments.length; s++) {
    const seg = rawSegments[s];
    if (!seg) continue;
    if (seg.kind === 'context') {
      if (!hasAnyHunk) {
        const capped = seg.lines.slice(0, 24);
        blocks.push({ kind: 'context', startLine: seg.startLine, lines: capped });
        if (seg.lines.length > capped.length) {
          blocks.push({ kind: 'fold', hiddenLines: seg.lines.length - capped.length });
        }
        continue;
      }
      const isFirst = s === 0;
      const isLast = s === rawSegments.length - 1;
      if (isFirst && seg.lines.length > CONTEXT_RADIUS + MIN_FOLD_LINES) {
        const hidden = seg.lines.length - CONTEXT_RADIUS;
        blocks.push({ kind: 'fold', hiddenLines: hidden });
        blocks.push({
          kind: 'context',
          startLine: seg.startLine + hidden,
          lines: seg.lines.slice(hidden),
        });
      } else if (isLast && seg.lines.length > CONTEXT_RADIUS + MIN_FOLD_LINES) {
        blocks.push({
          kind: 'context',
          startLine: seg.startLine,
          lines: seg.lines.slice(0, CONTEXT_RADIUS),
        });
        blocks.push({ kind: 'fold', hiddenLines: seg.lines.length - CONTEXT_RADIUS });
      } else if (!isFirst && !isLast && seg.lines.length > CONTEXT_RADIUS * 2 + MIN_FOLD_LINES) {
        blocks.push({
          kind: 'context',
          startLine: seg.startLine,
          lines: seg.lines.slice(0, CONTEXT_RADIUS),
        });
        const hidden = seg.lines.length - CONTEXT_RADIUS * 2;
        blocks.push({ kind: 'fold', hiddenLines: hidden });
        blocks.push({
          kind: 'context',
          startLine: seg.startLine + CONTEXT_RADIUS + hidden,
          lines: seg.lines.slice(seg.lines.length - CONTEXT_RADIUS),
        });
      } else {
        blocks.push(seg);
      }
      continue;
    }

    const addedCharCount = seg.addedLines.reduce((acc, line) => acc + line.length + 1, 0);
    const findQuery = pickFindQuery(seg.removedLines, hunkIndex === 0 ? oldSnippet : undefined);
    if (!primaryFindQuery && findQuery) primaryFindQuery = findQuery;

    const findStartMs = cursorMs;
    const findDurationMs =
      findQuery.length > 0
        ? Math.max(180, Math.round(FIND_BASE_MS / Math.max(0.4, speedMultiplier)))
        : 0;
    const deleteStartMs = findStartMs + findDurationMs;
    const deleteDurationMs =
      seg.removedLines.length > 0
        ? Math.max(100, Math.round(DELETE_BASE_MS / Math.max(0.4, speedMultiplier)))
        : 0;
    const typeStartMs = deleteStartMs + deleteDurationMs;
    const typeDurationMs = computeTypingDurationMs(addedCharCount, speedMultiplier);
    const endMs = typeStartMs + typeDurationMs;

    blocks.push({
      kind: 'hunk',
      hunkIndex,
      startLine: seg.startLine,
      removedLines: seg.removedLines,
      addedLines: seg.addedLines,
      addedCharCount,
      findQuery,
      findStartMs,
      findDurationMs,
      deleteStartMs,
      deleteDurationMs,
      typeStartMs,
      typeDurationMs,
      endMs,
    });

    totalAddedChars += addedCharCount;
    totalRemovedLines += seg.removedLines.length;
    totalAddedLines += seg.addedLines.length;
    hunkIndex += 1;
    cursorMs = endMs + 90;
  }

  return {
    filePath,
    language,
    blocks,
    totalDurationMs: Math.max(0, cursorMs - (hunkIndex > 0 ? 90 : 0)),
    totalAddedChars,
    totalRemovedLines,
    totalAddedLines,
    hasFindPhase: primaryFindQuery.length > 0,
    primaryFindQuery,
    hunkCount: hunkIndex,
  };
}

/**
 * Pure frame renderer for a `TypingScene` at `elapsedMs`.
 * Renders exact context, interactive Find scan/lock, delete sweep, and character-by-character typing.
 */
export function computeTypingFrame(scene: TypingScene, elapsedMs: number): TypingFrame {
  const clamped = Math.max(0, elapsedMs);
  const lines: RenderedCodeLine[] = [];

  let phase: TypingPhase = 'done';
  let activeLineIndex = 0;
  let activeLineNumber = 1;
  let findVisible = false;
  let findFullQuery = '';
  let findTypedQuery = '';
  let findMatchLocked = false;
  let findMatchIndex = 0;
  let findMatchTotal = 0;
  let charsPerSecond = 0;
  let typedCharsTotal = 0;
  let activeHunkIndex = -1;
  let findingLocalFraction = 0;

  // Locate currently active hunk (if animation is still running).
  for (const block of scene.blocks) {
    if (block.kind !== 'hunk') continue;
    if (clamped < block.endMs) {
      activeHunkIndex = block.hunkIndex;
      if (block.findDurationMs > 0 && clamped < block.deleteStartMs) {
        phase = 'finding';
        findingLocalFraction = (clamped - block.findStartMs) / block.findDurationMs;
        findVisible = true;
        findFullQuery = block.findQuery;
        const queryChars = Math.min(
          block.findQuery.length,
          Math.max(1, Math.ceil(block.findQuery.length * Math.min(1, findingLocalFraction / 0.55))),
        );
        findTypedQuery = block.findQuery.slice(0, queryChars);
        findMatchLocked = findingLocalFraction >= 0.58;
        findMatchIndex = findMatchLocked ? 1 : 0;
        findMatchTotal = findMatchLocked ? 1 : 0;
      } else if (block.deleteDurationMs > 0 && clamped < block.typeStartMs) {
        phase = 'deleting';
        findVisible = block.findQuery.length > 0;
        findFullQuery = block.findQuery;
        findTypedQuery = block.findQuery;
        findMatchLocked = true;
        findMatchIndex = 1;
        findMatchTotal = 1;
      } else {
        phase = 'typing';
        findVisible = false;
        charsPerSecond =
          block.typeDurationMs > 0
            ? Math.round((block.addedCharCount / block.typeDurationMs) * 1_000)
            : 0;
      }
      break;
    }
  }

  let runningLineNumber = 1;
  const activeContextScanPool: number[] = [];

  for (let b = 0; b < scene.blocks.length; b++) {
    const block = scene.blocks[b];
    if (!block) continue;
    if (block.kind === 'fold') {
      lines.push({
        id: `fold-${b}`,
        kind: 'fold',
        text: '',
        tokens: [],
        hiddenLines: block.hiddenLines,
      });
      runningLineNumber += block.hiddenLines;
      continue;
    }

    if (block.kind === 'context') {
      for (let i = 0; i < block.lines.length; i++) {
        const text = block.lines[i] ?? '';
        const lineIdx = lines.length;
        if (phase === 'finding' && !findMatchLocked) {
          activeContextScanPool.push(lineIdx);
        }
        lines.push({
          id: `ctx-${b}-${i}`,
          kind: 'context',
          lineNumber: runningLineNumber,
          text,
          tokens: tokenizeCodeLine(text, scene.language),
        });
        runningLineNumber += 1;
      }
      continue;
    }

    // Hunk block
    const isCompleted = clamped >= block.endMs;
    const isFuture = activeHunkIndex !== -1 && block.hunkIndex > activeHunkIndex;

    if (isFuture) {
      // Show original (removed) lines before this future hunk runs.
      for (let i = 0; i < block.removedLines.length; i++) {
        const text = block.removedLines[i] ?? '';
        lines.push({
          id: `future-${block.hunkIndex}-${i}`,
          kind: 'context',
          lineNumber: runningLineNumber,
          text,
          tokens: tokenizeCodeLine(text, scene.language),
        });
        runningLineNumber += 1;
      }
      continue;
    }

    if (isCompleted) {
      typedCharsTotal += block.addedCharCount;
      for (let i = 0; i < block.addedLines.length; i++) {
        const text = block.addedLines[i] ?? '';
        lines.push({
          id: `done-${block.hunkIndex}-${i}`,
          kind: 'added',
          lineNumber: runningLineNumber,
          text,
          tokens: tokenizeCodeLine(text, scene.language),
        });
        runningLineNumber += 1;
      }
      continue;
    }

    // Active hunk
    if (phase === 'finding') {
      activeLineIndex = lines.length;
      activeLineNumber = runningLineNumber;
      for (let i = 0; i < block.removedLines.length; i++) {
        const text = block.removedLines[i] ?? '';
        const queryIdx = findMatchLocked && block.findQuery ? text.indexOf(block.findQuery) : -1;
        lines.push({
          id: `find-${block.hunkIndex}-${i}`,
          kind: findMatchLocked ? 'find-match' : 'context',
          lineNumber: runningLineNumber,
          text,
          tokens: tokenizeCodeLine(text, scene.language),
          findMatchStart: queryIdx >= 0 ? queryIdx : undefined,
          findMatchEnd: queryIdx >= 0 ? queryIdx + block.findQuery.length : undefined,
        });
        runningLineNumber += 1;
      }
      continue;
    }

    if (phase === 'deleting') {
      const delFraction = Math.min(
        1,
        (clamped - block.deleteStartMs) / Math.max(1, block.deleteDurationMs),
      );
      activeLineIndex = lines.length;
      activeLineNumber = runningLineNumber;
      const remainingCount = Math.max(
        1,
        Math.ceil(block.removedLines.length * (1 - delFraction * 0.6)),
      );
      for (let i = 0; i < remainingCount; i++) {
        const text = block.removedLines[i] ?? '';
        lines.push({
          id: `del-${block.hunkIndex}-${i}`,
          kind: 'deleting',
          lineNumber: runningLineNumber,
          text,
          tokens: tokenizeCodeLine(text, scene.language),
          hasCursor: i === 0,
        });
        runningLineNumber += 1;
      }
      continue;
    }

    // Phase === 'typing'
    const typeFraction =
      block.typeDurationMs > 0
        ? Math.min(1, Math.max(0, (clamped - block.typeStartMs) / block.typeDurationMs))
        : 1;
    const charsBudget = Math.max(1, Math.floor(block.addedCharCount * typeFraction));
    typedCharsTotal += charsBudget;

    let remaining = charsBudget;
    for (let i = 0; i < block.addedLines.length; i++) {
      const fullLine = block.addedLines[i] ?? '';
      const lineCost = fullLine.length + 1;
      if (remaining >= lineCost && i < block.addedLines.length - 1) {
        const isJustFinished = remaining - lineCost < FRESH_CHAR_TRAIL;
        lines.push({
          id: `typed-${block.hunkIndex}-${i}`,
          kind: 'added',
          lineNumber: runningLineNumber,
          text: fullLine,
          tokens: tokenizeCodeLine(
            fullLine,
            scene.language,
            isJustFinished ? Math.max(0, fullLine.length - FRESH_CHAR_TRAIL) : undefined,
          ),
        });
        runningLineNumber += 1;
        remaining -= lineCost;
      } else {
        const visibleCount = Math.min(fullLine.length, Math.max(0, remaining));
        const partial = fullLine.slice(0, visibleCount);
        const freshFrom = Math.max(0, partial.length - FRESH_CHAR_TRAIL);
        activeLineIndex = lines.length;
        activeLineNumber = runningLineNumber;
        lines.push({
          id: `typing-${block.hunkIndex}-${i}`,
          kind: 'typing-active',
          lineNumber: runningLineNumber,
          text: partial,
          tokens: tokenizeCodeLine(partial, scene.language, freshFrom),
          hasCursor: true,
        });
        runningLineNumber += 1;
        break;
      }
    }
  }

  // Highlight a single sweeping context line during the early Find scan before match locks.
  if (phase === 'finding' && !findMatchLocked && activeContextScanPool.length > 0) {
    const scanIdx = Math.min(
      activeContextScanPool.length - 1,
      Math.floor((findingLocalFraction / 0.58) * activeContextScanPool.length),
    );
    const targetLineIdx = activeContextScanPool[scanIdx];
    const targetLine = targetLineIdx !== undefined ? lines[targetLineIdx] : undefined;
    if (targetLineIdx !== undefined && targetLine) {
      lines[targetLineIdx] = { ...targetLine, isScanTarget: true };
    }
  }

  const progress = scene.totalDurationMs > 0 ? Math.min(1, clamped / scene.totalDurationMs) : 1;

  return {
    phase,
    progress,
    lines,
    activeLineIndex,
    activeLineNumber,
    findVisible,
    findFullQuery,
    findTypedQuery,
    findMatchLocked,
    findMatchIndex,
    findMatchTotal,
    charsPerSecond,
    typedChars: Math.min(scene.totalAddedChars, typedCharsTotal),
    totalChars: scene.totalAddedChars,
  };
}

/**
 * Resolve a deterministic timestamp (ms) inside a named phase for catalog previews.
 */
export function resolvePreviewElapsedMs(
  scene: TypingScene,
  target: 'finding' | 'deleting' | 'typing' | 'done',
): number {
  const firstHunk = scene.blocks.find((b): b is HunkBlock => b.kind === 'hunk');
  if (!firstHunk || target === 'done') return scene.totalDurationMs + 1;
  if (target === 'finding' && firstHunk.findDurationMs > 0) {
    return firstHunk.findStartMs + Math.round(firstHunk.findDurationMs * 0.78);
  }
  if (target === 'deleting' && firstHunk.deleteDurationMs > 0) {
    return firstHunk.deleteStartMs + Math.round(firstHunk.deleteDurationMs * 0.5);
  }
  if (firstHunk.typeDurationMs > 0) {
    return firstHunk.typeStartMs + Math.round(firstHunk.typeDurationMs * 0.58);
  }
  return scene.totalDurationMs;
}
