/**
 * Utility to extract file changes from chat messages
 *
 * Analyzes tool_use content blocks in messages to extract file changes
 * made by the agent during the conversation.
 */

import type { AgentMessage, ContentBlock } from '$shared/types';

export interface ChatFileChange {
  filePath: string;
  action: 'create' | 'modify' | 'delete';
  additions: number;
  deletions: number;
  toolName: string;
  toolCallId: string;
  /** Content before the change (for diffs) */
  oldContent?: string;
  /** Content after the change (for diffs) */
  newContent?: string;
  /** Starting line number of the change in the original file (1-based) */
  startLineNumber?: number;
  /**
   * Whether the content is full file content (from git:diff) vs snippet content (from tool calls).
   * When true, the diff viewer can safely use git:diff to refresh content on external changes.
   * When false/undefined, the content is a snippet that requires special handling.
   */
  isFullFileContent?: boolean;
}

export interface ChatFileChangeSummary {
  changes: ChatFileChange[];
  totalFiles: number;
  totalAdditions: number;
  totalDeletions: number;
}

let nextMemoObjectId = 1;
const memoObjectIds = new WeakMap<object, number>();

function getMemoObjectId(value: object): number {
  let id = memoObjectIds.get(value);
  if (!id) {
    id = nextMemoObjectId++;
    memoObjectIds.set(value, id);
  }
  return id;
}

function getMemoValueKey(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string')
    return `s:${value.length}:${value.slice(0, 16)}:${value.slice(-16)}`;
  if (typeof value !== 'object') return `${typeof value}:${String(value)}`;

  if (Array.isArray(value)) return `a:${getMemoObjectId(value)}:${value.length}`;

  const keys = Object.keys(value).sort();
  return `o:${getMemoObjectId(value)}:${keys.map((key) => `${key}=${getMemoValueKey((value as Record<string, unknown>)[key])}`).join(',')}`;
}

/**
 * Cheap stable key for memoizing per-message file change extraction during streaming.
 * Text-only chunks are ignored; only tool calls/results and failure indicators can change it.
 */
export function getFileChangesFromMessageMemoKey(message: AgentMessage): string {
  const parts = [`message:${message.id || ''}:${message.appMessageId || ''}:${message.role}`];

  for (const call of message.toolCalls || []) {
    parts.push(`call:${call.id}:${call.status || ''}:${call.error || ''}`);
  }

  for (const result of message.toolResults || []) {
    parts.push(
      `result:${result.toolCallId}:${result.isError ? '1' : '0'}:${getMemoValueKey(result.content)}`,
    );
  }

  for (const [index, block] of (message.contentBlocks || []).entries()) {
    if (block.type === 'tool_use') {
      const metadata = block.metadata as Record<string, unknown> | undefined;
      parts.push(
        `use:${index}:${block.id || ''}:${block.tool_use_id || ''}:${block.toolCallId || ''}:${metadata?.toolId || ''}:${block.name || ''}:${block.toolName || ''}:${getMemoValueKey(block.input)}:${getMemoValueKey(metadata?.toolInput)}`,
      );
    } else if (block.type === 'tool_result') {
      parts.push(
        `result-block:${index}:${block.id || ''}:${block.tool_use_id || ''}:${block.toolCallId || ''}:${block.is_error ? '1' : '0'}:${block.isError ? '1' : '0'}:${getMemoValueKey(block.content || block.text)}`,
      );
    }
  }

  return parts.join('|');
}

/**
 * Check if tool result content indicates a tool execution failure
 * This catches cases where is_error flag wasn't explicitly set but the content
 * clearly indicates the tool itself failed to execute (not just returned an error result)
 *
 * We're conservative here to avoid false positives - only match patterns that
 * clearly indicate the tool call itself failed, not that the tool successfully
 * returned an error message about something else.
 */
function isToolResultContentError(content: any): boolean {
  if (!content) return false;

  const contentStr = typeof content === 'string' ? content : JSON.stringify(content);

  // Only match tool execution failure patterns (case-insensitive)
  // These indicate the tool itself failed to run, not that it ran and found an error
  const toolExecutionFailurePatterns = [
    /tool .* not found/i,
    /tool .* not available/i,
    /unknown tool/i,
    /invalid tool/i,
    /tool execution failed/i,
    /failed to execute tool/i,
    /tool error:/i,
  ];

  return toolExecutionFailurePatterns.some((pattern) => pattern.test(contentStr));
}

/**
 * Build a set of failed tool call IDs from a message
 *
 * Checks multiple sources for failure indicators:
 * 1. toolResults array with isError=true
 * 2. toolCalls array with status='failed' or error property
 * 3. tool_result content blocks with is_error/isError=true
 * 4. tool_result content that looks like an error message
 *
 * Special handling: When a tool_result has is_error=true but an empty tool_use_id,
 * we look at the immediately preceding tool_use block to find the ID.
 */
const failedToolIdsWeakMap = new WeakMap<AgentMessage, Set<string>>();
function getFailedToolIds(message: AgentMessage): Set<string> {
  const existingReult = failedToolIdsWeakMap.get(message);
  if (existingReult) {
    return existingReult;
  }

  const failedToolIds = new Set<string>();

  // Check toolResults array
  if (message.toolResults) {
    for (const result of message.toolResults) {
      if ((result.isError || isToolResultContentError(result.content)) && result.toolCallId) {
        failedToolIds.add(result.toolCallId);
      }
    }
  }

  // Check toolCalls array for failed status or error property
  if (message.toolCalls) {
    for (const call of message.toolCalls) {
      if (call.status === 'failed' || call.error) {
        if (call.id) failedToolIds.add(call.id);
      }
    }
  }

  // Check tool_result content blocks
  if (message.contentBlocks) {
    const blocks = message.contentBlocks;

    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];

      if (block.type === 'tool_result') {
        const hasErrorFlag = block.is_error || block.isError;
        const hasErrorContent = isToolResultContentError(block.content || block.text);

        if (hasErrorFlag || hasErrorContent) {
          // Try to get the tool_use_id from the block itself
          let toolUseId = block.tool_use_id || block.toolCallId || block.id;

          // If tool_use_id is empty/missing, check if the immediately preceding block
          // is a tool_use and use its ID. This handles cases where the tool_result
          // has is_error=true but empty tool_use_id (common pattern in streaming).
          if (!toolUseId && i > 0) {
            const prevBlock = blocks[i - 1];
            if (prevBlock.type === 'tool_use') {
              toolUseId = prevBlock.id || prevBlock.tool_use_id || prevBlock.toolCallId;
            }
          }

          if (toolUseId) {
            failedToolIds.add(toolUseId);
          }
        }
      }
    }
  }

  failedToolIdsWeakMap.set(message, failedToolIds);

  return failedToolIds;
}

interface ExtractedBlockFileChange {
  toolId?: string;
  change: ChatFileChange;
}

const EMPTY_EXTRACTED_CHANGES: readonly ExtractedBlockFileChange[] = Object.freeze([]);
const EMPTY_FILE_CHANGE_SUMMARY: ChatFileChangeSummary = Object.freeze({
  changes: [],
  totalFiles: 0,
  totalAdditions: 0,
  totalDeletions: 0,
});

const rawMessageFileChangesCache = new WeakMap<
  AgentMessage,
  { contentBlocks: unknown; entries: readonly ExtractedBlockFileChange[] }
>();

function getRawFileChangesForMessage(message: AgentMessage): readonly ExtractedBlockFileChange[] {
  if (
    message.role !== 'assistant' ||
    !message.contentBlocks ||
    message.contentBlocks.length === 0
  ) {
    return EMPTY_EXTRACTED_CHANGES;
  }
  const cached = rawMessageFileChangesCache.get(message);
  if (cached && cached.contentBlocks === message.contentBlocks) {
    return cached.entries;
  }
  const extracted: ExtractedBlockFileChange[] = [];
  for (const block of message.contentBlocks) {
    if (block.type !== 'tool_use') continue;
    const change = extractFileChangeFromBlock(block);
    if (change) {
      const toolId = block.id || block.tool_use_id || block.toolCallId;
      extracted.push({ toolId, change });
    }
  }
  const entries = extracted.length === 0 ? EMPTY_EXTRACTED_CHANGES : extracted;
  rawMessageFileChangesCache.set(message, { contentBlocks: message.contentBlocks, entries });
  return entries;
}

function mergeFileChange(changesMap: Map<string, ChatFileChange>, change: ChatFileChange): void {
  const existing = changesMap.get(change.filePath);
  if (existing) {
    // Accumulate additions/deletions
    existing.additions += change.additions;
    existing.deletions += change.deletions;
    existing.action = change.action;
    // Update to latest newContent (final state of file)
    existing.newContent = change.newContent;
    // Update toolCallId to latest change for proper diff viewing
    existing.toolCallId = change.toolCallId;
    existing.toolName = change.toolName;
    // Keep original oldContent (first change's oldContent represents original state)
  } else {
    changesMap.set(change.filePath, { ...change });
  }
}

function finalizeFileChangesMap(changesMap: Map<string, ChatFileChange>): ChatFileChangeSummary {
  if (changesMap.size === 0) return EMPTY_FILE_CHANGE_SUMMARY;
  // Filter out no-op changes where oldContent === newContent
  // This can happen if the agent made an edit with identical old_str and new_str
  const changes: ChatFileChange[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;
  for (const change of changesMap.values()) {
    if (
      change.oldContent !== undefined &&
      change.newContent !== undefined &&
      change.oldContent === change.newContent
    ) {
      continue;
    }
    changes.push(change);
    totalAdditions += change.additions;
    totalDeletions += change.deletions;
  }
  if (changes.length === 0) return EMPTY_FILE_CHANGE_SUMMARY;
  return {
    changes,
    totalFiles: changes.length,
    totalAdditions,
    totalDeletions,
  };
}

const singleMessageSummaryCache = new WeakMap<
  AgentMessage,
  { contentBlocks: unknown; summary: ChatFileChangeSummary }
>();

/**
 * Extract file changes from a single message
 *
 * When multiple tool calls modify the same file within a single message:
 * - oldContent from the FIRST change (original state)
 * - newContent from the LAST change (final state)
 * - Accumulated additions/deletions from all changes
 *
 * NOTE: Failed tool calls (where the corresponding tool_result has is_error=true,
 * or the toolCall has status='failed' or an error property) are excluded from
 * file change tracking since they didn't actually modify files.
 */
export function getFileChangesFromMessage(message: AgentMessage): ChatFileChangeSummary {
  if (message.role !== 'assistant' || !message.contentBlocks) {
    return EMPTY_FILE_CHANGE_SUMMARY;
  }

  const cached = singleMessageSummaryCache.get(message);
  if (cached && cached.contentBlocks === message.contentBlocks) {
    return cached.summary;
  }

  const rawEntries = getRawFileChangesForMessage(message);
  if (rawEntries.length === 0) {
    singleMessageSummaryCache.set(message, {
      contentBlocks: message.contentBlocks,
      summary: EMPTY_FILE_CHANGE_SUMMARY,
    });
    return EMPTY_FILE_CHANGE_SUMMARY;
  }

  const failedToolIds = getFailedToolIds(message);
  const changesMap = new Map<string, ChatFileChange>();
  for (const { toolId, change } of rawEntries) {
    if (toolId && failedToolIds.has(toolId)) continue;
    mergeFileChange(changesMap, change);
  }

  const summary = finalizeFileChangesMap(changesMap);
  singleMessageSummaryCache.set(message, {
    contentBlocks: message.contentBlocks,
    summary,
  });
  return summary;
}

interface MessagesFileChangeAnalysis {
  snapshot: AgentMessage[];
  summary: ChatFileChangeSummary;
  isAggregateRedundant: boolean;
}

const messagesAnalysisCache = new WeakMap<readonly AgentMessage[], MessagesFileChangeAnalysis>();

function sameMessageList(a: readonly AgentMessage[], b: readonly AgentMessage[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function analyzeMessagesFileChanges(messages: readonly AgentMessage[]): MessagesFileChangeAnalysis {
  const cached = messagesAnalysisCache.get(messages);
  if (cached && sameMessageList(cached.snapshot, messages)) {
    return cached;
  }

  if (messages.length === 0) {
    const empty: MessagesFileChangeAnalysis = {
      snapshot: [],
      summary: EMPTY_FILE_CHANGE_SUMMARY,
      isAggregateRedundant: true,
    };
    messagesAnalysisCache.set(messages, empty);
    return empty;
  }

  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      lastUserIndex = i;
      break;
    }
  }

  // First pass: collect failed tool IDs across all messages and across the
  // trailing assistant messages of the last turn (O(1) WeakMap per message).
  const allFailedToolIds = new Set<string>();
  const lastTurnFailedToolIds = new Set<string>();
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    const failedIds = getFailedToolIds(message);
    if (failedIds.size === 0) continue;
    const isLastTurnAssistant = i > lastUserIndex && message.role === 'assistant';
    for (const id of failedIds) {
      allFailedToolIds.add(id);
      if (isLastTurnAssistant) lastTurnFailedToolIds.add(id);
    }
  }

  // Second pass: merge cached per-message file changes into both aggregate
  // and last-turn maps in one pass.
  const aggregateMap = new Map<string, ChatFileChange>();
  const lastTurnMap = new Map<string, ChatFileChange>();
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role !== 'assistant' || !message.contentBlocks) continue;
    const rawEntries = getRawFileChangesForMessage(message);
    if (rawEntries.length === 0) continue;

    const isLastTurnAssistant = i > lastUserIndex;
    for (const { toolId, change } of rawEntries) {
      if (!toolId || !allFailedToolIds.has(toolId)) {
        mergeFileChange(aggregateMap, change);
      }
      if (isLastTurnAssistant && (!toolId || !lastTurnFailedToolIds.has(toolId))) {
        mergeFileChange(lastTurnMap, change);
      }
    }
  }

  const summary = finalizeFileChangesMap(aggregateMap);
  const lastTurnSummary = finalizeFileChangesMap(lastTurnMap);
  let isAggregateRedundant = summary.changes.length === lastTurnSummary.changes.length;
  if (isAggregateRedundant && summary.changes.length > 0) {
    const lastTurnPaths = new Set(lastTurnSummary.changes.map((c) => c.filePath));
    isAggregateRedundant =
      summary.changes.length === lastTurnPaths.size &&
      summary.changes.every((c) => lastTurnPaths.has(c.filePath));
  }

  const analysis: MessagesFileChangeAnalysis = {
    snapshot: messages.slice(),
    summary,
    isAggregateRedundant,
  };
  messagesAnalysisCache.set(messages, analysis);
  return analysis;
}

/**
 * Extract file changes from an array of chat messages
 *
 * For aggregate views, we track all changes to each file and use:
 * - oldContent from the FIRST change (original state)
 * - newContent from the LAST change (final state)
 * - Accumulated additions/deletions from all changes
 * - Latest toolCallId for the diff viewer
 *
 * NOTE: Failed tool calls are excluded. Since tool_result blocks may appear in
 * a different message (user message) than the tool_use (assistant message),
 * we first collect all failed tool IDs across all messages before processing.
 */
export function getFileChangesFromMessages(messages: AgentMessage[]): ChatFileChangeSummary {
  return analyzeMessagesFileChanges(messages).summary;
}

/**
 * Get the assistant messages of the final conversation turn — the trailing
 * assistant messages after the last user message (all assistant messages when
 * no user message exists).
 */
export function getLastTurnAssistantMessages(messages: AgentMessage[]): AgentMessage[] {
  const lastTurn: AgentMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role === 'user') break;
    if (message.role === 'assistant') lastTurn.unshift(message);
  }
  return lastTurn;
}

/**
 * Check whether the aggregate file-changes summary duplicates the last turn's
 * summary — i.e. the set of changed file paths across the whole conversation
 * is exactly the set changed in the final turn, so the per-turn
 * "N files changed" row already conveys it.
 */
export function isAggregateFileChangesRedundant(messages: AgentMessage[]): boolean {
  return analyzeMessagesFileChanges(messages).isAggregateRedundant;
}

/**
 * Known note IDs that should be filtered out from file change tracking.
 * These are workspace notes, not files in the codebase.
 */
const KNOWN_NOTE_IDS = new Set(['spec', 'notes', 'tasks', 'readme', 'todo', 'changelog']);

/**
 * Raw tool names that never represent codebase file edits (workspace/note MCP
 * tools). Their sentence-style display titles can start with "Create "/"Save "/
 * "Edit " and would otherwise be misparsed as file changes (monorepo#1245).
 */
const NON_FILE_TOOL_NAMES = new Set([
  'workspace_api',
  'get_note',
  'create_note',
  'update_note',
  'add_to_note',
  'edit_note',
  'delegate_task',
  'create_agent',
]);

/**
 * Normalize a raw tool name by stripping MCP transport decorations, mirroring
 * the variants cleanToolName() in the chat tool-classifier handles:
 * "//local/mcp/workspace_api", "mcp__workspace-mcp__workspace_api",
 * "workspace-mcp_workspace_api", and "workspace_api_workspace-mcp".
 */
function normalizeRawToolName(name: string): string {
  let normalized = name.toLowerCase().trim();
  const mcpUrlMatch = normalized.match(/\/\/local\/mcp\/(.+)$/);
  if (mcpUrlMatch) normalized = mcpUrlMatch[1];
  const runMcpMatch = normalized.match(
    /^(?:run(?:ning)?\s+)?(mcp(?:__|\.|_(?!_)[^_\s]+_)\S+?)\??$/,
  );
  if (runMcpMatch) normalized = runMcpMatch[1];
  normalized = normalized.replace(/^mcp__[^_]+__/, '');
  normalized = normalized.replace(/^mcp\.[^.]+\./, '');
  if (/^mcp_(?!_)[^_\s]+_\S+$/.test(normalized)) normalized = normalized.slice(4);
  normalized = normalized.replace(/^workspace[-_]mcp[-_]/, '');
  // Loop to handle garbled names with a doubled server suffix
  while (/[-_]workspace-mcp$/.test(normalized)) {
    normalized = normalized.replace(/[-_]workspace-mcp$/, '');
  }
  return normalized;
}

/**
 * Check whether any raw tool name candidate on the block identifies a known
 * non-file tool. The display name in block.name may be a sentence-style title
 * while the raw tool name lives in block.toolName or block.metadata.
 */
function isNonFileToolBlock(block: ContentBlock): boolean {
  const metadata = block.metadata as Record<string, unknown> | undefined;
  const candidates = [block.name, block.toolName, metadata?.toolName];
  return candidates.some(
    (candidate) =>
      typeof candidate === 'string' && NON_FILE_TOOL_NAMES.has(normalizeRawToolName(candidate)),
  );
}

/**
 * Check whether a path candidate derived from a tool title ("Edit X" /
 * "Save X" / "Create X") plausibly refers to a file. Sentence-style titles
 * like "Create follow-up task and delegate it" must not be treated as paths:
 * reject candidates containing whitespace or lacking both a file extension
 * and a path separator (monorepo#1245).
 */
function isPlausibleTitleDerivedPath(candidate: string): boolean {
  if (/\s/.test(candidate)) return false;
  const hasExtension = candidate.includes('.');
  const hasPathSeparator = candidate.includes('/') || candidate.includes('\\');
  return hasExtension || hasPathSeparator;
}

/**
 * Check if a path looks like a workspace note rather than a codebase file.
 * Notes typically:
 * - Are known note IDs (spec, notes, tasks, etc.)
 * - Are under .workspace/notes/
 * - Have no file extension and no path separators
 */
function isNotePath(filePath: string): boolean {
  if (!filePath) return false;

  const normalizedPath = filePath.toLowerCase().trim();

  // Check if it's a known note ID (exact match, case-insensitive)
  if (KNOWN_NOTE_IDS.has(normalizedPath)) {
    return true;
  }

  // Check if it's under .workspace/notes/
  if (normalizedPath.includes('.workspace/notes/')) {
    return true;
  }

  // Check if it's a simple name without extension or path separators
  // that looks like a note ID (e.g., "spec", "tasks")
  // Files typically have extensions or are in subdirectories
  const hasExtension = normalizedPath.includes('.');
  const hasPathSeparator = normalizedPath.includes('/') || normalizedPath.includes('\\');

  // If no extension and no path separator, and it's a simple lowercase word, it's likely a note
  if (!hasExtension && !hasPathSeparator && /^[a-z][a-z0-9-_]*$/.test(normalizedPath)) {
    return true;
  }

  return false;
}

/**
 * Extract file change from a tool_use content block
 */
function extractFileChangeFromBlock(block: ContentBlock): ChatFileChange | null {
  // Known non-file tools (workspace/note MCP tools) never produce file changes,
  // even when their display titles start with "Create "/"Save "/"Edit "
  if (isNonFileToolBlock(block)) {
    return null;
  }

  // Slim conversation projection (PROTOCOL §5.5): `input` is a bounded
  // preview, so old_str/new_str/file_content snippets are unreliable. Keep
  // the file row (path and action survive the bounded preview — small
  // fields pass through intact) but drop the snippet content and counts so
  // no misleading diff body renders; the diff panel's git-based full-file
  // paths are unaffected.
  if (block.inputTruncated === true) {
    const change = extractFileChangeFromBlockInner(block);
    if (!change) return null;
    return {
      ...change,
      additions: 0,
      deletions: 0,
      oldContent: undefined,
      newContent: undefined,
      startLineNumber: undefined,
    };
  }

  return extractFileChangeFromBlockInner(block);
}

function extractFileChangeFromBlockInner(block: ContentBlock): ChatFileChange | null {
  // Tool names are not guaranteed to be strings; use the first non-empty string candidate
  const toolName =
    typeof block.name === 'string' && block.name
      ? block.name
      : typeof block.toolName === 'string'
        ? block.toolName
        : '';
  // Input can be in block.input or block.metadata?.toolInput (from auggie parser)
  const input = block.input || (block.metadata as Record<string, any>)?.toolInput || {};
  const id = block.id || block.tool_use_id || (block.metadata as Record<string, any>)?.toolId || '';
  const toolNameLower = toolName.toLowerCase();

  // Standard tool names
  if (
    toolNameLower === 'str_replace_editor' ||
    toolNameLower === 'str-replace-editor' ||
    toolNameLower.startsWith('edit ')
  ) {
    const change = extractFromStrReplace(id, toolName, input);
    // Filter out note paths - agents should use update_note for notes, not str-replace-editor
    if (change && isNotePath(change.filePath)) {
      return null;
    }
    return change;
  }

  const isRawSaveFileTool =
    toolNameLower === 'save_file' ||
    toolNameLower === 'save-file' ||
    toolNameLower === 'write_file' ||
    toolNameLower === 'write-file' ||
    toolNameLower === 'create_file' ||
    toolNameLower === 'create-file';

  if (
    isRawSaveFileTool ||
    toolNameLower.startsWith('save ') ||
    toolNameLower.startsWith('create ')
  ) {
    const change = extractFromSaveFile(id, toolName, input, isRawSaveFileTool);
    // Filter out note paths
    if (change && isNotePath(change.filePath)) {
      return null;
    }
    return change;
  }

  if (toolNameLower === 'remove_files' || toolNameLower === 'remove-files') {
    const change = extractFromRemoveFiles(id, toolName, input);
    // Filter out note paths
    if (change && isNotePath(change.filePath)) {
      return null;
    }
    return change;
  }

  return null;
}

/**
 * Unescape literal \n and \t characters in content from JSON-encoded tool inputs
 *
 * Tool inputs are not guaranteed to be strings (agents may emit numbers, booleans,
 * objects, etc.), so accept unknown and coerce defensively instead of crashing.
 */
function unescapeContent(content: unknown): string {
  if (content === null || content === undefined) return '';
  if (typeof content === 'object') return '';
  const str = typeof content === 'string' ? content : String(content);
  if (!str) return str;
  // Replace literal \n with actual newlines and \t with tabs
  // But only if they're escaped (not already actual control characters)
  return str.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '\r');
}

/**
 * Validate a path-type tool input value: return the trimmed value only if it
 * is a non-empty string, else null. Tool inputs are not guaranteed to be
 * strings (agents may emit numbers, objects, arrays, etc.).
 */
function asPathString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

/**
 * Pick the first valid path from a path-list tool input, which may be an
 * array (possibly containing non-string elements) or a single value.
 */
function pickFirstValidPath(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const path = asPathString(item);
      if (path) return path;
    }
    return null;
  }
  return asPathString(value);
}

function extractFromStrReplace(
  id: string,
  toolName: string,
  input: Record<string, any>,
): ChatFileChange | null {
  // Get path from input or extract from tool name like "Edit spec" or "Edit src/foo.ts"
  let path = asPathString(input.path);
  if (!path && typeof toolName === 'string' && toolName.toLowerCase().startsWith('edit ')) {
    const titlePath = asPathString(toolName.substring(5));
    // Sentence-style titles ("Edit the config to …") are not file paths
    path = titlePath && isPlausibleTitleDerivedPath(titlePath) ? titlePath : null;
  }
  if (!path) return null;

  // Handle 'create' command: creates a new file with file_text content
  if (input.command === 'create') {
    const rawContent = input.file_text ?? '';
    const content = unescapeContent(rawContent);
    const lines = content ? content.split('\n') : [];

    return {
      filePath: path,
      action: 'create' as const,
      additions: lines.length,
      deletions: 0,
      toolName,
      toolCallId: id,
      oldContent: '',
      newContent: content,
    };
  }

  let additions = 0;
  let deletions = 0;
  const oldParts: string[] = [];
  const newParts: string[] = [];
  let startLineNumber: number | undefined = undefined;

  // Handle nested format: str_replace_entries array
  if (Array.isArray(input.str_replace_entries)) {
    for (const entry of input.str_replace_entries) {
      const rawOldStr = entry.old_str;
      const rawNewStr = entry.new_str;
      const lineNum = entry.old_str_start_line_number;

      if (rawOldStr !== undefined && rawNewStr !== undefined) {
        const oldStr = unescapeContent(rawOldStr);
        const newStr = unescapeContent(rawNewStr);
        deletions += oldStr ? oldStr.split('\n').length : 0;
        additions += newStr ? newStr.split('\n').length : 0;
        oldParts.push(oldStr);
        newParts.push(newStr);
        if (startLineNumber === undefined && lineNum !== undefined) {
          startLineNumber = parseInt(lineNum, 10);
        }
      }
    }
  }

  // Handle nested format: insert_entries array
  if (input.command === 'insert' && Array.isArray(input.insert_entries)) {
    for (const entry of input.insert_entries) {
      const rawNewStr = entry.new_str;
      const insertLine = entry.insert_line;

      if (rawNewStr !== undefined) {
        const newStr = unescapeContent(rawNewStr);
        additions += newStr ? newStr.split('\n').length : 0;
        newParts.push(newStr);
        if (startLineNumber === undefined && insertLine !== undefined) {
          startLineNumber = parseInt(insertLine, 10) + 1;
        }
      }
    }
  }

  // Handle flat format: numbered and non-numbered patterns (old_str_1, new_str_1, etc.)
  // Only process if we haven't found entries from nested format
  if (oldParts.length === 0 && newParts.length === 0) {
    for (let i = 1; i <= 10; i++) {
      const rawOldStr = input[`old_str_${i}`] ?? (i === 1 ? input.old_str : undefined);
      const rawNewStr = input[`new_str_${i}`] ?? (i === 1 ? input.new_str : undefined);
      // Capture the start line number from the first replacement
      const lineNum =
        input[`old_str_start_line_number_${i}`] ??
        (i === 1 ? input.old_str_start_line_number : undefined);

      if (rawOldStr !== undefined && rawNewStr !== undefined) {
        // Unescape literal \n characters from JSON encoding
        const oldStr = unescapeContent(rawOldStr);
        const newStr = unescapeContent(rawNewStr);
        deletions += oldStr ? oldStr.split('\n').length : 0;
        additions += newStr ? newStr.split('\n').length : 0;
        oldParts.push(oldStr);
        newParts.push(newStr);
        // Use the first start line number we find
        if (startLineNumber === undefined && lineNum !== undefined) {
          startLineNumber = parseInt(lineNum, 10);
        }
      } else if (i > 1) {
        break;
      }
    }

    // Handle flat format insert command
    if (input.command === 'insert') {
      // For insert, the line number is in insert_line_N
      const insertLine = input.insert_line_1 ?? input.insert_line;
      if (insertLine !== undefined && startLineNumber === undefined) {
        startLineNumber = parseInt(insertLine, 10) + 1; // insert_line is 0-based, we want 1-based
      }
      for (let i = 1; i <= 10; i++) {
        const rawNewStr = input[`new_str_${i}`];
        if (rawNewStr !== undefined) {
          const newStr = unescapeContent(rawNewStr);
          additions += newStr ? newStr.split('\n').length : 0;
          newParts.push(newStr);
        } else {
          break;
        }
      }
    }
  }

  // Join multiple replacements with a separator for clarity
  const separator = '\n\n// ─────────────────────────────────────\n\n';

  return {
    filePath: path,
    action: 'modify' as const,
    additions,
    deletions,
    toolName,
    toolCallId: id,
    oldContent: oldParts.join(separator),
    newContent: newParts.join(separator),
    startLineNumber,
  };
}

function extractFromSaveFile(
  id: string,
  toolName: string,
  input: Record<string, any>,
  isRawSaveFileTool: boolean,
): ChatFileChange | null {
  // Get path from input or extract from tool name like "Save ThemeToggle.svelte" or "Create src/foo.ts"
  let path =
    asPathString(input.path) ?? asPathString(input.file_path) ?? asPathString(input.filePath);

  if (!path && typeof toolName === 'string') {
    const toolNameLower = toolName.toLowerCase();
    let titlePath: string | null = null;
    if (toolNameLower.startsWith('save ')) {
      titlePath = asPathString(toolName.substring(5));
    } else if (toolNameLower.startsWith('create ')) {
      titlePath = asPathString(toolName.substring(7));
    }
    // Sentence-style titles ("Create follow-up task …") are not file paths
    path = titlePath && isPlausibleTitleDerivedPath(titlePath) ? titlePath : null;
  }

  // Try multiple possible content field names (tools use different conventions).
  // The loose fallbacks (text/code/body) are only trusted for recognized
  // file-writing tools matched by raw name, not title-prefix matches —
  // arbitrary tools carry unrelated payloads in those fields (monorepo#1245)
  const rawContent =
    input.file_content ??
    input.fileContent ??
    input.content ??
    input.file_text ??
    (isRawSaveFileTool ? (input.text ?? input.code ?? input.body) : undefined) ??
    '';

  // Unescape literal \n characters from JSON encoding
  const content = unescapeContent(rawContent);

  if (!path) return null;

  const lines = content ? content.split('\n') : [];

  return {
    filePath: path,
    action: 'create',
    additions: lines.length || 1, // At least 1 for empty files
    deletions: 0,
    toolName,
    toolCallId: id,
    oldContent: '', // New file, no previous content
    newContent: content,
  };
}

function extractFromRemoveFiles(
  id: string,
  toolName: string,
  input: Record<string, any>,
): ChatFileChange | null {
  const firstPath = pickFirstValidPath(input.file_paths) ?? pickFirstValidPath(input.paths);

  if (!firstPath) return null;

  return {
    filePath: firstPath,
    action: 'delete',
    additions: 0,
    deletions: 1,
    toolName,
    toolCallId: id,
  };
}
