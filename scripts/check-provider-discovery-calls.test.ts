// @verify-changed-triggers: src/**, scripts/check-provider-discovery-calls.mjs, package.json

import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ALLOWLIST,
  checkProviderDiscoveryCalls,
  collectSourceFiles,
  findProviderDiscoveryCalls,
  isScannedPath,
} from './check-provider-discovery-calls.mjs';

const file = (path: string, ...lines: string[]) => ({ path, content: lines.join('\n') });

describe('host.providerDiscovery call guard', () => {
  it.each([
    ['backendRequest without params', "await backendRequest('host.providerDiscovery');"],
    ['backendRequest with {}', "await backendRequest('host.providerDiscovery', {});"],
    [
      'backendRequest with workspaceId',
      "await backendRequest('host.providerDiscovery', { workspaceId });",
    ],
    [
      'generic backendRequest',
      "await backendRequest<DiscoveryResult>('host.providerDiscovery', { workspaceId });",
    ],
    ['backendRequest with variable params', "await backendRequest('host.providerDiscovery', p);"],
    ['backendRequest with spread params', "await backendRequest('host.providerDiscovery', ...a);"],
    ['transport request', "await resolveBackendTransport().request('host.providerDiscovery', {});"],
    [
      'optional transport request',
      'await this.transport?.request(`host.providerDiscovery`, { workspaceId });',
    ],
    ['method as const', "await backendRequest('host.providerDiscovery' as const, {});"],
    [
      'request split over lines',
      'const discovery = await backendRequest<DiscoveryResult>(',
      "  'host.providerDiscovery',",
      '  { workspaceId },',
      ');',
    ],
    ['saga call', "const d = yield* call(backendRequest, 'host.providerDiscovery', {});"],
    [
      'generic saga call',
      "const d = yield* call(backendRequest<Discovery>, 'host.providerDiscovery', { workspaceId });",
    ],
    ['saga tuple', "yield call([transport, transport.request], 'host.providerDiscovery', {});"],
    ['saga context call', "yield call({ context: t, fn: t.request }, 'host.providerDiscovery');"],
    ['Function.prototype.call', "await backendRequest.call(undefined, 'host.providerDiscovery');"],
    ['Function.prototype.bind', "const run = backendRequest.bind(null, 'host.providerDiscovery');"],
    ['saga fork', "yield fork(backendRequest, 'host.providerDiscovery', {});"],
    ['saga spawn', "yield spawn(backendRequest, 'host.providerDiscovery', { workspaceId });"],
    ['namespaced saga call', "yield effects.call(backendRequest, 'host.providerDiscovery');"],
    ['saga apply', "yield apply(transport, transport.request, ['host.providerDiscovery', {}]);"],
    ['Function.prototype.apply', "await backendRequest.apply(null, ['host.providerDiscovery']);"],
    ['an exported method constant', "export const DISCOVERY = 'host.providerDiscovery';"],
    ['a default-exported literal', "export default 'host.providerDiscovery';"],
    [
      'importing PROVIDER_DISCOVERY_METHOD',
      "import { PROVIDER_DISCOVERY_METHOD } from '$shared/provider-discovery-cache';",
    ],
    [
      'importing aliased PROVIDER_DISCOVERY_METHOD',
      "import { PROVIDER_DISCOVERY_METHOD as M } from '$shared/provider-discovery-cache';",
    ],
    [
      're-exporting PROVIDER_DISCOVERY_METHOD',
      "export { PROVIDER_DISCOVERY_METHOD } from '$shared/provider-discovery-cache';",
    ],
    [
      'destructuring PROVIDER_DISCOVERY_METHOD from a namespace import',
      "import * as cache from '$shared/provider-discovery-cache';",
      'const { PROVIDER_DISCOVERY_METHOD } = cache;',
    ],
  ])('flags direct discovery usage: %s', (_name, ...lines) => {
    const hits = findProviderDiscoveryCalls(lines.join('\n'));
    const expectedLine =
      lines.findIndex(
        (line) =>
          line.includes('host.providerDiscovery') || line.includes('PROVIDER_DISCOVERY_METHOD'),
      ) + 1;
    expect(hits).toEqual([{ line: expectedLine, text: lines[expectedLine - 1]?.trim() }]);
  });

  it('follows a method name held in a same-file constant or namespace import', () => {
    const lines = [
      "import * as cache from '$shared/provider-discovery-cache';",
      "const DISCOVERY = 'host.providerDiscovery';",
      "const METHODS = { discovery: 'host.providerDiscovery' } as const;",
      'await backendRequest(DISCOVERY, {});',
      'await transport.request(METHODS.discovery, { workspaceId });',
      'yield* call(backendRequest, DISCOVERY, { workspaceId });',
      'await backendRequest(cache.PROVIDER_DISCOVERY_METHOD, {});',
      'if (method === DISCOVERY) return snapshot;',
    ];
    expect(findProviderDiscoveryCalls(lines.join('\n'))).toEqual(
      [4, 5, 6, 7].map((line) => ({ line, text: lines[line - 1] })),
    );
  });

  it.each([
    ['the shared discovery client', 'await getProviderDiscovery({ workspaceId });'],
    [
      'importing other helpers from provider-discovery-cache',
      "import { PROVIDER_DISCOVERY_CACHE_TTL_MS, isProviderDiscoveryInvalidatingEvent } from '$shared/provider-discovery-cache';",
    ],
    [
      'type-only import of PROVIDER_DISCOVERY_METHOD',
      "import type { PROVIDER_DISCOVERY_METHOD } from '$shared/provider-discovery-cache';",
    ],
    [
      'inline type-only import of PROVIDER_DISCOVERY_METHOD',
      "import { type PROVIDER_DISCOVERY_METHOD } from '$shared/provider-discovery-cache';",
    ],
    ['another method', "await backendRequest('host.providerAuthStatus', { workspaceId });"],
    ['a non-request call', "log('host.providerDiscovery', {});"],
    ['a saga call of another function', "yield call(track, 'host.providerDiscovery', {});"],
    ['a saga fork of another function', "yield fork(track, 'host.providerDiscovery');"],
    ['an apply of another function', "yield apply(log, log.info, ['host.providerDiscovery', {}]);"],
    ['a local method constant', "const DISCOVERY = 'host.providerDiscovery';"],
    ['an unrelated export', "const DISCOVERY = 'host.providerDiscovery'; export { OTHER };"],
    ['a string comparison', "if (method === 'host.providerDiscovery') return { providers: [] };"],
    ['a line comment', "// backendRequest('host.providerDiscovery', {}) bypasses the cache"],
    ['a block comment', "/* transport.request('host.providerDiscovery') */"],
  ])('ignores %s', (_name, ...lines) => {
    expect(findProviderDiscoveryCalls(lines.join('\n'))).toEqual([]);
  });

  it('reads Svelte script blocks and fails closed on discovery references in markup', () => {
    const component = (markup: string) =>
      [
        '<script lang="ts">',
        '  const load = () => getProviderDiscovery();',
        "  const direct = () => backendRequest('host.providerDiscovery', {});",
        '</script>',
        markup,
      ].join('\n');
    expect(
      findProviderDiscoveryCalls(component('<p>host.providerDiscovery</p>'), 'A.svelte'),
    ).toEqual([
      { line: 3, text: "const direct = () => backendRequest('host.providerDiscovery', {});" },
    ]);
    const inMarkup =
      "<button onclick={() => backendRequest('host.providerDiscovery', { workspaceId })} />";
    expect(findProviderDiscoveryCalls(component(inMarkup), 'A.svelte')).toEqual([
      { line: 3, text: "const direct = () => backendRequest('host.providerDiscovery', {});" },
      { line: 5, text: inMarkup },
    ]);
    const constantInMarkup =
      '<button onclick={() => backendRequest(PROVIDER_DISCOVERY_METHOD, {})} />';
    expect(findProviderDiscoveryCalls(component(constantInMarkup), 'A.svelte')).toEqual([
      { line: 3, text: "const direct = () => backendRequest('host.providerDiscovery', {});" },
      { line: 5, text: constantInMarkup },
    ]);
  });

  it.each([
    ['src/features/providers/provider-discovery.client.ts', true],
    ['src/shared/provider-discovery-cache.ts', true],
    ['src/store/renderer/slices/provider-catalog/workspace-catalog-saga.ts', true],
    ['src/routes/+layout.svelte', true],
    ['src/lib/browser-mock.ts', true],
    ['src/main/index.ts', false],
    ['src/features/backend/main/backend.ipc.ts', false],
    ['src/features/providers/main/provider-availability.service.ts', false],
    ['src/shared/main/paths.ts', false],
    ['src/store/main/store.ts', false],
    ['src/features/providers/provider-discovery.client.test.ts', false],
    ['src/routes/__tests__/daemon-request-budgets.test.ts', false],
    ['src/test/fake-daemon-socket.ts', false],
    ['src/__mocks__/electron.ts', false],
    ['src/lib/client/mocks/browser-mock.ts', false],
    ['src/features/hud/components/dock-conversation-wire.preview-fixtures.ts', false],
    ['src/app.css', false],
  ])('scans %s: %s', (filePath, scanned) => {
    expect(isScannedPath(filePath)).toBe(scanned);
  });

  it('reports hits in renderer source only', () => {
    const call = "await backendRequest('host.providerDiscovery', {});";
    const files = [
      file('src/features/providers/other.ts', call),
      file('src/features/providers/main/provider-availability.service.ts', call),
      file('src/features/providers/other.test.ts', call),
      file('src/lib/client/mocks/browser-mock.ts', call),
    ];
    expect(checkProviderDiscoveryCalls(files, {})).toEqual({
      hits: [{ path: 'src/features/providers/other.ts', line: 1, text: call }],
      stale: [],
      unreadable: [],
    });
  });

  it.each([
    [
      'an exported object member',
      ["export const METHODS = { discovery: 'host.providerDiscovery' } as const;"],
      'await backendRequest(METHODS.discovery, {});',
      1,
    ],
    [
      'an export statement',
      ["const DISCOVERY = 'host.providerDiscovery';", 'export { DISCOVERY };'],
      'await backendRequest(DISCOVERY, {});',
      1,
    ],
    [
      'a renamed export',
      ["const DISCOVERY = 'host.providerDiscovery';", 'export { DISCOVERY as METHOD };'],
      'await transport.request(METHOD, {});',
      1,
    ],
    [
      'a default export',
      ["const DISCOVERY = 'host.providerDiscovery';", 'export default DISCOVERY;'],
      'await backendRequest(DISCOVERY, {});',
      1,
    ],
    [
      'an object holding a constant, exported by statement',
      [
        "const DISCOVERY = 'host.providerDiscovery';",
        'const METHODS = { DISCOVERY, other: DISCOVERY };',
        'export { METHODS };',
      ],
      'yield* call(backendRequest, METHODS.DISCOVERY);',
      2,
    ],
  ])(
    'fails closed on a discovery constant another module can import: %s',
    (_name, declaration, request, line) => {
      const files = [
        file('src/features/providers/methods.ts', ...declaration),
        file(
          'src/features/providers/caller.ts',
          "import { METHODS, DISCOVERY } from './methods';",
          request,
        ),
      ];
      expect(checkProviderDiscoveryCalls(files, {})).toEqual({
        hits: [{ path: 'src/features/providers/methods.ts', line, text: declaration[line - 1] }],
        stale: [],
        unreadable: [],
      });
    },
  );

  it('accepts an allowlisted file and reports a stale allowlist entry', () => {
    const allowlist = {
      'src/features/providers/provider-discovery.client.ts': 'shared discovery client',
      'src/features/providers/unused.ts': 'no direct call left',
    };
    const files = [
      file(
        'src/features/providers/provider-discovery.client.ts',
        "import { PROVIDER_DISCOVERY_METHOD } from '$shared/provider-discovery-cache';",
      ),
      file('src/features/providers/unused.ts', 'await getProviderDiscovery();'),
    ];
    expect(checkProviderDiscoveryCalls(files, allowlist)).toEqual({
      hits: [],
      stale: ['src/features/providers/unused.ts'],
      unreadable: [],
    });
  });

  it('reports a candidate file it cannot parse, even when allowlisted', () => {
    const broken = "const d = await backendRequest('host.providerDiscovery', { workspaceId ;";
    const files = [
      file('src/features/providers/broken.ts', broken),
      file('src/features/providers/provider-discovery.client.ts', broken),
      file('src/features/providers/unrelated.ts', 'const = ;'),
    ];
    const { unreadable } = checkProviderDiscoveryCalls(files, {
      'src/features/providers/provider-discovery.client.ts': 'shared client',
    });
    expect(unreadable).toEqual([
      { path: 'src/features/providers/broken.ts', line: 1, message: expect.any(String) },
      {
        path: 'src/features/providers/provider-discovery.client.ts',
        line: 1,
        message: expect.any(String),
      },
    ]);
  });

  it('passes on the current tree, keeps allowlist current, and fails on a new direct call', () => {
    const tree = collectSourceFiles(process.cwd());
    expect(Object.keys(ALLOWLIST)).toContain('src/features/providers/provider-discovery.client.ts');
    expect(checkProviderDiscoveryCalls(tree)).toEqual({ hits: [], stale: [], unreadable: [] });
    const added = file(
      'src/features/providers/direct-caller.ts',
      "const discovery = await backendRequest('host.providerDiscovery', { workspaceId });",
    );
    expect(checkProviderDiscoveryCalls([...tree, added]).hits).toEqual([
      { path: added.path, line: 1, text: added.content },
    ]);
  });

  it('is wired into lint:architecture', () => {
    const { scripts } = JSON.parse(fs.readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['lint:provider-discovery-calls']).toBe(
      'node scripts/check-provider-discovery-calls.mjs',
    );
    expect(scripts['lint:architecture']).toContain('pnpm-run.mjs lint:provider-discovery-calls');
  });
});
