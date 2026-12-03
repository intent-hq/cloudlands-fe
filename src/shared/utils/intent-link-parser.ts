/**
 * Pure intent:// URL parser shared across main and renderer code.
 *
 * Formats:
 * - intent://local/note/{note-id} - Note in current workspace
 * - intent://local/{workspace-id}/note/{note-id} - Note in specific workspace
 * - intent://local/task/{note-id} - Task note in current workspace
 * - intent://local/{workspace-id}/task/{note-id} - Task note in specific workspace
 * - intent://local/file/{path} - Workspace-relative file in current workspace
 * - intent://local/{workspace-id}/file/{path} - File in specific workspace
 * - intent://local/agent/{agent-id} - Agent in current workspace
 * - intent://local/{workspace-id}/agent/{agent-id} - Agent in specific workspace (or __chief__)
 * - intent://local/agent/{agent-id}/message/{message-id} - Exact message in current workspace
 * - intent://local/{workspace-id}/agent/{agent-id}/message/{message-id} - Exact message
 * - intent://local/workspace/{workspace-id} - Workspace
 */

import { m } from '$shared/paraglide/messages.js';
import { parseFilePathLineSuffix } from '$shared/utils/link-helpers';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';

// URL-pattern examples shown in parse errors; passed as message params because
// literal `{`/`}` inside a Paraglide message would parse as a parameter.
// i18n-ignore (URL format placeholders)
const SHORT_FORMAT_EXAMPLE = 'intent://local/note/{note-id}';
// i18n-ignore (URL format placeholders)
const LONG_FORMAT_EXAMPLE = 'intent://local/{workspace-id}/note/{note-id}';

function invalidFormatError(): string {
  return m.ui_linkHandler_invalidFormat_error({
    shortFormat: SHORT_FORMAT_EXAMPLE,
    longFormat: LONG_FORMAT_EXAMPLE,
  });
}

/** First segments of short-form links: never a workspace ID before `/file`. */
const NON_WORKSPACE_FIRST_SEGMENTS = new Set(['note', 'task', 'workspace', 'agent']);

/** Workspace IDs that name app surfaces, not openable workspaces. */
const RESERVED_WORKSPACE_LINK_IDS = new Set<string>([CHIEF_WORKSPACE_ID, 'new']);

export interface WorkspacesLinkInfo {
  type: 'note' | 'task' | 'file' | 'agent' | 'message' | 'workspace' | 'unknown';
  orgId: string; // Reserved for future, currently "local"
  workspaceId?: string; // Target workspace ID (undefined = current workspace)
  resourceId: string; // noteId, agentId, messageId, workspaceId, or decoded workspace-relative file path
  line?: number; // Starting line for file links
  agentId?: string; // Conversation owner for message links
  valid: boolean;
  error?: string;
}

/**
 * Parse an intent:// URL
 */
export function parseIntentLink(url: string): WorkspacesLinkInfo {
  if (!url.startsWith('intent://')) {
    return {
      type: 'unknown',
      orgId: '',
      resourceId: '',
      valid: false,
      error: invalidFormatError(),
    };
  }

  try {
    // The URL format is: intent://org-id/[workspace-id/]resource/id
    // When parsed as http://org-id/..., org-id becomes hostname
    const urlObj = new URL(url.replace('intent://', 'http://'));

    const orgId = urlObj.hostname;
    const pathSegments = urlObj.pathname
      .replace(/^\/+/, '')
      .split('/')
      .filter((s) => s.length > 0);

    // Raw (un-normalized) path segments after the org-id. The URL parser
    // resolves "." / ".." dot segments, which would silently rewrite
    // traversal-looking file paths instead of rejecting them — so file,
    // workspace, agent, and message links parse from the raw path. Empty
    // segments are preserved so doubled or leading slashes fail validation.
    const rawSegments = url.replace('intent://', '').split(/[?#]/)[0].split('/').slice(1);

    // A file link with no path (`file/`, `{workspace-id}/file`) gets the
    // file-path error, not the note-format hint.
    const fileSegmentIndex =
      rawSegments[0] === 'file'
        ? 0
        : rawSegments[1] === 'file' &&
            !NON_WORKSPACE_FIRST_SEGMENTS.has(rawSegments[0]) &&
            isValidRawIdSegment(rawSegments[0])
          ? 1
          : -1;
    if (
      orgId &&
      fileSegmentIndex >= 0 &&
      rawSegments.slice(fileSegmentIndex + 1).every((segment) => segment === '')
    ) {
      return {
        type: 'unknown',
        orgId,
        resourceId: '',
        valid: false,
        error: m.ui_linkHandler_invalidFilePath_error(),
      };
    }

    if (!orgId || pathSegments.length < 2) {
      return {
        type: 'unknown',
        orgId: orgId || '',
        resourceId: '',
        valid: false,
        error: invalidFormatError(),
      };
    }

    let workspaceId: string | undefined;
    let resourceType: string;
    let resourceId: string;
    let agentId: string | undefined;
    let line: number | undefined;

    if (
      rawSegments[0] === 'workspace' &&
      (rawSegments.length === 2 || (rawSegments.length === 3 && rawSegments[2] === ''))
    ) {
      const id = decodeWorkspaceIdSegment(rawSegments[1]);
      if (!id) {
        return {
          type: 'unknown',
          orgId,
          resourceId: '',
          valid: false,
          error: invalidFormatError(),
        };
      }
      workspaceId = id;
      resourceType = 'workspace';
      resourceId = id;
    } else if (rawSegments[0] === 'file') {
      resourceType = 'file';
      resourceId = decodeFilePathSegments(rawSegments.slice(1));
    } else if (
      rawSegments[0] === 'agent' &&
      (rawSegments.length === 2 || (rawSegments.length === 3 && rawSegments[2] === ''))
    ) {
      const id = decodeIdSegment(rawSegments[1]);
      if (!id) {
        return {
          type: 'unknown',
          orgId,
          resourceId: '',
          valid: false,
          error: invalidFormatError(),
        };
      }
      resourceType = 'agent';
      resourceId = id;
    } else if (
      rawSegments[1] === 'agent' &&
      (rawSegments.length === 3 || (rawSegments.length === 4 && rawSegments[3] === ''))
    ) {
      const wsId = decodeAgentWorkspaceIdSegment(rawSegments[0]);
      const id = decodeIdSegment(rawSegments[2]);
      if (!wsId || !id) {
        return {
          type: 'unknown',
          orgId,
          resourceId: '',
          valid: false,
          error: invalidFormatError(),
        };
      }
      workspaceId = wsId;
      resourceType = 'agent';
      resourceId = id;
    } else if (
      rawSegments[0] === 'agent' &&
      rawSegments[2] === 'message' &&
      (rawSegments.length === 4 || (rawSegments.length === 5 && rawSegments[4] === ''))
    ) {
      const parsedAgentId = decodeIdSegment(rawSegments[1]);
      const parsedMessageId = decodeIdSegment(rawSegments[3]);
      if (!parsedAgentId || !parsedMessageId) {
        return {
          type: 'unknown',
          orgId,
          resourceId: '',
          valid: false,
          error: invalidFormatError(),
        };
      }
      resourceType = 'message';
      agentId = parsedAgentId;
      resourceId = parsedMessageId;
    } else if (
      rawSegments[1] === 'agent' &&
      rawSegments[3] === 'message' &&
      (rawSegments.length === 5 || (rawSegments.length === 6 && rawSegments[5] === ''))
    ) {
      const wsId = decodeAgentWorkspaceIdSegment(rawSegments[0]);
      const parsedAgentId = decodeIdSegment(rawSegments[2]);
      const parsedMessageId = decodeIdSegment(rawSegments[4]);
      if (!wsId || !parsedAgentId || !parsedMessageId) {
        return {
          type: 'unknown',
          orgId,
          resourceId: '',
          valid: false,
          error: invalidFormatError(),
        };
      }
      workspaceId = wsId;
      resourceType = 'message';
      agentId = parsedAgentId;
      resourceId = parsedMessageId;
    } else if (
      rawSegments.length >= 3 &&
      isValidRawIdSegment(rawSegments[0]) &&
      rawSegments[1] === 'file'
    ) {
      workspaceId = rawSegments[0];
      resourceType = 'file';
      resourceId = decodeFilePathSegments(rawSegments.slice(2));
    } else if (pathSegments[0] === 'note' || pathSegments[0] === 'task') {
      resourceType = pathSegments[0];
      resourceId = pathSegments[1];
    } else if (
      pathSegments.length >= 3 &&
      (pathSegments[1] === 'note' || pathSegments[1] === 'task')
    ) {
      workspaceId = pathSegments[0];
      resourceType = pathSegments[1];
      resourceId = pathSegments[2];
    } else {
      return {
        type: 'unknown',
        orgId,
        resourceId: '',
        valid: false,
        error: invalidFormatError(),
      };
    }

    if (!resourceId || resourceId.trim().length === 0) {
      return {
        type: 'unknown',
        orgId,
        resourceId: '',
        valid: false,
        error: m.ui_linkHandler_emptyResourceId_error(),
      };
    }

    if (resourceType === 'note' || resourceType === 'task') {
      return {
        type: resourceType as 'note' | 'task',
        orgId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        resourceId,
        valid: true,
      };
    }

    if (resourceType === 'file') {
      const lineFragment = /^#L\d+(?:-\d+|C\d+)?$/.test(urlObj.hash) ? urlObj.hash : '';
      // Parse location syntax before decoding: %23L42 and %3A17 belong to the
      // filename, even when followed by a separate unescaped line location.
      const encodedPath = rawSegments.slice(workspaceId ? 2 : 1).join('/');
      const parsedFilePath = parseFilePathLineSuffix(encodedPath + lineFragment);
      resourceId = decodeFilePathSegments(parsedFilePath.path.split('/'));
      line = parsedFilePath.line;

      if (!isSafeWorkspaceRelativePath(resourceId)) {
        return {
          type: 'unknown',
          orgId,
          workspaceId,
          resourceId: '',
          valid: false,
          error: m.ui_linkHandler_invalidFilePath_error(),
        };
      }
      return {
        type: 'file',
        orgId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        resourceId,
        ...(line !== undefined ? { line } : {}),
        valid: true,
      };
    }

    if (resourceType === 'workspace' && workspaceId) {
      return { type: 'workspace', orgId, workspaceId, resourceId, valid: true };
    }

    if (resourceType === 'agent') {
      return {
        type: 'agent',
        orgId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        resourceId,
        valid: true,
      };
    }

    if (resourceType === 'message' && agentId) {
      return {
        type: 'message',
        orgId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        resourceId,
        agentId,
        valid: true,
      };
    }

    return {
      type: 'unknown',
      orgId,
      workspaceId,
      resourceId,
      valid: false,
      error: m.ui_linkHandler_unknownResourceType_error({ type: resourceType }),
    };
  } catch (error) {
    return {
      type: 'unknown',
      orgId: '',
      resourceId: '',
      valid: false,
      error: error instanceof Error ? error.message : m.ui_linkHandler_parseFailed_error(),
    };
  }
}

function decodeFilePathSegments(segments: string[]): string {
  return segments.map((segment) => decodeURIComponent(segment)).join('/');
}

function isSafeWorkspaceRelativePath(path: string): boolean {
  if (/^[A-Za-z]:/.test(path)) {
    return false;
  }
  const components = path.split(/[\\/]/);
  return components.every(
    (component) => component.length > 0 && component !== '.' && component !== '..',
  );
}

function decodeIdSegment(segment: string | undefined): string | null {
  if (segment === undefined || !isValidRawIdSegment(segment)) return null;
  return decodeURIComponent(segment);
}

function decodeWorkspaceIdSegment(segment: string | undefined): string | null {
  const id = decodeIdSegment(segment);
  return id && !RESERVED_WORKSPACE_LINK_IDS.has(id) ? id : null;
}

function decodeAgentWorkspaceIdSegment(segment: string | undefined): string | null {
  const id = decodeIdSegment(segment);
  return id && id !== 'new' ? id : null;
}

function isValidRawIdSegment(segment: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return false;
  }
  return decoded.trim().length > 0 && decoded !== '.' && decoded !== '..' && !/[\\/]/.test(decoded);
}
