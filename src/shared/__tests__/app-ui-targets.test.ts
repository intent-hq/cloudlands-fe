import { describe, expect, it } from 'vitest';
import {
  getAppUiTargets,
  getHighlightIdFromRoute,
  isResolvableNavTarget,
  resolveHashToTarget,
} from '../app-ui-targets';

describe('app UI targets registry', () => {
  it('keeps every settings route aligned with its tab and hash target', () => {
    const settingsTargets = getAppUiTargets().filter(
      (target) => target.category === 'settings' && target.route,
    );

    for (const target of settingsTargets) {
      const url = new URL(target.route!, 'app://intent');
      expect(url.searchParams.get('tab'), target.id).toBe(target.tab);
      expect(resolveHashToTarget(url.hash), target.id).toBeDefined();
      expect(isResolvableNavTarget(target.route), target.id).toBe(true);
    }
  });

  it('uses the canonical grouped settings tabs', () => {
    const expectedTabs = {
      providers: 'providers',
      integrations: 'connections',
      voice: 'input',
      'keyboard-shortcuts': 'input',
      'mcp-servers': 'connections',
      'git-workspace': 'advanced',
      git: 'advanced',
      shell: 'advanced',
      workspace: 'setup',
      'cli-optimization': 'token-savings',
      'workspace-api': 'advanced',
      'utility-default-model': 'providers',
      notifications: 'app-behavior',
      updates: 'app-behavior',
      'open-in': 'app-behavior',
      'github-link-action': 'app-behavior',
      'agent-features': 'token-savings',
      'global-instructions': 'agent-behavior',
      appearance: 'display',
      'font-style': 'display',
      language: 'display',
      'color-theme': 'display',
      'note-font': 'display',
      'agent-chat-font': 'display',
      'code-font': 'display',
      general: 'app-behavior',
      devices: 'devices',
      mobile: 'mobile',
      'websocket-api': 'mobile',
      'guest-sessions': 'collaboration',
    } as const;

    const targets = getAppUiTargets();
    for (const [id, tab] of Object.entries(expectedTabs)) {
      expect(
        targets.find((target) => target.id === id),
        id,
      ).toMatchObject({ tab });
    }
  });

  it.each([
    '/settings?tab=collaboration#collaboration',
    '/settings?tab=guest-sessions#guest-sessions',
    '/settings?tab=sharing#sharing',
    '/settings?tab=accounts#providers',
    '/settings?tab=accounts#integrations',
    '/settings?tab=setup#mcp-servers',
    '/settings?tab=setup#git-workspace',
    '/settings?tab=setup#notifications',
    '/settings?tab=fonts-colors#theme',
    '/settings?tab=interface-system#color-theme',
    '/settings?tab=connections#voice',
    '/settings?tab=system#workspace-api',
    '/settings?tab=agents#default-model',
  ])('keeps legacy settings URLs resolvable: %s', (route) => {
    expect(isResolvableNavTarget(route)).toBe(true);
  });

  it('preserves specialist sub-view query parameters', () => {
    const targets = getAppUiTargets();

    expect(targets.find((target) => target.id === 'create-specialist')?.route).toBe(
      '/settings?tab=specialists&view=create-specialist#create-specialist',
    );
    expect(targets.find((target) => target.id === 'specialist-entry')?.route).toBe(
      '/settings?tab=specialists&specialist={specialistId}#specialist-{specialistId}',
    );
  });

  it('resolves dynamic specialist hashes to the Specialists target', () => {
    const route = '/settings?tab=specialists&specialist=implementor#specialist-implementor';

    expect(resolveHashToTarget('specialist-implementor')).toMatchObject({
      id: 'specialist-implementor',
      tab: 'specialists',
      category: 'specialist',
      dynamic: true,
    });
    expect(getHighlightIdFromRoute(route)).toBe('specialist-implementor');
    expect(isResolvableNavTarget(route)).toBe(true);
  });

  it('resolves the default-model hash to the Providers default model target', () => {
    const target = resolveHashToTarget('default-model');

    expect(target).toMatchObject({
      id: 'utility-default-model',
      tab: 'providers',
      scrollSelector: '#utility-default-model',
      highlightSelector: '[data-highlight-id="utility-default-model"]',
      route: '/settings?tab=providers#utility-default-model',
    });
  });

  it('resolves agent-behavior hashes to the Instructions target', () => {
    for (const hash of ['global-instructions', 'agents', 'specialists', 'all-agents']) {
      expect(resolveHashToTarget(hash), hash).toMatchObject({
        id: 'global-instructions',
        tab: 'agent-behavior',
        scrollSelector: '#global-instructions',
        highlightSelector: '[data-highlight-id="global-instructions"]',
      });
    }
    expect(getHighlightIdFromRoute('/settings?tab=agent-behavior#global-instructions')).toBe(
      'global-instructions',
    );
  });

  // monorepo#1729: the hash is UI-only, so links minted before the
  // backgroundAgents.* → quickActions.* rename must keep resolving.
  it('still resolves the pre-rename backgroundAgents.defaultModel hash', () => {
    expect(resolveHashToTarget('backgroundAgents.defaultModel')).toMatchObject({
      id: 'utility-default-model',
    });
    expect(isResolvableNavTarget('/settings#backgroundAgents.defaultModel')).toBe(true);
  });

  it('preserves the devices and machines links to Machines', () => {
    expect(resolveHashToTarget('devices')).toMatchObject({ id: 'devices', tab: 'devices' });
    expect(resolveHashToTarget('machines')).toMatchObject({ id: 'devices', tab: 'devices' });
    expect(isResolvableNavTarget('/settings?tab=machines#machines')).toBe(true);
  });

  it('resolves Mobile navigation and highlight targets', () => {
    expect(resolveHashToTarget('mobile')).toMatchObject({
      id: 'mobile',
      tab: 'mobile',
      route: '/settings?tab=mobile#mobile',
    });
    expect(isResolvableNavTarget('/settings?tab=mobile#mobile')).toBe(true);
    expect(getHighlightIdFromRoute('/settings#mobile')).toBe('mobile');
  });

  it('resolves older remote-access links to the websocket-api target on Mobile', () => {
    const canonical = resolveHashToTarget('websocket-api');
    expect(canonical).toMatchObject({
      id: 'websocket-api',
      tab: 'mobile',
      route: '/settings?tab=mobile#websocket-api',
    });
    expect(resolveHashToTarget('remote-access')).toEqual(canonical);
    expect(isResolvableNavTarget('/settings?tab=devices#websocket-api')).toBe(true);
    expect(isResolvableNavTarget('/settings?tab=advanced#websocket-api')).toBe(true);
    expect(isResolvableNavTarget('/settings#remote-access')).toBe(true);
    expect(getHighlightIdFromRoute('/settings?tab=devices#remote-access')).toBe('websocket-api');
  });

  it('returns undefined for an unknown hash', () => {
    expect(resolveHashToTarget('does-not-exist')).toBeUndefined();
  });

  it('falls back to the raw hash when no registry target exists for a route', () => {
    expect(getHighlightIdFromRoute('/settings#custom-target')).toBe('custom-target');
  });
});

describe('isResolvableNavTarget', () => {
  it('rejects the removed home route', () => {
    expect(isResolvableNavTarget('/')).toBe(false);
  });

  it('accepts a registered settings path with no hash', () => {
    expect(isResolvableNavTarget('/settings')).toBe(true);
  });

  it('accepts a registered settings hash via alias', () => {
    expect(isResolvableNavTarget('/settings#mcp-servers')).toBe(true);
    expect(isResolvableNavTarget('/settings#default-model')).toBe(true);
  });

  it('rejects a registered path with an unknown hash', () => {
    expect(isResolvableNavTarget('/settings#totally-fake-anchor')).toBe(false);
  });

  it('accepts dynamic workspace and agent ids', () => {
    expect(isResolvableNavTarget('/workspace/abc-123')).toBe(true);
    expect(isResolvableNavTarget('/agent/agent-xyz')).toBe(true);
  });

  it('accepts /workspace/new (registered) and /workspace/creating (dynamic)', () => {
    expect(isResolvableNavTarget('/workspace/new')).toBe(true);
    expect(isResolvableNavTarget('/workspace/creating')).toBe(true);
  });

  it('rejects hallucinated top-level paths', () => {
    expect(isResolvableNavTarget('/specialists')).toBe(false);
    expect(isResolvableNavTarget('/workspaces/foo')).toBe(false);
    expect(isResolvableNavTarget('/nope')).toBe(false);
  });

  it('rejects absolute URLs with foreign schemes', () => {
    expect(isResolvableNavTarget('https://example.com')).toBe(false);
    expect(isResolvableNavTarget('file:///etc/passwd')).toBe(false);
  });

  it.each([
    'intent://local/note/spec',
    'intent://local/ws-1/note/spec',
    'intent://local/task/task-1',
    'intent://local/file/src/app.ts',
    'intent://local/workspace/cold-heron',
    'intent://local/agent/agent-1',
    'intent://local/ws-1/agent/agent-1',
    'intent://local/__chief__/agent/agent-1',
    'intent://local/agent/agent-1/message/msg-1',
    'intent://local/ws-1/agent/agent-1/message/msg-1',
  ])('accepts valid intent:// link: %s', (target) => {
    expect(isResolvableNavTarget(target)).toBe(true);
  });

  it.each([
    'intent://',
    'intent://local/bogus/foo',
    'intent://local/workspace/new',
    'intent://local/workspace/__chief__',
    'intent://local/new/agent/agent-1',
    'intent://local/agent/',
    'intent://local/file/../secret',
  ])('rejects invalid intent:// link: %s', (target) => {
    expect(isResolvableNavTarget(target)).toBe(false);
  });

  it('rejects empty, whitespace, and non-string targets', () => {
    expect(isResolvableNavTarget('')).toBe(false);
    expect(isResolvableNavTarget('   ')).toBe(false);
    expect(isResolvableNavTarget(undefined as unknown as string)).toBe(false);
    expect(isResolvableNavTarget(null as unknown as string)).toBe(false);
    expect(isResolvableNavTarget(42 as unknown as string)).toBe(false);
  });
});
