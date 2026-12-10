#!/usr/bin/env python3
"""Exercise workflow scheduling and the real gate without installing the app."""
import ast
import copy
import os
from pathlib import Path
import re
import subprocess
import unittest
import yaml

ROOT = Path(__file__).resolve().parents[1]
LIGHT = {'route', 'release-fast-path', 'pr-static', 'pr-title', 'docs-pr-scope', 'conflict-markers', 'monorepo-consumer-checks'}
HEAVY = {'checks-lint', 'checks-architecture', 'checks-types', 'build-web', 'test', 'test-integration', 'test-portable-fixtures', 'test-playwright', 'test-electron', 'test-previews'}
PR_SUITES = {'checks-lint', 'checks-architecture', 'checks-types', 'test'}
QUEUE_ONLY = HEAVY - PR_SUITES
# Path-scoped jobs that run on PRs and queue entries alike when relevant.
BOTH_EVENTS = {'intent-web-package'}
# Component tests run only nightly and on manual dispatch, never on PRs or
# in the merge queue (nightly-browser-tests.yml).
CT_JOBS = {'test-ct', 'test-ct-affected', 'test-ct-changed'}


def evaluate(expression, values, success=True):
    if isinstance(expression, bool):
        return expression and success
    source = str(expression).removeprefix('${{').removesuffix('}}').strip()
    explicit = re.search(r'\b(always|cancelled)\(\)', source)
    source = source.replace('always()', 'True').replace('cancelled()', 'False')
    source = re.sub(r'\b(?:github|needs)\.[\w.-]+', lambda m: repr(values.get(m[0], '')), source)
    source = source.replace('&&', ' and ').replace('||', ' or ')
    source = re.sub(r'!(?!=)', ' not ', source).strip()
    tree = ast.parse(source, mode='eval')
    if any(not isinstance(n, (ast.Expression, ast.BoolOp, ast.UnaryOp, ast.Compare, ast.Constant, ast.And, ast.Or, ast.Not, ast.Eq, ast.NotEq)) for n in ast.walk(tree)):
        raise ValueError(expression)
    return bool((explicit or success) and eval(compile(tree, '<condition>', 'eval'), {'__builtins__': {}}))


def schedule(workflow, event, fork=False, fast='false', relevant='true', route='success', dependency='false'):
    values = {'github.event_name': event, 'github.repository': 'intent-hq/cloudlands-fe',
              'github.event.pull_request.head.repo.full_name': 'outside/fork' if fork else 'intent-hq/cloudlands-fe',
              'needs.release-fast-path.outputs.fast_path': fast,
              'needs.release-fast-path.outputs.dependency_changed': dependency}
    for key in ('root_playwright_required', 'electron_required', 'portable_fixtures_required', 'intent_web_package_required', 'preview_load_required'):
        values['needs.release-fast-path.outputs.' + key] = relevant
    results = {}
    # Dependency order, not file order.
    pending = dict(workflow['jobs'])
    while pending:
        name, job = next((n, j) for n, j in pending.items()
                         if all(d in results for d in ([j['needs']] if isinstance(j.get('needs'), str) else j.get('needs', []))))
        del pending[name]
        needs = job.get('needs', [])
        if isinstance(needs, str):
            needs = [needs]
        runs = evaluate(job.get('if', True), values, all(results[n] == 'success' for n in needs))
        results[name] = (route if name == 'route' else 'success') if runs else 'skipped'
        values['needs.' + name + '.result'] = results[name]
    return results


def gate(workflow, event, results, fast='false', relevant='true', dependency='false'):
    step = next(s for s in workflow['jobs']['gate']['steps'] if s.get('name') == 'Check results')
    values = {'github.event_name': event, **{'needs.'+k+'.result': v for k, v in results.items()}}
    body = re.sub(r'\$\{\{\s*(.*?)\s*\}\}', lambda m: values.get(m[1], ''), step['run'])
    env = {**os.environ, 'FAST_PATH': fast, 'DEPENDENCY_CHANGED': dependency}
    for key in ('ROOT_PLAYWRIGHT_REQUIRED', 'ELECTRON_REQUIRED', 'PORTABLE_FIXTURES_REQUIRED', 'INTENT_WEB_PACKAGE_REQUIRED', 'PREVIEW_LOAD_REQUIRED'):
        env[key] = relevant
    return subprocess.run(['bash', '-e', '-o', 'pipefail', '-c', body], env=env, capture_output=True).returncode == 0


class EventPolicy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workflow = yaml.safe_load((ROOT / '.github/workflows/intent-pr.yml').read_text())

    def test_pr_runs_type_check_and_unit_tests_and_queue_retains_all_suites(self):
        for event, expected in [('pull_request', LIGHT | PR_SUITES | BOTH_EVENTS), ('merge_group', (LIGHT - {'pr-static', 'pr-title', 'docs-pr-scope', 'conflict-markers'}) | HEAVY | BOTH_EVENTS)]:
            results = schedule(self.workflow, event)
            self.assertEqual({n for n, r in results.items() if r == 'success'}, expected | {'gate'})
            self.assertTrue(gate(self.workflow, event, results))
        for job in QUEUE_ONLY:
            mutated = copy.deepcopy(self.workflow)
            mutated['jobs'][job]['if'] = True
            self.assertEqual(schedule(mutated, 'pull_request')[job], 'success')
            self.assertNotEqual({n for n, r in schedule(mutated, 'pull_request').items() if r == 'success'}, LIGHT | PR_SUITES | BOTH_EVENTS | {'gate'})

    def test_pr_gate_requires_type_check_and_unit_tests(self):
        results = schedule(self.workflow, 'pull_request')
        for job in PR_SUITES:
            for outcome in ('skipped', 'failure', 'cancelled', ''):
                with self.subTest(job=job, outcome=outcome):
                    self.assertFalse(gate(self.workflow, 'pull_request', {**results, job: outcome}))

    def test_release_shaped_pr_skips_type_check_and_unit_tests(self):
        results = schedule(self.workflow, 'pull_request', fast='true')
        for job in PR_SUITES | BOTH_EVENTS:
            self.assertEqual(results[job], 'skipped', job)
        self.assertTrue(gate(self.workflow, 'pull_request', results, fast='true'))

    def test_dependency_pr_runs_root_playwright_and_gate_requires_it(self):
        # cloudlands-fe#5337: a dependency update broke a root spec that only
        # the queue ran, and the queue passed by luck.
        results = schedule(self.workflow, 'pull_request', dependency='true')
        self.assertEqual({n for n, r in results.items() if r == 'success'},
                         LIGHT | PR_SUITES | BOTH_EVENTS | {'test-playwright', 'gate'})
        self.assertTrue(gate(self.workflow, 'pull_request', results, dependency='true'))
        for outcome in ('skipped', 'failure', 'cancelled', ''):
            with self.subTest(outcome=outcome):
                self.assertFalse(gate(self.workflow, 'pull_request', {**results, 'test-playwright': outcome}, dependency='true'))
        code_only = schedule(self.workflow, 'pull_request')
        self.assertEqual(code_only['test-playwright'], 'skipped')
        self.assertTrue(gate(self.workflow, 'pull_request', code_only))
        # A missing classification never excuses the skip.
        self.assertFalse(gate(self.workflow, 'pull_request', code_only, dependency=''))
        release = schedule(self.workflow, 'pull_request', fast='true', dependency='true')
        self.assertEqual(release['test-playwright'], 'skipped')
        self.assertTrue(gate(self.workflow, 'pull_request', release, fast='true', dependency='true'))
        self.assertEqual(schedule(self.workflow, 'pull_request', fork=True, dependency='true')['test-playwright'], 'skipped')
        for job in QUEUE_ONLY - {'test-playwright'}:
            self.assertEqual(results[job], 'skipped', job)

    def test_component_tests_run_nightly_not_on_prs_or_in_the_queue(self):
        jobs = self.workflow['jobs']
        self.assertFalse(CT_JOBS & set(jobs))
        self.assertFalse(CT_JOBS & set(jobs['gate']['needs']))
        self.assertFalse({k for k in jobs['release-fast-path']['outputs'] if k.startswith('ct_')})
        self.assertNotIn('ct-contract-paths.mjs', yaml.safe_dump(jobs['release-fast-path']))
        self.assertNotIn('ct-changed-specs.mjs', (ROOT / '.github/workflows/intent-pr.yml').read_text())
        gate_env = next(s for s in jobs['gate']['steps'] if s.get('name') == 'Check results')['env']
        self.assertFalse({k for k in gate_env if k.startswith('CT_')})
        self.assertFalse(re.search(r'\bneeds\.test-ct', yaml.safe_dump(jobs)))
        nightly = yaml.safe_load((ROOT / '.github/workflows/nightly-browser-tests.yml').read_text())
        self.assertIn('schedule', nightly[True])
        self.assertIn('workflow_dispatch', nightly[True])
        caller = nightly['jobs']['test-ct']
        self.assertEqual(caller['uses'], './.github/workflows/browser-tests.yml')
        self.assertEqual(caller['with']['suite'], 'ct')
        browser = yaml.safe_load((ROOT / '.github/workflows/browser-tests.yml').read_text())
        self.assertIn("inputs.suite == 'ct'", browser['jobs']['test-ct']['if'])
        self.assertIn("github.event_name == 'schedule'", browser['jobs']['test-ct']['if'])

    def test_path_scoped_jobs_gate_both_events_and_skip_only_when_irrelevant(self):
        for event in ('pull_request', 'merge_group'):
            for job in BOTH_EVENTS:
                with self.subTest(event=event, job=job):
                    results = schedule(self.workflow, event)
                    self.assertEqual(results[job], 'success')
                    for outcome in ('skipped', 'failure', 'cancelled', ''):
                        self.assertFalse(gate(self.workflow, event, {**results, job: outcome}))
                    irrelevant = schedule(self.workflow, event, relevant='false')
                    self.assertEqual(irrelevant[job], 'skipped')
                    self.assertTrue(gate(self.workflow, event, irrelevant, relevant='false'))
                    # A missing classification never excuses a skip.
                    self.assertFalse(gate(self.workflow, event, {**results, job: 'skipped'}, relevant=''))

    def test_consumer_caller_grants_only_declared_permissions_and_secrets(self):
        caller = self.workflow['jobs']['monorepo-consumer-checks']
        self.assertEqual(caller['permissions'], {'actions': 'read', 'contents': 'read'})
        self.assertEqual(caller['secrets'], {
            'CI_QUEUE_READ_TOKEN': '${{ secrets.CI_QUEUE_READ_TOKEN }}',
            'INTENT_SCCACHE_TOKEN': '${{ secrets.INTENT_SCCACHE_TOKEN }}',
        })
        self.assertEqual(caller['with']['component'], 'cloudlands-fe')
        self.assertEqual(caller['with']['head-sha'], '${{ github.event.pull_request.head.sha || github.sha }}')

    def test_consumer_caller_tracks_monorepo_main(self):
        # A SHA pin also pins the protocol docs the checks read, so docs merged
        # first (the documented fix order) stay invisible until a hand bump
        # (intentd#2476). @main resolves the monorepo tip per run.
        caller = self.workflow['jobs']['monorepo-consumer-checks']
        self.assertEqual(caller['uses'], 'intent-hq/intent/.github/workflows/consumer-checks.yml@main')

    def test_gate_rejects_failed_cancelled_missing_and_required_skips(self):
        for event in ('pull_request', 'merge_group'):
            results = schedule(self.workflow, event)
            for job in self.workflow['jobs']['gate']['needs']:
                for outcome in ('failure', 'cancelled', ''):
                    with self.subTest(event=event, job=job, outcome=outcome):
                        self.assertFalse(gate(self.workflow, event, {**results, job: outcome}))
                if results[job] == 'success':
                    self.assertFalse(gate(self.workflow, event, {**results, job: 'skipped'}), job)

    def test_release_and_irrelevant_queue_skips_are_explicit(self):
        for fast, relevant in [('true', 'true'), ('false', 'false')]:
            results = schedule(self.workflow, 'merge_group', fast=fast, relevant=relevant)
            self.assertTrue(gate(self.workflow, 'merge_group', results, fast, relevant))
        results = schedule(self.workflow, 'merge_group', relevant='')
        self.assertFalse(gate(self.workflow, 'merge_group', results, relevant=''))

    def test_fork_and_failed_routing_cannot_certify_skips(self):
        results = schedule(self.workflow, 'pull_request', fork=True)
        self.assertEqual({n for n, r in results.items() if r == 'success'}, {'gate'})
        self.assertFalse(gate(self.workflow, 'pull_request', results))
        for event in ('pull_request', 'merge_group'):
            for outcome in ('failure', 'skipped', 'cancelled'):
                self.assertFalse(gate(self.workflow, event, schedule(self.workflow, event, route=outcome)))


if __name__ == '__main__':
    unittest.main()
