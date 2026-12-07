import { describe, expect, it } from 'vitest';
import type { IntentApp } from '$shared/intent-apps/intent-apps-types';
import {
  addPick,
  approveParams,
  canApprove,
  cwdModeChoices,
  featureTier,
  initialSelection,
  MAX_USER_PICKS,
  removePick,
  selectionFlags,
  type ApprovalSelection,
} from './approval-model';
import { privilegedAppFixture } from './intent-apps-fixtures';

const env = { homeDir: '/Users/me' };

function app(overrides: Partial<IntentApp> = {}): IntentApp {
  return { ...privilegedAppFixture(), ...overrides };
}

describe('approval model', () => {
  it('starts with everything the app asks for, except $USER_PICK (nothing picked yet)', () => {
    const selection = initialSelection(app(), env);
    const params = approveParams(app(), selection, env, true);
    expect(params.features).toEqual(['network', 'exec', 'fsRead', 'fsWrite', 'secrets']);
    expect(params.grantedScopes?.network).toEqual({
      origins: ['https://api.github.com', '*'],
      methods: ['GET', 'POST'],
    });
    expect(params.grantedScopes?.fs).toEqual({ read: ['~/Notes'], write: ['~/'] });
    // `bindings` is left for the daemon to compute.
    expect(params.grantedScopes?.secrets).toEqual({ names: ['GITHUB_TOKEN'] });
  });

  it('narrows scopes: an unticked origin, method or command is left out', () => {
    let selection = initialSelection(app(), env);
    selection = {
      ...selection,
      network: {
        ...selection.network!,
        origins: { ...selection.network!.origins, '*': false },
        methods: { ...selection.network!.methods, POST: false },
      },
      exec: { ...selection.exec!, commands: { git: true, '*': false }, allowShell: false },
    };
    const params = approveParams(app(), selection, env, true);
    expect(params.grantedScopes?.network).toEqual({
      origins: ['https://api.github.com'],
      methods: ['GET'],
    });
    expect(params.grantedScopes?.exec).toEqual({ commands: ['git'], cwdMode: 'any' });
  });

  it('drops a feature whose scope is narrowed to nothing, and a declined feature with its scope', () => {
    let selection = initialSelection(app(), env);
    selection = {
      ...selection,
      features: { ...selection.features, exec: false },
      network: {
        ...selection.network!,
        origins: { 'https://api.github.com': false, '*': false },
      },
    };
    const params = approveParams(app(), selection, env, true);
    expect(params.features).not.toContain('network');
    expect(params.features).not.toContain('exec');
    expect(params.grantedScopes?.network).toBeUndefined();
    expect(params.grantedScopes?.exec).toBeUndefined();
    expect(params.executionPolicy).toBeUndefined();
  });

  it('computes the critical flags of the selection, not of the request', () => {
    const full = initialSelection(app(), env);
    expect(selectionFlags(app(), full, env)).toEqual([
      'exec-any-command',
      'exec-cwd-any',
      'exec-shell',
      'fs-write-broad',
      'network-any-origin',
    ]);
    const narrowed: ApprovalSelection = {
      ...full,
      features: { ...full.features, exec: false, fsWrite: false },
      network: { ...full.network!, origins: { 'https://api.github.com': true, '*': false } },
    };
    expect(selectionFlags(app(), narrowed, env)).toEqual([]);
    expect(canApprove([], narrowed)).toBe(true);
  });

  it('requires the risk acknowledgement while a critical flag is selected', () => {
    const selection = initialSelection(app(), env);
    const flags = selectionFlags(app(), selection, env);
    expect(canApprove(flags, selection)).toBe(false);
    expect(canApprove(flags, { ...selection, riskAcknowledged: true })).toBe(true);
    const params = approveParams(app(), { ...selection, riskAcknowledged: true }, env, true);
    expect(params.riskAcknowledged).toBe(true);
    // The daemon refused with risk-not-acknowledged (a picked sensitive folder): acknowledge too.
    expect(canApprove([], selection, true)).toBe(false);
  });

  it('asks before each command by default for unrestricted exec, else runs automatically', () => {
    const selection = initialSelection(app(), env);
    expect(approveParams(app(), selection, env, true).executionPolicy).toEqual({
      exec: 'prompt-each-time',
    });
    const narrowed: ApprovalSelection = {
      ...selection,
      exec: { commands: { git: true, '*': false }, allowShell: false, cwdMode: 'temp' },
    };
    expect(approveParams(app(), narrowed, env, true).executionPolicy).toEqual({ exec: 'auto' });
    const optedIn = { ...narrowed, askBeforeEachCommand: true };
    expect(approveParams(app(), optedIn, env, true).executionPolicy).toEqual({
      exec: 'prompt-each-time',
    });
  });

  it('adds picked folders for $USER_PICK (at most 8) and flags sensitive picks', () => {
    let selection = initialSelection(app(), env);
    selection = addPick(selection, 'read', '/Users/me/src');
    selection = addPick(selection, 'read', '/Users/me/src');
    expect(selection.fs.read?.picks).toEqual(['/Users/me/src']);
    expect(approveParams(app(), selection, env, true).grantedScopes?.fs?.read).toEqual([
      '~/Notes',
      '/Users/me/src',
    ]);
    selection = addPick(selection, 'read', '/Users/me/.ssh/keys');
    expect(selectionFlags(app(), selection, env)).toContain('fs-sensitive');
    selection = removePick(selection, 'read', '/Users/me/.ssh/keys');
    expect(selectionFlags(app(), selection, env)).not.toContain('fs-sensitive');
    for (let index = 0; index < MAX_USER_PICKS + 2; index += 1) {
      selection = addPick(selection, 'read', `/Users/me/p${index}`);
    }
    expect(selection.fs.read?.picks).toHaveLength(MAX_USER_PICKS);
    // A list without $USER_PICK takes no picks.
    expect(addPick(selection, 'write', '/tmp').fs.write?.picks).toEqual([]);
  });

  it('sends ~ literals as written, also for another machine (intentd expands them)', () => {
    const remote = { homeDir: null };
    const selection = initialSelection(app(), remote);
    expect(selection.fs.write?.literals['~/']).toBe(true);
    const params = approveParams(app(), selection, remote, true);
    expect(params.grantedScopes?.fs).toEqual({ read: ['~/Notes'], write: ['~/'] });
    // The estimate still flags a ~ write root by its text.
    expect(selectionFlags(app(), selection, remote)).toContain('fs-write-broad');
  });

  it('grants a $USER_PICK list empty when nothing is picked', () => {
    let selection = initialSelection(app(), env);
    selection = {
      ...selection,
      fs: { ...selection.fs, read: { ...selection.fs.read!, literals: { '~/Notes': false } } },
    };
    const params = approveParams(app(), selection, env, true);
    expect(params.features).toContain('fsRead');
    expect(params.grantedScopes?.fs?.read).toEqual([]);
  });

  it('offers the requested cwd mode or a narrower one', () => {
    expect(cwdModeChoices(app())).toEqual(['temp', 'approved-dirs', 'any']);
    const scopes = { ...app().permissions.scopes, exec: { commands: ['git'] } };
    expect(cwdModeChoices(app({ permissions: { ...app().permissions, scopes } }))).toEqual([
      'temp',
    ]);
  });

  it('restores the current grant when it reviews the approved bundle', () => {
    const approved = app({
      approval: {
        status: 'approved',
        level: 3,
        features: ['network'],
        bundleHash: privilegedAppFixture().bundleHash,
        approvedAt: '2026-11-28T12:00:00.000Z',
        grantedScopes: { network: { origins: ['https://api.github.com'], methods: ['GET'] } },
        executionPolicy: null,
      },
    });
    const selection = initialSelection(approved, env);
    expect(selection.features.exec).toBe(false);
    expect(selection.network?.origins).toEqual({ 'https://api.github.com': true, '*': false });
    expect(selection.network?.methods).toEqual({ GET: true, POST: false });
  });

  it('sends only M1 params to a daemon without intentAppsPrivileged', () => {
    const level2 = app({
      permissions: { level: 2, features: ['models', 'notifications'], scopes: {} },
    });
    const params = approveParams(level2, initialSelection(level2, env), env, false);
    expect(params).toEqual({
      appId: level2.id,
      bundleHash: level2.bundleHash,
      level: 2,
      features: ['models', 'notifications'],
    });
  });

  it('treats workspaceRead as a level 2 standard feature with no scope or risk flags', () => {
    const level2 = app({
      permissions: { level: 2, features: ['workspaceRead', 'models'], scopes: {} },
      risk: { tier: 'standard', flags: [] },
    });
    expect(featureTier('workspaceRead')).toBe('standard');
    const selection = initialSelection(level2, env);
    expect(selection.features).toEqual({ workspaceRead: true, models: true });
    expect(selectionFlags(level2, selection, env)).toEqual([]);
    expect(approveParams(level2, selection, env, true)).toEqual({
      appId: level2.id,
      bundleHash: level2.bundleHash,
      level: 2,
      features: ['workspaceRead', 'models'],
    });
    expect(
      approveParams(
        level2,
        { ...selection, features: { workspaceRead: false, models: true } },
        env,
        true,
      ),
    ).toEqual({
      appId: level2.id,
      bundleHash: level2.bundleHash,
      level: 2,
      features: ['models'],
    });
  });

  it('sends the default https scope when openExternal has no requested scope', () => {
    const level2 = app({
      permissions: { level: 2, features: ['openExternal'], scopes: {} },
      risk: { tier: 'standard', flags: [] },
    });
    const params = approveParams(level2, initialSelection(level2, env), env, true);
    expect(params.features).toEqual(['openExternal']);
    expect(params.grantedScopes).toEqual({ openExternal: { schemes: ['https'] } });
  });

  it('never sends a scope for a feature that is not granted', () => {
    const level2 = app({
      permissions: { level: 2, features: ['openExternal'], scopes: {} },
      risk: { tier: 'standard', flags: [] },
    });
    const selection = initialSelection(level2, env);
    const params = approveParams(
      level2,
      { ...selection, features: { openExternal: false } },
      env,
      true,
    );
    expect(params.features).toEqual([]);
    expect(params.grantedScopes).toBeUndefined();
    const critical = initialSelection(app(), env);
    const narrowed = approveParams(
      app(),
      {
        ...critical,
        features: {
          ...critical.features,
          network: false,
          exec: false,
          fsRead: false,
          fsWrite: false,
          secrets: false,
        },
      },
      env,
      true,
    );
    expect(narrowed.grantedScopes).toBeUndefined();
    expect(narrowed.executionPolicy).toBeUndefined();
  });
});
