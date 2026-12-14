import { describe, expect, it } from 'vitest';
import { parseViewMessage, viewDocument } from './view-sandbox';

describe('view sandbox boundary', () => {
  it('accepts only bounded SDK requests', () => {
    expect(
      parseViewMessage({ channel: 'intent-view', id: 1, method: 'listWorkspaces' }),
    ).not.toBeNull();
    for (const value of [
      null,
      {},
      { channel: 'intent-view', id: Infinity, method: 'listWorkspaces' },
      { channel: 'intent-view', id: 1, method: 'exec' },
      { channel: 'intent-view', id: 1, method: 'openWorkspace', workspaceId: 'a'.repeat(257) },
    ])
      expect(parseViewMessage(value)).toBeNull();
  });
  it('encodes bundle bytes and blocks external resource access', () => {
    const html = viewDocument({
      manifest: { id: 'example', name: 'Example', version: '1', sdkVersion: 1, permissions: [] },
      repository: 'https://github.com/example/view',
      js: '</script><img src="https://evil.example">',
      css: '</style><script>alert(1)</script>',
    });
    expect(html).not.toContain('https://evil.example');
    expect(html).not.toContain('<script>alert');
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('event.source !== parent');
  });
});
