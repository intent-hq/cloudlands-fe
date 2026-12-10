// @verify-changed-triggers: .github/workflows/auto-cut-alpha.yml, scripts/intentd-release-readiness.mjs, scripts/intentd-skew-evidence.mjs, scripts/release-pr-fast-path.mjs, scripts/intentd-pin-advance.sh, scripts/ci-gate-state.mjs, scripts/rolling-pr.mjs

import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { confirmedIntentdNoop } from './intentd-release-readiness.mjs';
import { spawnWorkflowBash } from './workflow-shell-fixture';

const builderRequire = createRequire(createRequire(import.meta.url).resolve('electron-builder'));
const { load } = createRequire(builderRequire.resolve('app-builder-lib'))('js-yaml');
const workflow = load(readFileSync('.github/workflows/auto-cut-alpha.yml', 'utf8'));
const steps = workflow.jobs['auto-merge-release-pr'].steps as {
  name: string;
  run?: string;
  env?: Record<string, string>;
  if?: string;
  with?: Record<string, unknown>;
}[];
const PIN = '0.9.110';
const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const FE = 'intent-hq/cloudlands-fe';
const BE = 'intent-hq/intentd';
const directories: string[] = [];
const MERGE_STEP = 'Merge the Release PR when green';
const THROTTLE_STEP = 'Throttle automated cuts';
// Decision contract read by the monorepo `make release-status`: one line per
// run, `auto-cut-decision: <outcome> <reason> <detail>`.
const DECISION =
  /^auto-cut-decision: (noop|throttle|hold|defer|skip|refuse|dry-run|merge|queue|error) ([a-z0-9]+(?:-[a-z0-9]+)*) \S.*$/;

function decisionLines(stdout: string) {
  return stdout.split('\n').filter((line) => line.startsWith('auto-cut-decision:'));
}

type PinBumpPr = {
  number: number;
  headRefName: string;
  isCrossRepository: boolean;
  author: { login: string };
  labels: { name: string }[];
};

/** An open rolling pin PR as `gh pr list --json` returns it (RELEASE_PAT-authored by default). */
function pinBumpPr(number: number, overrides: Partial<PinBumpPr> = {}): PinBumpPr {
  return {
    number,
    headRefName: 'auto/intentd-pin',
    isCrossRepository: false,
    author: { login: 'releaser' },
    labels: [],
    ...overrides,
  };
}

function fixture() {
  return {
    pin: PIN,
    noPr: false,
    paginateCommits: false,
    pins: {} as Record<string, string>,
    feTag: 'v3.0.0',
    feTagDate: '2026-09-26T05:50:00Z',
    throttleMinutes: '15',
    pushSubject: 'fix: frontend change',
    prDate: '2026-09-26T06:00:00Z',
    before: BASE,
    after: HEAD,
    compare: {
      ahead_by: 1,
      base_commit: { sha: BASE, commit: { committer: { date: '2026-09-26T05:00:00Z' } } },
    },
    commits: [
      { commit: { committer: { date: '2026-09-26T06:00:00Z' }, message: 'fix: frontend change' } },
    ],
    pr: {
      number: 99,
      title: 'chore(release): 3.1.0',
      headRefName: 'release-please--branches--main',
      isCrossRepository: false,
      author: { login: 'releaser' },
      labels: [] as { name: string }[],
    },
    detail: {
      reviewDecision: '',
      isDraft: false,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      statusCheckRollup: [{ name: 'CI Gate', conclusion: 'SUCCESS' }],
    },
    pinPr: [] as PinBumpPr[],
    unresolved: 0,
    beTag: 'v0.9.111',
    beTagDate: '2026-09-26T05:50:00Z',
    proof: {
      head: HEAD,
      run: {
        id: 100,
        run_number: 10,
        run_attempt: 1,
        workflow_id: 42,
        path: '.github/workflows/release-plz.yml',
        event: 'push',
        head_branch: 'main',
        head_sha: HEAD,
        repository: { full_name: BE },
        head_repository: { full_name: BE },
        status: 'completed',
        conclusion: 'success',
      },
      jobs: [
        {
          id: 101,
          run_id: 100,
          run_attempt: 1,
          head_sha: HEAD,
          name: `Release-plz no release needed: v${PIN}@${BASE}`,
          status: 'completed',
          conclusion: 'success',
        },
      ],
      prs: [],
    },
    fail: '',
    shape: 'metadata',
    liveHead: '',
    missingHead: false,
    missingHelper: false,
    missingGuardHelper: '',
    fetchFail: false,
    // Exact-endpoint responses for the dependency-evidence helper and the
    // in-flight build lookup; anything absent is an unexpected call.
    extra: {} as Record<string, unknown>,
    // fe PR bodies served to the evidence helper's batched GraphQL read.
    prBodies: null as Record<number, string> | null,
    // The Release PR head for the missing-CI restart: its workflow-run
    // count, commit date, last reopen, and close/reopen failures.
    headRuns: 1,
    headCommitted: '2026-09-26T05:00:00Z',
    reopened: '',
    prState: 'OPEN',
    closeFail: false,
    reopenFail: false,
  };
}

// Mock only the remote boundary. Execute the real workflow Bash (including
// the new helper's CLI), with gh's jq projection still evaluated by real jq.
function runCut(
  data = fixture(),
  event = 'schedule',
  stepName = 'Merge the Release PR when green',
  throttleTag = '',
  dryRun = true,
  expectStatus = 0,
) {
  const directory = mkdtempSync(join(tmpdir(), 'intentd-readiness-'));
  directories.push(directory);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'core.fileMode', 'true');
  git('remote', 'add', 'origin', data.fetchFail ? join(directory, 'unavailable') : directory);
  writeFileSync(join(directory, 'package.json'), '{ "version": "3.0.0" }\n');
  writeFileSync(
    join(directory, 'intentd.version'),
    data.shape === 'pin' ? '0.9.109\n' : `${PIN}\n`,
  );
  writeFileSync(join(directory, 'CHANGELOG.md'), '# Changelog\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const baseRefOid = git('rev-parse', 'HEAD');
  if (data.shape === 'pin') writeFileSync(join(directory, 'intentd.version'), `${PIN}\n`);
  else writeFileSync(join(directory, 'package.json'), '{ "version": "3.1.0" }\n');
  if (data.shape === 'mode') chmodSync(join(directory, 'CHANGELOG.md'), 0o755);
  if (data.shape === 'source') writeFileSync(join(directory, 'app.js'), 'malicious()\n');
  git('add', '.');
  git('commit', '-qm', 'chore(release): 3.1.0');
  const headRefOid = git('rev-parse', 'HEAD');
  mkdirSync(join(directory, 'scripts'));
  for (const script of [
    'ci-gate-state.mjs',
    'rolling-pr.mjs',
    'intentd-release-readiness.mjs',
    'intentd-skew-evidence.mjs',
    'release-pr-fast-path.mjs',
    'intentd-pin-advance.sh',
  ])
    writeFileSync(join(directory, 'scripts', script), readFileSync(`scripts/${script}`));
  if (data.missingHelper) rmSync(join(directory, 'scripts', 'release-pr-fast-path.mjs'));
  if (data.missingGuardHelper) rmSync(join(directory, 'scripts', data.missingGuardHelper));
  writeFileSync(
    join(directory, 'fixture.json'),
    JSON.stringify({
      ...data,
      detail: { ...data.detail, baseRefOid, headRefOid: data.missingHead ? '' : headRefOid },
    }),
  );
  writeFileSync(
    join(directory, 'event.json'),
    JSON.stringify({
      before: data.before,
      after: data.after,
      head_commit: { timestamp: '2026-09-26T06:00:00Z' },
      commits: [{ message: 'fix: bump intentd sidecar' }],
    }),
  );
  writeFileSync(join(directory, 'sleep'), '#!/usr/bin/env bash\ntouch "$READINESS_SLEPT"\n', {
    mode: 0o755,
  });
  writeFileSync(
    join(directory, 'gh'),
    `#!/usr/bin/env node
const {readFileSync, appendFileSync} = require('node:fs');
const {spawnSync} = require('node:child_process');
const f = JSON.parse(readFileSync(process.env.READINESS_FIXTURE, 'utf8'));
const a = process.argv.slice(2);
appendFileSync(process.env.READINESS_CALLS, JSON.stringify(a) + '\\n');
const endpoint = a[0] === 'api' ? a.slice(1).find(x => !x.startsWith('--')) : '';
if (f.fail && endpoint.includes(f.fail)) process.exit(1);
let value;
if (endpoint && Object.hasOwn(f.extra, endpoint)) value = f.extra[endpoint];
else if (a[0] === 'pr' && a[1] === 'list') value = a.includes('--head') ? f.pinPr : f.noPr ? [] : f.extraPr ? [f.pr, {...f.pr, number: 100}] : [f.pr];
else if (a[0] === 'pr' && a[1] === 'view') value = {...f.detail, state: f.prState};
else if (a[0] === 'pr' && (a[1] === 'close' || a[1] === 'reopen')) process.exit(f[a[1] + 'Fail'] ? 1 : 0);
else if (a[0] === 'pr' && a[1] === 'merge') {
  const expected = a[a.indexOf('--match-head-commit') + 1];
  if (expected !== (f.liveHead || f.detail.headRefOid)) process.exit(1);
  process.exit(0);
}
else if (endpoint === 'graphql') {
  const skew = a.find(x => x.includes('skewEvidence'));
  if (skew) {
    if (!f.prBodies) process.exit(1);
    const repository = {};
    for (const [, n] of skew.matchAll(/p(\\d+): pullRequest/g))
      if (n in f.prBodies) repository['p' + n] = { number: Number(n), body: f.prBodies[n] };
    value = { data: { repository } };
  }
  else if (a.some(x => x.includes('ReopenedEvent'))) value = { data: { repository: { pullRequest: {
    commits: { nodes: [{ commit: { oid: f.detail.headRefOid, committedDate: f.headCommitted } }] },
    timelineItems: { nodes: f.reopened ? [{ createdAt: f.reopened }] : [] } } } } };
  else if (a.some(x => x.includes('viewer'))) value = { data: { viewer: { login: 'releaser' } } };
  else { process.stdout.write(String(f.unresolved)); process.exit(0); }
}
else if (endpoint.includes('/contents/intentd.version')) value = {content: Buffer.from((f.pins[endpoint.split('?ref=')[1]] ?? f.pin) + '\\n').toString('base64')};
else if (endpoint === 'repos/${BE}/compare/v${PIN}...main?per_page=1') value = f.compare;
else if (endpoint === 'repos/${BE}/git/matching-refs/tags/v') value = [{ref: 'refs/tags/' + f.beTag}];
else if (endpoint.includes('/git/matching-refs/tags/v')) value = [{ref: 'refs/tags/' + f.feTag}];
else if (endpoint.startsWith('repos/${FE}/compare/')) value = {commits: f.commits};
else if (endpoint === 'repos/${BE}/git/ref/heads/main') value = {object: {sha: f.proof.head}};
else if (endpoint === 'repos/${BE}/commits/v${PIN}') value = {sha: '${BASE}'};
else if (endpoint === 'repos/${BE}/commits/' + f.beTag) value = {commit: {committer: {date: f.beTagDate}}};
else if (endpoint === 'repos/${FE}/commits/' + f.feTag) value = {commit: {committer: {date: f.feTagDate}}};
else if (endpoint === 'repos/${FE}/commits/' + f.pr.headRefName) value = {commit: {committer: {date: f.prDate}}};
else if (endpoint === 'repos/${BE}/actions/workflows/release-plz.yml') value = {id: 42, path: '.github/workflows/release-plz.yml', state: 'active'};
else if (endpoint.includes('/actions/workflows/release-plz.yml/runs?')) value = {total_count: 1, workflow_runs: [f.proof.run]};
else if (endpoint === 'repos/${BE}/actions/runs/100') value = f.proof.run;
else if (endpoint.includes('/actions/runs/100/attempts/1/jobs?')) value = {total_count: f.proof.jobs.length, jobs: f.proof.jobs};
else if (endpoint.includes('/pulls?')) value = f.proof.prs;
else if (endpoint.includes('/actions/runs?head_sha=')) value = {total_count: f.headRuns, workflow_runs: []};
else { process.stderr.write('Unexpected gh: ' + JSON.stringify(a)); process.exit(2); }
let payload = JSON.stringify(value);
if (endpoint.startsWith('repos/${FE}/compare/') && f.paginateCommits) {
  payload = (a.includes('--paginate') ? f.commits : f.commits.slice(0, 1))
    .map(commit => JSON.stringify({commits: [commit]})).join('\\n');
}
const projection = a.indexOf('--jq');
if (projection >= 0) {
  const r = spawnSync('jq', ['-r', a[projection + 1]], {input: payload, encoding: 'utf8'});
  process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exit(r.status);
}
process.stdout.write(payload);
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(directory, 'curl'),
    `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({version: '${PIN}'}));\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(directory, 'date'),
    // The real workflow uses only epoch-now and ISO timestamp-to-epoch conversion.
    // Model those at the clock boundary without depending on GNU/BSD date behavior.
    `#!/usr/bin/env node
const {existsSync} = require('node:fs');
const args = process.argv.slice(2);
let timestamp;
if (args.length === 1 && args[0] === '+%s') {
  timestamp = existsSync(process.env.READINESS_SLEPT)
    ? '2026-09-26T06:16:00Z' : '2026-09-26T06:00:00Z';
} else if (args.length === 3 && args[0] === '-d' && args[2] === '+%s') {
  timestamp = args[1];
} else {
  process.stderr.write('Unexpected date arguments: ' + JSON.stringify(args) + '\\n');
  process.exit(2);
}
const epoch = Date.parse(timestamp);
if (!Number.isFinite(epoch)) process.exit(1);
process.stdout.write(String(Math.floor(epoch / 1000)) + '\\n');
`,
    { mode: 0o755 },
  );
  const step = steps.find((s) => s.name === stepName)!;
  const context: Record<string, string> = {
    'github.token': 'mock',
    'secrets.RELEASE_PAT': 'mock',
    'inputs.dry_run == true': String(dryRun),
    'github.event_name': event,
    'github.event.before': data.before,
    'github.event.head_commit.message': data.pushSubject,
    'github.sha': data.after,
    'steps.throttle.outputs.tag': throttleTag,
    "vars.AUTO_CUT_THROTTLE_MINUTES || '15'": data.throttleMinutes,
  };
  const stepEnv = Object.fromEntries(
    Object.entries(step.env ?? {}).map(([key, value]) => [
      key,
      value.replace(/\$\{\{(.*?)\}\}/g, (_, expression: string) => {
        expect(context).toHaveProperty(expression.trim());
        return context[expression.trim()];
      }),
    ]),
  );
  const result = spawnWorkflowBash(['-c', step.run!], {
    cwd: directory,
    encoding: 'utf8',
    timeout: 15_000,
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      READINESS_FIXTURE: join(directory, 'fixture.json'),
      READINESS_CALLS: join(directory, 'calls'),
      GITHUB_REPOSITORY: FE,
      ...stepEnv,
      GITHUB_EVENT_PATH: join(directory, 'event.json'),
      READINESS_SLEPT: join(directory, 'slept'),
      GITHUB_OUTPUT: join(directory, 'outputs'),
      GITHUB_STEP_SUMMARY: join(directory, 'summary'),
    },
  });
  expect(result.status, result.stderr || result.stdout).toBe(expectStatus);
  // Every exit of the merge step, and every deferral by an earlier step,
  // prints exactly one well-formed decision line mirrored to the summary.
  const decisions = decisionLines(result.stdout);
  const deferred =
    stepName !== MERGE_STEP &&
    /(^|\n)defer=true\n?$/.test(
      existsSync(join(directory, 'outputs'))
        ? readFileSync(join(directory, 'outputs'), 'utf8')
        : '',
    );
  expect(decisions, result.stdout).toHaveLength(stepName === MERGE_STEP || deferred ? 1 : 0);
  for (const line of decisions) expect(line).toMatch(DECISION);
  const summary = existsSync(join(directory, 'summary'))
    ? readFileSync(join(directory, 'summary'), 'utf8')
    : '';
  expect(decisionLines(summary)).toEqual(decisions);
  // A run that stops before its first gh call never creates the log.
  const calls = existsSync(join(directory, 'calls'))
    ? readFileSync(join(directory, 'calls'), 'utf8')
    : '';
  if (dryRun) expect(calls).not.toContain('"merge"');
  return {
    calls: calls
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]),
    slept: existsSync(join(directory, 'slept')),
    headRefOid,
    cut: result.stdout.includes('DRY RUN: would squash-merge'),
    decision: decisions[0]?.match(DECISION)?.slice(1, 3),
    output: result.stdout,
    outputs:
      stepName === 'Merge the Release PR when green'
        ? ''
        : readFileSync(join(directory, 'outputs'), 'utf8'),
  };
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

describe('auto-cut intentd dependency guard', () => {
  it('cuts the scripts-only v0.9.110 incident after a confirmed current-main no-op', () => {
    const result = runCut();
    expect(result.cut, result.output).toBe(true);
  });

  it('retains deferral when the new proof cannot be read', () => {
    const data = fixture();
    data.fail = '/actions/';
    const result = runCut(data, 'schedule', 'Merge the Release PR when green', '', false);
    expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false);
  });

  it('still allows the explicit manual override without reading proof', () => {
    const data = fixture();
    data.fail = '/actions/';
    expect(runCut(data, 'workflow_dispatch').cut).toBe(true);
  });

  it('retains the in-flight build guard despite a valid no-op', () => {
    const result = runCut(fixture(), 'schedule', 'Check for an in-flight intentd release build');
    expect(result.outputs.trim().split('\n').at(-1)).toBe('defer=true');
  });

  it('retains the in-flight guard age bound for a failed build', () => {
    const result = runCut(
      { ...fixture(), beTagDate: '2026-09-26T03:00:00Z' },
      'schedule',
      'Check for an in-flight intentd release build',
    );
    expect(result.outputs.trim().split('\n').at(-1)).toBe('defer=false');
  });

  it('retains the throttle and its pre-merge race check', () => {
    const result = runCut(fixture(), 'schedule', THROTTLE_STEP);
    expect(result.outputs.trim().split('\n').at(-1)).toBe('defer=true');
    expect(runCut(fixture(), 'schedule', 'Merge the Release PR when green', 'v2.9.0').cut).toBe(
      false,
    );
  });

  it.each([
    '/contents/intentd.version',
    '/intentd/compare/',
    '/git/matching-refs/',
    `/${FE}/compare/`,
  ])('preserves the original fail-open lookup: %s', (fail) => {
    expect(runCut({ ...fixture(), fail }).cut).toBe(true);
  });

  it.each([
    'hold',
    'pin PR',
    'failed CI',
    'pending CI',
    'review',
    'changes requested',
    'review required',
    'conflict',
    'draft',
    'fork',
    'author',
  ])('retains the independent %s guard despite a valid no-op', (guard) => {
    const data = fixture();
    if (guard === 'hold') data.pr.labels = [{ name: 'hold-release' }];
    if (guard === 'pin PR') data.pinPr = [pinBumpPr(7)];
    if (guard === 'failed CI') data.detail.statusCheckRollup[0].conclusion = 'FAILURE';
    if (guard === 'pending CI') data.detail.statusCheckRollup = [];
    if (guard === 'review') data.unresolved = 1;
    if (guard === 'changes requested') data.detail.reviewDecision = 'CHANGES_REQUESTED';
    if (guard === 'review required') data.detail.reviewDecision = 'REVIEW_REQUIRED';
    if (guard === 'conflict') data.detail.mergeable = 'CONFLICTING';
    if (guard === 'draft') data.detail.isDraft = true;
    if (guard === 'fork') data.pr.isCrossRepository = true;
    if (guard === 'author') data.pr.author.login = 'someone-else';
    const result = runCut(data, 'schedule', 'Merge the Release PR when green', '', false);
    expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false);
  });

  it.each(['no daemon delta', 'old frontend change', 'pin automation', 'release automation'])(
    'keeps the existing %s exemption without proof',
    (scenario) => {
      const data = fixture();
      data.fail = '/actions/';
      if (scenario === 'no daemon delta') data.compare.ahead_by = 0;
      if (scenario === 'old frontend change')
        data.commits[0].commit.committer.date = '2026-09-26T04:00:00Z';
      if (scenario === 'pin automation')
        data.commits[0].commit.message = 'fix: bump intentd sidecar to v0.9.110';
      if (scenario === 'release automation')
        data.commits[0].commit.message = 'chore(release): 3.0.0';
      expect(runCut(data).cut).toBe(true);
    },
  );

  const METHODS = 'crates/intent-transport/tests/goldens/method_catalog.txt';
  const EVENTS = 'crates/intent-core/tests/goldens/event_types.json';
  const goldens = (data: ReturnType<typeof fixture>, mainMethods = ['agent.list']) => {
    const content = (text: string) => ({ content: Buffer.from(text).toString('base64') });
    for (const [ref, names] of [
      [BASE, ['agent.list']],
      ['main', mainMethods],
    ] as const) {
      data.extra[`repos/${BE}/contents/${METHODS}?ref=${ref}`] = content(
        names.map((name) => `method ${name}`).join('\n'),
      );
      data.extra[`repos/${BE}/contents/${EVENTS}?ref=${ref}`] = content(
        JSON.stringify({ version: 1, types: ['agent:completed'] }),
      );
    }
  };

  // 2026-11-09: intentd main and fe main both moved after v0.11.160, so the
  // time-overlap guard held every cut for hours although nothing depended
  // on unpublished intentd work.
  it('cuts overlapping fe and intentd work without dependency evidence', () => {
    const data = fixture();
    data.fail = '/actions/';
    goldens(data);
    const result = runCut(data, 'schedule', MERGE_STEP, '', false);
    expect(result.decision, result.output).toEqual(['merge', 'direct-merge']);
    expect(result.output).toContain('no fresh fe commit names unpublished intentd runtime work');
  });

  it('defers and names a declared intentd dependency the pin lacks', () => {
    const data = fixture();
    data.fail = '/actions/';
    goldens(data);
    data.commits[0].commit.message = 'feat(browser): agent tabs (#4331)';
    data.prBodies = { 4331: 'Companion: intent-hq/intentd#3184' };
    const merge = 'f'.repeat(40);
    Object.assign(data.extra, {
      [`repos/${BE}/pulls/3184`]: { merged_at: '2026-09-26T05:30:00Z', merge_commit_sha: merge },
      [`repos/${BE}/compare/${BASE}...${merge}`]: { status: 'ahead' },
      [`repos/${BE}/pulls/3184/files?per_page=100&page=1`]: [{ filename: 'crates/browser.rs' }],
    });
    const result = runCut(data, 'schedule', MERGE_STEP, '', false);
    expect(result.decision).toEqual(['defer', 'intentd-skew']);
    expect(result.output).toContain('fe #4331 names intentd#3184');
  });

  it('defers when the fe diff calls a method only intentd main has', () => {
    const data = fixture();
    data.fail = '/actions/';
    goldens(data, ['agent.list', 'browser.pinTab']);
    const sha = 'e'.repeat(40);
    Object.assign(data.commits[0], { sha });
    data.extra[`repos/${FE}/commits/${sha}`] = {
      files: [{ filename: 'src/lib/tabs.ts', changes: 1, patch: "+rpc('browser.pinTab')" }],
    };
    const result = runCut(data, 'schedule', MERGE_STEP, '', false);
    expect(result.decision).toEqual(['defer', 'intentd-skew']);
    expect(result.output).toContain('"browser.pinTab"');
  });

  const IN_FLIGHT = 'Check for an in-flight intentd release build';
  const RUNS = `repos/${BE}/actions/workflows/v-release.yml/runs?event=push&branch=v0.9.111&per_page=1`;
  it.each([
    ['failed', { head_branch: 'v0.9.111', status: 'completed', conclusion: 'failure' }, 'false'],
    [
      'cancelled',
      { head_branch: 'v0.9.111', status: 'completed', conclusion: 'cancelled' },
      'false',
    ],
    ['running', { head_branch: 'v0.9.111', status: 'in_progress', conclusion: null }, 'true'],
    ['re-run', { head_branch: 'v0.9.111', status: 'queued', conclusion: 'failure' }, 'true'],
    ['other tag', { head_branch: 'v0.9.110', status: 'completed', conclusion: 'failure' }, 'true'],
  ])('ends the in-flight deferral only for a finished, failed build: %s', (_name, run, defer) => {
    const data = fixture();
    data.extra[RUNS] = { workflow_runs: [run] };
    const result = runCut(data, 'schedule', IN_FLIGHT);
    expect(result.outputs.trim().split('\n').at(-1)).toBe(`defer=${defer}`);
  });
});

describe('auto-cut direct release merge', () => {
  const mergeStep = 'Merge the Release PR when green';
  it.each(['schedule', 'workflow_dispatch'])(
    'directly squash merges metadata with the tested head on %s',
    (event) => {
      const result = runCut(fixture(), event, mergeStep, '', false);
      expect(result.calls.filter((args) => args[0] === 'pr' && args[1] === 'merge')).toEqual([
        [
          'pr',
          'merge',
          '99',
          '--repo',
          FE,
          '--squash',
          '--match-head-commit',
          result.headRefOid,
          '--admin',
        ],
      ]);
      expect(result.output).toContain('Directly squash-merged');
    },
  );

  it.each(['source', 'pin', 'mode'])('keeps %s changes on the queue path', (shape) => {
    const result = runCut({ ...fixture(), shape }, 'schedule', mergeStep, '', false);
    expect(result.calls.filter((args) => args[0] === 'pr' && args[1] === 'merge')).toEqual([
      ['pr', 'merge', '99', '--repo', FE, '--squash', '--match-head-commit', result.headRefOid],
    ]);
    expect(result.output).not.toContain('Squash-merged');
    expect(result.output).not.toContain('Directly squash-merged');
  });

  it('does not claim success if release-please refreshed the tested head', () => {
    const result = runCut(
      { ...fixture(), liveHead: 'c'.repeat(40) },
      'schedule',
      mergeStep,
      '',
      false,
    );
    const merge = result.calls.find((args) => args[0] === 'pr' && args[1] === 'merge')!;
    expect(merge).toContain('--match-head-commit');
    expect(merge).toContain(result.headRefOid);
    expect(result.output).toContain('gh pr merge failed');
    expect(result.output).not.toContain('Directly squash-merged');
  });

  it.each(['missingHelper', 'fetchFail'] as const)('falls back to the queue on %s', (failure) => {
    const result = runCut({ ...fixture(), [failure]: true }, 'schedule', mergeStep, '', false);
    const merge = result.calls.find((args) => args[0] === 'pr' && args[1] === 'merge')!;
    expect(merge).toContain('--match-head-commit');
    expect(merge).not.toContain('--admin');
  });

  it('skips a PR without a readable tested head', () => {
    const result = runCut({ ...fixture(), missingHead: true }, 'schedule', mergeStep, '', false);
    expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false);
  });

  it.each(['metadata', 'source'])('dry run reports the %s route without merging', (shape) => {
    const result = runCut({ ...fixture(), shape });
    expect(result.cut).toBe(true);
    expect(result.output).toContain(shape === 'metadata' ? 'direct' : 'queue');
  });
});

function pinFixture() {
  return {
    ...fixture(),
    feTagDate: '2026-09-26T05:00:00Z',
    pins: { [BASE]: '0.9.109', [HEAD]: PIN, 'heads/main': PIN, 'tags/v3.0.0': '0.9.109' },
    beTag: `v${PIN}`,
  };
}

function outputValue(outputs: string, key: string) {
  return outputs
    .trim()
    .split('\n')
    .filter((line) => line.startsWith(`${key}=`))
    .at(-1)
    ?.slice(key.length + 1);
}

// Execute each guarded workflow step with the preceding step's real outputs.
function runPinChain(data = pinFixture(), event = 'push', mergeData = data, dryRun = true) {
  const throttle = event === 'workflow_dispatch' ? null : runCut(data, event, THROTTLE_STEP);
  if (throttle && outputValue(throttle.outputs, 'defer') === 'true')
    return { ...throttle, cut: false };
  const inflight = runCut(data, event, 'Check for an in-flight intentd release build');
  if (outputValue(inflight.outputs, 'defer') === 'true') return { ...inflight, cut: false };
  return runCut(
    mergeData,
    event,
    'Merge the Release PR when green',
    throttle ? outputValue(throttle.outputs, 'tag') : '',
    dryRun,
  );
}

describe('single-pass alpha cut', () => {
  it.each(['metadata', 'source', 'pin', 'mode'])(
    'preserves the verified merge route for an eligible pin push with a %s PR diff',
    (shape) => {
      const data = { ...pinFixture(), shape };
      const result = runPinChain(data, 'push', data, false);
      const merge = result.calls.find((args) => args[0] === 'pr' && args[1] === 'merge');
      expect(merge).toEqual([
        'pr',
        'merge',
        '99',
        '--repo',
        FE,
        '--squash',
        '--match-head-commit',
        result.headRefOid,
        ...(shape === 'metadata' ? ['--admin'] : []),
      ]);
    },
  );

  it.each(['CHANGES_REQUESTED', 'REVIEW_REQUIRED'])(
    'never merges an eligible pin push with review decision %s',
    (reviewDecision) => {
      const data = pinFixture();
      data.detail.reviewDecision = reviewDecision;
      const result = runPinChain(data, 'push', data, false);
      expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false);
      expect(result.output).toContain('outstanding review requirements');
    },
  );

  it('binds an eligible pin merge to the tested head when release-please refreshes it', () => {
    const data = { ...pinFixture(), liveHead: 'c'.repeat(40) };
    const result = runPinChain(data, 'push', data, false);
    const merge = result.calls.find((args) => args[0] === 'pr' && args[1] === 'merge')!;
    expect(merge).toContain('--match-head-commit');
    expect(merge).toContain(result.headRefOid);
    expect(result.output).toContain('gh pr merge failed');
    expect(result.output).not.toContain('Directly squash-merged');
  });

  it('does not turn a missing metadata helper into a direct-merge exemption', () => {
    const data = { ...pinFixture(), missingHelper: true };
    const result = runPinChain(data, 'push', data, false);
    const merge = result.calls.find((args) => args[0] === 'pr' && args[1] === 'merge')!;
    expect(merge).toContain('--match-head-commit');
    expect(merge).not.toContain('--admin');
    expect(result.output).toContain('retaining the ordinary merge queue');
  });

  it('runs on every tenth minute, workflow_run, and preserves serialization and step guards', () => {
    const job = workflow.jobs['auto-merge-release-pr'];
    const checkout = steps.find((s) => s.name === 'Checkout trusted release helpers')!;
    const throttle = steps.find((s) => s.name === THROTTLE_STEP)!;
    const inflight = steps.find((s) => s.name === 'Check for an in-flight intentd release build')!;
    const merge = steps.find((s) => s.name === 'Merge the Release PR when green')!;
    expect(steps.indexOf(checkout)).toBeLessThan(steps.indexOf(throttle));
    expect(checkout.with?.['sparse-checkout']).toContain('/scripts/intentd-release-readiness.mjs');
    expect(checkout.with?.['sparse-checkout']).toContain('/scripts/release-pr-fast-path.mjs');
    expect(checkout.with?.['sparse-checkout']).toContain('/scripts/ci-gate-state.mjs');
    expect(checkout.with?.['sparse-checkout']).toContain('/scripts/rolling-pr.mjs');
    expect(checkout.if).toBe("steps.token.outputs.enabled == 'true'");
    expect(throttle.if).toContain("github.event_name != 'workflow_dispatch'");
    expect(inflight.if).toContain("steps.throttle.outputs.defer != 'true'");
    expect(merge.if).toContain("steps.throttle.outputs.defer != 'true'");
    expect(merge.if).toContain("steps.inflight.outputs.defer != 'true'");
    expect(workflow.on.push.branches).toEqual(['main']);
    expect(workflow.on.schedule).toEqual([{ cron: '*/10 * * * *' }]);
    expect(workflow.on.workflow_run).toEqual({
      workflows: ['Intent PR Checks'],
      types: ['completed'],
      branches: ['release-please--*'],
    });
    expect(job.if).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(job.if).toContain(
      'github.event.workflow_run.head_repository.full_name == github.repository',
    );
    expect(job.if).toContain(
      "startsWith(github.event.workflow_run.head_branch, 'release-please--')",
    );
    expect(workflow.concurrency).toEqual({
      group: 'auto-cut-alpha',
      'cancel-in-progress': false,
      queue: 'max',
    });
  });

  it.each(['tags', 'date'])('keeps the original fail-open %s lookup policy', (kind) => {
    const data = pinFixture();
    data.fail = kind === 'tags' ? `repos/${FE}/git/matching-refs/` : `repos/${FE}/commits/v3.0.0`;
    expect(runPinChain(data).cut).toBe(true);
  });

  describe.each(['push', 'schedule', 'workflow_run'])('%s throttle floor', (event) => {
    it('defers an ordinary cut at 14 minutes 59 seconds', () => {
      const data = pinFixture();
      data.feTagDate = '2026-09-26T05:45:01Z';
      data.pins[BASE] = PIN;
      data.pins['tags/v3.0.0'] = PIN;
      const result = runPinChain(data, event);
      expect(result.cut, result.output).toBe(false);
      expect(result.output).toContain('throttling this cut');
      expect(result.slept).toBe(false);
    });

    it('cuts a ready ordinary cut at exactly 15 minutes', () => {
      const data = pinFixture();
      data.feTagDate = '2026-09-26T05:45:00Z';
      data.pins[BASE] = PIN;
      data.pins['tags/v3.0.0'] = PIN;
      const result = runPinChain(data, event);
      expect(result.cut, result.output).toBe(true);
      expect(result.slept).toBe(false);
    });
  });

  describe('throttle override and sidecar pin exemption', () => {
    it('honors AUTO_CUT_THROTTLE_MINUTES override', () => {
      const data = pinFixture();
      data.pins[BASE] = PIN;
      data.pins['tags/v3.0.0'] = PIN;
      data.throttleMinutes = '30';
      data.feTagDate = '2026-09-26T05:40:00Z';
      expect(runPinChain(data, 'schedule').cut).toBe(false);
      data.feTagDate = '2026-09-26T05:30:00Z';
      expect(runPinChain(data, 'schedule').cut).toBe(true);
    });

    it('allows 0 to disable the time throttle and parses leading-zero values as base 10', () => {
      const zero = pinFixture();
      zero.pins[BASE] = PIN;
      zero.pins['tags/v3.0.0'] = PIN;
      zero.throttleMinutes = '0';
      zero.feTagDate = '2026-09-26T05:59:00Z';
      expect(runPinChain(zero, 'schedule').cut).toBe(true);

      const padded = pinFixture();
      padded.pins[BASE] = PIN;
      padded.pins['tags/v3.0.0'] = PIN;
      padded.throttleMinutes = '08';
      padded.feTagDate = '2026-09-26T05:55:00Z';
      expect(runPinChain(padded, 'schedule').cut).toBe(false);
      padded.feTagDate = '2026-09-26T05:52:00Z';
      expect(runPinChain(padded, 'schedule').cut).toBe(true);
    });

    it.each(['', 'abc', '-5'])('falls back to 15 minutes when override is %j', (override) => {
      const data = pinFixture();
      data.pins[BASE] = PIN;
      data.pins['tags/v3.0.0'] = PIN;
      data.throttleMinutes = override;
      data.feTagDate = '2026-09-26T05:50:00Z';
      expect(runPinChain(data, 'schedule').cut).toBe(false);
      data.feTagDate = '2026-09-26T05:45:00Z';
      expect(runPinChain(data, 'schedule').cut).toBe(true);
    });

    it('exempts sidecar pin-bump pushes from the time throttle', () => {
      const data = pinFixture();
      data.feTagDate = '2026-09-26T05:55:00Z';
      data.pushSubject = `fix: bump intentd sidecar to v${PIN}\n\nintentd.version: 0.9.109 -> ${PIN}`;
      const result = runPinChain(data, 'push');
      expect(result.cut, result.output).toBe(true);
      expect(result.slept).toBe(false);
    });

    it.each(['schedule', 'workflow_run'])(
      'exempts %s runs when main pins a different intentd version than the latest FE tag',
      (event) => {
        const data = pinFixture();
        data.feTagDate = '2026-09-26T05:55:00Z';
        const result = runPinChain(data, event);
        expect(result.cut, result.output).toBe(true);
        expect(result.slept).toBe(false);
      },
    );

    it.each(['schedule', 'workflow_run'])(
      'fails open on %s when intentd.version lookup errors during throttle exemption check',
      (event) => {
        const data = pinFixture();
        data.feTagDate = '2026-09-26T05:55:00Z';
        data.fail = '/contents/intentd.version';
        const result = runCut(data, event, THROTTLE_STEP);
        expect(outputValue(result.outputs, 'defer')).toBe('false');
        expect(result.output).toContain('failing open');
      },
    );

    it('enforces the refresh gate on workflow_run just like schedule', () => {
      const data = pinFixture();
      data.prDate = '2026-09-26T05:00:00Z';
      expect(runPinChain(data, 'workflow_run').cut).toBe(false);
      data.prDate = '2026-09-26T06:00:00Z';
      expect(runPinChain(data, 'workflow_run').cut).toBe(true);
    });
  });

  describe('scheduled freshness', () => {
    it.each(['pin', 'release metadata'])(
      'keeps a deferred push blocked on stale %s until a scheduled retry sees the refresh',
      (kind) => {
        const data = pinFixture();
        if (kind === 'pin') data.pins[data.pr.headRefName] = '0.9.109';
        else data.prDate = '2026-09-26T05:00:00Z';
        for (const event of ['push', 'schedule']) {
          const result = runPinChain(data, event);
          expect(result.cut, `${event}: ${result.output}`).toBe(false);
          expect(result.slept).toBe(false);
        }
        data.pins[data.pr.headRefName] = PIN;
        data.prDate = '2026-09-26T06:00:00Z';
        const refreshed = runPinChain(data, 'schedule');
        expect(refreshed.cut, refreshed.output).toBe(true);
        expect(refreshed.slept).toBe(false);
      },
    );

    it.each([
      'fix: shipped behavior',
      'feat(api)!: change contract',
      'perf: improve startup',
      'chore: change API\n\n' + 'BREAKING' + ' CHANGE: new contract',
    ])('finds an unrefreshed %s before trailing docs/ci commits across pages', (message) => {
      const data = pinFixture();
      data.prDate = '2026-09-26T05:30:00Z';
      data.paginateCommits = true;
      data.commits = [
        {
          commit: { committer: { date: '2026-09-26T05:10:00Z' }, message: 'docs: earlier change' },
        },
        { commit: { committer: { date: '2026-09-26T05:40:00Z' }, message } },
        { commit: { committer: { date: '2026-09-26T05:50:00Z' }, message: 'ci: update check' } },
      ];
      const stale = runPinChain(data, 'schedule');
      expect(stale.cut, stale.output).toBe(false);
      expect(stale.slept).toBe(false);
      data.prDate = '2026-09-26T05:40:00Z';
      expect(runPinChain(data, 'schedule').cut).toBe(true);
    });

    it('does not require a refresh for docs/ci-only changes', () => {
      const data = pinFixture();
      data.prDate = '2026-09-26T05:00:00Z';
      data.commits[0].commit.message = 'docs: improve release guidance';
      expect(runPinChain(data, 'schedule').cut).toBe(true);
    });

    it('keeps the explicit manual override for stale pin and release metadata', () => {
      const data = pinFixture();
      data.pins[data.pr.headRefName] = '0.9.109';
      data.prDate = '2026-09-26T05:00:00Z';
      expect(runPinChain(data, 'workflow_dispatch').cut).toBe(true);
    });

    it.each(['comparison', 'head date', 'main pin'])(
      'retains the fail-open policy on unreadable %s',
      (lookup) => {
        const data = pinFixture();
        data.fail = {
          comparison: `repos/${FE}/compare/`,
          'head date': `repos/${FE}/commits/${data.pr.headRefName}`,
          'main pin': `repos/${FE}/contents/intentd.version?ref=heads/main`,
        }[lookup]!;
        if (lookup === 'main pin') data.pins[data.pr.headRefName] = '0.9.109';
        else data.prDate = '2026-09-26T05:00:00Z';
        expect(runPinChain(data, 'schedule').cut).toBe(true);
      },
    );
  });

  it('retains the explicit manual throttle and dependency override', () => {
    const data = pinFixture();
    data.feTagDate = '2026-09-26T05:59:00Z';
    data.proof.jobs = [];
    const result = runPinChain(data, 'workflow_dispatch');
    expect(result.cut, result.output).toBe(true);
    expect(result.slept).toBe(false);
  });

  it.each(['ordinary', 'pin advance'])(
    'defers a %s if another tag appears after the initial throttle check',
    (kind) => {
      const before = pinFixture();
      if (kind === 'ordinary') before.pins[BASE] = PIN;
      const after = structuredClone(before);
      after.feTag = 'v3.0.1';
      after.feTagDate = '2026-09-26T05:59:00Z';
      after.pins['tags/v3.0.1'] = '0.9.109';
      const result = runPinChain(before, 'push', after);
      expect(result.cut, result.output).toBe(false);
      expect(result.output).toContain('deferring');
    },
  );

  describe.each(['push', 'schedule', 'workflow_dispatch'])('%s single readiness check', (event) => {
    it.each(['no PR', 'pending CI', 'unknown mergeability'])(
      'exits immediately for %s without retrying or sleeping',
      (guard) => {
        const data = pinFixture();
        if (guard === 'no PR') {
          data.noPr = true;
          data.commits = [];
        }
        if (guard === 'pending CI') data.detail.statusCheckRollup = [];
        if (guard === 'unknown mergeability') data.detail.mergeable = 'UNKNOWN';
        const result = runPinChain(data, event);
        expect(result.cut, result.output).toBe(false);
        expect(result.slept).toBe(false);
        expect(
          result.calls.filter(
            (args) => args[0] === 'pr' && args[1] === 'list' && !args.includes('--head'),
          ),
        ).toHaveLength(1);
        expect(result.calls.filter((args) => args[0] === 'pr' && args[1] === 'view')).toHaveLength(
          guard === 'no PR' ? 0 : 1,
        );
      },
    );
  });

  it.each([
    'hold',
    'pin PR',
    'failed CI',
    'pending CI',
    'review',
    'conflict',
    'draft',
    'fork',
    'author',
    'stale pin',
    'stale head',
    'BE dependency',
    'inflight',
  ])('keeps the %s guard for eligible pin pushes without sleeping', (guard) => {
    const data = pinFixture();
    if (guard === 'hold') data.pr.labels = [{ name: 'hold-release' }];
    if (guard === 'pin PR') data.pinPr = [pinBumpPr(7)];
    if (guard === 'failed CI') data.detail.statusCheckRollup[0].conclusion = 'FAILURE';
    if (guard === 'pending CI') data.detail.statusCheckRollup = [];
    if (guard === 'review') data.unresolved = 1;
    if (guard === 'conflict') data.detail.mergeable = 'CONFLICTING';
    if (guard === 'draft') data.detail.isDraft = true;
    if (guard === 'fork') data.pr.isCrossRepository = true;
    if (guard === 'author') data.pr.author.login = 'someone-else';
    if (guard === 'stale pin') data.pins[data.pr.headRefName] = '0.9.109';
    if (guard === 'stale head') data.prDate = '2026-09-26T05:00:00Z';
    if (guard === 'BE dependency') data.proof.jobs = [];
    if (guard === 'inflight') data.beTag = 'v0.9.111';
    const result = runPinChain(data);
    expect(result.cut, result.output).toBe(false);
    expect(result.slept).toBe(false);
    expect(result.output).not.toContain('throttling this cut');
  });
});

const HEAD_URL = `repos/${BE}/git/ref/heads/main`;
const WORKFLOW_URL = `repos/${BE}/actions/workflows/release-plz.yml`;
const RUNS_URL = `${WORKFLOW_URL}/runs?branch=main&event=push&head_sha=${HEAD}&per_page=100&page=1`;
const RUN_URL = `repos/${BE}/actions/runs/100`;
const JOBS_URL = `${RUN_URL}/attempts/1/jobs?per_page=100&page=1`;
const PRS_URL = `repos/${BE}/pulls?state=open&base=main&per_page=100&page=1`;
const PIN_URL = `repos/${FE}/contents/intentd.version?ref=heads/main`;
const TAG_URL = `repos/${BE}/commits/v${PIN}`;
const releasePr = {
  state: 'open',
  base: { ref: 'main' },
  head: { ref: 'release-plz-2026-09-26', repo: { full_name: BE } },
};

function proofHarness() {
  const proof = fixture().proof;
  const responses = new Map<string, unknown>([
    [HEAD_URL, { object: { sha: HEAD } }],
    [WORKFLOW_URL, { id: 42, path: '.github/workflows/release-plz.yml', state: 'active' }],
    [RUNS_URL, { total_count: 1, workflow_runs: [proof.run] }],
    [RUN_URL, proof.run],
    [JOBS_URL, { total_count: proof.jobs.length, jobs: proof.jobs }],
    [PRS_URL, []],
    [PIN_URL, { content: Buffer.from(`# Sidecar\n${PIN}\n`).toString('base64') }],
    [TAG_URL, { sha: BASE }],
  ]);
  const calls: string[] = [];
  const api = (endpoint: string) => {
    calls.push(endpoint);
    if (!responses.has(endpoint)) throw new Error(`Unexpected endpoint: ${endpoint}`);
    const value = responses.get(endpoint);
    if (value instanceof Error) throw value;
    return structuredClone(
      typeof value === 'function' ? value(calls.filter((c) => c === endpoint).length) : value,
    );
  };
  return {
    proof,
    responses,
    calls,
    check: (options = {}) =>
      confirmedIntentdNoop(
        { pin: PIN, baselineSha: BASE, feRepo: FE, ...options },
        { api, log: () => {} },
      ),
  };
}

describe('confirmed intentd release-plz no-op', () => {
  it('requires a trusted successful current-main assessment of the shipped baseline', () => {
    expect(proofHarness().check()).toBe(true);
  });

  it.each(['failure', 'cancelled', 'skipped', 'neutral', 'timed_out', 'action_required', null])(
    'rejects run conclusion %s even with a successful marker',
    (conclusion) => {
      const h = proofHarness();
      Object.assign(h.proof.run, { conclusion });
      expect(h.check()).toBe(false);
    },
  );
  it.each(['queued', 'in_progress', 'waiting', 'pending'])('rejects a %s run', (status) => {
    const h = proofHarness();
    h.proof.run.status = status;
    expect(h.check()).toBe(false);
  });
  it.each([
    ['event', 'pull_request'],
    ['event', 'workflow_dispatch'],
    ['head_branch', 'topic'],
    ['head_sha', 'c'.repeat(40)],
    ['path', '.github/workflows/ci.yml'],
    ['workflow_id', 7],
    ['repository', { full_name: 'fork/intentd' }],
    ['head_repository', { full_name: 'fork/intentd' }],
    ['run_attempt', 0],
    ['run_attempt', null],
    ['id', null],
    ['run_number', null],
  ])('rejects untrusted run %s=%j', (key, value) => {
    const h = proofHarness();
    Object.assign(h.proof.run, { [key as string]: value });
    expect(h.check()).toBe(false);
  });

  it.each([
    'missing',
    'malformed',
    'skipped',
    'failed',
    'pending',
    'duplicate',
    'wrong baseline tag',
    'wrong baseline commit',
    'wrong attempt',
    'wrong run',
    'wrong head',
  ])('rejects a %s marker', (scenario) => {
    const h = proofHarness();
    const marker = h.proof.jobs[0];
    if (scenario === 'missing') h.proof.jobs.splice(0);
    if (scenario === 'duplicate') h.proof.jobs.push({ ...marker });
    if (scenario === 'malformed') marker.name += ' malformed';
    if (scenario === 'skipped') marker.conclusion = 'skipped';
    if (scenario === 'failed') marker.conclusion = 'failure';
    if (scenario === 'pending') marker.status = 'queued';
    if (scenario === 'wrong baseline tag')
      marker.name = `Release-plz no release needed: v0.9.111@${BASE}`;
    if (scenario === 'wrong baseline commit')
      marker.name = `Release-plz no release needed: v${PIN}@${'c'.repeat(40)}`;
    if (scenario === 'wrong attempt') marker.run_attempt = 2;
    if (scenario === 'wrong run') marker.run_id = 99;
    if (scenario === 'wrong head') marker.head_sha = 'c'.repeat(40);
    h.responses.set(JOBS_URL, { total_count: h.proof.jobs.length, jobs: h.proof.jobs });
    expect(h.check()).toBe(false);
  });

  it('keeps real release work blocked while a release-plz PR is open', () => {
    const h = proofHarness();
    h.responses.set(PRS_URL, [releasePr]);
    expect(h.check()).toBe(false);
  });

  it('ignores a fork branch imitating the release PR', () => {
    const h = proofHarness();
    h.responses.set(PRS_URL, [
      { ...releasePr, head: { ...releasePr.head, repo: { full_name: 'fork/intentd' } } },
    ]);
    expect(h.check()).toBe(true);
  });

  it('does not infer a no-op from a manually closed release PR', () => {
    const h = proofHarness();
    h.responses.set(PRS_URL, []);
    h.responses.set(JOBS_URL, { total_count: 0, jobs: [] });
    expect(h.check()).toBe(false);
  });

  it('rejects a merged release before its tag exists', () => {
    const h = proofHarness();
    h.responses.set(JOBS_URL, { total_count: 0, jobs: [] });
    expect(h.check()).toBe(false);
  });

  it('rejects a newer released baseline that the frontend has not pinned', () => {
    const h = proofHarness();
    h.proof.jobs[0].name = `Release-plz no release needed: v0.9.111@${'c'.repeat(40)}`;
    expect(h.check()).toBe(false);
  });

  it('never falls back to an older successful run behind a newer failed or pending run', () => {
    for (const status of ['completed', 'in_progress']) {
      const h = proofHarness();
      h.responses.set(RUNS_URL, {
        total_count: 2,
        workflow_runs: [
          h.proof.run,
          { ...h.proof.run, id: 102, run_number: 11, status, conclusion: 'failure' },
        ],
      });
      expect(h.check()).toBe(false);
    }
  });

  it('uses the successful latest run rather than an older failed run', () => {
    const h = proofHarness();
    h.responses.set(RUNS_URL, {
      total_count: 2,
      workflow_runs: [
        { ...h.proof.run, id: 99, run_number: 9, conclusion: 'failure' },
        h.proof.run,
      ],
    });
    expect(h.check()).toBe(true);
  });

  it('reads the exact latest attempt, never retained jobs from attempt 1', () => {
    const h = proofHarness();
    h.proof.run.run_attempt = 2;
    h.responses.set(`${RUN_URL}/attempts/2/jobs?per_page=100&page=1`, { total_count: 0, jobs: [] });
    expect(h.check()).toBe(false);
    expect(h.calls).not.toContain(JOBS_URL);
  });

  it('accepts a successful reassessment on the latest attempt', () => {
    const h = proofHarness();
    h.proof.run.run_attempt = 2;
    h.proof.jobs[0].run_attempt = 2;
    h.responses.set(`${RUN_URL}/attempts/2/jobs?per_page=100&page=1`, {
      total_count: 1,
      jobs: h.proof.jobs,
    });
    expect(h.check()).toBe(true);
  });

  it.each(['main', 'pin', 'tag', 'PR', 'run', 'attempt', 'conclusion'])(
    'rejects %s movement during the proof lookup',
    (kind) => {
      const h = proofHarness();
      const endpoint = {
        main: HEAD_URL,
        pin: PIN_URL,
        tag: TAG_URL,
        PR: PRS_URL,
        run: RUNS_URL,
        attempt: RUN_URL,
        conclusion: RUN_URL,
      }[kind]!;
      const before = structuredClone(h.responses.get(endpoint));
      const after = {
        main: { object: { sha: 'c'.repeat(40) } },
        pin: { content: Buffer.from('0.9.111\n').toString('base64') },
        tag: { sha: 'c'.repeat(40) },
        PR: [releasePr],
        run: { total_count: 1, workflow_runs: [{ ...h.proof.run, id: 102, run_number: 11 }] },
        attempt: { ...h.proof.run, run_attempt: 2 },
        conclusion: { ...h.proof.run, conclusion: 'failure' },
      }[kind];
      h.responses.set(endpoint, (call: number) => (call === 1 ? before : after));
      expect(h.check()).toBe(false);
    },
  );

  it.each([HEAD_URL, WORKFLOW_URL, RUNS_URL, RUN_URL, JOBS_URL, PRS_URL, PIN_URL, TAG_URL])(
    'rejects API errors and malformed responses at %s',
    (endpoint) => {
      for (const bad of [new Error('GitHub unavailable'), null, {}]) {
        const h = proofHarness();
        h.responses.set(endpoint, bad);
        expect(h.check()).toBe(false);
      }
    },
  );

  it.each([HEAD_URL, RUNS_URL, RUN_URL, PRS_URL, PIN_URL, TAG_URL])(
    'rejects unreadable rechecks at %s',
    (endpoint) => {
      const h = proofHarness();
      const before = structuredClone(h.responses.get(endpoint));
      h.responses.set(endpoint, (call: number) => {
        if (call > 1) throw new Error('GitHub unavailable');
        return before;
      });
      expect(h.check()).toBe(false);
    },
  );

  it('walks PR pagination so an open release PR on page two blocks', () => {
    const h = proofHarness();
    h.responses.set(
      PRS_URL,
      Array.from({ length: 100 }, (_, n) => ({
        ...releasePr,
        head: { ...releasePr.head, ref: `fix-${n}` },
      })),
    );
    h.responses.set(PRS_URL.replace('&page=1', '&page=2'), [releasePr]);
    expect(h.check()).toBe(false);
    expect(h.calls).toContain(PRS_URL.replace('&page=1', '&page=2'));
  });

  it('walks job pagination to find the marker', () => {
    const h = proofHarness();
    h.responses.set(JOBS_URL, {
      total_count: 101,
      jobs: Array.from({ length: 100 }, (_, id) => ({ name: `ordinary ${id}` })),
    });
    h.responses.set(JOBS_URL.replace('&page=1', '&page=2'), {
      total_count: 101,
      jobs: h.proof.jobs,
    });
    expect(h.check()).toBe(true);
  });

  it('walks run pagination rather than accepting a success before a newer run', () => {
    const h = proofHarness();
    h.responses.set(RUNS_URL, {
      total_count: 101,
      workflow_runs: Array.from({ length: 100 }, (_, i) => ({
        ...h.proof.run,
        id: i + 1,
        run_number: i + 1,
      })),
    });
    h.responses.set(RUNS_URL.replace('&page=1', '&page=2'), {
      total_count: 101,
      workflow_runs: [{ ...h.proof.run, id: 101, run_number: 101, status: 'queued' }],
    });
    expect(h.check()).toBe(false);
    expect(h.calls).toContain(RUNS_URL.replace('&page=1', '&page=2'));
  });

  it.each([2, 1001])('rejects a truncated run listing (total %s)', (total_count) => {
    const h = proofHarness();
    h.responses.set(RUNS_URL, { total_count, workflow_runs: [h.proof.run] });
    expect(h.check()).toBe(false);
  });

  it.each([
    { pin: '' },
    { baselineSha: '' },
    { baselineSha: 'abc' },
    { feRepo: 'fork/cloudlands-fe' },
  ])('rejects invalid guard inputs %j', (options) => {
    expect(proofHarness().check(options)).toBe(false);
  });
});

describe('auto-cut decision line', () => {
  type Data = ReturnType<typeof pinFixture>;
  const cases: [string, string, (data: Data) => void, string, string][] = [
    ['no release PR', 'schedule', (d) => (d.noPr = true), 'noop', 'no-release-pr'],
    [
      'untrusted author',
      'schedule',
      (d) => (d.pr.author.login = 'other'),
      'refuse',
      'untrusted-author',
    ],
    ['stale pin', 'schedule', (d) => (d.pins[d.pr.headRefName] = '0.9.109'), 'defer', 'pr-stale'],
    ['unrefreshed head', 'push', (d) => (d.prDate = '2026-09-26T05:00:00Z'), 'defer', 'pr-stale'],
    [
      'hold-release',
      'schedule',
      (d) => (d.pr.labels = [{ name: 'hold-release' }]),
      'hold',
      'hold-release',
    ],
    ['open pin PR', 'schedule', (d) => (d.pinPr = [pinBumpPr(7)]), 'defer', 'pin-bump-open'],
    [
      'fork pin PR',
      'workflow_dispatch',
      (d) => (d.pinPr = [pinBumpPr(7, { isCrossRepository: true })]),
      'dry-run',
      'direct-merge',
    ],
    [
      'pin PR by another author',
      'workflow_dispatch',
      (d) => (d.pinPr = [pinBumpPr(7, { author: { login: 'someone-else' } })]),
      'dry-run',
      'direct-merge',
    ],
    ['draft', 'workflow_dispatch', (d) => (d.detail.isDraft = true), 'skip', 'draft'],
    [
      'review required',
      'workflow_dispatch',
      (d) => (d.detail.reviewDecision = 'REVIEW_REQUIRED'),
      'skip',
      'review-required',
    ],
    [
      'unknown mergeability',
      'workflow_dispatch',
      (d) => (d.detail.mergeable = 'UNKNOWN'),
      'defer',
      'mergeable-unknown',
    ],
    [
      'conflict',
      'workflow_dispatch',
      (d) => (d.detail.mergeable = 'CONFLICTING'),
      'skip',
      'not-mergeable',
    ],
    [
      'failed gate',
      'workflow_dispatch',
      (d) => (d.detail.statusCheckRollup[0].conclusion = 'FAILURE'),
      'skip',
      'ci-gate-failed',
    ],
    ...(['SKIPPED', 'NEUTRAL', 'STARTUP_FAILURE', 'STALE'] as const).map(
      (conclusion): [string, string, (data: Data) => void, string, string] => [
        `${conclusion.toLowerCase()} gate`,
        'workflow_dispatch',
        (d) => (d.detail.statusCheckRollup[0].conclusion = conclusion),
        'skip',
        'ci-gate-failed',
      ],
    ),
    [
      'in-progress gate',
      'workflow_dispatch',
      (d) => (d.detail.statusCheckRollup = [{ name: 'CI Gate', conclusion: '' }]),
      'defer',
      'ci-gate-pending',
    ],
    [
      'missing gate',
      'workflow_dispatch',
      (d) => (d.detail.statusCheckRollup = []),
      'defer',
      'ci-gate-missing',
    ],
    [
      'pending gate',
      'workflow_dispatch',
      (d) =>
        (d.detail.statusCheckRollup = [{ name: 'CI Gate', conclusion: null as unknown as string }]),
      'defer',
      'ci-gate-pending',
    ],
    ['human thread', 'workflow_dispatch', (d) => (d.unresolved = 1), 'skip', 'review-threads'],
    [
      'unreadable head',
      'workflow_dispatch',
      (d) => (d.missingHead = true),
      'skip',
      'unreadable-head',
    ],
    ['dry run direct', 'workflow_dispatch', () => {}, 'dry-run', 'direct-merge'],
    ['dry run queue', 'workflow_dispatch', (d) => (d.shape = 'source'), 'dry-run', 'merge-queue'],
  ];
  it.each(cases)('reports %s', (_name, event, setup, outcome, reason) => {
    const data = pinFixture();
    setup(data);
    expect(runCut(data, event, MERGE_STEP).decision).toEqual([outcome, reason]);
  });

  it('reports an unconfirmed BE-dependency skew', () => {
    const data = fixture();
    data.fail = '/actions/';
    expect(runCut(data, 'schedule', MERGE_STEP, '', false).decision).toEqual([
      'defer',
      'intentd-skew',
    ]);
  });

  it('reports a release tag that moved during the run', () => {
    expect(runCut(pinFixture(), 'push', MERGE_STEP, 'v2.9.0').decision).toEqual([
      'throttle',
      'tag-moved',
    ]);
  });

  it.each([
    ['metadata', 'merge', 'direct-merge'],
    ['source', 'queue', 'merge-queue'],
  ])('reports a %s merge', (shape, outcome, reason) => {
    const data = { ...pinFixture(), shape };
    expect(runCut(data, 'workflow_dispatch', MERGE_STEP, '', false).decision).toEqual([
      outcome,
      reason,
    ]);
  });

  it('reports a failed merge', () => {
    const data = { ...pinFixture(), liveHead: 'c'.repeat(40) };
    expect(runCut(data, 'workflow_dispatch', MERGE_STEP, '', false).decision).toEqual([
      'error',
      'merge-failed',
    ]);
  });

  it('reports multiple release PR candidates', () => {
    const data = pinFixture();
    data.pr.labels = [];
    const result = runCut(
      { ...data, pr: data.pr, extraPr: true } as Data,
      'workflow_dispatch',
      MERGE_STEP,
    );
    expect(result.decision).toEqual(['refuse', 'multiple-release-prs']);
  });

  it('reports an unplanned failure through the exit trap', () => {
    const data = pinFixture();
    data.fail = 'graphql';
    const result = runCut(data, 'workflow_dispatch', MERGE_STEP, '', true, 1);
    expect(result.decision).toEqual(['error', 'unexpected-exit']);
  });

  it.each(['ci-gate-state.mjs', 'rolling-pr.mjs'])(
    'stops with a named error, never a merge, when the trusted %s is missing',
    (helper) => {
      const data = pinFixture();
      data.missingGuardHelper = helper;
      const result = runCut(data, 'workflow_dispatch', MERGE_STEP, '', false, 1);
      expect(result.decision).toEqual(['error', 'missing-helper']);
      expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false);
    },
  );

  it('reports an unreadable CI Gate state as an error, not a pending wait', () => {
    const data = pinFixture();
    data.detail.statusCheckRollup = {} as never;
    const result = runCut(data, 'workflow_dispatch', MERGE_STEP, '', false, 1);
    expect(result.decision).toEqual(['error', 'ci-gate-unreadable']);
    expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false);
  });

  it('reports throttle and in-flight deferrals from their own steps', () => {
    const throttled = pinFixture();
    throttled.feTagDate = '2026-09-26T05:50:00Z';
    throttled.pins['tags/v3.0.0'] = PIN;
    expect(runCut(throttled, 'schedule', THROTTLE_STEP).decision).toEqual([
      'throttle',
      'recent-cut',
    ]);
    expect(
      runCut(fixture(), 'schedule', 'Check for an in-flight intentd release build').decision,
    ).toEqual(['defer', 'intentd-build-in-flight']);
  });

  it('reports a missing release token', () => {
    const step = steps.find((s) => s.name === 'Check release token')!;
    const directory = mkdtempSync(join(tmpdir(), 'auto-cut-token-'));
    directories.push(directory);
    const result = spawnWorkflowBash(['-e', '-c', step.run!], {
      encoding: 'utf8',
      env: {
        ...process.env,
        RELEASE_PAT: '',
        GITHUB_OUTPUT: join(directory, 'outputs'),
        GITHUB_STEP_SUMMARY: join(directory, 'summary'),
      },
    });
    expect(result.status).toBe(0);
    const lines = decisionLines(result.stdout);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^auto-cut-decision: skip no-release-token \S/);
    expect(decisionLines(readFileSync(join(directory, 'summary'), 'utf8'))).toEqual(lines);
  });

  it('never exits the merge step around decide()', () => {
    const run = steps.find((s) => s.name === MERGE_STEP)!.run!;
    const exits = run
      .split('\n')
      .map((line) => line.split('#')[0])
      .filter((line) => /(?<![-\w])exit\b/.test(line))
      .map((line) => line.trim());
    expect(exits).toEqual(['exit "${4:-0}"']);
  });
});

describe('auto-cut missing-CI restart', () => {
  // GitHub sometimes starts no workflow for a Release PR push: the head has
  // no run at all and CI Gate never reports (cloudlands-fe#4336 head
  // c5118d91, intentd#3185 head 3276c2c, both on 2026-11-09).
  type Data = ReturnType<typeof pinFixture>;
  function noCiRuns() {
    const data = pinFixture();
    data.detail.statusCheckRollup = [];
    data.headRuns = 0;
    return data;
  }
  const restarts = (calls: string[][]) =>
    calls
      .filter((args) => args[0] === 'pr' && (args[1] === 'close' || args[1] === 'reopen'))
      .map((args) => args.slice(0, 3));

  it('closes and reopens a head that has had no workflow run for ten minutes', () => {
    const result = runCut(noCiRuns(), 'workflow_dispatch', MERGE_STEP, '', false);
    expect(result.decision).toEqual(['defer', 'ci-restarted']);
    expect(restarts(result.calls)).toEqual([
      ['pr', 'close', '99'],
      ['pr', 'reopen', '99'],
    ]);
    expect(result.output).toContain('no workflow runs for 60 min');
  });

  it('counts only a reopen after the head commit as an earlier restart', () => {
    const data = noCiRuns();
    data.reopened = '2026-09-26T04:00:00Z';
    expect(runCut(data, 'workflow_dispatch', MERGE_STEP, '', false).decision).toEqual([
      'defer',
      'ci-restarted',
    ]);
  });

  it.each<[string, (data: Data) => void]>([
    ['a head under ten minutes old', (d) => (d.headCommitted = '2026-09-26T05:55:00Z')],
    ['a head that has runs', (d) => (d.headRuns = 1)],
    ['a PR already reopened for this head', (d) => (d.reopened = '2026-09-26T05:30:00Z')],
    ['an unreadable run count', (d) => (d.fail = '/actions/runs?')],
  ])('leaves the PR alone for %s', (name, setup) => {
    const data = noCiRuns();
    setup(data);
    const result = runCut(data, 'workflow_dispatch', MERGE_STEP, '', false);
    expect(result.decision).toEqual(['defer', 'ci-gate-missing']);
    expect(restarts(result.calls)).toEqual([]);
    if (name.includes('already reopened')) expect(result.output).toContain('already restarted');
  });

  it('only describes the restart on a dry run', () => {
    const result = runCut(noCiRuns(), 'workflow_dispatch', MERGE_STEP);
    expect(result.decision).toEqual(['defer', 'ci-gate-missing']);
    expect(restarts(result.calls)).toEqual([]);
    expect(result.output).toContain('would close and reopen');
  });

  it('keeps the PR open and the missing-gate deferral when the close fails', () => {
    const data = noCiRuns();
    data.closeFail = true;
    const result = runCut(data, 'workflow_dispatch', MERGE_STEP, '', false);
    expect(result.decision).toEqual(['defer', 'ci-gate-missing']);
    expect(restarts(result.calls)).toEqual([['pr', 'close', '99']]);
  });

  it('reopens a PR whose failed close took effect', () => {
    const data = noCiRuns();
    data.closeFail = true;
    data.prState = 'CLOSED';
    const result = runCut(data, 'workflow_dispatch', MERGE_STEP, '', false);
    expect(result.decision).toEqual(['defer', 'ci-gate-missing']);
    expect(restarts(result.calls).map((args) => args[1])).toEqual(['close', 'reopen']);
    data.reopenFail = true;
    expect(runCut(data, 'workflow_dispatch', MERGE_STEP, '', false, 1).decision).toEqual([
      'error',
      'ci-restart-failed',
    ]);
  });

  it('fails loudly when the closed PR cannot be reopened', () => {
    const data = noCiRuns();
    data.reopenFail = true;
    const result = runCut(data, 'workflow_dispatch', MERGE_STEP, '', false, 1);
    expect(result.decision).toEqual(['error', 'ci-restart-failed']);
    expect(restarts(result.calls).map((args) => args[1])).toEqual(['close', 'reopen', 'reopen']);
  });
});
