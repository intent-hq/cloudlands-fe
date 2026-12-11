import type { LiveFileEditAction } from '$store/renderer/slices/live-file-edits/live-file-edits-types';

export interface ExtractedToolFileEdit {
  /** Zero-based operation index within a single tool call (distinct for each MultiEdit chunk). */
  operationIndex: number;
  filePath: string;
  action: LiveFileEditAction;
  oldSnippet?: string;
  newSnippet?: string;
  oldContent?: string;
  newContent?: string;
  additions: number;
  deletions: number;
}

const EDIT_TOOL_NAME_PATTERN =
  /(?:^|[:/._-])(edit|write|replace|patch|create|str_replace|multi_edit|multiedit|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|fs\/write_text_file)/i;

const DELETE_TOOL_NAME_PATTERN = /(?:^|[:/._-])(delete|remove|unlink|rm)(?:$|[:/._-])/i;

function readString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

function countLines(text: string | undefined): number {
  if (!text) return 0;
  return text.split('\n').length;
}

function relativizePath(rawPath: string, workspacePath?: string): string {
  const normalized = rawPath.replaceAll('\\', '/').replace(/\/+/g, '/');
  if (workspacePath) {
    const root = workspacePath.replaceAll('\\', '/').replace(/\/+$/, '');
    if (root && normalized.startsWith(`${root}/`)) {
      return normalized.slice(root.length + 1);
    }
  }
  return normalized.replace(/^\.\//, '').replace(/^\/+/, '');
}

function looksLikeEditTool(toolName: string, toolKind?: string): boolean {
  if (toolKind === 'edit') return true;
  if (EDIT_TOOL_NAME_PATTERN.test(toolName)) return true;
  if (DELETE_TOOL_NAME_PATTERN.test(toolName)) return true;
  return false;
}

/**
 * Extract one or more structured file edit operations from a live `agent:tool:call`
 * input payload (Claude Code Edit/Write/MultiEdit, Gemini edit_file/write_file,
 * str_replace_editor, replace_file_content, ACP fs/write_text_file, etc.).
 */
export function extractToolFileEdits(params: {
  toolName: string;
  toolKind?: string;
  input?: Record<string, unknown>;
  workspacePath?: string;
}): ExtractedToolFileEdit[] {
  const { toolName, toolKind, input, workspacePath } = params;
  if (!input || typeof input !== 'object') return [];

  const rawPath = readString(input, [
    'file_path',
    'filePath',
    'path',
    'Path',
    'TargetFile',
    'target_file',
    'targetPath',
  ]);
  if (!rawPath) return [];

  const hasEditFields =
    'old_string' in input ||
    'new_string' in input ||
    'old_str' in input ||
    'new_str' in input ||
    'oldText' in input ||
    'newText' in input ||
    'Target' in input ||
    'Replacement' in input ||
    'TargetContent' in input ||
    'ReplacementContent' in input ||
    'content' in input ||
    'Content' in input ||
    'CodeContent' in input ||
    'edits' in input ||
    'ReplacementChunks' in input;

  if (!hasEditFields && !looksLikeEditTool(toolName, toolKind)) return [];

  const filePath = relativizePath(rawPath, workspacePath);
  if (!filePath || filePath.startsWith('.git/')) return [];

  // Multi-edit / chunked replacement payloads (e.g. MultiEdit, multi_replace_file_content)
  const rawEdits = Array.isArray(input.edits)
    ? input.edits
    : Array.isArray(input.ReplacementChunks)
      ? input.ReplacementChunks
      : null;

  if (rawEdits && rawEdits.length > 0) {
    const results: ExtractedToolFileEdit[] = [];
    for (const entry of rawEdits) {
      if (!entry || typeof entry !== 'object') continue;
      const chunk = entry as Record<string, unknown>;
      const oldSnippet = readString(chunk, [
        'old_string',
        'old_str',
        'oldText',
        'Target',
        'TargetContent',
      ]);
      const newSnippet = readString(chunk, [
        'new_string',
        'new_str',
        'newText',
        'Replacement',
        'ReplacementContent',
      ]);
      if (oldSnippet === undefined && newSnippet === undefined) continue;
      results.push({
        operationIndex: results.length,
        filePath,
        action: oldSnippet ? 'modify' : 'create',
        oldSnippet,
        newSnippet: newSnippet ?? '',
        additions: countLines(newSnippet),
        deletions: countLines(oldSnippet),
      });
    }
    if (results.length > 0) return results;
  }

  // Targeted find-and-replace edit payload (Edit, edit_file, str_replace, replace_file_content)
  const oldSnippet = readString(input, [
    'old_string',
    'old_str',
    'oldText',
    'Target',
    'TargetContent',
    'search',
  ]);
  const newSnippet = readString(input, [
    'new_string',
    'new_str',
    'newText',
    'Replacement',
    'ReplacementContent',
    'replace',
  ]);

  if (oldSnippet !== undefined || newSnippet !== undefined) {
    const isDelete = Boolean(oldSnippet) && (newSnippet === undefined || newSnippet.length === 0);
    const isCreate = !oldSnippet && Boolean(newSnippet);
    return [
      {
        operationIndex: 0,
        filePath,
        action: isDelete ? 'modify' : isCreate ? 'create' : 'modify',
        oldSnippet: oldSnippet ?? '',
        newSnippet: newSnippet ?? '',
        additions: countLines(newSnippet),
        deletions: countLines(oldSnippet),
      },
    ];
  }

  // Full file write payload (Write, write_file, write_to_file, fs/write_text_file)
  const content = readString(input, ['content', 'Content', 'CodeContent', 'text', 'file_text']);
  if (content !== undefined) {
    return [
      {
        operationIndex: 0,
        filePath,
        action: 'create',
        oldSnippet: '',
        newSnippet: content,
        oldContent: '',
        newContent: content,
        additions: countLines(content),
        deletions: 0,
      },
    ];
  }

  if (DELETE_TOOL_NAME_PATTERN.test(toolName)) {
    return [
      {
        operationIndex: 0,
        filePath,
        action: 'delete',
        additions: 0,
        deletions: 0,
      },
    ];
  }

  return [];
}
