import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import { expect, it } from 'vitest';
import {
  baselineCounts,
  findBaselineGrowth,
  loadBaseline,
  readComparisonBaseline,
  updateBaselineCommand,
} from './baseline-ratchet.js';
import { RATCHET_LINT_TIMEOUT, ratchetLintCounts } from './ratchet-lint.js';

/**
 * The shared ratchet checks for a complete-module mock rule with a counted per-file
 * baseline under `eslint-rules/baselines/<ruleName>/`: entries are counted and point at
 * existing files, no count grows against the comparison revision, the counts match a
 * lint of the rule's real `eslint.config.js` scope exactly, and `probeCode` (a new
 * hand-written factory) is reported in every test-file scope the rule must cover.
 * Call inside a `describe`.
 */
export function describeCompleteModuleMockRatchet({
  ruleName,
  probeCode,
  timeout = RATCHET_LINT_TIMEOUT,
}) {
  const root = process.cwd();
  const ruleId = `intent/${ruleName}`;
  const baselineTree = loadBaseline({ cwd: root, rules: [ruleName] });
  const baseline = baselineCounts(baselineTree[ruleName]) ?? {};
  const updateCommand = updateBaselineCommand(ruleName);

  it('rejects a new hand-written factory in unit tests and test helpers, not production source', async () => {
    const eslint = new ESLint({
      cwd: root,
      ruleFilter: ({ ruleId: id }) => id === ruleId,
      cache: false,
    });
    const lint = async (file) => {
      const [result] = await eslint.lintText(probeCode, { filePath: path.join(root, file) });
      return result.messages.filter((message) => message.ruleId === ruleId);
    };
    for (const file of [
      'src/features/layout/tab-types/fixture-mock.test.ts',
      'src/features/layout/tab-types/__tests__/fixture-mock.test.ts',
      'src/lib/components/chat/__tests__/fixture-mock.fixture.ts',
      'src/test/fixture-mock-helper.ts',
      'tests/unit/fixture-mock.test.ts',
    ]) {
      expect(await lint(file), file).toHaveLength(1);
    }
    expect(await lint('src/features/layout/tab-types/fixture-mock.ts')).toEqual([]);
  });

  it('maps existing package-relative test files to counted entries only', () => {
    for (const exception of baselineTree[ruleName] ?? []) {
      expect(exception.files, 'every entry must carry a count').toBeUndefined();
    }
    for (const file of Object.keys(baseline)) {
      expect(file, `${file} should be a package-relative source file`).toMatch(
        /^(src|tests)\/[^\\]*\.(js|ts)$/,
      );
      expect(fs.existsSync(path.join(root, file)), `${file} no longer exists`).toBe(true);
    }
  });

  it('never grows a count against the comparison revision', () => {
    const comparison = readComparisonBaseline({ cwd: root, rules: [ruleName] });
    // A revision whose eslint.config.js does not enable the rule enforced nothing, so
    // the initial baseline may be established against it; afterwards counts only shrink.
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

  // Lints every file the real `eslint.config.js` lints (same rule entry, same global
  // ignores), so this ratchet and `pnpm lint` cannot disagree on scope.
  it(
    'matches today’s hand-written factories exactly: no stale count, no new one',
    async () => {
      const { [ruleId]: current } = await ratchetLintCounts(ruleId);
      const stale = Object.fromEntries(
        Object.entries(baseline)
          .filter(([file, count]) => (current[file] ?? 0) < count)
          .map(([file, count]) => [file, { baseline: count, current: current[file] ?? 0 }]),
      );
      expect(
        stale,
        `lower or remove these baseline counts; the factories were migrated (run ${updateCommand})`,
      ).toEqual({});
      const grown = Object.fromEntries(
        Object.entries(current)
          .filter(([file, count]) => count > (baseline[file] ?? 0))
          .map(([file, count]) => [file, { baseline: baseline[file] ?? 0, current: count }]),
      );
      expect(
        grown,
        `new hand-written factories; use the shared helper instead of raising the baseline; a rule new in this change records them with ${updateCommand}`,
      ).toEqual({});
    },
    timeout,
  );
}
