/**
 * Default V8 old-space heap cap (MB) for renderer `tsc -p tsconfig.json --noEmit`.
 * Measured on the ~8.4k-file renderer program: ~4.47 GiB memory used, ~4,858 MiB
 * peak RSS — over Node's ~4 GB default and the CI job's 4096 MB cap. Matches
 * the "Type check (renderer)" step in .github/workflows/intent-pr.yml;
 * scripts/type-check.test.ts fails if the two drift.
 */
export const RENDERER_TSC_HEAP_MB = 8192;

const HEAP_FLAG_RE =
  /^--max[-_]old[-_]space[-_]size(?<percentage>[-_]percentage)?(?:=(?<value>.*))?$/;

/** Recognize Node heap choices, including aliases and double-quoted option tokens. */
function parseNodeHeapFlags(options) {
  const tokens = (options?.match(/(?:[^\s"]|"(?:\\.|[^"\\])*")+/g) ?? []).map((token) =>
    token.replaceAll('"', ''),
  );
  const flags = [];
  for (let i = 0; i < tokens.length; i++) {
    const match = HEAP_FLAG_RE.exec(tokens[i]);
    if (!match) continue;
    const kind = match.groups.percentage ? 'percentage' : 'size';
    const value = match.groups.value ?? (kind === 'percentage' ? tokens[++i] : undefined);
    flags.push({ kind, value });
  }
  return flags;
}

/**
 * Append `--max-old-space-size=<heapMb>` unless `existing` already sets a Node
 * heap flag (size or percentage, dashed or underscored, quoted or unquoted),
 * preserving unrelated options.
 *
 * @param {string | undefined} existing
 * @param {number} heapMb
 * @returns {string}
 */
export function nodeOptionsWithHeapFloor(existing, heapMb) {
  if (parseNodeHeapFlags(existing).length > 0) return existing ?? '';
  return [existing?.trim(), `--max-old-space-size=${heapMb}`].filter(Boolean).join(' ');
}

/**
 * Copy `baseEnv` with `NODE_OPTIONS` guaranteed to carry at least `heapMb` when
 * the caller did not specify a heap flag.
 *
 * @param {NodeJS.ProcessEnv} baseEnv
 * @param {number} heapMb
 * @returns {NodeJS.ProcessEnv}
 */
export function envWithHeapFloor(baseEnv, heapMb) {
  return {
    ...baseEnv,
    NODE_OPTIONS: nodeOptionsWithHeapFloor(baseEnv.NODE_OPTIONS, heapMb),
  };
}
