import { describe, it, expect } from 'vitest';
import { parseIntentLink, generateNoteLink } from './workspaces-link-handler';
import { agentLink, agentUrl, conversationMessageUrl } from '$shared/constants/intent-links';

describe('parseIntentLink', () => {
  describe('valid note links', () => {
    it('should parse basic note link', () => {
      const result = parseIntentLink('intent://local/note/spec');

      expect(result).toEqual({
        type: 'note',
        orgId: 'local',
        resourceId: 'spec',
        valid: true,
      });
    });

    it('should parse note link with UUID', () => {
      const result = parseIntentLink('intent://local/note/550e8400-e29b-41d4-a716-446655440000');

      expect(result.valid).toBe(true);
      expect(result.type).toBe('note');
      expect(result.resourceId).toBe('550e8400-e29b-41d4-a716-446655440000');
    });

    it('should parse note link with hyphenated name', () => {
      const result = parseIntentLink('intent://local/note/meeting-notes-2024-01-15');

      expect(result.valid).toBe(true);
      expect(result.resourceId).toBe('meeting-notes-2024-01-15');
    });

    it('should handle future org-id', () => {
      const result = parseIntentLink('intent://augment/note/spec');

      expect(result.valid).toBe(true);
      expect(result.orgId).toBe('augment');
      expect(result.resourceId).toBe('spec');
    });
  });

  describe('valid task links', () => {
    it('should parse basic task link', () => {
      const result = parseIntentLink('intent://local/task/550e8400-e29b-41d4-a716-446655440000');

      expect(result).toEqual({
        type: 'task',
        orgId: 'local',
        resourceId: '550e8400-e29b-41d4-a716-446655440000',
        valid: true,
      });
    });

    it('should parse task link with UUID', () => {
      const result = parseIntentLink('intent://local/task/abc12345-e29b-41d4-a716-446655440000');

      expect(result.valid).toBe(true);
      expect(result.type).toBe('task');
      expect(result.resourceId).toBe('abc12345-e29b-41d4-a716-446655440000');
    });

    it('should handle task link with workspace id', () => {
      const result = parseIntentLink(
        'intent://local/workspace-123/task/550e8400-e29b-41d4-a716-446655440000',
      );

      expect(result.valid).toBe(true);
      expect(result.type).toBe('task');
      expect(result.workspaceId).toBe('workspace-123');
      expect(result.resourceId).toBe('550e8400-e29b-41d4-a716-446655440000');
    });
  });

  describe('edge cases', () => {
    // TODO: Workspace-level intent links are not implemented yet.
    // The parser only supports note and task resources, not workspace navigation.
    // These tests were removed because they test functionality that doesn't exist.

    it('should still parse cross-workspace note when workspace-id literal is "workspace"', () => {
      // Edge case: workspace whose id is the literal string "workspace".
      // 3-segment form must continue to parse as a cross-workspace note link.
      const result = parseIntentLink('intent://local/workspace/note/spec');

      expect(result.valid).toBe(true);
      expect(result.type).toBe('note');
      expect(result.workspaceId).toBe('workspace');
      expect(result.resourceId).toBe('spec');
    });

    it('should parse Chief workspace note links', () => {
      const result = parseIntentLink('intent://local/__chief__/note/chief-note-123');

      expect(result.valid).toBe(true);
      expect(result.type).toBe('note');
      expect(result.workspaceId).toBe('__chief__');
      expect(result.resourceId).toBe('chief-note-123');
    });
  });

  describe('agent links', () => {
    it('generates and parses short-form and workspace-qualified agent links', () => {
      expect(agentUrl('agent-1')).toBe('intent://local/agent/agent-1');
      expect(agentUrl('agent-1', 'ws-1')).toBe('intent://local/ws-1/agent/agent-1');
      expect(agentLink('Astra', 'agent-1')).toBe('[Astra](intent://local/agent/agent-1)');
      expect(agentLink('Astra', 'agent-1', 'ws-1')).toBe(
        '[Astra](intent://local/ws-1/agent/agent-1)',
      );

      expect(parseIntentLink('intent://local/agent/agent-1')).toEqual({
        type: 'agent',
        orgId: 'local',
        resourceId: 'agent-1',
        valid: true,
      });
      expect(parseIntentLink('intent://local/ws-1/agent/agent-1')).toEqual({
        type: 'agent',
        orgId: 'local',
        workspaceId: 'ws-1',
        resourceId: 'agent-1',
        valid: true,
      });
      expect(parseIntentLink('intent://local/__chief__/agent/agent-chief-1')).toEqual({
        type: 'agent',
        orgId: 'local',
        workspaceId: '__chief__',
        resourceId: 'agent-chief-1',
        valid: true,
      });
    });

    it('accepts optional trailing slashes and single percent-decoding', () => {
      expect(parseIntentLink('intent://local/agent/agent-1/')).toEqual({
        type: 'agent',
        orgId: 'local',
        resourceId: 'agent-1',
        valid: true,
      });
      expect(parseIntentLink('intent://local/ws-1/agent/agent-1/')).toEqual({
        type: 'agent',
        orgId: 'local',
        workspaceId: 'ws-1',
        resourceId: 'agent-1',
        valid: true,
      });
      expect(parseIntentLink('intent://local/agent/a%20b')).toMatchObject({
        type: 'agent',
        resourceId: 'a b',
        valid: true,
      });
      expect(parseIntentLink('intent://local/agent/a%2520b')).toMatchObject({
        type: 'agent',
        resourceId: 'a%20b',
        valid: true,
      });
    });

    it('handles agent named "file" and workspace named "agent" without ambiguity', () => {
      expect(parseIntentLink('intent://local/agent/file')).toEqual({
        type: 'agent',
        orgId: 'local',
        resourceId: 'file',
        valid: true,
      });
      expect(parseIntentLink('intent://local/agent/file/')).toEqual({
        type: 'agent',
        orgId: 'local',
        resourceId: 'file',
        valid: true,
      });
      expect(parseIntentLink('intent://local/agent/note/spec')).toEqual({
        type: 'note',
        orgId: 'local',
        workspaceId: 'agent',
        resourceId: 'spec',
        valid: true,
      });
    });

    it.each([
      'intent://local/agent/',
      'intent://local/ws-1/agent/',
      'intent://local/new/agent/agent-1',
      'intent://local/%6eew/agent/agent-1',
      'intent://local/agent/agent-1//',
      'intent://local/ws-1/agent/agent-1//',
      'intent://local/ws-1/agent/agent-1/extra',
      'intent://local/agent/.',
      'intent://local/agent/..',
      'intent://local/agent/%2e%2e',
      'intent://local/agent/a%2Fb',
      'intent://local/agent/a%5Cb',
      'intent://local/agent/%20',
      'intent://local/../agent/agent-1',
    ])('rejects invalid or unsafe agent link %s', (link) => {
      expect(parseIntentLink(link).valid).toBe(false);
    });
  });

  describe('conversation message links', () => {
    it('generates and parses canonical long-form and short-form exact-message links', () => {
      const link = conversationMessageUrl('__chief__', 'agent-chief-1', 'msg-source-1');
      expect(link).toBe('intent://local/__chief__/agent/agent-chief-1/message/msg-source-1');
      expect(parseIntentLink(link)).toEqual({
        type: 'message',
        orgId: 'local',
        workspaceId: '__chief__',
        agentId: 'agent-chief-1',
        resourceId: 'msg-source-1',
        valid: true,
      });
      expect(parseIntentLink(`${link}/`)).toEqual({
        type: 'message',
        orgId: 'local',
        workspaceId: '__chief__',
        agentId: 'agent-chief-1',
        resourceId: 'msg-source-1',
        valid: true,
      });

      const shortLink = conversationMessageUrl('agent-1', 'msg-1');
      expect(shortLink).toBe('intent://local/agent/agent-1/message/msg-1');
      expect(conversationMessageUrl(undefined, 'agent-1', 'msg-1')).toBe(shortLink);
      expect(parseIntentLink(shortLink)).toEqual({
        type: 'message',
        orgId: 'local',
        agentId: 'agent-1',
        resourceId: 'msg-1',
        valid: true,
      });
      expect(parseIntentLink(`${shortLink}/`)).toEqual({
        type: 'message',
        orgId: 'local',
        agentId: 'agent-1',
        resourceId: 'msg-1',
        valid: true,
      });
    });

    it.each([
      'intent://local/__chief__/agent/agent-chief-1/message',
      'intent://local/__chief__/agent/agent-chief-1/message/',
      'intent://local/__chief__/agent/agent-chief-1/message/msg-source-1/extra',
      'intent://local/__chief__/agent/agent-chief-1/message/msg-source-1//',
      'intent://local/agent/agent-1/message',
      'intent://local/agent/agent-1/message/',
      'intent://local/agent/agent-1/message/msg-1/extra',
      'intent://local/agent/agent-1/message/msg-1//',
      'intent://local/new/agent/agent-1/message/msg-1',
    ])('rejects incomplete or malformed message link %s', (link) => {
      expect(parseIntentLink(link).valid).toBe(false);
    });

    it.each(['.', '..', '%2e', '%2e%2e', '%2F', '%5C', 'workspace/other', 'workspace\\other'])(
      'rejects unsafe raw workspace segment %s',
      (workspaceSegment) => {
        const link = `intent://local/${workspaceSegment}/agent/agent-1/message/msg-1`;

        expect(parseIntentLink(link).valid).toBe(false);
      },
    );

    it.each(['.', '..', '%2e', '%2e%2e', '%2F', '%5C', 'agent/other', 'agent\\other'])(
      'rejects unsafe raw agent segment %s',
      (agentSegment) => {
        const link = `intent://local/workspace-1/agent/${agentSegment}/message/msg-1`;

        expect(parseIntentLink(link).valid).toBe(false);
      },
    );

    it.each(['.', '..', '%2e', '%2e%2e', '%2F', '%5C', 'msg/other', 'msg\\other'])(
      'rejects unsafe raw message segment %s',
      (messageSegment) => {
        const link = `intent://local/workspace-1/agent/agent-1/message/${messageSegment}`;

        expect(parseIntentLink(link).valid).toBe(false);
      },
    );
  });

  describe('workspace links', () => {
    it('parses a workspace link to the workspace id', () => {
      expect(parseIntentLink('intent://local/workspace/cold-heron')).toEqual({
        type: 'workspace',
        orgId: 'local',
        workspaceId: 'cold-heron',
        resourceId: 'cold-heron',
        valid: true,
      });
    });

    it('accepts a trailing slash like the Assistant panel does', () => {
      expect(parseIntentLink('intent://local/workspace/cold-heron/')).toMatchObject({
        type: 'workspace',
        workspaceId: 'cold-heron',
        valid: true,
      });
    });

    it('decodes a percent-encoded workspace id once', () => {
      expect(parseIntentLink('intent://local/workspace/a%20b')).toMatchObject({
        type: 'workspace',
        workspaceId: 'a b',
        resourceId: 'a b',
        valid: true,
      });
    });

    it('keeps a workspace literally named "workspace" usable for notes', () => {
      const parsed = parseIntentLink('intent://local/workspace/note/spec');
      expect(parsed).toMatchObject({
        type: 'note',
        workspaceId: 'workspace',
        resourceId: 'spec',
        valid: true,
      });
    });

    it.each([
      'intent://local/workspace/',
      'intent://local/workspace/cold-heron/extra',
      'intent://local/workspace/%2e%2e',
      'intent://local/workspace/a%2Fb',
      'intent://local/workspace/__chief__',
      'intent://local/workspace/new',
      'intent://local/workspace/cold-heron//',
    ])('rejects malformed workspace link %s', (link) => {
      expect(parseIntentLink(link).valid).toBe(false);
    });
  });

  describe('invalid links', () => {
    it('should reject malformed URL with missing parts', () => {
      const result = parseIntentLink('intent://local');

      expect(result.valid).toBe(false);
      expect(result.error).toContain("This link isn't valid");
    });

    it('should reject missing resource type', () => {
      const result = parseIntentLink('intent://local/spec');

      expect(result.valid).toBe(false);
      expect(result.error).toContain("This link isn't valid");
    });

    it('should reject empty resource id', () => {
      const result = parseIntentLink('intent://local/note/');

      expect(result.valid).toBe(false);
    });

    it('should reject unknown resource type', () => {
      // Use a 3-segment path to test unknown resource type (workspace-id/unknown/resource-id)
      const result = parseIntentLink('intent://local/workspace-123/unknown/resource-id');

      expect(result.valid).toBe(false);
      expect(result.type).toBe('unknown');
      // The parser now expects 'note' as the resource type, so unknown types get "Enter a full web address, like https://example.com"
      expect(result.error).toBeDefined();
    });
  });
});

describe('generateNoteLink', () => {
  it('should generate link with placeholder org-id "local"', () => {
    const link = generateNoteLink('spec');

    expect(link).toBe('intent://local/note/spec');
  });

  it('should handle UUID note ids', () => {
    const link = generateNoteLink('550e8400-e29b-41d4-a716-446655440000');

    expect(link).toBe('intent://local/note/550e8400-e29b-41d4-a716-446655440000');
  });

  it('should handle hyphenated note ids', () => {
    const link = generateNoteLink('meeting-notes-2024-01-15');

    expect(link).toBe('intent://local/note/meeting-notes-2024-01-15');
  });

  it('should round-trip with parseIntentLink', () => {
    const noteId = 'my-note-123';
    const link = generateNoteLink(noteId);
    const parsed = parseIntentLink(link);

    expect(parsed.valid).toBe(true);
    expect(parsed.resourceId).toBe(noteId);
    expect(parsed.type).toBe('note');
  });

  it('should generate cross-workspace note links', () => {
    const link = generateNoteLink('chief-note-123', '__chief__');
    const parsed = parseIntentLink(link);

    expect(link).toBe('intent://local/__chief__/note/chief-note-123');
    expect(parsed.valid).toBe(true);
    expect(parsed.workspaceId).toBe('__chief__');
    expect(parsed.resourceId).toBe('chief-note-123');
  });
});
