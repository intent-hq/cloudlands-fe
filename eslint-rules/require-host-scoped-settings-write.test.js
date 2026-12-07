// @vitest-environment node
// The ratchet lints every file in the rule's eslint.config.js scope and verifies
// parentScopedFiles against the host-scoped parent sagas and root saga registry.
// @verify-changed-triggers: src/store/renderer/sagas.ts,
//   src/store/renderer/slices/**/*.{js,mjs,ts},
//   src/features/**/*saga*.{js,mjs,ts},
//   eslint.config.js,
//   eslint-rules/baselines/require-host-scoped-settings-write/**
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLint, RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import { describe, expect, it } from 'vitest';
import {
  baselineCounts,
  findBaselineGrowth,
  loadBaseline,
  readComparisonBaseline,
  updateBaselineCommand,
} from './lib/baseline-ratchet.js';
import { RATCHET_LINT_TIMEOUT, ratchetLintCounts } from './lib/ratchet-lint.js';
import rule from './require-host-scoped-settings-write.js';

const root = process.cwd();
const ruleName = 'require-host-scoped-settings-write';
const baselineTree = loadBaseline({ cwd: root, rules: [ruleName] });
const baseline = baselineCounts(baselineTree[ruleName]) ?? {};
const updateCommand = updateBaselineCommand(ruleName);
const ruleId = `intent/${ruleName}`;

const sourceRelative = 'src/store/renderer/slices/example/sagas/example-saga.ts';
const filename = path.resolve(sourceRelative);
const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module', parser: tsParser },
});

const error = (line) => ({ messageId: 'unscopedSettingsWrite', line });

const HOST_SCOPED_CONTAINERS = [
  'src/store/renderer/slices/settings-events/sagas/settings-hydration-saga.ts',
  'src/store/renderer/slices/principal/sagas/host-owner-services-saga.ts',
];
const ROOT_SAGAS_FILE = 'src/store/renderer/sagas.ts';

function parseTsFile(relativeFile) {
  const source = fs.readFileSync(path.join(root, relativeFile), 'utf8');
  return tsParser.parse(source, {
    ecmaVersion: 2022,
    sourceType: 'module',
    range: true,
    loc: true,
  });
}

const PATH_ALIASES = [
  ['$store/', 'src/store/'],
  ['$features/', 'src/features/'],
  ['$lib/', 'src/lib/'],
  ['$shared/', 'src/shared/'],
];

function resolveImportToRelative(fromFile, specifier) {
  let base = null;
  if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(path.join(root, fromFile)), specifier);
  } else {
    for (const [prefix, target] of PATH_ALIASES) {
      if (specifier.startsWith(prefix)) {
        base = path.join(root, target, specifier.slice(prefix.length));
        break;
      }
    }
  }
  if (!base) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.js`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return path.relative(root, candidate).split(path.sep).join('/');
    }
  }
  return null;
}

function walkAst(node, visitor) {
  if (!node || typeof node !== 'object') return;
  visitor(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item.type === 'string') walkAst(item, visitor);
      }
    } else if (value && typeof value.type === 'string') {
      walkAst(value, visitor);
    }
  }
}

/**
 * Package-relative files whose imported saga is invoked inside a
 * `takeLatestFromSelector(selectHostAdministrationContext, ...)` callback in `containerFile`.
 */
function mountedInsideHostAdminContainer(containerFile) {
  const ast = parseTsFile(containerFile);
  const imports = new Map();
  const fnDecls = new Map();
  const hostAdminSelectorNames = new Set();

  for (const stmt of ast.body) {
    if (stmt.type === 'ImportDeclaration' && stmt.importKind !== 'type') {
      const resolved = resolveImportToRelative(containerFile, stmt.source.value);
      for (const spec of stmt.specifiers) {
        if (spec.type !== 'ImportSpecifier' || spec.importKind === 'type') continue;
        const imported = spec.imported.name ?? spec.imported.value;
        if (
          /principal-selectors(?:\.[jt]s)?$/.test(stmt.source.value) &&
          imported === 'selectHostAdministrationContext'
        ) {
          hostAdminSelectorNames.add(spec.local.name);
        }
        if (resolved) imports.set(spec.local.name, resolved);
      }
    }
    if (stmt.type === 'FunctionDeclaration' && stmt.id) {
      fnDecls.set(stmt.id.name, stmt);
    }
    if (
      stmt.type === 'ExportNamedDeclaration' &&
      stmt.declaration?.type === 'FunctionDeclaration'
    ) {
      if (stmt.declaration.id) fnDecls.set(stmt.declaration.id.name, stmt.declaration);
    }
  }

  const mounted = new Set();
  const visitedFns = new Set();
  const collectFromBody = (node) => {
    walkAst(node, (child) => {
      if (child.type !== 'Identifier') return;
      if (imports.has(child.name)) mounted.add(imports.get(child.name));
      const localFn = fnDecls.get(child.name);
      if (localFn && !visitedFns.has(localFn)) {
        visitedFns.add(localFn);
        collectFromBody(localFn.body);
      }
    });
  };

  walkAst(ast, (node) => {
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      node.callee.name === 'takeLatestFromSelector' &&
      node.arguments[0]?.type === 'Identifier' &&
      hostAdminSelectorNames.has(node.arguments[0].name)
    ) {
      const handler = node.arguments[1];
      if (!handler) return;
      if (handler.type === 'Identifier' && fnDecls.has(handler.name)) {
        collectFromBody(fnDecls.get(handler.name).body);
      } else {
        collectFromBody(handler);
      }
    }
  });
  return mounted;
}

/** Package-relative files imported and registered in `src/store/renderer/sagas.ts`. */
function rootRegisteredSagaFiles() {
  const ast = parseTsFile(ROOT_SAGAS_FILE);
  const imports = new Map();
  for (const stmt of ast.body) {
    if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type') continue;
    const resolved = resolveImportToRelative(ROOT_SAGAS_FILE, stmt.source.value);
    if (!resolved) continue;
    for (const spec of stmt.specifiers) {
      if (spec.type === 'ImportSpecifier' && spec.importKind !== 'type') {
        imports.set(spec.local.name, resolved);
      }
    }
  }
  const registered = new Set();
  walkAst(ast, (node) => {
    if (
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      node.id.name === 'sagas'
    ) {
      walkAst(node.init, (child) => {
        if (child.type === 'Identifier' && imports.has(child.name)) {
          registered.add(imports.get(child.name));
        }
      });
    }
  });
  return registered;
}

describe('require-host-scoped-settings-write guidance', () => {
  it('points at host-scoping patterns and the incident', () => {
    const message = rule.meta.messages.unscopedSettingsWrite;
    expect(message).toContain('selectHostAdministrationContext');
    expect(message).toContain('selectCanAdministerHost');
    expect(message).toContain('settingsHydrationSaga');
    expect(message).toContain('setup-scripts-saga.ts');
    expect(message).toContain('agent-failure-group-saga.ts');
    expect(message).toContain('cloudlands-fe#5425');
  });

  it('declares baseline and parentScopedFiles in its schema', () => {
    expect(rule.meta.schema[0].properties).toEqual({
      baseline: {
        type: 'object',
        additionalProperties: { type: 'integer', minimum: 1 },
      },
      parentScopedFiles: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        uniqueItems: true,
      },
    });
  });
});

describe('require-host-scoped-settings-write parent-scoped sagas', () => {
  it('mounts every parentScopedFiles entry exclusively under a host-admin container, never at root', async () => {
    const { default: config } = await import(
      pathToFileURL(path.join(root, 'eslint.config.js')).href
    );
    const entry = config.find((item) => item.rules?.[ruleId]);
    expect(entry, `${ruleId} must be configured in eslint.config.js`).toBeDefined();
    const setting = entry.rules[ruleId];
    const parentScopedFiles = Array.isArray(setting) ? (setting[1]?.parentScopedFiles ?? []) : [];
    expect(parentScopedFiles.length).toBeGreaterThan(0);

    const mounted = new Set(
      HOST_SCOPED_CONTAINERS.flatMap((container) => [
        ...mountedInsideHostAdminContainer(container),
      ]),
    );
    const rootRegistered = rootRegisteredSagaFiles();

    for (const file of parentScopedFiles) {
      expect(fs.existsSync(path.join(root, file)), `${file} does not exist`).toBe(true);
      expect(
        mounted.has(file),
        `${file} is listed in parentScopedFiles but is not mounted inside takeLatestFromSelector(selectHostAdministrationContext, ...) in settingsHydrationSaga or hostOwnerServicesSaga`,
      ).toBe(true);
      expect(
        rootRegistered.has(file),
        `${file} is listed in parentScopedFiles but is also registered directly as an unscoped root saga in ${ROOT_SAGAS_FILE}`,
      ).toBe(false);
    }

    // Ensure path-aliased imports (such as $features/... in sagas.ts) resolve too.
    expect(rootRegistered.has('src/features/home/home-workspaces-saga.ts')).toBe(true);
    expect(
      resolveImportToRelative(
        ROOT_SAGAS_FILE,
        '$store/renderer/slices/push-settings/sagas/push-settings-saga',
      ),
    ).toBe('src/store/renderer/slices/push-settings/sagas/push-settings-saga.ts');
  });
});

describe('require-host-scoped-settings-write in the repo config', () => {
  const eslint = new ESLint({
    cwd: root,
    overrideConfig: {
      files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
      languageOptions: { parserOptions: { project: false, projectService: false } },
    },
    ruleFilter: ({ ruleId: id }) => id === ruleId,
    cache: false,
  });
  const unscopedSaga = `import { call, takeEvery } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectCanAdministerHost } from '../../principal/principal-selectors';
function* saveWorker() {
  if (!(yield* selectCanAdministerHost.effect())) return;
  const bag = yield* call([appClient.settings, appClient.settings.get], 'example.state');
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'example.state', value: bag }]);
}
export function* exampleSaga() {
  yield* takeEvery('example/save', saveWorker);
}
`;
  const lint = async (file, code = unscopedSaga) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
    return result.messages.filter((message) => message.ruleId === ruleId);
  };

  it('rejects an unscoped settings.update saga in slice and feature saga paths', async () => {
    for (const file of [
      'src/store/renderer/slices/example/sagas/example-saga.ts',
      'src/features/example/example-saga.ts',
    ]) {
      const messages = await lint(file);
      expect(
        messages.map((m) => m.line),
        file,
      ).toEqual([7]);
    }
  });

  it('accepts a lifetime-scoped settings.update saga in the repo config', async () => {
    const scoped = `import { call, takeEvery } from 'typed-redux-saga';
import { takeLatestFromSelector } from '@themislib/themis/saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
function* saveWorker() {
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'example.state', value: {} }]);
}
function* runForHost({ payload: context }: { payload: string | null }) {
  if (!context) return;
  yield* takeEvery('example/save', saveWorker);
}
export function* exampleSaga() {
  yield* takeLatestFromSelector(selectHostAdministrationContext, runForHost);
}
`;
    expect(await lint('src/store/renderer/slices/example/sagas/example-saga.ts', scoped)).toEqual(
      [],
    );
  });

  it('lints its samples without TypeScript type information', async () => {
    const repoConfig = new ESLint({ cwd: root, cache: false });
    for (const file of [
      'src/store/renderer/slices/example/sagas/example-saga.ts',
      'src/store/renderer/slices/example/sagas/example-saga.test.ts',
      'src/features/example/main/example-saga.ts',
    ]) {
      const config = await eslint.calculateConfigForFile(path.join(root, file));
      expect(config.languageOptions.parserOptions, file).toMatchObject({
        project: false,
        projectService: false,
      });
      const unchanged = await repoConfig.calculateConfigForFile(path.join(root, file));
      expect(config.rules[ruleId], file).toEqual(unchanged.rules[ruleId]);
    }
  });

  it('leaves tests, mocks and main-process sagas alone', async () => {
    for (const file of [
      'src/store/renderer/slices/example/sagas/example-saga.test.ts',
      'src/store/renderer/slices/example/__tests__/example-saga.ts',
      'src/store/renderer/slices/example/mocks/example-saga.ts',
      'src/features/example/main/example-saga.ts',
    ]) {
      expect(await lint(file), file).toEqual([]);
    }
  });
});

describe('require-host-scoped-settings-write baseline ratchet', () => {
  it('maps existing package-relative source files to counted entries only', () => {
    for (const exception of baselineTree[ruleName] ?? []) {
      expect(exception.files, 'every entry must carry a count').toBeUndefined();
    }
    for (const file of Object.keys(baseline)) {
      expect(file, `${file} should be a package-relative source file`).toMatch(
        /^src\/[^\\]*\.(js|mjs|ts)$/,
      );
      expect(fs.existsSync(path.join(root, file)), `${file} no longer exists`).toBe(true);
    }
  });

  it('never grows a count against the comparison revision', () => {
    const comparison = readComparisonBaseline({ cwd: root, rules: [ruleName] });
    const comparisonConfig = execFileSync('git', ['show', `${comparison.ref}:eslint.config.js`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const newRules = comparisonConfig.includes(`'${ruleId}'`) ? [] : [ruleName];
    expect(
      findBaselineGrowth(comparison.baseline, baselineTree, { newRules }),
      `per-file counts may only shrink relative to ${comparison.ref}`,
    ).toEqual({});
  });

  it(
    'matches today’s unscoped settings writes exactly: no stale count, no new unscoped write',
    async () => {
      const { [ruleId]: current } = await ratchetLintCounts(ruleId);

      const stale = Object.fromEntries(
        Object.entries(baseline)
          .filter(([file, count]) => (current[file] ?? 0) < count)
          .map(([file, count]) => [file, { baseline: count, current: current[file] ?? 0 }]),
      );
      expect(
        stale,
        `lower or remove these baseline counts; the sagas are now host-scoped (run ${updateCommand})`,
      ).toEqual({});
      const grown = Object.fromEntries(
        Object.entries(current)
          .filter(([file, count]) => count > (baseline[file] ?? 0))
          .map(([file, count]) => [file, { baseline: baseline[file] ?? 0, current: count }]),
      );
      expect(
        grown,
        `new unscoped settings writes; scope them to selectHostAdministrationContext instead of raising the baseline; a rule new in this change records them with ${updateCommand}`,
      ).toEqual({});
    },
    RATCHET_LINT_TIMEOUT,
  );
});

tester.run('require-host-scoped-settings-write', rule, {
  valid: [
    {
      name: 'lifetime-scoped by takeLatestFromSelector(selectHostAdministrationContext, namedHandler)',
      filename,
      code: `
import { call, take } from 'typed-redux-saga';
import { takeLatestFromSelector } from '@themislib/themis/saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
function* persistWorker() {
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}
function* runForHost({ payload: context }: { payload: string | null }) {
  if (!context) return;
  while (true) {
    yield* take('save');
    yield* call(persistWorker);
  }
}
export function* exampleSaga() {
  yield* takeLatestFromSelector(selectHostAdministrationContext, runForHost);
}`,
    },
    {
      name: 'lifetime-scoped with inline callback using selectPrincipalActionContext',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { takeLatestFromSelector } from '@themislib/themis/saga';
import { appClient } from '$lib/client';
import { selectPrincipalActionContext } from '../../principal/principal-selectors';
function* saveRules() {
  yield* call([appClient.settings, appClient.settings.updateUserRule], 'base', 'body');
}
export function* rulesSaga() {
  yield* takeLatestFromSelector(selectPrincipalActionContext, function* ({ payload }) {
    if (!payload) return;
    yield* call(saveRules);
  });
}`,
    },
    {
      name: 'write-guarded in the same function with a fresh selectHostAdministrationContext comparison',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
export function* rememberChoices() {
  const hostContext = yield* selectHostAdministrationContext.effect();
  if (!hostContext) return;
  const bag = yield* call([appClient.settings, appClient.settings.get], 'providerSwitch.state');
  if (bag === null) return;
  if ((yield* selectHostAdministrationContext.effect()) !== hostContext) return;
  try {
    yield* call([appClient.settings, appClient.settings.update], [{ path: 'providerSwitch.state', value: bag }]);
  } catch {}
}`,
    },
    {
      name: 'write-guarded using a freshly read local variable comparison',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
export function* rememberChoices() {
  const hostContext = yield* selectHostAdministrationContext.effect();
  if (!hostContext) return;
  const bag = yield* call([appClient.settings, appClient.settings.get], 'x');
  const current = yield* selectHostAdministrationContext.effect();
  if (current === hostContext) {
    yield* call([appClient.settings, appClient.settings.update], [{ path: 'x', value: bag }]);
  }
}`,
    },
    {
      name: 'write-guarded through a local synchronous host-context predicate helper (workspace-share-saga pattern)',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { updateSettings } from '$lib/client/live/live-settings-client';
import {
  selectCanAdministerHost,
  selectPrincipalActionContext,
} from '../../principal/principal-selectors';
function* stillTargets(target: { authority: string | null }) {
  return target.authority === (yield* selectPrincipalActionContext.effect());
}
export function* enableSharing(target: { authority: string | null }) {
  yield* call(async () => {});
  if (!(yield* stillTargets(target)) || !(yield* selectCanAdministerHost.effect())) return;
  yield* call(updateSettings, [{ path: 'server.wsApi.enabled', value: true }]);
}`,
    },
    {
      name: 'parent-scoped file listed in parentScopedFiles option',
      filename,
      options: [{ parentScopedFiles: [sourceRelative] }],
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
export function* childFormSaga() {
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}`,
    },
    {
      name: 'read-only settings calls and capability checks without calling update',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
export function* readOnlySaga() {
  const hasSnapshot = Boolean(appClient.settings.updateSnapshot);
  if (hasSnapshot) {
    yield* call([appClient.settings, appClient.settings.get], 'a');
    yield* call([appClient.settings, appClient.settings.list]);
  }
}`,
    },
    {
      name: 'legacy writes within the file baseline count',
      filename,
      options: [{ baseline: { [sourceRelative]: 2 } }],
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
export function* legacySaga() {
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
  yield* call([appClient.settings, appClient.settings.reset], 'a');
}`,
    },
    {
      name: 'nested helper declared inside an outer saga but only called from takeLatestFromSelector',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { takeLatestFromSelector } from '@themislib/themis/saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
export function* exampleSaga() {
  function* saveWorker() {
    yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
  }
  const constWorker = function* () {
    yield* call([appClient.settings, appClient.settings.update], [{ path: 'b', value: 2 }]);
  };
  yield* takeLatestFromSelector(selectHostAdministrationContext, function* ({ payload }) {
    if (!payload) return;
    yield* call(saveWorker);
    yield* call(constWorker);
  });
}`,
    },
    {
      name: 'detached spawn worker that guards its own write with a fresh host-context comparison',
      filename,
      code: `
import { call, spawn } from 'typed-redux-saga';
import { takeLatestFromSelector } from '@themislib/themis/saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
function* detachedSave(hostContext: string) {
  const bag = yield* call([appClient.settings, appClient.settings.get], 'a');
  if ((yield* selectHostAdministrationContext.effect()) !== hostContext) return;
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: bag }]);
}
export function* exampleSaga() {
  yield* takeLatestFromSelector(selectHostAdministrationContext, function* ({ payload }) {
    if (!payload) return;
    yield* spawn(detachedSave, payload);
  });
}`,
    },
    {
      name: 'reasoned disable comment does not consume the baseline count',
      filename,
      options: [{ baseline: { [sourceRelative]: 1 } }],
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
export function* legacySaga() {
  // eslint-disable-next-line rule-to-test/require-host-scoped-settings-write -- intentional
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
  yield* call([appClient.settings, appClient.settings.reset], 'a');
}`,
    },
  ],

  invalid: [
    {
      name: 'unscoped appClient.settings.update saga',
      filename,
      code: `
import { call, takeEvery } from 'typed-redux-saga';
import { appClient } from '$lib/client';
function* save() {
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}
export function* exampleSaga() {
  yield* takeEvery('save', save);
}`,
      errors: [error(5)],
    },
    {
      name: 'boolean selectCanAdministerHost guard alone (the #5425 bug)',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectCanAdministerHost } from '../../principal/principal-selectors';
export function* rememberChoices() {
  if (!(yield* selectCanAdministerHost.effect())) return;
  const bag = yield* call([appClient.settings, appClient.settings.get], 'providerSwitch.state');
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'providerSwitch.state', value: bag }]);
}`,
      errors: [error(8)],
    },
    {
      name: 'stale selectHostAdministrationContext check before an async read with no re-check',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
export function* rememberChoices(expected: string) {
  if ((yield* selectHostAdministrationContext.effect()) !== expected) return;
  const bag = yield* call([appClient.settings, appClient.settings.get], 'providerSwitch.state');
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'providerSwitch.state', value: bag }]);
}`,
      errors: [error(8)],
    },
    {
      name: 'bare truthiness check on selectHostAdministrationContext without a context comparison',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
export function* save() {
  const ctx = yield* selectHostAdministrationContext.effect();
  if (!ctx) return;
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}`,
      errors: [error(8)],
    },
    {
      name: 'comparison against a stale variable read before an async call',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
export function* save(expected: string) {
  const captured = yield* selectHostAdministrationContext.effect();
  const bag = yield* call([appClient.settings, appClient.settings.get], 'a');
  if (captured !== expected) return;
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: bag }]);
}`,
      errors: [error(9)],
    },
    {
      name: 'comparison against null is not a context binding',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
export function* save() {
  if ((yield* selectHostAdministrationContext.effect()) === null) return;
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}`,
      errors: [error(7)],
    },
    {
      name: 'worker invoked from both a scoped takeLatestFromSelector and an unscoped watcher',
      filename,
      code: `
import { call, takeEvery } from 'typed-redux-saga';
import { takeLatestFromSelector } from '@themislib/themis/saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
function* save() {
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}
export function* exampleSaga() {
  yield* takeLatestFromSelector(selectHostAdministrationContext, save);
  yield* takeEvery('unscoped/save', save);
}`,
      errors: [error(7)],
    },
    {
      name: 'takeLatestFromSelector on a non-host selector does not scope settings writes',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { takeLatestFromSelector } from '@themislib/themis/saga';
import { appClient } from '$lib/client';
import { selectDaemonSupportsIdentitySeam } from '../../daemon-health/daemon-health-selectors';
function* save() {
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}
export function* exampleSaga() {
  yield* takeLatestFromSelector(selectDaemonSupportsIdentitySeam, save);
}`,
      errors: [error(7)],
    },
    {
      name: 'all mutating settings entry points: updateSnapshot, reset, setMcpServers, updateSettings, backendRequest',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { updateSettings } from '$lib/client/live/live-settings-client';
import { backendRequest } from '$lib/client/live/backend-transport';
export function* legacySaga() {
  yield* call([appClient.settings, appClient.settings.updateSnapshot], []);
  yield* call([appClient.settings, appClient.settings.reset], 'a');
  yield* call([appClient.settings, appClient.settings.setMcpServers], []);
  yield* call(updateSettings, []);
  yield* call(backendRequest, 'settings.update', { changes: [] });
  await appClient.settings.update([]);
}`,
      errors: [error(7), error(8), error(9), error(10), error(11), error(12)],
    },
    {
      name: 'guard outside a suspending loop is stale on later iterations',
      filename,
      code: `
import { call, take } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
export function* loopWriter(expected: string) {
  if ((yield* selectHostAdministrationContext.effect()) !== expected) return;
  while (true) {
    yield* take('save');
    yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
  }
}`,
      errors: [error(9)],
    },
    {
      name: 'detached spawn worker inside takeLatestFromSelector does not inherit host-scoped lifetime',
      filename,
      code: `
import { call, spawn } from 'typed-redux-saga';
import { takeLatestFromSelector } from '@themislib/themis/saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
function* detachedSave() {
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}
export function* exampleSaga() {
  yield* takeLatestFromSelector(selectHostAdministrationContext, function* ({ payload }) {
    if (!payload) return;
    yield* spawn(detachedSave);
  });
}`,
      errors: [error(7)],
    },
    {
      name: 'inline detached spawn callback inside takeLatestFromSelector is rejected',
      filename,
      code: `
import { call, spawn } from 'typed-redux-saga';
import { takeLatestFromSelector } from '@themislib/themis/saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
export function* exampleSaga() {
  yield* takeLatestFromSelector(selectHostAdministrationContext, function* ({ payload }) {
    if (!payload) return;
    yield* spawn(function* () {
      yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
    });
  });
}`,
      errors: [error(10)],
    },
    {
      name: 'predicate helper checking !== null is not a host-context binding',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
function* canAdminister() {
  return (yield* selectHostAdministrationContext.effect()) !== null;
}
export function* save() {
  yield* call([appClient.settings, appClient.settings.get], 'a');
  if (!(yield* canAdminister())) return;
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}`,
      errors: [error(11)],
    },
    {
      name: 'predicate helper returning inverted !== mismatch polarity is rejected',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
function* hostChanged(expected: string) {
  return (yield* selectHostAdministrationContext.effect()) !== expected;
}
export function* save(expected: string) {
  yield* call([appClient.settings, appClient.settings.get], 'a');
  if (yield* hostChanged(expected)) {
    yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
  }
}`,
      errors: [error(11)],
    },
    {
      name: 'predicate helper that compares host context but returns true unconditionally is rejected',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
function* leakyCheck(expected: string) {
  const _matched = (yield* selectHostAdministrationContext.effect()) === expected;
  return true;
}
export function* save(expected: string) {
  yield* call([appClient.settings, appClient.settings.get], 'a');
  if (!(yield* leakyCheck(expected))) return;
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}`,
      errors: [error(12)],
    },
    {
      name: 'predicate helper with null/bare failure return used with === false or == false exit guard is rejected',
      filename,
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
function* sameHost(expected: string) {
  const current = yield* selectHostAdministrationContext.effect();
  if (!current) return null;
  if (current !== expected) return;
  return current === expected;
}
export function* save(expected: string) {
  yield* call([appClient.settings, appClient.settings.get], 'a');
  if ((yield* sameHost(expected)) === false) return;
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}
export function* saveLoose(expected: string) {
  yield* call([appClient.settings, appClient.settings.get], 'a');
  if ((yield* sameHost(expected)) == false) return;
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
}`,
      errors: [error(14), error(19)],
    },
    {
      name: 'exceeding the per-file baseline count reports the extra write',
      filename,
      options: [{ baseline: { [sourceRelative]: 1 } }],
      code: `
import { call } from 'typed-redux-saga';
import { appClient } from '$lib/client';
export function* legacySaga() {
  yield* call([appClient.settings, appClient.settings.update], [{ path: 'a', value: 1 }]);
  yield* call([appClient.settings, appClient.settings.reset], 'a');
}`,
      errors: [error(6)],
    },
  ],
});
