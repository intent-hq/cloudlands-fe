import { describe, expect, it, vi } from 'vitest';
import type { IntentAppSession } from '../../../shared/intent-apps/intent-apps-types';
import {
  AppDisconnectedError,
  AppRpcError,
  BRIDGE_CALLS,
  handleBridgeCall,
  MAX_SHORTCUTS_PER_APP,
  toAppRpcError,
  toBridgeError,
  type BridgeContext,
  type PrivilegedEffects,
} from './app-bridge';

function context(
  overrides: Partial<IntentAppSession> = {},
  request: BridgeContext['request'] = vi.fn(async () => ({})),
  privileged: Partial<PrivilegedEffects> = {},
) {
  const session: IntentAppSession = {
    sessionId: 'as_1',
    appId: 'pomodoro-timer',
    bundleHash: 'sha256:a',
    level: 2,
    features: ['models', 'notifications'],
    entry: 'index.html',
    window: {
      width: 960,
      height: 640,
      minWidth: null,
      minHeight: null,
      resizable: true,
      alwaysOnTop: false,
    },
    ...overrides,
  };
  const shortcuts = new Set<string>();
  const ctx: BridgeContext = {
    session,
    info: {
      appId: session.appId,
      name: 'Pomodoro Timer',
      version: '1.0.0',
      bundleHash: session.bundleHash,
      level: session.level,
      features: session.features,
      grantedScopes: session.grantedScopes ?? null,
      executionPolicy: session.executionPolicy ?? null,
      platform: 'linux',
      bridgeVersion: 1,
    },
    request,
    showNotification: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    close: vi.fn(),
    registerShortcut: vi.fn((accelerator: string) => {
      shortcuts.add(accelerator);
      return true;
    }),
    unregisterShortcut: vi.fn((accelerator: string) => shortcuts.delete(accelerator)),
    unregisterAllShortcuts: vi.fn(() => shortcuts.clear()),
    shortcutCount: () => shortcuts.size,
    ownsShortcut: (accelerator: string) => shortcuts.has(accelerator),
    privileged: {
      requestedScopes: null,
      canPick: true,
      pickDirectory: vi.fn(async () => '/Users/me/src'),
      pickFiles: vi.fn(async () => ['/Users/me/a.txt']),
      grantPath: vi.fn(async (path: string) => path),
      confirmRiskyGrant: vi.fn(async () => true),
      clipboardWriteText: vi.fn(async () => {}),
      clipboardReadText: vi.fn(async () => 'copied'),
      isFocused: vi.fn(() => true),
      takeOpenExternal: vi.fn(() => null),
      openExternal: vi.fn(async () => {}),
      setTray: vi.fn(async () => {}),
      showSecretRequest: vi.fn(),
      ...privileged,
    },
  };
  return ctx;
}

describe('app bridge — daemon calls on the app connection', () => {
  it('maps every storage call to its app.storage method and result', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'app.storage.get') return { found: true, value: { n: 1 } };
      if (method === 'app.storage.set') return { usedBytes: 10 };
      if (method === 'app.storage.delete') return { deleted: true };
      return { keys: ['a'], nextCursor: null };
    });
    const ctx = context({}, request);
    expect(await handleBridgeCall(ctx, 'storage.get', ['k'])).toEqual({
      ok: true,
      result: { n: 1 },
    });
    expect(request).toHaveBeenLastCalledWith('app.storage.get', { key: 'k' });
    expect(await handleBridgeCall(ctx, 'storage.set', ['k', [1, 2]])).toEqual({
      ok: true,
      result: undefined,
    });
    expect(request).toHaveBeenLastCalledWith('app.storage.set', { key: 'k', value: [1, 2] });
    expect(await handleBridgeCall(ctx, 'storage.delete', ['k'])).toEqual({
      ok: true,
      result: true,
    });
    expect(request).toHaveBeenLastCalledWith('app.storage.delete', { key: 'k' });
    await handleBridgeCall(ctx, 'storage.list', [{ prefix: 'a', limit: 5, extra: 1 }]);
    expect(request).toHaveBeenLastCalledWith('app.storage.list', { prefix: 'a', limit: 5 });
  });

  it('resolves storage.get to undefined when the key is not found', async () => {
    const ctx = context(
      {},
      vi.fn(async () => ({ found: false, value: null })),
    );
    expect(await handleBridgeCall(ctx, 'storage.get', ['k'])).toEqual({
      ok: true,
      result: undefined,
    });
  });

  it('shows the OS notification only after app.notify answers', async () => {
    const request = vi.fn(async () => ({ notificationId: 'n1' }));
    const ctx = context({}, request);
    const response = await handleBridgeCall(ctx, 'notifications.show', [
      { title: 'Break', body: 'Stand up', tag: 't' },
    ]);
    expect(request).toHaveBeenCalledWith('app.notify', {
      title: 'Break',
      body: 'Stand up',
      tag: 't',
    });
    expect(response).toEqual({ ok: true, result: { notificationId: 'n1' } });
    expect(ctx.showNotification).toHaveBeenCalledWith({
      title: 'Break',
      body: 'Stand up',
      tag: 't',
    });

    const refused = context(
      {},
      vi.fn(async () => {
        throw new AppRpcError(-32603, 'slow down', { code: 'rate-limited', retryAfterMs: 500 });
      }),
    );
    expect(await handleBridgeCall(refused, 'notifications.show', [{ title: 'x' }])).toEqual({
      ok: false,
      error: { code: 'rate-limited', message: 'slow down', data: { retryAfterMs: 500 } },
    });
    expect(refused.showNotification).not.toHaveBeenCalled();
  });

  it('sends app.complete with the known keys and a transport bound over its timeoutMs', async () => {
    const request = vi.fn(async () => ({
      available: true,
      text: '42',
      provider: 'claude-code',
      model: 'claude-opus-5-5',
    }));
    const ctx = context({}, request);
    const response = await handleBridgeCall(ctx, 'models.complete', [
      { prompt: 'Answer?', model: 'claude-opus-5-5', timeoutMs: 5000, junk: true },
    ]);
    expect(request).toHaveBeenCalledWith(
      'app.complete',
      { prompt: 'Answer?', model: 'claude-opus-5-5', timeoutMs: 5000 },
      20_000,
    );
    expect(response).toEqual({
      ok: true,
      result: { text: '42', provider: 'claude-code', model: 'claude-opus-5-5' },
    });
  });

  it('passes tools through, returns tools and toolUses, and waits for the web default timeout', async () => {
    const toolUses = [{ name: 'WebSearch', title: 'intent apps' }];
    const request = vi.fn(async () => ({
      available: true,
      text: 'found',
      provider: 'claude-code',
      model: 'claude-opus-5-5',
      tools: ['web'],
      toolUses,
    }));
    const ctx = context({}, request);
    const response = await handleBridgeCall(ctx, 'models.complete', [
      { prompt: 'News?', tools: ['web'] },
    ]);
    expect(request).toHaveBeenCalledWith(
      'app.complete',
      { prompt: 'News?', tools: ['web'] },
      255_000,
    );
    expect(response).toEqual({
      ok: true,
      result: {
        text: 'found',
        provider: 'claude-code',
        model: 'claude-opus-5-5',
        tools: ['web'],
        toolUses,
      },
    });
  });

  it('rejects { available: false } with unavailable and the reason as message', async () => {
    const ctx = context(
      {},
      vi.fn(async () => ({ available: false, reason: 'No provider' })),
    );
    expect(await handleBridgeCall(ctx, 'models.complete', [{ prompt: 'x' }])).toEqual({
      ok: false,
      error: { code: 'unavailable', message: 'No provider' },
    });
  });

  it('does not pre-filter daemon calls: the daemon refuses them', async () => {
    const request = vi.fn(async () => {
      throw new AppRpcError(-32003, 'Forbidden', {
        code: 'forbidden',
        detail: 'feature models not approved',
      });
    });
    const ctx = context({ level: 1, features: [] }, request);
    expect(await handleBridgeCall(ctx, 'models.list', [])).toEqual({
      ok: false,
      error: {
        code: 'forbidden',
        message: 'Forbidden',
        data: { detail: 'feature models not approved' },
      },
    });
    expect(request).toHaveBeenCalledWith('app.models.list', {});
  });
});

describe('app bridge — host-local calls', () => {
  it('answers app.info from the session', async () => {
    const response = await handleBridgeCall(context(), 'app.info', []);
    expect(response).toMatchObject({
      ok: true,
      result: { appId: 'pomodoro-timer', level: 2, bridgeVersion: 1, platform: 'linux' },
    });
  });

  it('checks alwaysOnTop and globalShortcuts against the session features', async () => {
    const ctx = context();
    expect(await handleBridgeCall(ctx, 'window.setAlwaysOnTop', [true])).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(await handleBridgeCall(ctx, 'shortcuts.register', ['Ctrl+Shift+P'])).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(ctx.setAlwaysOnTop).not.toHaveBeenCalled();

    const granted = context({ features: ['alwaysOnTop', 'globalShortcuts'] });
    expect(await handleBridgeCall(granted, 'window.setAlwaysOnTop', [true])).toEqual({
      ok: true,
      result: undefined,
    });
    expect(granted.setAlwaysOnTop).toHaveBeenCalledWith(true);
    expect(await handleBridgeCall(granted, 'shortcuts.register', ['Ctrl+Shift+P'])).toEqual({
      ok: true,
      result: undefined,
    });
  });

  it('never grants host-local features at level 1', async () => {
    const ctx = context({ level: 1, features: ['alwaysOnTop'] });
    expect(await handleBridgeCall(ctx, 'window.setAlwaysOnTop', [true])).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('re-registers an owned accelerator as a no-op, refuses an 11th with invalid-params', async () => {
    const ctx = context({ features: ['globalShortcuts'] });
    for (let i = 0; i < MAX_SHORTCUTS_PER_APP; i += 1) {
      await handleBridgeCall(ctx, 'shortcuts.register', [`Ctrl+F${i + 1}`]);
    }
    // At capacity, an accelerator the app already holds still resolves.
    expect(await handleBridgeCall(ctx, 'shortcuts.register', ['Ctrl+F1'])).toEqual({
      ok: true,
      result: undefined,
    });
    expect(ctx.registerShortcut).toHaveBeenCalledTimes(MAX_SHORTCUTS_PER_APP);
    expect(await handleBridgeCall(ctx, 'shortcuts.register', ['Ctrl+X'])).toMatchObject({
      ok: false,
      error: { code: 'invalid-params' },
    });
  });

  it('reports an accelerator the OS or another app holds as shortcut-unavailable', async () => {
    const taken = context({ features: ['globalShortcuts'] });
    taken.registerShortcut = vi.fn(() => false);
    expect(await handleBridgeCall(taken, 'shortcuts.register', ['Ctrl+X'])).toMatchObject({
      ok: false,
      error: { code: 'shortcut-unavailable' },
    });
  });

  it('closes the window on window.close at any level', async () => {
    const ctx = context({ level: 1, features: [] });
    expect(await handleBridgeCall(ctx, 'window.close', [])).toEqual({
      ok: true,
      result: undefined,
    });
    expect(ctx.close).toHaveBeenCalled();
  });
});

describe('app bridge — names and errors', () => {
  it('maps exactly the contract names', () => {
    expect([...BRIDGE_CALLS].sort()).toEqual(
      [
        'app.info',
        'models.complete',
        'models.list',
        'notifications.show',
        'shortcuts.register',
        'shortcuts.unregister',
        'shortcuts.unregisterAll',
        'storage.delete',
        'storage.get',
        'storage.list',
        'storage.set',
        'window.close',
        'window.setAlwaysOnTop',
        // M2
        'workspaces.get',
        'workspaces.list',
        // M3
        'clipboard.readText',
        'clipboard.writeText',
        'exec.run',
        'fs.delete',
        'fs.list',
        'fs.mkdir',
        'fs.pickDirectory',
        'fs.pickFiles',
        'fs.read',
        'fs.stat',
        'fs.write',
        'network.fetch',
        'os.openExternal',
        'secrets.list',
        'secrets.request',
        'tray.set',
      ].sort(),
    );
  });

  it('answers not-supported for any other name, including prototype keys', async () => {
    for (const call of ['agent.start', 'constructor', '__proto__', 42]) {
      expect(await handleBridgeCall(context(), call, [])).toMatchObject({
        ok: false,
        error: { code: 'not-supported' },
      });
    }
  });

  it('maps transport and unknown failures', () => {
    expect(toBridgeError(new AppDisconnectedError())).toMatchObject({ code: 'disconnected' });
    expect(toBridgeError(new AppRpcError(-32601, 'Method not found'))).toMatchObject({
      code: 'not-supported',
    });
    expect(toBridgeError(new AppRpcError(-32602, 'bad', { code: 'invalid-key' }))).toEqual({
      code: 'invalid-key',
      message: 'bad',
    });
    expect(toBridgeError(new Error('boom'))).toEqual({ code: 'internal', message: 'boom' });
  });
});

/** A level 3 session with the M3 features. */
function level3(
  features: string[],
  extra: Partial<IntentAppSession> = {},
): Partial<IntentAppSession> {
  return { level: 3, features, ...extra };
}

describe('app bridge — M3 daemon calls', () => {
  it('passes network.fetch and exec.run through with only their keys', async () => {
    const request = vi.fn(async () => ({ status: 200 }));
    const ctx = context(level3(['network', 'exec']), request);
    await handleBridgeCall(ctx, 'network.fetch', [
      { url: 'https://api.github.com/user', method: 'GET', secretHeaders: { a: 'b' }, evil: 1 },
    ]);
    expect(request).toHaveBeenLastCalledWith(
      'app.network.fetch',
      { url: 'https://api.github.com/user', method: 'GET', secretHeaders: { a: 'b' } },
      45_000,
    );
    await handleBridgeCall(ctx, 'exec.run', [
      { command: 'git', args: ['status'], timeoutMs: 5000 },
    ]);
    expect(request).toHaveBeenLastCalledWith(
      'app.exec.run',
      { command: 'git', args: ['status'], timeoutMs: 5000 },
      20_000,
    );
  });

  it('waits for the exec prompt under prompt-each-time before the transport times out', async () => {
    const request = vi.fn(async () => ({ exitCode: 0 }));
    const ctx = context(
      level3(['exec'], { executionPolicy: { exec: 'prompt-each-time' } }),
      request,
    );
    await handleBridgeCall(ctx, 'exec.run', [{ command: 'git' }]);
    expect(request).toHaveBeenLastCalledWith('app.exec.run', { command: 'git' }, 345_000);
  });

  it('does not pre-filter daemon calls: the daemon refuses a missing feature', async () => {
    const request = vi.fn(async () => {
      throw new AppRpcError(-32003, 'Forbidden', {
        code: 'forbidden',
        detail: 'feature network not approved',
      });
    });
    const ctx = context({}, request);
    expect(await handleBridgeCall(ctx, 'network.fetch', [{ url: 'https://a.com' }])).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('maps the fs calls to app.fs.* with the path first', async () => {
    const request = vi.fn(async () => ({}));
    const ctx = context(level3(['fsRead', 'fsWrite']), request);
    await handleBridgeCall(ctx, 'fs.list', ['/a', { limit: 5, includeHidden: false, x: 1 }]);
    expect(request).toHaveBeenLastCalledWith(
      'app.fs.list',
      { path: '/a', limit: 5, includeHidden: false },
      120_000,
    );
    await handleBridgeCall(ctx, 'fs.write', [
      '/a/b',
      'aGk=',
      { mode: 'create', createParents: true },
    ]);
    expect(request).toHaveBeenLastCalledWith(
      'app.fs.write',
      { path: '/a/b', contentBase64: 'aGk=', mode: 'create', createParents: true },
      120_000,
    );
    await handleBridgeCall(ctx, 'fs.delete', ['/a/b', { recursive: true }]);
    expect(request).toHaveBeenLastCalledWith(
      'app.fs.delete',
      { path: '/a/b', recursive: true },
      120_000,
    );
  });

  it('maps M3 daemon errors to their codes with data', () => {
    expect(
      toBridgeError(
        new AppRpcError(-32602, 'outside', {
          code: 'path-outside-root',
          reason: 'blocked',
          path: '/x',
        }),
      ),
    ).toEqual({
      code: 'path-outside-root',
      message: 'outside',
      data: { reason: 'blocked', path: '/x' },
    });
  });

  it('shows the host-owned secret input for a pending secret request', async () => {
    const request = vi.fn(async () => ({ provided: false, requestId: 'sr_1' }));
    const ctx = context(level3(['secrets']), request);
    const result = await handleBridgeCall(ctx, 'secrets.request', [
      'GITHUB_TOKEN',
      { reason: 'sync' },
    ]);
    expect(result).toEqual({ ok: true, result: { provided: false, requestId: 'sr_1' } });
    expect(request).toHaveBeenLastCalledWith('app.secrets.request', {
      name: 'GITHUB_TOKEN',
      reason: 'sync',
    });
    expect(ctx.privileged.showSecretRequest).toHaveBeenCalledWith({
      requestId: 'sr_1',
      name: 'GITHUB_TOKEN',
      reason: 'sync',
    });
  });
});

describe('app bridge — M3 host-local calls', () => {
  const userPick = { fs: { read: ['$USER_PICK'], write: ['~/Notes'] } };

  it('pickDirectory: feature, then $USER_PICK, then the picker and the grant', async () => {
    const none = context(level3([]));
    expect(await handleBridgeCall(none, 'fs.pickDirectory', [])).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    const ctx = context(level3(['fsRead', 'fsWrite']), undefined, { requestedScopes: userPick });
    // The write list has no $USER_PICK: scope-denied without a picker.
    expect(await handleBridgeCall(ctx, 'fs.pickDirectory', [{ access: 'write' }])).toMatchObject({
      ok: false,
      error: { code: 'scope-denied' },
    });
    expect(ctx.privileged.pickDirectory).not.toHaveBeenCalled();
    expect(await handleBridgeCall(ctx, 'fs.pickDirectory', [{ title: 'Pick' }])).toEqual({
      ok: true,
      result: { path: '/Users/me/src' },
    });
    expect(ctx.privileged.pickDirectory).toHaveBeenCalledWith({ title: 'Pick', access: 'read' });
    expect(ctx.privileged.grantPath).toHaveBeenCalledWith('/Users/me/src', 'read');
  });

  it('pickDirectory resolves null on cancel and grants nothing', async () => {
    const ctx = context(level3(['fsRead']), undefined, {
      requestedScopes: userPick,
      pickDirectory: vi.fn(async () => null),
    });
    expect(await handleBridgeCall(ctx, 'fs.pickDirectory', [])).toEqual({ ok: true, result: null });
    expect(ctx.privileged.grantPath).not.toHaveBeenCalled();
  });

  it('pickFiles grants each file for read, at most 64', async () => {
    const ctx = context(level3(['fsRead']), undefined, {
      requestedScopes: userPick,
      pickFiles: vi.fn(async () => ['/a', '/b']),
    });
    expect(await handleBridgeCall(ctx, 'fs.pickFiles', [{ multiple: true }])).toEqual({
      ok: true,
      result: { paths: ['/a', '/b'] },
    });
    const many = context(level3(['fsRead']), undefined, {
      requestedScopes: userPick,
      pickFiles: vi.fn(async () => Array.from({ length: 65 }, (_, i) => `/f${i}`)),
    });
    expect(await handleBridgeCall(many, 'fs.pickFiles', [{ multiple: true }])).toMatchObject({
      ok: false,
      error: { code: 'invalid-params' },
    });
    expect(many.privileged.grantPath).not.toHaveBeenCalled();
  });

  it('refuses the pickers on another machine', async () => {
    const ctx = context(level3(['fsRead']), undefined, {
      requestedScopes: userPick,
      canPick: false,
    });
    expect(await handleBridgeCall(ctx, 'fs.pickDirectory', [])).toMatchObject({
      ok: false,
      error: { code: 'not-supported' },
    });
  });

  it('clipboard: write needs clipboardWrite, read needs clipboardRead and focus', async () => {
    expect(await handleBridgeCall(context(), 'clipboard.writeText', ['x'])).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    const writer = context({ level: 2, features: ['clipboardWrite'] });
    expect(await handleBridgeCall(writer, 'clipboard.writeText', ['x'])).toEqual({
      ok: true,
      result: undefined,
    });
    expect(
      await handleBridgeCall(writer, 'clipboard.writeText', ['x'.repeat(1024 * 1024 + 1)]),
    ).toMatchObject({ ok: false, error: { code: 'invalid-params' } });
    // clipboardRead is level 3: a level 2 grant never holds it.
    expect(
      await handleBridgeCall(
        context({ level: 2, features: ['clipboardRead'] }),
        'clipboard.readText',
        [],
      ),
    ).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const reader = context(level3(['clipboardRead']));
    expect(await handleBridgeCall(reader, 'clipboard.readText', [])).toEqual({
      ok: true,
      result: 'copied',
    });
    const blurred = context(level3(['clipboardRead']), undefined, { isFocused: () => false });
    expect(await handleBridgeCall(blurred, 'clipboard.readText', [])).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    expect(blurred.privileged.clipboardReadText).not.toHaveBeenCalled();
  });

  it('openExternal: granted schemes, URL rules and the rate limit', async () => {
    const ctx = context({ level: 2, features: ['openExternal'] });
    expect(await handleBridgeCall(ctx, 'os.openExternal', ['https://example.com/a'])).toEqual({
      ok: true,
      result: undefined,
    });
    // The default scheme is https only.
    expect(await handleBridgeCall(ctx, 'os.openExternal', ['mailto:a@b.c'])).toMatchObject({
      ok: false,
      error: { code: 'scope-denied' },
    });
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'HTTPS://example.com']) {
      expect(await handleBridgeCall(ctx, 'os.openExternal', [url])).toMatchObject({
        ok: false,
        error: { code: 'scope-denied' },
      });
    }
    expect(await handleBridgeCall(ctx, 'os.openExternal', ['https:///path'])).toMatchObject({
      ok: false,
      error: { code: 'invalid-params' },
    });
    const mail = context({
      level: 2,
      features: ['openExternal'],
      grantedScopes: { openExternal: { schemes: ['https', 'mailto'] } },
    });
    expect(await handleBridgeCall(mail, 'os.openExternal', ['mailto:a@b.c'])).toMatchObject({
      ok: true,
    });
    const limited = context({ level: 2, features: ['openExternal'] }, undefined, {
      takeOpenExternal: () => 1234,
    });
    expect(await handleBridgeCall(limited, 'os.openExternal', ['https://a.com'])).toEqual({
      ok: false,
      error: { code: 'rate-limited', message: expect.any(String), data: { retryAfterMs: 1234 } },
    });
    expect(limited.privileged.openExternal).not.toHaveBeenCalled();
  });

  it('tray.set validates the spec and needs tray', async () => {
    expect(await handleBridgeCall(context(), 'tray.set', [null])).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
    const ctx = context({ level: 2, features: ['tray'] });
    expect(await handleBridgeCall(ctx, 'tray.set', [{ tooltip: 'x' }])).toMatchObject({
      ok: false,
      error: { code: 'invalid-params' },
    });
    expect(
      await handleBridgeCall(ctx, 'tray.set', [
        {
          title: 'Pomo',
          menu: [
            { id: 'start', label: 'Start' },
            { id: 's', label: '', type: 'separator' },
          ],
        },
      ]),
    ).toEqual({ ok: true, result: undefined });
    expect(ctx.privileged.setTray).toHaveBeenLastCalledWith({
      icon: null,
      title: 'Pomo',
      tooltip: null,
      menu: [
        { id: 'start', label: 'Start', type: 'normal', enabled: true, checked: false },
        { id: 's', label: '', type: 'separator', enabled: true, checked: false },
      ],
    });
    await handleBridgeCall(ctx, 'tray.set', [null]);
    expect(ctx.privileged.setTray).toHaveBeenLastCalledWith(null);
  });

  it('app.info carries the granted scopes and the execution policy', async () => {
    const ctx = context(
      level3(['exec'], {
        grantedScopes: { exec: { commands: ['git'] } },
        executionPolicy: { exec: 'auto' },
      }),
    );
    expect(await handleBridgeCall(ctx, 'app.info', [])).toMatchObject({
      ok: true,
      result: {
        level: 3,
        grantedScopes: { exec: { commands: ['git'] } },
        executionPolicy: { exec: 'auto' },
      },
    });
  });

  it('asks the user before a risky grant, then grants with riskAcknowledged', async () => {
    const risky = new AppRpcError(-32602, 'risk', {
      code: 'risk-not-acknowledged',
      flags: ['fs-sensitive'],
    });
    const grantPath = vi.fn(async (path: string, _access: string, ack?: boolean) => {
      if (!ack) throw risky;
      return path;
    });
    const ctx = context(level3(['fsRead']), undefined, {
      requestedScopes: userPick,
      pickDirectory: vi.fn(async () => '/Users/me/.ssh'),
      grantPath,
    });
    expect(await handleBridgeCall(ctx, 'fs.pickDirectory', [])).toEqual({
      ok: true,
      result: { path: '/Users/me/.ssh' },
    });
    expect(ctx.privileged.confirmRiskyGrant).toHaveBeenCalledWith({
      path: '/Users/me/.ssh',
      access: 'read',
      flags: ['fs-sensitive'],
    });
    expect(grantPath.mock.calls).toEqual([
      ['/Users/me/.ssh', 'read'],
      ['/Users/me/.ssh', 'read', true],
    ]);
  });

  it('a declined confirmation grants nothing and resolves the picker with null', async () => {
    const grantPath = vi.fn(async () => {
      throw new AppRpcError(-32602, 'risk', { code: 'risk-not-acknowledged', flags: [] });
    });
    const declined = vi.fn(async () => false);
    const dir = context(level3(['fsRead']), undefined, {
      requestedScopes: userPick,
      grantPath,
      confirmRiskyGrant: declined,
    });
    expect(await handleBridgeCall(dir, 'fs.pickDirectory', [])).toEqual({ ok: true, result: null });
    expect(grantPath).toHaveBeenCalledTimes(1);
    const files = context(level3(['fsRead']), undefined, {
      requestedScopes: userPick,
      pickFiles: vi.fn(async () => ['/Users/me/.aws/credentials']),
      grantPath,
      confirmRiskyGrant: declined,
    });
    expect(await handleBridgeCall(files, 'fs.pickFiles', [{}])).toEqual({ ok: true, result: null });
    // Another grant error is not a confirmation: it reaches the app.
    const blocked = context(level3(['fsRead']), undefined, {
      requestedScopes: userPick,
      grantPath: vi.fn(async () => {
        throw new AppRpcError(-32602, 'blocked', { code: 'path-outside-root', reason: 'blocked' });
      }),
    });
    expect(await handleBridgeCall(blocked, 'fs.pickDirectory', [])).toMatchObject({
      ok: false,
      error: { code: 'path-outside-root' },
    });
    expect(blocked.privileged.confirmRiskyGrant).not.toHaveBeenCalled();
  });

  it('confirms a risky grant when the administrator connection rejects with its own error class', async () => {
    // The shape of JsonRpcError (features/backend/main/json-rpc-errors.ts): not an AppRpcError.
    class AdminError extends Error {
      readonly rpcCode = -32602;
      readonly code = 'risk-not-acknowledged';
      readonly data = { code: 'risk-not-acknowledged', flags: ['fs-write-broad'] };
    }
    const grantPath = vi.fn(async (path: string, _access: string, ack?: boolean) => {
      if (!ack) throw new AdminError('risk');
      return path;
    });
    const ctx = context(level3(['fsWrite']), undefined, {
      requestedScopes: { fs: { write: ['$USER_PICK'] } },
      pickDirectory: vi.fn(async () => '/Users/me'),
      grantPath,
    });
    expect(await handleBridgeCall(ctx, 'fs.pickDirectory', [{ access: 'write' }])).toEqual({
      ok: true,
      result: { path: '/Users/me' },
    });
    expect(ctx.privileged.confirmRiskyGrant).toHaveBeenCalledWith({
      path: '/Users/me',
      access: 'write',
      flags: ['fs-write-broad'],
    });
  });

  it('turns an administrator JSON-RPC error into the app error with its data', () => {
    const admin = Object.assign(new Error('outside'), {
      rpcCode: -32602,
      data: { code: 'path-outside-root', reason: 'blocked', path: '/x' },
    });
    expect(toBridgeError(toAppRpcError(admin))).toEqual({
      code: 'path-outside-root',
      message: 'outside',
      data: { reason: 'blocked', path: '/x' },
    });
    const plain = new Error('boom');
    expect(toAppRpcError(plain)).toBe(plain);
  });

  it('forwards workspaces.list and unwraps workspaces.get', async () => {
    const sample = {
      id: 'ws-1',
      title: 'Hunk Diff',
      hasTitle: true,
      status: 'Active',
      archived: false,
      statusMessage: null,
      branch: 'feat/hunk-diff',
      repositoryName: 'intent',
      worktreePath: '/Users/me/intent/workspaces/ws-1/intent',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T01:00:00.000Z',
      lastActivity: '2026-12-01T01:00:00.000Z',
      tags: [],
    };
    const request = vi.fn(async (method: string) => {
      if (method === 'app.workspaces.list') {
        return { workspaces: [sample], nextCursor: 'cur-1' };
      }
      if (method === 'app.workspaces.get') {
        return { workspace: sample };
      }
      return {};
    });
    const ctx = context({ features: ['workspaceRead'] }, request);

    expect(
      await handleBridgeCall(ctx, 'workspaces.list', [
        { includeArchived: true, includeRetired: false, cursor: 'c0', limit: 25, extra: 'ignored' },
      ]),
    ).toEqual({
      ok: true,
      result: { workspaces: [sample], nextCursor: 'cur-1' },
    });
    expect(request).toHaveBeenCalledWith('app.workspaces.list', {
      includeArchived: true,
      includeRetired: false,
      cursor: 'c0',
      limit: 25,
    });

    expect(await handleBridgeCall(ctx, 'workspaces.get', ['ws-1'])).toEqual({
      ok: true,
      result: sample,
    });
    expect(request).toHaveBeenCalledWith('app.workspaces.get', { workspaceId: 'ws-1' });

    const notFound = context(
      { features: ['workspaceRead'] },
      vi.fn(async () => {
        throw new AppRpcError(-32602, 'workspace not found', { code: 'not-found' });
      }),
    );
    expect(await handleBridgeCall(notFound, 'workspaces.get', ['missing'])).toEqual({
      ok: false,
      error: { code: 'not-found', message: 'workspace not found' },
    });
  });
});
