import { describe, expect, it } from 'vitest';
import { findRendererSideEffectBoundaryViolations } from './check-renderer-side-effect-boundaries.mjs';

const registry = {
  path: 'src/store/renderer/middleware.ts',
  content: [
    "import { createStoreGuardMiddleware } from '../../store/utils/store-guard-middleware';",
    "import { createBatchingMiddleware } from './middlewares/batch';",
    "import { createActionRingBufferMiddleware } from './middlewares/action-ring-buffer';",
    "import { createReferenceChangeDetectorMiddleware } from './middlewares/state-reference-checks';",
    "import { createStructuredCloneCheckerMiddleware } from './middlewares/structured-clone-checker';",
    'createStoreGuardMiddleware()',
    'createBatchingMiddleware()',
    'createActionRingBufferMiddleware()',
    'createReferenceChangeDetectorMiddleware()',
    'createStructuredCloneCheckerMiddleware()',
  ].join('\n'),
};

const configuredStore = {
  path: 'src/store/renderer/configured-store.ts',
  content: [
    "import { Store } from '@themislib/themis/svelte-store';",
    "import { middleware } from './middleware';",
    "import { reducers } from './reducer';",
    'class RendererStore extends Store {}',
    'export const store = new RendererStore(reducers, middleware, { logReduxActions: false });',
  ].join('\n'),
};

describe('renderer side-effect boundary guard', () => {
  it('allows the five approved middleware and reusable non-middleware utilities', () => {
    const files = [
      registry,
      {
        path: 'src/features/agent/read-helper.ts',
        content: [
          '// registerMockIpcHandler() and createPersistenceMiddleware() are documentation only',
          'const example = "addMockIpcListener()";',
          'export async function load() { await backendRequest(); setTimeout(toast, 1); }',
        ].join('\n'),
      },
      {
        path: 'src/shared/type-system/validation.ts',
        content: 'export function createValidationMiddleware() { return validate; }',
      },
      {
        path: 'src/store/renderer/seeders/misc-ui-events-seeder.ts',
        content: [
          "import { registerMockIpcHandler as register } from '$shared/ipc-mock-router';",
          "register('window:open-new', async () => undefined);",
        ].join('\n'),
      },
    ];
    expect(findRendererSideEffectBoundaryViolations(files)).toEqual([]);
  });

  it('allows the configured Store to consume the central middleware registry exactly once', () => {
    expect(findRendererSideEffectBoundaryViolations([registry, configuredStore])).toEqual([]);
  });

  it('rejects a new business middleware factory', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/features/tasks/task-service.ts',
        content: [
          "import type { StoreMiddleware as Middleware } from '@themislib/themis/types';",
          'export function buildTaskEffects(): Middleware { return (() => undefined) as never; }',
          'export const createTaskService = (): Middleware => (() => undefined) as never;',
        ].join('\n'),
      },
      {
        path: 'src/features/tasks/task-types.ts',
        content: "export type { StoreMiddleware as TaskEffects } from '@themislib/themis/types';",
      },
      {
        path: 'src/features/tasks/barrel-task-service.ts',
        content: [
          "import type { TaskEffects as Effects } from './task-types';",
          'export const makeTaskEffects = (): Effects => (() => undefined) as never;',
        ].join('\n'),
      },
    ]);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.stringContaining('StoreMiddleware is restricted'),
        expect.stringContaining('unapproved side-effect factory buildTaskEffects'),
        expect.stringContaining('unapproved side-effect factory createTaskService'),
        expect.stringContaining('unapproved side-effect factory makeTaskEffects'),
      ]),
    );
  });

  it('resolves StoreMiddleware through a namespace imported from a local barrel', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/features/tasks/task-types.ts',
        content: "export type { StoreMiddleware } from '@themislib/themis/types';",
      },
      {
        path: 'src/features/tasks/task-effects.ts',
        content: [
          "import type * as effects from './task-types';",
          'export const buildTaskEffects = (): effects.StoreMiddleware => (() => undefined) as never;',
        ].join('\n'),
      },
    ]);
    expect(violations).toEqual([
      expect.stringContaining('unapproved side-effect factory buildTaskEffects'),
    ]);
  });

  it('rejects an untyped conventionally named renderer middleware factory', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/features/tasks/task-middleware.ts',
        content: 'export function createTaskMiddleware() { return () => (next) => next; }',
      },
    ]);
    expect(violations).toEqual([
      expect.stringContaining(
        'task-middleware.ts: unapproved side-effect factory createTaskMiddleware',
      ),
    ]);
  });

  it('normalizes a local TypeScript barrel imported with a .js specifier', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/features/tasks/task-types.ts',
        content: "export type { StoreMiddleware as TaskEffects } from '@themislib/themis/types';",
      },
      {
        path: 'src/features/tasks/task-effects.ts',
        content: [
          "import type { TaskEffects as Effects } from './task-types.js';",
          'export const buildTaskEffects = (): Effects => (() => undefined) as never;',
        ].join('\n'),
      },
    ]);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.stringContaining('StoreMiddleware is restricted'),
        expect.stringContaining('unapproved side-effect factory buildTaskEffects'),
      ]),
    );
  });

  it('allows notifications to consume admitted events without an IPC registration', () => {
    expect(
      findRendererSideEffectBoundaryViolations([
        registry,
        {
          path: 'src/store/renderer/slices/notifications/sagas/notifications-saga.ts',
          content: [
            "import { actionChannel } from 'typed-redux-saga';",
            "import { eventReceived } from '../../workspace-events/workspace-events-slice';",
            'export function* webNotificationSaga() { yield* actionChannel(eventReceived); }',
          ].join('\n'),
        },
      ]),
    ).toEqual([]);
  });

  it.each(['addMockIpcListener', 'registerMockIpcHandler'])(
    'rejects reintroducing %s in the notification saga',
    (registrar) => {
      expect(
        findRendererSideEffectBoundaryViolations([
          registry,
          {
            path: 'src/store/renderer/slices/notifications/sagas/notifications-saga.ts',
            content: [
              `import { ${registrar} as register } from '$shared/ipc-mock-router';`,
              "register('agent:idle', () => {});",
            ].join('\n'),
          },
        ]),
      ).toEqual([
        expect.stringContaining(
          'new renderer IPC bridge registration requires architecture review',
        ),
      ]);
    },
  );

  it('rejects aliased, namespace, and barrel-reexported IPC bridge registrations', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/features/tasks/task-bridge.ts',
        content: [
          "import { registerMockIpcHandler as register } from '$shared/ipc-mock-router';",
          "import * as ipc from '$shared/ipc-mock-router';",
          "register('task:list', async () => []);",
          "ipc.addMockIpcListener('task:changed', () => {});",
        ].join('\n'),
      },
      {
        path: 'src/features/tasks/task-bridge-barrel.ts',
        content:
          "export { registerMockIpcHandler as installTaskHandler } from '$shared/ipc-mock-router';",
      },
      {
        path: 'src/features/tasks/task-bridge-consumer.ts',
        content: [
          "import { installTaskHandler as wireTask } from './task-bridge-barrel';",
          "wireTask('task:get', async () => undefined);",
        ].join('\n'),
      },
    ]);
    expect(violations).toHaveLength(3);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.stringContaining('task-bridge.ts'),
        expect.stringContaining('task-bridge-consumer.ts'),
      ]),
    );
  });

  it('rejects direct Store middleware registration through constructor aliases and addMiddleware', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/features/tasks/task-store-barrel.ts',
        content: "export { Store as RendererStore } from '@themislib/themis/svelte-store';",
      },
      {
        path: 'src/features/tasks/task-store.ts',
        content: [
          "import { RendererStore as TaskStore } from './task-store-barrel';",
          'const store = new TaskStore({}, [taskMiddleware]);',
          'store.addMiddleware(otherMiddleware);',
        ].join('\n'),
      },
    ]);
    expect(violations).toEqual([
      expect.stringContaining('direct Store middleware registration is not allowed'),
      expect.stringContaining('direct Store middleware registration is not allowed'),
    ]);
  });

  it.each([
    ['addMiddleware', `${configuredStore.content}\nstore.addMiddleware(undefined as never);`],
    [
      'a second Store constructor',
      `${configuredStore.content}\nnew Store(reducers, [undefined as never]);`,
    ],
  ])('rejects configured-store bypass through %s', (_bypass, content) => {
    expect(
      findRendererSideEffectBoundaryViolations([registry, { ...configuredStore, content }]),
    ).toEqual([
      expect.stringContaining(
        'src/store/renderer/configured-store.ts: direct Store middleware registration is not allowed',
      ),
    ]);
  });

  it.each([
    [
      'a function declaration parameter',
      [
        "import { Store } from '@themislib/themis/svelte-store';",
        'function install(store: Store) {',
        '  store.addMiddleware(otherMiddleware);',
        '}',
      ].join('\n'),
    ],
    [
      'an arrow function parameter',
      [
        "import { Store } from '@themislib/themis/svelte-store';",
        'const install = (store: Store) => {',
        '  store.addMiddleware(otherMiddleware);',
        '};',
      ].join('\n'),
    ],
    [
      'a class method parameter',
      [
        "import { Store } from '@themislib/themis/svelte-store';",
        'class Installer {',
        '  install(store: Store) {',
        '    store.addMiddleware(otherMiddleware);',
        '  }',
        '}',
      ].join('\n'),
    ],
    [
      'a namespace-qualified parameter type',
      [
        "import * as themis from '@themislib/themis/svelte-store';",
        'function install(store: themis.Store) {',
        '  store.addMiddleware(otherMiddleware);',
        '}',
      ].join('\n'),
    ],
  ])('rejects direct Store middleware registration via %s', (_variant, content) => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      { path: 'src/features/tasks/task-install.ts', content },
    ]);
    expect(violations).toEqual([
      expect.stringContaining('direct Store middleware registration is not allowed'),
    ]);
  });

  it('allows a non-Store-typed function parameter to call addMiddleware', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/features/tasks/task-install.ts',
        content: [
          'function install(store: SomeOtherType) {',
          '  store.addMiddleware(otherMiddleware);',
          '}',
        ].join('\n'),
      },
    ]);
    expect(violations).toEqual([]);
  });

  it('allows unrelated objects that happen to expose addMiddleware', () => {
    expect(
      findRendererSideEffectBoundaryViolations([
        registry,
        {
          path: 'src/features/schema/schema.ts',
          content: 'schema.addMiddleware(validateSchema);',
        },
      ]),
    ).toEqual([]);
  });

  it('pins backend bridges including native desktop permissions without allowing further expansion', () => {
    const channels = [
      'backend:get-status',
      'backend:node-capabilities',
      'backend:read-principal',
      'backend:spawn-sidecar',
      'backend:open-local-and-spawn',
      'backend:restart-orphaned-sidecar',
      'backend:get-sidecar-run-log',
      'backend:desktop-permissions',
      'backend:desktop-os-permissions',
    ];
    const seeder = (names: string[]) => ({
      path: 'src/store/renderer/seeders/backend-status-bridge-seeder.ts',
      content: [
        "import { registerMockIpcHandler } from '$shared/ipc-mock-router';",
        ...names.map((name) => `registerMockIpcHandler('${name}', async () => undefined);`),
      ].join('\n'),
    });
    expect(findRendererSideEffectBoundaryViolations([registry, seeder(channels)])).toEqual([]);
    expect(
      findRendererSideEffectBoundaryViolations([
        registry,
        seeder([...channels, 'backend:unreviewed']),
      ]),
    ).toEqual([expect.stringContaining('reviewed renderer IPC bridge registrations changed')]);
  });

  it('pins the user MCP bridge seeder to its reviewed registration', () => {
    const seeder = (channels: string[]) => ({
      path: 'src/store/renderer/seeders/user-mcp-bridge-seeder.ts',
      content: [
        "import { registerMockIpcHandler } from '$shared/ipc-mock-router';",
        ...channels.map(
          (channel) => `registerMockIpcHandler('${channel}', async () => undefined);`,
        ),
      ].join('\n'),
    });
    expect(
      findRendererSideEffectBoundaryViolations([registry, seeder(['user-mcp:authenticate'])]),
    ).toEqual([]);
    expect(
      findRendererSideEffectBoundaryViolations([
        registry,
        seeder(['user-mcp:authenticate', 'user-mcp:unreviewed']),
      ]),
    ).toEqual([expect.stringContaining('reviewed renderer IPC bridge registrations changed')]);
  });

  it('rejects expansion of an approved bridge path', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/store/renderer/seeders/misc-ui-events-seeder.ts',
        content: [
          "import { registerMockIpcHandler as register } from '$shared/ipc-mock-router';",
          "register('window:open-new', async () => undefined);",
          "register('window:unreviewed', async () => undefined);",
        ].join('\n'),
      },
    ]);
    expect(violations).toEqual([
      expect.stringContaining('reviewed renderer IPC bridge registrations changed'),
    ]);
  });

  it('names forwarded() when a reviewed bridge count changes', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/store/renderer/seeders/misc-ui-events-seeder.ts',
        content: [
          "import { registerMockIpcHandler as register } from '$shared/ipc-mock-router';",
          "register('window:open-new', async () => undefined);",
          "register('window:unreviewed', async () => ({ opened: false }));",
        ].join('\n'),
      },
    ]);
    expect(violations).toEqual([
      expect.stringMatching(
        /registerMockIpcHandler 2, reviewed 1.*forwarded\(channel, browserFallback\) in src\/shared\/ipc-registry\.ts.*only for richer browser behavior/,
      ),
    ]);
  });

  it('names forwarded() for a bridge registration in an unreviewed file', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/store/renderer/seeders/build-info-seeder.ts',
        content: [
          "import { registerMockIpcHandler } from '$shared/ipc-mock-router';",
          "registerMockIpcHandler('app:unreviewed', async () => ({ ok: false }));",
        ].join('\n'),
      },
    ]);
    expect(violations).toEqual([
      expect.stringMatching(/requires architecture review.*forwarded\(channel, browserFallback\)/),
    ]);
  });

  // cloudlands-fe#5201 added a hand-written app:get-build-info bridge and raised the reviewed
  // count to match, so only the pass-through check could catch it.
  it.each([
    [
      'a guarded bridge with a constant fallback',
      [
        'registerMockIpcHandler(IPC_CHANNELS.APP.GET_BUILD_INFO, async (payload?: unknown) => {',
        "  const bridge = typeof window !== 'undefined' ? window.electronAPI : undefined;",
        "  if (bridge && typeof bridge.invoke === 'function') {",
        '    return bridge.invoke(IPC_CHANNELS.APP.GET_BUILD_INFO, payload);',
        '  }',
        '  return undefined;',
        '});',
      ],
    ],
    [
      'a concise optional-chained bridge',
      [
        'registerMockIpcHandler(IPC_CHANNELS.APP.GET_BUILD_INFO, (arg) =>',
        '  window.electronAPI?.invoke(IPC_CHANNELS.APP.GET_BUILD_INFO, arg),',
        ');',
      ],
    ],
    [
      'a conditional bridge without a payload',
      [
        'registerMockIpcHandler(IPC_CHANNELS.APP.GET_BUILD_INFO, async function () {',
        '  const invoke = window.electronAPI?.invoke;',
        '  return invoke ? await invoke(IPC_CHANNELS.APP.GET_BUILD_INFO) : undefined;',
        '});',
      ],
    ],
  ])('rejects a new pass-through bridge: %s', (_shape, handler) => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/store/renderer/seeders/misc-ui-events-seeder.ts',
        content: [
          "import { registerMockIpcHandler } from '$shared/ipc-mock-router';",
          "import { IPC_CHANNELS } from '$shared/ipc-registry';",
          ...handler,
        ].join('\n'),
      },
    ]);
    expect(violations).toEqual([
      expect.stringMatching(
        /misc-ui-events-seeder\.ts: pass-through IPC bridge handlers rose from 0 to 1 \(line 3: IPC_CHANNELS\.APP\.GET_BUILD_INFO\).*forwarded\(channel, browserFallback\) in src\/shared\/ipc-registry\.ts/,
      ),
    ]);
  });

  it.each([
    [
      'reshapes the payload',
      "async (arg) => window.electronAPI?.invoke('window:open-new', { ...arg, focus: true })",
    ],
    [
      'reshapes the result',
      "async (arg) => (await window.electronAPI?.invoke('window:open-new', arg)) ?? false",
    ],
    [
      'has another side effect',
      "async (arg) => { track('open'); return window.electronAPI?.invoke('window:open-new', arg); }",
    ],
    ['calls another channel', "async (arg) => window.electronAPI?.invoke('window:open', arg)"],
  ])('allows a richer bridge that %s', (_behavior, handler) => {
    expect(
      findRendererSideEffectBoundaryViolations([
        registry,
        {
          path: 'src/store/renderer/seeders/misc-ui-events-seeder.ts',
          content: [
            "import { registerMockIpcHandler } from '$shared/ipc-mock-router';",
            `registerMockIpcHandler('window:open-new', ${handler});`,
          ].join('\n'),
        },
      ]),
    ).toEqual([]);
  });

  it('pins grandfathered pass-through bridges and asks to lower the baseline after a migration', () => {
    const seeder = (handler: string) => ({
      path: 'src/store/renderer/seeders/invite-notice-bridge-seeder.ts',
      content: [
        "import { registerMockIpcHandler } from '$shared/ipc-mock-router';",
        "for (const channel of ['invite-notice:ack', 'invite-notice:response']) {",
        `  registerMockIpcHandler(channel, ${handler});`,
        '}',
      ].join('\n'),
    });
    expect(
      findRendererSideEffectBoundaryViolations([
        registry,
        seeder('async (payload) => window.electronAPI?.invoke(channel, payload)'),
      ]),
    ).toEqual([]);
    expect(
      findRendererSideEffectBoundaryViolations([
        registry,
        seeder(
          'async (payload) => { log(channel); return window.electronAPI?.invoke(channel, payload); }',
        ),
      ]),
    ).toEqual([
      expect.stringContaining(
        'invite-notice-bridge-seeder.ts: pass-through IPC bridge handlers fell from 1 to 0; lower its PASS_THROUGH_BRIDGE_BASELINE entry',
      ),
    ]);
  });

  it('rejects alternate-named calls in the approved middleware registry', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      { ...registry, content: `${registry.content}\ninstallTaskEffects()` },
    ]);
    expect(violations).toEqual([
      expect.stringContaining('registry must contain exactly the 5 approved middleware factories'),
    ]);
  });

  it.each([
    ['removed', registry.content.replace('createBatchingMiddleware()\n', '')],
    [
      'replaced',
      registry.content.replace('createBatchingMiddleware()', 'createUnapprovedMiddleware()'),
    ],
    ['duplicated', `${registry.content}\ncreateBatchingMiddleware()`],
  ])('rejects an approved factory that is %s in the registry', (_change, content) => {
    expect(findRendererSideEffectBoundaryViolations([{ ...registry, content }])).toEqual([
      expect.stringContaining(
        'src/store/renderer/middleware.ts: registry must contain exactly the 5 approved middleware factories',
      ),
    ]);
  });

  it('fails closed on TypeScript parse diagnostics', () => {
    const violations = findRendererSideEffectBoundaryViolations([
      registry,
      {
        path: 'src/features/tasks/malformed.ts',
        content: 'export function malformed(: void {',
      },
    ]);
    expect(violations).toEqual([
      expect.stringContaining('malformed.ts:1: TypeScript parse failure'),
    ]);
  });
});
