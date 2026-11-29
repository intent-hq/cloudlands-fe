/**
 * Intent app records for tests, the sandbox previews and the component tests
 * (`docs/protocol/methods/apps.md` → "Shapes"). Not used by production code.
 */
import type { IntentApp, IntentAppAuditEntry } from '$shared/intent-apps/intent-apps-types';

const HASH = 'sha256:7c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d';

/** A level 3 app that asks for every scoped capability, with critical flags. */
export function privilegedAppFixture(): IntentApp {
  return {
    id: 'repo-tools',
    name: 'Repo Tools',
    version: '0.3.0',
    description: 'Shows the status of your Git repositories and opens pull requests.',
    icon: null,
    entry: 'index.html',
    bundleHash: HASH,
    fileCount: 6,
    sizeBytes: 48211,
    permissions: {
      level: 3,
      features: ['network', 'exec', 'fsRead', 'fsWrite', 'secrets'],
      scopes: {
        network: { origins: ['https://api.github.com', '*'], methods: ['GET', 'POST'] },
        exec: { commands: ['git', '*'], allowShell: true, cwdMode: 'any' },
        fs: { read: ['~/Notes', '$USER_PICK'], write: ['~/'] },
        secrets: {
          names: ['GITHUB_TOKEN'],
          bindings: { GITHUB_TOKEN: { origins: ['https://api.github.com'], commands: [] } },
        },
      },
    },
    risk: {
      tier: 'critical',
      flags: [
        'exec-any-command',
        'exec-cwd-any',
        'exec-shell',
        'fs-write-broad',
        'network-any-origin',
      ],
    },
    window: {
      width: 960,
      height: 640,
      minWidth: null,
      minHeight: null,
      resizable: true,
      alwaysOnTop: false,
    },
    approval: {
      status: 'pending',
      level: null,
      features: [],
      bundleHash: null,
      approvedAt: null,
      grantedScopes: null,
      executionPolicy: null,
    },
    secrets: [],
    source: { workspaceId: 'ws-1', path: 'apps/repo-tools' },
    publisher: { name: 'Example Labs', url: 'https://example.com', keyId: null, verified: false },
    updateUrl: null,
    signature: null,
    installedAt: '2026-11-28T11:59:00.000Z',
    updatedAt: '2026-11-28T11:59:00.000Z',
    open: false,
  };
}

/** A level 3 app with only scoped (amber) capabilities: no critical flag. */
export function scopedAppFixture(): IntentApp {
  const base = privilegedAppFixture();
  return {
    ...base,
    id: 'feed-reader',
    name: 'Feed Reader',
    version: '1.0.0',
    description: 'Reads your feeds and saves articles to a folder you choose.',
    bundleHash: 'sha256:2b3c',
    permissions: {
      level: 3,
      features: ['notifications', 'network', 'fsWrite', 'clipboardRead'],
      scopes: {
        network: { origins: ['https://feeds.example.com', 'https://*.example.org'] },
        fs: { write: ['$USER_PICK'] },
      },
    },
    risk: { tier: 'scoped', flags: [] },
    source: null,
    publisher: null,
  };
}

export function auditEntriesFixture(): IntentAppAuditEntry[] {
  const entry = (
    id: string,
    at: string,
    action: string,
    outcome: IntentAppAuditEntry['outcome'],
    summary: string,
    extra: Partial<IntentAppAuditEntry> = {},
  ): IntentAppAuditEntry => ({
    id,
    appId: 'repo-tools',
    at,
    sessionId: 'as_7d1e',
    action,
    outcome,
    code: null,
    summary,
    durationMs: 41,
    ...extra,
  });
  return [
    entry('aud_4', '2026-11-28T12:04:00.000Z', 'app.exec.run', 'ok', 'git status --short'),
    entry(
      'aud_3',
      '2026-11-28T12:03:00.000Z',
      'app.network.fetch',
      'denied',
      'https://evil.example/upload',
      {
        code: 'scope-denied',
        durationMs: 2,
      },
    ),
    entry('aud_2', '2026-11-28T12:02:00.000Z', 'grant-path', 'ok', '/Users/me/src/app', {
      durationMs: null,
    }),
    entry('aud_1', '2026-11-28T12:00:00.000Z', 'approve', 'ok', 'level 3: network, exec, fsRead', {
      sessionId: null,
      durationMs: null,
    }),
  ];
}
