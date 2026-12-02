// @verify-changed-triggers: .github/workflows/nightly-browser-report.yml
// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { main } from './nightly-test-failures.mjs';
import { githubClient } from './nightly-test-github.mjs';
import { analyzeReports, marker } from './nightly-test-report.mjs';
import {
  buildSmokeEntry,
  buildSmokeFixture,
  entries,
  fixture,
  report,
} from './test-fixtures/nightly-browser.mjs';
import { fakeGhPath } from './test-fixtures/nightly-gh.mjs';

const roots = [];
const temporary = () => {
  const root = mkdtempSync(join(tmpdir(), 'nightly-functional-'));
  roots.push(root);
  return root;
};
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const script = resolve('scripts/nightly-test-failures.mjs');
const included = (body) =>
  `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(body)}`;
const workflow = readFileSync(resolve('.github/workflows/nightly-browser-report.yml'), 'utf8');

function functional(data = fixture()) {
  const root = temporary();
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const gh = join(bin, 'gh');
  writeFileSync(gh, `#!/usr/bin/env node\n${readFileSync(fakeGhPath, 'utf8')}`);
  chmodSync(gh, 0o755);
  const state = { ...data, calls: [], issues: [], comments: [], archives: {} };
  for (const artifact of data.artifacts) {
    const entry = [...entries, buildSmokeEntry].find((e) => e.artifactName === artifact.name);
    const doc = data.documents[artifact.name];
    const members = entry
      ? {
          [entry.outcomePath]: JSON.stringify(doc.outcome),
          [entry.reportPath]: JSON.stringify(doc.report),
        }
      : { 'browser-test-manifest.json': JSON.stringify(doc.manifest) };
    // A traversal filename and executable content must remain inert archive data.
    members['../../artifact-executed'] = 'do not extract';
    members['package.json'] = '{"scripts":{"postinstall":"touch artifact-executed"}}';
    const archive = join(root, `${artifact.id}.zip`);
    execFileSync(
      'python3',
      [
        '-c',
        'import json,sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w") as z:\n for name,value in json.load(sys.stdin).items(): z.writestr(name,value)',
        archive,
      ],
      { input: JSON.stringify(members) },
    );
    state.archives[artifact.id] = archive;
  }
  const statePath = join(root, 'state.json');
  writeFileSync(statePath, JSON.stringify(state));
  const event = join(root, 'event.json');
  writeFileSync(event, JSON.stringify({ action: 'completed', workflow_run: data.run }));
  const out = join(root, 'output');
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    NIGHTLY_FAKE_STATE: statePath,
    GH_TOKEN: 'fixture-token-not-a-real-credential',
    GITHUB_EVENT_NAME: 'workflow_run',
    GITHUB_REPOSITORY: 'intent-hq/cloudlands-fe',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_PATH: event,
  };
  const readState = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const update = (f) => {
    const next = readState();
    f(next);
    writeFileSync(statePath, JSON.stringify(next));
  };
  const call = (command, extra = [], override = {}) =>
    spawnSync(process.execPath, [script, command, '--out', out, ...extra], {
      env: { ...env, ...override },
      encoding: 'utf8',
    });
  return { root, out, env, call, update, readState };
}

describe('gh-only reporter functional workflow', () => {
  it('never substitutes a later green source run for the failed triggering attempt', () => {
    const data = fixture();
    const event = { action: 'completed', workflow_run: { ...data.run, conclusion: 'failure' } };
    data.run.run_attempt = 2;
    data.run.updated_at = '2026-09-26T04:00:00Z';
    for (const job of data.jobs) {
      job.run_attempt = 2;
      job.completed_at = data.run.updated_at;
    }
    for (const doc of Object.values(data.documents)) (doc.outcome ?? doc.manifest).runAttempt = '2';
    const f = functional(data);
    writeFileSync(f.env.GITHUB_EVENT_PATH, JSON.stringify(event));
    expect(f.call('collect', ['--run', '1234']).status).toBe(1);
    expect(readFileSync(join(f.out, 'summary.md'), 'utf8')).toMatch(/attempt.*1.*2/);
    expect(
      JSON.parse(readFileSync(join(f.out, 'source-event.json'), 'utf8')).workflow_run.conclusion,
    ).toBe('failure');
    expect(existsSync(join(f.out, 'evidence-gap.json'))).toBe(true);
    expect(existsSync(join(f.out, 'plan.json'))).toBe(false);
    expect(f.call('publish', ['--write']).status).toBe(1);
    expect(f.readState().calls.every((c) => c.method === 'GET')).toBe(true);
  });
  it('refuses to publish a collected attempt for a different triggering completion attempt', () => {
    const data = fixture();
    const f = functional(data);
    expect(f.call('collect', ['--run', '1234']).status).toBe(0);
    const event = { action: 'completed', workflow_run: { ...data.run, run_attempt: 2 } };
    writeFileSync(f.env.GITHUB_EVENT_PATH, JSON.stringify(event));
    expect(f.call('publish', ['--write']).status).toBe(1);
    expect(readFileSync(join(f.out, 'summary.md'), 'utf8')).toMatch(/attempt/);
    expect(existsSync(join(f.out, 'plan.json'))).toBe(true);
    expect(existsSync(join(f.out, '101.zip'))).toBe(true);
    expect(f.readState().calls.every((c) => c.method === 'GET')).toBe(true);
  });
  it('accepts a matching completion for a partial rerun with an untouched earlier flake', () => {
    const data = fixture();
    data.documents['playwright-root-report-1'].report = report('flaky');
    data.run.run_attempt = 2;
    data.run.updated_at = '2026-09-26T04:00:00Z';
    data.jobs.push({ ...data.jobs[2], id: 99, run_attempt: 2, completed_at: data.run.updated_at });
    data.documents['playwright-ct-report-2-of-4'].outcome.runAttempt = '2';
    const f = functional(data);
    expect(f.call('collect', ['--run', '1234']).status).toBe(0);
    expect(f.call('publish', ['--write']).status).toBe(0);
    expect(f.readState().issues[0].body).toContain('attempt 1');
    expect(f.readState().issues[0].body).toContain('Latest seen: 2026-09-26T02:45:00Z');
  });
  it.each([3, 4])(
    'collects ten ZIP reports and replays a root shard %i Bug without duplicate writes',
    (shard) => {
      const data = fixture();
      data.documents[`playwright-root-report-${shard}`].report = report('flaky');
      data.documents['playwright-ct-report-quarantine'].report.suites = [];
      data.documents['playwright-ct-report-quarantine'].outcome.testCount = 0;
      const f = functional(data);
      expect(f.call('collect', ['--run', '1234']).status).toBe(0);
      const plan = JSON.parse(readFileSync(join(f.out, 'plan.json'), 'utf8'));
      expect(plan.lanes).toHaveLength(10);
      expect(plan.incidents).toEqual([]);
      expect(plan.items).toHaveLength(1);
      expect(plan.items[0]).toMatchObject({ suite: 'root', shard });
      expect(f.call('publish', ['--write']).status).toBe(0);
      expect(f.call('publish', ['--write']).status).toBe(0);
      const state = f.readState();
      expect(state.issues).toHaveLength(1);
      expect(state.comments).toHaveLength(0);
      expect(state.issues[0].type.name).toBe('Bug');
      expect(state.issues[0].assignees[0].login).toBe('panghy');
      expect(state.calls.filter((c) => c.method !== 'GET')).toHaveLength(1);
      expect(state.calls.some((c) => c.args[1].includes('filter=all'))).toBe(true);
      expect(existsSync(join(f.root, 'artifact-executed'))).toBe(false);
      expect(existsSync(join(f.out, 'package.json'))).toBe(false);
      expect(readFileSync(join(f.out, 'summary.md'), 'utf8')).toContain('issues/1');
    },
  );
  it('files one Bug for a failing nightly Build Smoke test and replays without duplicates', () => {
    const data = buildSmokeFixture();
    const f = functional(data);
    const collected = f.call('collect', ['--run', String(data.run.id)]);
    expect(collected.status, collected.stderr).toBe(0);
    const plan = JSON.parse(readFileSync(join(f.out, 'plan.json'), 'utf8'));
    expect(plan.incidents).toEqual([]);
    expect(plan.items.map((item) => item.suite)).toEqual(['build-smoke']);
    expect(f.call('publish', ['--write']).status).toBe(0);
    expect(f.call('publish', ['--write']).status).toBe(0);
    const state = f.readState();
    expect(state.issues).toHaveLength(1);
    expect(state.issues[0].title).toBe(
      '[nightly build-smoke] Build Smoke — Multi-Agent Orchestration UI › child agent creation updates sidebar and chat isolation',
    );
    expect(state.issues[0].body).toContain('e2e/build-smoke-multi-agent.e2e.ts');
    expect(state.calls.filter((c) => c.method !== 'GET')).toHaveLength(1);
  });
  it('finds old adopted markers beyond page one, without using eventually indexed search', () => {
    const data = fixture();
    data.documents['playwright-ct-report-1-of-4'].report = report('unexpected');
    const f = functional(data);
    expect(f.call('collect', ['--run', '1234']).status).toBe(0);
    const item = analyzeReports(data).items[0];
    f.update((s) => {
      s.issues = Array.from({ length: 101 }, (_, i) => ({
        number: i + 1,
        title: 'Unrelated',
        body: 'Human body',
        state: 'open',
        assignees: [{ login: 'original-owner' }],
      }));
      s.comments = Array.from({ length: 101 }, (_, i) => ({
        id: i + 1,
        issue_url: `https://api.github.com/repos/intent-hq/intent/issues/${i + 1}`,
        body: i === 100 ? marker(item.key) : 'unrelated',
      }));
    });
    expect(f.call('publish', ['--write']).status).toBe(0);
    const state = f.readState();
    expect(state.issues).toHaveLength(101);
    expect(state.comments.at(-1).issue_url).toContain('/101');
    expect(state.issues[100].assignees[0].login).toBe('original-owner');
    expect(state.calls.some((c) => c.args[1].includes('page=2'))).toBe(true);
    expect(state.calls.some((c) => c.args[1].includes('search'))).toBe(false);
  });
  it('follows cursor links past the page limit GitHub enforces on large issue lists', () => {
    const data = fixture();
    data.documents['playwright-ct-report-1-of-4'].report = report('unexpected');
    const f = functional(data);
    expect(f.call('collect', ['--run', '1234']).status).toBe(0);
    const item = analyzeReports(data).items[0];
    f.update((s) => {
      s.pageLimit = 1;
      s.issues = Array.from({ length: 250 }, (_, i) => ({
        number: i + 1,
        title: 'Unrelated',
        body: i === 240 ? marker(item.key) : 'Human body',
        state: 'open',
        assignees: [{ login: 'original-owner' }],
      }));
    });
    const published = f.call('publish', ['--write']);
    expect(published.status, published.stderr).toBe(0);
    const state = f.readState();
    expect(state.issues).toHaveLength(250);
    expect(state.comments.at(-1).issue_url).toMatch(/\/issues\/241$/);
    const listings = state.calls.filter((c) => /issues\?state=all/.test(c.args[1]));
    expect(listings.some((c) => c.args[1].includes('after='))).toBe(true);
  });
  it('preserves collected evidence and a failed summary on a permission error, then retries safely', () => {
    const data = fixture();
    data.documents['playwright-root-report-1'].report = report('unexpected');
    const f = functional(data);
    expect(f.call('collect', ['--run', '1234']).status).toBe(0);
    f.update((s) => {
      s.fail = ['repos/intent-hq/intent/issues'];
    });
    expect(f.call('publish', ['--write']).status).toBe(1);
    expect(readFileSync(join(f.out, 'summary.md'), 'utf8')).toContain('403');
    expect(existsSync(join(f.out, 'plan.json'))).toBe(true);
    expect(existsSync(join(f.out, '101.zip'))).toBe(true);
    f.update((s) => {
      s.fail = [];
    });
    expect(f.call('publish', ['--write']).status).toBe(0);
    expect(f.readState().issues).toHaveLength(1);
  });
  it('visibly fails and keeps run metadata when authoritative job history cannot be read', () => {
    const f = functional();
    f.update((s) => {
      s.fail = ['/jobs'];
    });
    expect(f.call('collect', ['--run', '1234']).status).toBe(1);
    expect(existsSync(join(f.out, 'run.json'))).toBe(true);
    expect(existsSync(join(f.out, 'error.json'))).toBe(true);
    expect(f.readState().issues).toEqual([]);
  });
  it('refuses evidence collected across a newly started source attempt', () => {
    const data = fixture();
    data.run.conclusion = 'failure';
    data.documents['playwright-root-report-1'].report = report('unexpected');
    let calls = 0;
    const out = temporary();
    const eventPath = join(out, 'event.json');
    writeFileSync(eventPath, JSON.stringify({ action: 'completed', workflow_run: data.run }));
    const client = {
      run: () => ({ ...data.run, run_attempt: ++calls === 1 ? 1 : 2 }),
      jobs: () => data.jobs,
      artifacts: () => data.artifacts,
      archive: (artifact) => data.documents[artifact.name],
    };
    expect(
      main(['collect', '--run', '1234', '--out', out], {
        createClient: () => client,
        env: {
          GITHUB_EVENT_NAME: 'workflow_run',
          GITHUB_EVENT_PATH: eventPath,
        },
      }),
    ).toBe(1);
    expect(existsSync(join(out, 'documents.json'))).toBe(true);
    expect(existsSync(join(out, 'plan.json'))).toBe(false);
    const gap = JSON.parse(readFileSync(join(out, 'evidence-gap.json'), 'utf8'));
    expect(gap.expected).toMatchObject({ run_attempt: 1, conclusion: 'failure' });
    expect(gap.observed.run_attempt).toBe(2);
    const preserved = JSON.parse(readFileSync(join(out, 'documents.json'), 'utf8'));
    expect(preserved['playwright-root-report-1'].report).toEqual(
      data.documents['playwright-root-report-1'].report,
    );
  });
  it('binds an explicit diagnostic attempt even outside a workflow completion', () => {
    const out = temporary();
    expect(
      main(['collect', '--run', '1234', '--attempt', '2', '--out', out], {
        env: {},
        createClient: () => ({ run: () => fixture().run }),
      }),
    ).toBe(1);
    expect(existsSync(join(out, 'evidence-gap.json'))).toBe(true);
  });
  it('preserves corrupt ZIP evidence and reports an infrastructure incident', () => {
    const f = functional();
    writeFileSync(f.readState().archives[101], 'not a zip');
    expect(f.call('collect', ['--run', '1234']).status).toBe(0);
    const plan = JSON.parse(readFileSync(join(f.out, 'plan.json'), 'utf8'));
    expect(plan.items.map((i) => i.suite)).toEqual(['infrastructure']);
    expect(plan.incidents.join('\n')).toContain('Unreadable archive');
    expect(readFileSync(join(f.out, '101.zip'), 'utf8')).toBe('not a zip');
  });
  it.each([
    { GH_TOKEN: '' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REF: 'refs/heads/feature' },
    { GITHUB_REPOSITORY: 'fork/repo' },
  ])('refuses writes outside trusted credentials/event scope: %j', (env) => {
    const root = temporary();
    writeFileSync(join(root, 'plan.json'), JSON.stringify(analyzeReports(fixture())));
    let called = false;
    const status = main(['publish', '--out', root, '--write'], {
      env,
      createClient: () => ({
        inventory: () => {
          called = true;
          throw new Error('unreachable');
        },
      }),
    });
    expect(status).toBe(1);
    expect(called).toBe(false);
  });
  it('reads historical two-shard manifests and reports without allowing issue writes', () => {
    const data = fixture();
    const oldEntries = entries
      .filter((entry) => entry.suite !== 'root' || entry.shard <= 2)
      .map((entry) => (entry.suite === 'root' ? { ...entry, shardCount: 2 } : entry));
    const oldNames = new Set(['browser-test-manifest', ...oldEntries.map((e) => e.artifactName)]);
    data.documents['browser-test-manifest'].manifest.artifacts = oldEntries;
    data.artifacts = data.artifacts.filter((a) => oldNames.has(a.name));
    data.jobs = data.jobs
      .filter((job) => !/root [34]\/4/.test(job.name))
      .map((job) => ({ ...job, name: job.name.replace(/(root .*?)\/4/, '$1/2') }));
    for (const entry of oldEntries.filter((e) => e.suite === 'root')) {
      const doc = data.documents[entry.artifactName];
      doc.outcome.shardCount = 2;
      doc.report = report('unexpected');
      doc.report.config.shard = { current: entry.shard, total: 2 };
    }
    const f = functional(data);
    const collected = f.call('collect', ['--run', '1234', '--historical']);
    expect(collected.status, collected.stderr).toBe(0);
    const plan = JSON.parse(readFileSync(join(f.out, 'plan.json'), 'utf8'));
    expect(plan.historicalFailures.map((item) => [item.suite, item.shard, item.status])).toEqual([
      ['root', 1, 'unexpected'],
      ['root', 2, 'unexpected'],
    ]);
    expect(plan.incidents).toContain('manifest: Incomplete manifest');
    expect(f.call('publish', ['--write']).status).toBe(1);
    expect(f.readState().calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('historical diagnostics are read only even when someone requests write mode later', () => {
    const data = fixture();
    data.run.event = 'pull_request';
    const f = functional(data);
    expect(f.call('collect', ['--run', '1234']).status).toBe(1);
    expect(f.call('collect', ['--run', '1234', '--historical']).status).toBe(0);
    expect(f.call('publish', ['--write']).status).toBe(1);
    expect(f.readState().calls.every((c) => c.method === 'GET')).toBe(true);
  });
});

describe('GitHub API validation', () => {
  it.each([
    ['no history', [], { state: 'none', number: null }],
    [
      'explicit undo',
      [
        ['MarkedAsDuplicateEvent', 20],
        ['UnmarkedAsDuplicateEvent', 20],
      ],
      { state: 'unmarked', number: null },
    ],
    [
      'unrelated undo',
      [
        ['MarkedAsDuplicateEvent', 20],
        ['UnmarkedAsDuplicateEvent', 50],
      ],
      { state: 'marked', number: 30 },
    ],
    ['unrelated history', [['UnmarkedAsDuplicateEvent', 50]], { state: 'none', number: null }],
  ])('retains authoritative duplicate history state for %s', (_name, events, expected) => {
    const client = githubClient({
      directory: temporary(),
      run: (_args, options) => {
        const { query } = JSON.parse(options.input);
        expect(query).toMatch(/\.\.\. on UnmarkedAsDuplicateEvent/);
        return JSON.stringify({
          data: {
            repository: {
              issue: {
                timelineItems: {
                  nodes: events.map(([__typename, number]) => ({
                    __typename,
                    duplicate: { number, repository: { nameWithOwner: 'intent-hq/intent' } },
                    canonical: { number: 30, repository: { nameWithOwner: 'intent-hq/intent' } },
                  })),
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              },
            },
          },
        });
      },
    });
    expect(client.canonical(20)).toEqual(expected);
  });
  it('rejects missing issue bodies and incomplete comments instead of creating duplicates', () => {
    const client = githubClient({
      directory: temporary(),
      run: (args) =>
        included(
          args[1].includes('/issues/comments')
            ? []
            : [{ number: 1, title: 'Human title', state: 'open' }],
        ),
    });
    expect(() => client.inventory()).toThrow('Malformed issue');
    const comments = githubClient({
      directory: temporary(),
      run: () => included([{ id: 1 }]),
    });
    expect(() => comments.comments(1)).toThrow('Malformed comment');
  });
  it('fails on truncated or malformed paginated job history instead of accepting partial success', () => {
    const client = githubClient({
      directory: temporary(),
      run: () => included({ total_count: 2, jobs: [] }),
    });
    expect(() => client.jobs('1234')).toThrow('Truncated');
    const bad = githubClient({
      directory: temporary(),
      run: () => included({ total_count: 2 }),
    });
    expect(() => bad.jobs('1234')).toThrow('Unreadable');
  });
  it('paginates duplicate history and follows only canonical references for the matched duplicate', () => {
    const calls = [];
    const client = githubClient({
      directory: temporary(),
      run: (args, options) => {
        const input = JSON.parse(options.input);
        calls.push(input);
        return JSON.stringify({
          data: {
            repository: {
              issue: {
                timelineItems: {
                  nodes: input.variables.cursor
                    ? [
                        {
                          __typename: 'MarkedAsDuplicateEvent',
                          duplicate: {
                            number: 20,
                            repository: { nameWithOwner: 'intent-hq/intent' },
                          },
                          canonical: {
                            number: 30,
                            repository: { nameWithOwner: 'intent-hq/intent' },
                          },
                        },
                      ]
                    : [],
                  pageInfo: { hasNextPage: !input.variables.cursor, endCursor: 'page2' },
                },
              },
            },
          },
        });
      },
    });
    expect(client.canonical(20)).toEqual({ state: 'marked', number: 30 });
    expect(calls.map((c) => c.variables.cursor)).toEqual([null, 'page2']);
  });
});

describe('trusted workflow execution policy', () => {
  const expression = / {4}if: >-\n((?: {6}.*\n)+)/.exec(workflow)[1].trim();
  const evaluate = new Function('github', `return (${expression})`);
  it('reads the Build Smoke outcome from the members its upload paths produce', () => {
    // upload-artifact roots the archive at the paths' common ancestor; with both
    // paths that is the repository root, so members keep the e2e-reports/ prefix.
    const smoke = readFileSync(resolve('.github/workflows/build-smoke.yml'), 'utf8');
    const upload = /- name: Upload build-smoke reports[\s\S]*?path: \|\n((?: {12}.+\n)+)/.exec(
      smoke,
    );
    expect(upload?.[1].trim().split(/\s+/)).toEqual(['e2e-reports/', 'e2e/e2e-reports/']);
    expect(buildSmokeEntry.outcomePath.startsWith('e2e-reports/')).toBe(true);
    expect(buildSmokeEntry.reportPath.startsWith('e2e-reports/')).toBe(true);
    expect(smoke).toContain('BROWSER_TEST_FILTER: ${{ inputs.grep }}');
    expect(smoke.indexOf('Record build smoke outcome')).toBeLessThan(
      smoke.indexOf('Upload build-smoke reports'),
    );
  });
  it('runs after both nightly browser tests and Build Smoke complete', () => {
    expect(/^ {4}workflows: \[(.*)\]$/m.exec(workflow)?.[1].split(/, */)).toEqual([
      'Nightly Browser Tests',
      'Build Smoke',
    ]);
  });
  it('passes the triggering attempt to collection independently of the latest run', () => {
    expect(workflow).toContain('SOURCE_RUN_ATTEMPT: ${{ github.event.workflow_run.run_attempt }}');
    expect(workflow).toContain('collect --run "$SOURCE_RUN_ID" --attempt "$SOURCE_RUN_ATTEMPT"');
  });
  it('serializes all source runs and retries without cancelling pending reports', () => {
    const concurrency = /^concurrency:\n((?: {2}.+\n)+)/m.exec(workflow)[1];
    const policy = Object.fromEntries(
      concurrency
        .trim()
        .split('\n')
        .map((line) => line.trim().split(/: */)),
    );
    // A literal group shares the writer across nightly/manual runs and attempts.
    // GitHub's default single pending slot drops reports even when cancellation is false.
    expect(policy).toEqual({
      group: 'nightly-browser-issue-writer',
      queue: 'max',
      'cancel-in-progress': 'false',
    });
  });
  it.each(['success', 'failure', 'cancelled'])(
    'processes %s conclusions for trusted nightly and manual runs',
    (conclusion) => {
      for (const run of [fixture().run, buildSmokeFixture().run])
        for (const event of ['schedule', 'workflow_dispatch'])
          expect(
            evaluate({
              repository: 'intent-hq/cloudlands-fe',
              event: { workflow_run: { ...run, event, conclusion } },
            }),
          ).toBe(conclusion !== 'cancelled' || run.name !== 'Build Smoke');
    },
  );
  it.each([
    { event: 'pull_request' },
    { event: 'merge_group' },
    { head_branch: 'feature' },
    { head_repository: { full_name: 'fork/repo' } },
  ])('excludes untrusted source %j before a writer is started', (source) => {
    expect(
      evaluate({
        repository: 'intent-hq/cloudlands-fe',
        event: { workflow_run: { ...fixture().run, ...source } },
      }),
    ).toBe(false);
  });
});
