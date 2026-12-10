// @vitest-environment node
// @verify-changed-triggers: eslint-rules/baselines/**, eslint.config.js,
//   src/features/onboarding/messages/DirectoryPickerModal.svelte
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertBaselineOnlyShrinks,
  assertRulesEnabled,
  baselinesDir,
  findBaselineGrowth,
  lintPatterns,
  lintRuleFromRepoConfig,
  loadBaseline,
  parseBaselineTree,
  parseRegisteredRules,
  planBaselineUpdate,
  readComparisonBaseline,
  ruleScopeOverrides,
  untypedParsing,
  updateBaselineCommand,
  updateRuleBaselines,
} from './baseline-ratchet.js';
import { namedColorAllowlist } from '../design-system/common.js';
import { designSystemRules } from '../design-system/index.js';
import repoConfig from '../../eslint.config.js';

const original = {
  'no-raw-controls': [
    { owner: 'ui', reason: 'Legacy controls', files: ['src/A.svelte', 'src/B.svelte'] },
  ],
};

describe('baseline growth guard', () => {
  it('accepts removals', () => {
    const smaller = {
      'no-raw-controls': [{ owner: 'ui', reason: 'Legacy controls', files: ['src/B.svelte'] }],
    };
    expect(() => assertBaselineOnlyShrinks(original, smaller)).not.toThrow();
    expect(findBaselineGrowth(original, smaller)).toEqual({});
  });

  it('rejects additions per rule', () => {
    const larger = {
      'no-raw-controls': [
        {
          owner: 'ui',
          reason: 'Legacy controls',
          files: ['src/A.svelte', 'src/B.svelte', 'src/C.svelte'],
        },
      ],
    };
    expect(() => assertBaselineOnlyShrinks(original, larger)).toThrow(
      'Baseline entries and counts may only shrink',
    );
    expect(findBaselineGrowth(original, larger)).toEqual({
      'no-raw-controls': ['src/C.svelte'],
    });
  });

  it('allows a new rule to establish its initial baseline', () => {
    const withNewRule = {
      ...original,
      'no-native-dialogs': [
        { owner: 'dialogs', reason: 'Legacy dialog', files: ['src/Dialog.svelte'] },
      ],
    };

    expect(findBaselineGrowth(original, withNewRule, { newRules: ['no-native-dialogs'] })).toEqual(
      {},
    );
  });

  it('rejects a first exception for a rule that was already enforced at zero debt', () => {
    const withZeroDebtRule = {
      ...original,
      'no-native-dialogs': [
        { owner: 'dialogs', reason: 'Legacy dialog', files: ['src/Dialog.svelte'] },
      ],
    };

    expect(findBaselineGrowth(original, withZeroDebtRule)).toEqual({
      'no-native-dialogs': ['src/Dialog.svelte'],
    });
    expect(
      findBaselineGrowth(original, withZeroDebtRule, { newRules: ['no-raw-menu-row'] }),
    ).toEqual({ 'no-native-dialogs': ['src/Dialog.svelte'] });
    expect(() => assertBaselineOnlyShrinks(original, withZeroDebtRule, { newRules: [] })).toThrow(
      'Baseline entries and counts may only shrink',
    );
  });

  it('parses the registered rule names from the plugin index source', () => {
    const source = `import noRawControls from './no-raw-controls.js';
import noNativeDialogs from './no-native-dialogs.js';

export const designSystemRules = {
  'no-native-dialogs': noNativeDialogs,
  'no-raw-controls': noRawControls,
};
`;
    expect(parseRegisteredRules(source)).toEqual(['no-native-dialogs', 'no-raw-controls']);
  });

  it('rejects per-file count growth while accepting count reductions', () => {
    const counted = {
      'no-arbitrary-motion-or-color': [
        { owner: 'ui', reason: 'Legacy colors', counts: { 'src/A.svelte': 3 } },
      ],
    };
    const reduced = {
      'no-arbitrary-motion-or-color': [
        { owner: 'ui', reason: 'Legacy colors', counts: { 'src/A.svelte': 2 } },
      ],
    };
    const increased = {
      'no-arbitrary-motion-or-color': [
        {
          owner: 'ui',
          reason: 'Legacy colors',
          counts: { 'src/A.svelte': 4, 'src/B.svelte': 1 },
        },
      ],
    };

    expect(findBaselineGrowth(counted, reduced)).toEqual({});
    expect(findBaselineGrowth(counted, increased)).toEqual({
      'no-arbitrary-motion-or-color': [
        { file: 'src/A.svelte', previous: 3, current: 4 },
        { file: 'src/B.svelte', previous: 0, current: 1 },
      ],
    });
  });

  it('allows file exemptions to convert to counted violations for existing files only', () => {
    const fileExemptions = {
      'no-arbitrary-motion-or-color': [
        { owner: 'ui', reason: 'Legacy colors', files: ['src/A.svelte'] },
      ],
    };
    const counted = {
      'no-arbitrary-motion-or-color': [
        { owner: 'ui', reason: 'Legacy colors', counts: { 'src/A.svelte': 2 } },
      ],
    };
    const countedWithNewFile = {
      'no-arbitrary-motion-or-color': [
        {
          owner: 'ui',
          reason: 'Legacy colors',
          counts: { 'src/A.svelte': 2, 'src/B.svelte': 1 },
        },
      ],
    };
    expect(findBaselineGrowth(fileExemptions, counted)).toEqual({});
    expect(findBaselineGrowth(fileExemptions, countedWithNewFile)).toEqual({
      'no-arbitrary-motion-or-color': [{ file: 'src/B.svelte', previous: 0, current: 1 }],
    });
    expect(
      findBaselineGrowth(original, { 'no-raw-controls': counted['no-arbitrary-motion-or-color'] }),
    ).toEqual({});
  });

  it('rejects downgrading counted violations to uncounted file exemptions', () => {
    const counted = {
      'no-arbitrary-motion-or-color': [
        { owner: 'ui', reason: 'Legacy colors', counts: { 'src/A.svelte': 3 } },
      ],
    };
    const uncounted = {
      'no-arbitrary-motion-or-color': [
        { owner: 'ui', reason: 'Legacy colors', files: ['src/A.svelte'] },
      ],
    };
    expect(findBaselineGrowth(counted, uncounted)).toEqual({
      'no-arbitrary-motion-or-color': [{ file: 'src/A.svelte', previous: 3, current: 'uncounted' }],
    });
    expect(() => assertBaselineOnlyShrinks(counted, uncounted)).toThrow(
      'Baseline entries and counts may only shrink',
    );
  });

  it('rejects a per-file count-to-file downgrade while other counted files remain', () => {
    const rule = 'no-arbitrary-motion-or-color';
    const counted = {
      [rule]: [
        { owner: 'ui', reason: 'Legacy colors', counts: { 'src/A.svelte': 3, 'src/B.svelte': 1 } },
      ],
    };
    const mixedDowngrade = {
      [rule]: [
        { owner: 'ui', reason: 'Legacy colors', counts: { 'src/A.svelte': 3 } },
        { owner: 'ui', reason: 'Legacy colors', files: ['src/B.svelte'] },
      ],
    };
    const mixedNewFile = {
      [rule]: [
        { owner: 'ui', reason: 'Legacy colors', counts: { 'src/A.svelte': 3, 'src/B.svelte': 1 } },
        { owner: 'ui', reason: 'Legacy colors', files: ['src/C.svelte'] },
      ],
    };
    const mixedConverted = {
      [rule]: [
        { owner: 'ui', reason: 'Legacy colors', counts: { 'src/A.svelte': 3, 'src/B.svelte': 1 } },
      ],
    };

    expect(findBaselineGrowth(counted, mixedDowngrade)).toEqual({
      [rule]: [{ file: 'src/B.svelte', previous: 1, current: 'uncounted' }],
    });
    expect(() => assertBaselineOnlyShrinks(counted, mixedDowngrade)).toThrow(
      'Baseline entries and counts may only shrink',
    );
    expect(findBaselineGrowth(counted, mixedNewFile)).toEqual({
      [rule]: [{ file: 'src/C.svelte', previous: 0, current: 'uncounted' }],
    });
    expect(findBaselineGrowth(mixedDowngrade, mixedConverted)).toEqual({});
  });
});

const tmpDirs = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTmpDir() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'baseline-ratchet-'));
  tmpDirs.push(cwd);
  return cwd;
}

/** Write `entries` (`{ '<rule>/<source>.json': value }`) as the baseline tree under `cwd`. */
function writeTree(cwd, entries) {
  fs.rmSync(path.join(cwd, baselinesDir), { recursive: true, force: true });
  for (const [relative, value] of Object.entries(entries)) {
    const file = path.join(cwd, baselinesDir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  }
}

describe('baseline directory store', () => {
  it('groups one entry file per source into owner/reason files and counts groups', () => {
    const cwd = makeTmpDir();
    writeTree(cwd, {
      'no-raw-controls/src/B.svelte.json': { owner: 'ui', reason: 'Legacy' },
      'no-raw-controls/src/A.svelte.json': { owner: 'ui', reason: 'Legacy' },
      'no-raw-controls/src/routes/(app)/[id]/C.svelte.json': { owner: 'ui', reason: 'Legacy' },
      'no-raw-controls/src/D.svelte.json': { owner: 'dialogs', reason: 'Modal' },
      'no-arbitrary-motion-or-color/src/E.svelte.json': { owner: 'ui', reason: 'Tokens', count: 3 },
      'no-source-literal-assertions-in-tests/src/x.test.ts.json': { count: 2 },
    });
    const noRawControls = [
      {
        owner: 'ui',
        reason: 'Legacy',
        files: ['src/A.svelte', 'src/B.svelte', 'src/routes/(app)/[id]/C.svelte'],
      },
      { owner: 'dialogs', reason: 'Modal', files: ['src/D.svelte'] },
    ];
    expect(loadBaseline({ cwd })).toEqual({
      'no-arbitrary-motion-or-color': [
        { owner: 'ui', reason: 'Tokens', counts: { 'src/E.svelte': 3 } },
      ],
      'no-raw-controls': noRawControls,
      'no-source-literal-assertions-in-tests': [{ counts: { 'src/x.test.ts': 2 } }],
    });
    expect(loadBaseline({ cwd, rules: ['no-raw-controls'] })).toEqual({
      'no-raw-controls': noRawControls,
    });
  });

  it('is empty (zero debt) without a baselines directory', () => {
    expect(loadBaseline({ cwd: makeTmpDir() })).toEqual({});
  });

  it('rejects malformed entries by file', () => {
    const parse = (relative, value) => () => parseBaselineTree([[relative, JSON.stringify(value)]]);
    expect(parse('r/src/A.svelte.json', [])).toThrow('must be a JSON object');
    expect(parse('r/src/A.svelte.json', { owner: ' ', reason: 'x' })).toThrow(
      `${baselinesDir}/r/src/A.svelte.json: "owner" must be a non-empty string`,
    );
    expect(parse('r/src/A.svelte.json', { count: 0 })).toThrow('"count" must be an integer >= 1');
    expect(parse('r/src/A.svelte.json', { count: 1.5 })).toThrow('"count" must be an integer >= 1');
    expect(parse('r/src/A.svelte', {})).toThrow('expected <rule>/<source path>.json');
    expect(parse('r/.json', {})).toThrow('expected <rule>/<source path>.json');
  });

  it('names only rules the repo config enables, so a mistyped directory cannot hide debt', () => {
    const enabled = new Set(
      repoConfig.flatMap((entry) =>
        Object.entries(entry.rules ?? {})
          .filter(([ruleId, setting]) => {
            const severity = Array.isArray(setting) ? setting[0] : setting;
            return ruleId.startsWith('intent/') && severity !== 'off' && severity !== 0;
          })
          .map(([ruleId]) => ruleId.slice('intent/'.length)),
      ),
    );
    const dir = path.join(process.cwd(), baselinesDir);
    const ruleDirs = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    expect(ruleDirs.filter((rule) => !enabled.has(rule))).toEqual([]);
  });
});

describe('readComparisonBaseline base ref', () => {
  // A throwaway repo whose two commits differ in the baseline tree, so which ref the
  // env selects is observable through the parsed contents. `bareBase` commits the base
  // revision without any `eslint-rules/baselines/` tree. Legacy documents, when
  // provided, exist only at the base; the head uses the migrated per-file entries.
  function makeRepo({ bareBase = false, legacyBase, legacySourceLiteral, headEntries } = {}) {
    const cwd = makeTmpDir();
    const git = (...args) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const entry = (ref) => ({ 'no-raw-controls/src/A.svelte.json': { owner: 'ui', reason: ref } });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'ratchet@example.com');
    git('config', 'user.name', 'ratchet');
    fs.mkdirSync(path.join(cwd, 'eslint-rules/design-system'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, 'eslint-rules/design-system/index.js'),
      "export const designSystemRules = {\n  'no-raw-controls': noRawControls,\n};\n",
    );
    if (!bareBase) writeTree(cwd, entry('base'));
    const legacyDocuments = {
      'eslint-rules/design-system/baseline.json': legacyBase,
      'eslint-rules/no-source-literal-assertions-in-tests.baseline.json': legacySourceLiteral,
    };
    for (const [file, baseline] of Object.entries(legacyDocuments)) {
      if (baseline !== undefined) {
        fs.writeFileSync(path.join(cwd, file), JSON.stringify(baseline));
      }
    }
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('branch', 'base');
    for (const file of Object.keys(legacyDocuments)) {
      fs.rmSync(path.join(cwd, file), { force: true });
    }
    writeTree(cwd, headEntries ?? entry('head'));
    git('add', '-A', '.');
    git('commit', '-q', '-m', 'head');
    return cwd;
  }

  const expected = (reason) => ({
    'no-raw-controls': [{ owner: 'ui', reason, files: ['src/A.svelte'] }],
  });
  const legacyBaseline = {
    ...expected('legacy'),
    'no-arbitrary-motion-or-color': [
      { owner: 'ui', reason: 'Legacy colors', counts: { 'src/B.svelte': 3 } },
    ],
  };
  const migratedEntries = {
    'no-raw-controls/src/A.svelte.json': { owner: 'ui', reason: 'legacy' },
    'no-arbitrary-motion-or-color/src/B.svelte.json': {
      owner: 'ui',
      reason: 'Legacy colors',
      count: 3,
    },
  };

  it('reads LINT_BASELINE_BASE_REF, falling back to HEAD when unset', () => {
    const cwd = makeRepo();
    expect(readComparisonBaseline({ cwd, env: {} })).toEqual({
      ref: 'HEAD',
      baseline: expected('head'),
      rules: ['no-raw-controls'],
    });
    expect(readComparisonBaseline({ cwd, env: { LINT_BASELINE_BASE_REF: 'base' } })).toMatchObject({
      ref: 'base',
      baseline: expected('base'),
    });
  });

  it('honors the pre-rename DESIGN_SYSTEM_BASELINE_BASE_REF, with the new name winning', () => {
    const cwd = makeRepo();
    expect(
      readComparisonBaseline({ cwd, env: { DESIGN_SYSTEM_BASELINE_BASE_REF: 'base' } }),
    ).toMatchObject({ ref: 'base', baseline: expected('base') });
    expect(
      readComparisonBaseline({
        cwd,
        env: { LINT_BASELINE_BASE_REF: 'HEAD', DESIGN_SYSTEM_BASELINE_BASE_REF: 'base' },
      }),
    ).toMatchObject({ ref: 'HEAD', baseline: expected('head') });
  });

  it('narrows to `rules` and treats a rule without a directory as zero debt', () => {
    const cwd = makeRepo();
    expect(readComparisonBaseline({ cwd, env: {}, rules: ['no-native-dialogs'] })).toMatchObject({
      baseline: {},
    });
  });

  it('treats a base revision without a baseline tree as zero debt', () => {
    const cwd = makeRepo({ bareBase: true });
    const base = readComparisonBaseline({ cwd, env: { LINT_BASELINE_BASE_REF: 'base' } });
    expect(base).toEqual({ ref: 'base', baseline: {}, rules: ['no-raw-controls'] });
    const headBaseline = loadBaseline({ cwd });
    expect(headBaseline).toEqual(expected('head'));
    expect(findBaselineGrowth(base.baseline, headBaseline)).toEqual({
      'no-raw-controls': ['src/A.svelte'],
    });
    expect(() => assertBaselineOnlyShrinks(base.baseline, headBaseline)).toThrow(
      'Baseline entries and counts may only shrink',
    );
  });

  it('accepts a lossless migration from the legacy baseline at the comparison revision', () => {
    const cwd = makeRepo({
      bareBase: true,
      legacyBase: legacyBaseline,
      headEntries: migratedEntries,
    });
    const base = readComparisonBaseline({ cwd, env: { LINT_BASELINE_BASE_REF: 'base' } });
    const head = readComparisonBaseline({ cwd, env: {} });
    expect(base.baseline).toEqual(legacyBaseline);
    expect(head.baseline).toEqual(legacyBaseline);
    expect(loadBaseline({ cwd })).toEqual(legacyBaseline);
    expect(() => assertBaselineOnlyShrinks(base.baseline, head.baseline)).not.toThrow();
  });

  it.each([
    {
      change: 'a new exemption',
      entries: { 'no-raw-controls/src/C.svelte.json': { owner: 'ui', reason: 'New' } },
      growth: { 'no-raw-controls': ['src/C.svelte'] },
    },
    {
      change: 'a raised count',
      entries: {
        'no-arbitrary-motion-or-color/src/B.svelte.json': {
          owner: 'ui',
          reason: 'Legacy colors',
          count: 4,
        },
      },
      growth: {
        'no-arbitrary-motion-or-color': [{ file: 'src/B.svelte', previous: 3, current: 4 }],
      },
    },
  ])(
    'rejects $change during migration from a legacy comparison baseline',
    ({ entries, growth }) => {
      const cwd = makeRepo({
        bareBase: true,
        legacyBase: legacyBaseline,
        headEntries: { ...migratedEntries, ...entries },
      });
      const base = readComparisonBaseline({ cwd, env: { LINT_BASELINE_BASE_REF: 'base' } });
      const head = readComparisonBaseline({ cwd, env: {} });
      expect(findBaselineGrowth(base.baseline, head.baseline)).toEqual(growth);
      expect(() => assertBaselineOnlyShrinks(base.baseline, head.baseline)).toThrow(
        'Baseline entries and counts may only shrink',
      );
    },
  );

  it('narrows legacy entries to the requested rules', () => {
    const cwd = makeRepo({ bareBase: true, legacyBase: legacyBaseline });
    const env = { LINT_BASELINE_BASE_REF: 'base' };
    expect(readComparisonBaseline({ cwd, env, rules: ['no-raw-controls'] }).baseline).toEqual(
      expected('legacy'),
    );
    expect(readComparisonBaseline({ cwd, env, rules: ['no-native-dialogs'] }).baseline).toEqual({});
  });

  it('prefers a per-file tree over legacy entries even when the requested rule has no directory', () => {
    const cwd = makeRepo({ legacyBase: legacyBaseline });
    const env = { LINT_BASELINE_BASE_REF: 'base' };
    expect(readComparisonBaseline({ cwd, env }).baseline).toEqual(expected('base'));
    expect(
      readComparisonBaseline({ cwd, env, rules: ['no-arbitrary-motion-or-color'] }).baseline,
    ).toEqual({});
  });

  it.each([{}, { 'src/A.test.ts': 2 }])('reads legacy source-literal counts %j', (counts) => {
    const cwd = makeRepo({ bareBase: true, legacySourceLiteral: counts });
    const env = { LINT_BASELINE_BASE_REF: 'base' };
    const rule = 'no-source-literal-assertions-in-tests';
    expect(readComparisonBaseline({ cwd, env, rules: [rule] }).baseline).toEqual(
      Object.keys(counts).length ? { [rule]: [{ counts }] } : {},
    );
  });

  it('preserves source paths containing tabs when reading the committed tree', () => {
    const cwd = makeRepo();
    const git = (...args) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    writeTree(cwd, {
      'no-raw-controls/src/tab\tname.svelte.json': { owner: 'ui', reason: 'tab' },
      'no-raw-controls/src/good.svelte.json\tsuffix.svelte.json': { owner: 'ui', reason: 'tab' },
    });
    git('add', '-A', '.');
    git('commit', '-q', '-m', 'tabs');
    const fromDisk = loadBaseline({ cwd });
    expect(fromDisk['no-raw-controls'][0].files).toEqual([
      'src/good.svelte.json\tsuffix.svelte',
      'src/tab\tname.svelte',
    ]);
    expect(readComparisonBaseline({ cwd, env: {} }).baseline).toEqual(fromDisk);
  });

  it('reads a committed listing larger than the default 1 MiB child-process buffer', () => {
    const cwd = makeRepo();
    const git = (...args) =>
      execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 16 * 1024 * 1024,
      });
    const segment = 'x'.repeat(60);
    const entries = {};
    for (let i = 0; i < 4000; i += 1) {
      entries[`no-raw-controls/src/${segment}/${segment}/${segment}/entry-${i}.svelte.json`] = {
        owner: 'ui',
        reason: 'bulk',
      };
    }
    writeTree(cwd, entries);
    git('add', '-A', '.');
    git('commit', '-q', '-m', 'bulk');
    expect(
      Buffer.byteLength(git('ls-tree', '-r', '-z', 'HEAD', '--', baselinesDir)),
    ).toBeGreaterThan(1024 * 1024);
    const fromDisk = loadBaseline({ cwd });
    expect(fromDisk['no-raw-controls'][0].files).toHaveLength(4000);
    expect(readComparisonBaseline({ cwd, env: {} }).baseline).toEqual(fromDisk);
  });

  it('fails loudly on an unresolvable comparison revision', () => {
    const cwd = makeRepo();
    expect(() => readComparisonBaseline({ cwd, env: { LINT_BASELINE_BASE_REF: 'nope' } })).toThrow(
      'Could not resolve baseline comparison revision nope',
    );
  });
});

describe('ruleScopeOverrides', () => {
  it('derives the source-literal rule scope from its config entry with the baseline reset', () => {
    expect(ruleScopeOverrides(repoConfig, 'intent/no-source-literal-assertions-in-tests')).toEqual([
      {
        files: ['**/*.{test,spec}.{js,ts}'],
        rules: { 'intent/no-source-literal-assertions-in-tests': ['error', { baseline: {} }] },
      },
    ]);
  });

  it('keeps the allowlist option while resetting the motion/color baseline', () => {
    const ruleId = 'intent/no-arbitrary-motion-or-color';
    const overrides = ruleScopeOverrides(repoConfig, [ruleId]);
    expect(overrides).toHaveLength(1);
    const [entry] = overrides;
    expect(entry.files).toEqual(['src/**/*.{js,mjs,ts,tsx,svelte}']);
    expect(entry.ignores).toEqual(expect.arrayContaining(['**/*.test.{js,jsx,ts,tsx,svelte}']));
    expect(entry.rules[ruleId]).toEqual([
      'error',
      { allowlist: namedColorAllowlist, baseline: {} },
    ]);
    expect(Object.keys(entry)).toEqual(['files', 'ignores', 'rules']);
  });

  it('skips entries that disable the rule, so per-file off overrides never widen the scope', () => {
    // A rule whose baseline lists `files`, so the repo config carries a per-file 'off' entry.
    const ruleId = 'intent/no-dialog-root-outside-patterns';
    const disabling = repoConfig.filter((entry) => entry.rules?.[ruleId] === 'off');
    expect(disabling.length).toBeGreaterThan(0);
    const overrides = ruleScopeOverrides(repoConfig, ruleId);
    expect(overrides).toHaveLength(1);
    expect(overrides[0].files).toEqual(['src/**/*.{js,mjs,ts,tsx,svelte}']);
    expect(
      ruleScopeOverrides(
        [
          { files: ['a/**'], rules: { [ruleId]: 0 } },
          { files: ['b/**'], rules: { [ruleId]: ['warn', { x: 1, baseline: { f: 1 } }] } },
          { rules: { other: 'error' } },
        ],
        ruleId,
      ),
    ).toEqual([{ files: ['b/**'], rules: { [ruleId]: ['warn', { x: 1, baseline: {} }] } }]);
  });

  it('copies settings without a baseline option verbatim, so schema-less rules accept them', () => {
    // Eleven design-system rules declare `schema: []`; adding an options object to them
    // makes ESLint reject the config, so only a present `baseline` is ever rewritten.
    const ruleId = 'intent/no-dialog-root-outside-patterns';
    expect(ruleScopeOverrides(repoConfig, ruleId)[0].rules[ruleId]).toBe('error');
    expect(
      ruleScopeOverrides(
        [{ files: ['b/**'], rules: { [ruleId]: ['warn', { x: 1 }] } }, { rules: { [ruleId]: 2 } }],
        ruleId,
      ),
    ).toEqual([
      { files: ['b/**'], rules: { [ruleId]: ['warn', { x: 1 }] } },
      { rules: { [ruleId]: 2 } },
    ]);
  });

  it('keeps option items after the baseline object, so the ratchet lints with the config options', () => {
    const ruleId = 'intent/x';
    expect(
      ruleScopeOverrides(
        [
          {
            files: ['b/**'],
            rules: { [ruleId]: ['error', { baseline: { a: 1 }, keep: true }, 'extra'] },
          },
        ],
        ruleId,
      ),
    ).toEqual([
      { files: ['b/**'], rules: { [ruleId]: ['error', { keep: true, baseline: {} }, 'extra'] } },
    ]);
  });

  it('leaves a single-option setting as a two-item array', () => {
    const ruleId = 'intent/x';
    const [{ rules }] = ruleScopeOverrides(
      [{ files: ['b/**'], rules: { [ruleId]: ['error', { baseline: { a: 1 }, keep: true }] } }],
      ruleId,
    );
    expect(rules[ruleId]).toEqual(['error', { keep: true, baseline: {} }]);
    expect(rules[ruleId]).toHaveLength(2);
  });

  it('is accepted by real ESLint for every design-system rule and re-enables baselined files', async () => {
    // DirectoryPickerModal is the one file `designSystemBaselineOverrides` turns
    // `no-dialog-root-outside-patterns` off for, so it must come back on and report.
    const cwd = path.resolve(import.meta.dirname, '../..');
    const ruleIds = Object.keys(designSystemRules).map((id) => `intent/${id}`);
    const file = 'src/features/onboarding/messages/DirectoryPickerModal.svelte';
    const ruleId = 'intent/no-dialog-root-outside-patterns';
    const eslint = new ESLint({
      cwd,
      overrideConfig: ruleScopeOverrides(repoConfig, ruleIds),
      ruleFilter: ({ ruleId: id }) => ruleIds.includes(id),
      cache: false,
    });
    const baseEslint = new ESLint({ cwd, cache: false });
    const tsFile = 'src/lib/motion/index.ts';
    const [config, baseConfig, tsConfig] = await Promise.all([
      eslint.calculateConfigForFile(path.join(cwd, file)),
      baseEslint.calculateConfigForFile(path.join(cwd, file)),
      eslint.calculateConfigForFile(path.join(cwd, tsFile)),
    ]);
    expect(baseConfig.rules[ruleId]).toEqual([0]);
    expect(config.rules[ruleId]).toEqual([2]);
    for (const resolved of [config, tsConfig]) {
      for (const id of ruleIds) expect(resolved.rules[id][0]).not.toBe(0);
      expect(resolved.rules['intent/no-arbitrary-motion-or-color']).toEqual([
        2,
        { allowlist: namedColorAllowlist, baseline: {} },
      ]);
    }

    const [result] = await eslint.lintFiles([file]);
    expect(result.messages.filter((m) => m.ruleId === ruleId).length).toBeGreaterThan(0);
  }, 120_000);
});

describe('lintRuleFromRepoConfig', () => {
  it('builds ESLint on the repo config (no overrideConfigFile), filtered to the ratcheted rules', async () => {
    const ruleIds = ['intent/no-raw-controls', 'intent/no-native-dialogs'];
    const seen = {};
    class FakeESLint {
      constructor(options) {
        seen.options = options;
      }
      async lintFiles(patterns) {
        seen.patterns = patterns;
        return [
          {
            filePath: path.join(process.cwd(), 'src', 'a.svelte'),
            messages: [
              { ruleId: 'intent/no-raw-controls' },
              { ruleId: 'intent/no-raw-controls' },
              { ruleId: 'intent/no-raw-typography' },
            ],
          },
          { filePath: path.join(process.cwd(), 'src', 'b.svelte'), messages: [] },
        ];
      }
    }

    const counts = await lintRuleFromRepoConfig({
      cwd: process.cwd(),
      ruleIds,
      eslintClass: FakeESLint,
    });

    expect(seen.options).not.toHaveProperty('overrideConfigFile');
    expect(seen.options.cwd).toBe(process.cwd());
    expect(seen.options.errorOnUnmatchedPattern).toBe(false);
    expect(seen.options.overrideConfig).toEqual(ruleScopeOverrides(repoConfig, ruleIds));
    expect(seen.options.ruleFilter({ ruleId: 'intent/no-raw-controls' })).toBe(true);
    expect(seen.options.ruleFilter({ ruleId: 'intent/no-raw-typography' })).toBe(false);
    expect(seen.patterns).toEqual(lintPatterns(ruleScopeOverrides(repoConfig, ruleIds)));
    expect(seen.patterns).not.toEqual(['.']);
    expect(counts).toEqual({
      'intent/no-raw-controls': { 'src/a.svelte': 2 },
      'intent/no-native-dialogs': {},
    });
  });

  it('drops the TypeScript program from type-aware files only when asked', async () => {
    const ruleIds = ['intent/no-raw-controls'];
    const configs = [];
    class FakeESLint {
      constructor(options) {
        configs.push(options.overrideConfig);
      }
      async lintFiles() {
        return [];
      }
    }
    for (const typeInformation of [true, false]) {
      await lintRuleFromRepoConfig({
        cwd: process.cwd(),
        ruleIds,
        typeInformation,
        eslintClass: FakeESLint,
      });
    }
    const overrides = ruleScopeOverrides(repoConfig, ruleIds);
    expect(configs).toEqual([overrides, [...overrides, untypedParsing]]);
  });
});

describe('lintRuleFromRepoConfig with ignored or unmatched config-derived globs', () => {
  const tmpDirs = [];
  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  const ruleId = 'no-unused-vars';
  const offender = 'const unused = 1;\n';

  // A throwaway package whose flat config enables a core rule through `entries` and
  // globally ignores `ignores`; real ESLint resolves the resulting patterns from disk.
  function makePackage({ ignores, entries, files }) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'baseline-ratchet-scope-'));
    tmpDirs.push(cwd);
    fs.writeFileSync(path.join(cwd, 'package.json'), '{"type":"module"}\n');
    for (const file of files) {
      fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      fs.writeFileSync(path.join(cwd, file), offender);
    }
    const config = [
      { ignores },
      ...entries.map((glob) => ({ files: [glob], rules: { [ruleId]: 'error' } })),
    ];
    fs.writeFileSync(
      path.join(cwd, 'eslint.config.js'),
      `export default ${JSON.stringify(config, null, 2)};\n`,
    );
    return cwd;
  }

  it('counts only the populated glob when a sibling glob is fully covered by a global ignore', async () => {
    const seen = {};
    class RecordingESLint extends ESLint {
      constructor(options) {
        super(options);
        seen.options = options;
      }
    }
    const entries = ['src/**/*.js', 'ignored/**/*.js'];
    const cwd = makePackage({
      ignores: ['ignored/**'],
      entries,
      files: ['src/a.js', 'ignored/b.js'],
    });
    // Control: ESLint's default rejects this pattern union outright.
    await expect(new ESLint({ cwd, cache: false }).lintFiles(entries)).rejects.toThrow(
      "All files matched by 'ignored/**/*.js' are ignored",
    );

    await expect(
      lintRuleFromRepoConfig({ cwd, ruleIds: ruleId, eslintClass: RecordingESLint }),
    ).resolves.toEqual({ [ruleId]: { 'src/a.js': 1 } });
    expect(seen.options.errorOnUnmatchedPattern).toBe(false);
  }, 30_000);

  it('fails on a file it cannot parse instead of counting it as clean', async () => {
    const cwd = makePackage({ ignores: [], entries: ['src/**/*.js'], files: ['src/a.js'] });
    fs.writeFileSync(path.join(cwd, 'src/broken.js'), `${offender}const = ;\n`);
    await expect(lintRuleFromRepoConfig({ cwd, ruleIds: ruleId })).rejects.toThrow(
      /Could not lint src\/broken\.js:\d+: Parsing error/,
    );
  }, 30_000);

  it('returns empty counts when every config-derived glob is fully ignored', async () => {
    const cwd = makePackage({
      ignores: ['src/**'],
      entries: ['src/**/*.js'],
      files: ['src/a.js'],
    });
    await expect(lintRuleFromRepoConfig({ cwd, ruleIds: ruleId })).resolves.toEqual({
      [ruleId]: {},
    });
  }, 30_000);

  it('returns empty counts for a glob that matches no file at all', async () => {
    const cwd = makePackage({ ignores: [], entries: ['src/**/*.js'], files: [] });
    await expect(lintRuleFromRepoConfig({ cwd, ruleIds: ruleId })).resolves.toEqual({
      [ruleId]: {},
    });
  }, 30_000);
});

describe('lintPatterns', () => {
  it('narrows the source-literal ratchet to the test-file glob of its config entry', () => {
    expect(
      lintPatterns(ruleScopeOverrides(repoConfig, 'intent/no-source-literal-assertions-in-tests')),
    ).toEqual(['**/*.{test,spec}.{js,ts}']);
  });

  it('unions the globs of every entry enabling the design-system rules, without duplicates', () => {
    const ruleIds = Object.keys(designSystemRules).map((id) => `intent/${id}`);
    const overrides = ruleScopeOverrides(repoConfig, ruleIds);
    const expected = [...new Set(overrides.flatMap((entry) => entry.files))];
    expect(overrides.length).toBeGreaterThan(1);
    expect(lintPatterns(overrides)).toEqual(expected);
    expect(lintPatterns(overrides)).toEqual(
      expect.arrayContaining(['src/**/*.{js,mjs,ts,tsx,svelte}', 'src/**/*.css']),
    );
    expect(lintPatterns(overrides)).not.toContain('.');
  });

  it('falls back to the whole tree for an unscoped entry or a nested AND-glob', () => {
    const rules = { 'intent/x': 'error' };
    expect(lintPatterns([{ files: ['src/**/*.ts'], rules }, { rules }])).toEqual(['.']);
    expect(
      lintPatterns([
        { files: ['src/**/*.ts'], rules },
        { files: [['src/**', '*.ts']], rules },
      ]),
    ).toEqual(['.']);
    expect(lintPatterns([])).toEqual(['.']);
  });
});

describe('baseline update', () => {
  const entries = {
    'src/lowered.test.ts': { owner: 'ui', reason: 'Legacy fakes', count: 3 },
    'src/fixed.test.ts': { count: 2 },
    'src/same.test.ts': { count: 1 },
    'src/exempt.svelte': { owner: 'ui', reason: 'Whole file' },
    'src/clean.svelte': { owner: 'ui', reason: 'Whole file' },
  };
  const current = {
    'src/lowered.test.ts': 1,
    'src/same.test.ts': 1,
    'src/exempt.svelte': 7,
  };

  it('lowers counts keeping owner and reason, and deletes entries at zero', () => {
    expect(planBaselineUpdate(entries, current)).toEqual({
      writes: { 'src/lowered.test.ts': { owner: 'ui', reason: 'Legacy fakes', count: 1 } },
      deletes: ['src/clean.svelte', 'src/fixed.test.ts'],
      growth: [],
    });
  });

  it('reports a raised count or a new file as growth and writes it only when allowed', () => {
    const grown = { ...current, 'src/same.test.ts': 2, 'src/new.test.ts': 4 };
    const growth = [
      { file: 'src/new.test.ts', baseline: 0, current: 4 },
      { file: 'src/same.test.ts', baseline: 1, current: 2 },
    ];
    const refused = planBaselineUpdate(entries, grown);
    expect(refused.growth).toEqual(growth);
    expect(Object.keys(refused.writes)).toEqual(['src/lowered.test.ts']);
    const allowed = planBaselineUpdate(entries, grown, { allowGrowth: true });
    expect(allowed.growth).toEqual(growth);
    expect(allowed.writes).toEqual({
      'src/lowered.test.ts': { owner: 'ui', reason: 'Legacy fakes', count: 1 },
      'src/new.test.ts': { count: 4 },
      'src/same.test.ts': { count: 2 },
    });
  });

  it('writes new entries from the template, as file exemptions for an uncounted rule', () => {
    const newEntry = { owner: 'ui', reason: 'New rule' };
    expect(
      planBaselineUpdate({}, { 'src/A.svelte': 2 }, { allowGrowth: true, newEntry }).writes,
    ).toEqual({ 'src/A.svelte': { owner: 'ui', reason: 'New rule', count: 2 } });
    expect(
      planBaselineUpdate({}, { 'src/A.svelte': 2 }, { allowGrowth: true, newEntry, counted: false })
        .writes,
    ).toEqual({ 'src/A.svelte': { owner: 'ui', reason: 'New rule' } });
  });

  it('names the exact command', () => {
    expect(updateBaselineCommand('no-hand-rolled-store-mock')).toBe(
      'pnpm run lint:update-baseline no-hand-rolled-store-mock',
    );
    expect(updateBaselineCommand(['a', 'b'])).toBe('pnpm run lint:update-baseline a b');
  });

  it('refuses rules the repo config does not enable, which would wipe their baseline', () => {
    expect(() => assertRulesEnabled(repoConfig, ['no-hand-rolled-store-mock'])).not.toThrow();
    expect(() => assertRulesEnabled(repoConfig, ['no-such-rule', 'no-uppercase'])).toThrow(
      'not enabled in eslint.config.js: no-such-rule',
    );
  });

  // A throwaway repo whose base commit enables `old-rule` (in eslint.config.js) and the
  // design-system `ds-rule` (in the registry only); `new-rule` exists only after it.
  function makeUpdateRepo(tree) {
    const cwd = makeTmpDir();
    const git = (...args) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'ratchet@example.com');
    git('config', 'user.name', 'ratchet');
    fs.mkdirSync(path.join(cwd, 'eslint-rules/design-system'), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, 'eslint-rules/design-system/index.js'),
      "export const designSystemRules = {\n  'ds-rule': dsRule,\n};\n",
    );
    fs.writeFileSync(path.join(cwd, 'eslint.config.js'), "rules: { 'intent/old-rule': 'error' }\n");
    writeTree(cwd, tree);
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    return { cwd, git };
  }
  // `counted-rule` and `new-rule` take a counted `baseline` option; `ds-rule` and
  // `new-ds-rule` are design-system rules honored as whole-file exemptions.
  const config = [
    {
      rules: {
        'intent/old-rule': ['error', { baseline: {} }],
        'intent/new-rule': ['error', { baseline: {} }],
        'intent/ds-rule': 'error',
        'intent/new-ds-rule': 'error',
      },
    },
  ];
  const read = (cwd, relative) =>
    JSON.parse(fs.readFileSync(path.join(cwd, baselinesDir, relative), 'utf8'));

  it('rewrites the entry files and prunes emptied directories', () => {
    const { cwd } = makeUpdateRepo({
      'old-rule/src/a/A.test.ts.json': { owner: 'ui', reason: 'Legacy', count: 3 },
      'old-rule/src/b/B.test.ts.json': { count: 1 },
      'ds-rule/src/C.svelte.json': { owner: 'ui', reason: 'Legacy' },
    });
    const result = updateRuleBaselines({
      cwd,
      env: {},
      config,
      counts: { 'old-rule': { 'src/a/A.test.ts': 2 }, 'ds-rule': {} },
    });
    expect(result).toEqual({
      ref: 'HEAD',
      changes: {
        'old-rule': {
          lowered: [{ file: 'src/a/A.test.ts', from: 3, to: 2 }],
          removed: ['src/b/B.test.ts'],
          added: [],
        },
        'ds-rule': { lowered: [], removed: ['src/C.svelte'], added: [] },
      },
    });
    expect(
      fs.readFileSync(path.join(cwd, baselinesDir, 'old-rule/src/a/A.test.ts.json'), 'utf8'),
    ).toBe('{\n  "owner": "ui",\n  "reason": "Legacy",\n  "count": 2\n}\n');
    expect(fs.existsSync(path.join(cwd, baselinesDir, 'old-rule/src/b'))).toBe(false);
    expect(fs.existsSync(path.join(cwd, baselinesDir, 'ds-rule'))).toBe(false);
    expect(loadBaseline({ cwd })).toEqual({
      'old-rule': [{ owner: 'ui', reason: 'Legacy', counts: { 'src/a/A.test.ts': 2 } }],
    });
  });

  it('refuses growth for a rule enabled at the comparison revision and writes nothing', () => {
    const tree = {
      'old-rule/src/A.test.ts.json': { count: 3 },
      'ds-rule/src/C.svelte.json': { owner: 'ui', reason: 'Legacy' },
    };
    const { cwd } = makeUpdateRepo(tree);
    const update = (counts) => () => updateRuleBaselines({ cwd, env: {}, config, counts });
    expect(update({ 'old-rule': { 'src/A.test.ts': 1, 'src/B.test.ts': 1 } })).toThrow(
      /old-rule:\n {2}src\/B\.test\.ts: 0 → 1/,
    );
    expect(update({ 'old-rule': { 'src/A.test.ts': 4 } })).toThrow('src/A.test.ts: 3 → 4');
    expect(update({ 'ds-rule': { 'src/C.svelte': 1, 'src/D.svelte': 1 } })).toThrow(
      'src/D.svelte: 0 → 1',
    );
    expect(read(cwd, 'old-rule/src/A.test.ts.json')).toEqual({ count: 3 });
    expect(fs.existsSync(path.join(cwd, baselinesDir, 'old-rule/src/B.test.ts.json'))).toBe(false);
  });

  it('lets a rule new at LINT_BASELINE_BASE_REF establish and raise its baseline', () => {
    const { cwd, git } = makeUpdateRepo({});
    git('branch', 'base');
    fs.writeFileSync(
      path.join(cwd, 'eslint.config.js'),
      "rules: { 'intent/old-rule': 'error', 'intent/new-rule': 'error' }\n",
    );
    writeTree(cwd, { 'new-rule/src/A.test.ts.json': { count: 1 } });
    git('add', '-A', '.');
    git('commit', '-q', '-m', 'add new-rule');
    const counts = { 'new-rule': { 'src/A.test.ts': 2, 'src/B.test.ts': 1 } };
    expect(() => updateRuleBaselines({ cwd, env: {}, config, counts })).toThrow(
      'src/A.test.ts: 1 → 2',
    );
    const result = updateRuleBaselines({
      cwd,
      env: { LINT_BASELINE_BASE_REF: 'base' },
      config,
      counts,
    });
    expect(result.changes['new-rule'].added).toEqual([
      { file: 'src/A.test.ts', from: 1, to: 2 },
      { file: 'src/B.test.ts', from: 0, to: 1 },
    ]);
    expect(read(cwd, 'new-rule/src/A.test.ts.json')).toEqual({ count: 2 });
    expect(read(cwd, 'new-rule/src/B.test.ts.json')).toEqual({ count: 1 });
  });

  it('gives a new rule’s added entries the owner and reason its baseline requires', () => {
    const { cwd, git } = makeUpdateRepo({});
    git('branch', 'base');
    fs.writeFileSync(
      path.join(cwd, 'eslint-rules/design-system/index.js'),
      "export const designSystemRules = {\n  'ds-rule': dsRule,\n  'new-ds-rule': newDsRule,\n};\n",
    );
    writeTree(cwd, {
      'new-rule/src/A.test.ts.json': { owner: 'presence', reason: 'Real daemon', count: 1 },
    });
    git('add', '-A', '.');
    git('commit', '-q', '-m', 'add rules');
    const env = { LINT_BASELINE_BASE_REF: 'base' };
    const dsCounts = { 'new-ds-rule': { 'src/D.svelte': 3 } };
    expect(() => updateRuleBaselines({ cwd, env, config, counts: dsCounts })).toThrow(
      /new-ds-rule: new entries need an owner and a reason: pass --owner <team> --reason <why>/,
    );
    expect(fs.existsSync(path.join(cwd, baselinesDir, 'new-ds-rule'))).toBe(false);
    updateRuleBaselines({ cwd, env, config, counts: dsCounts, owner: 'ui', reason: 'Legacy' });
    expect(read(cwd, 'new-ds-rule/src/D.svelte.json')).toEqual({ owner: 'ui', reason: 'Legacy' });

    // A single owner/reason pair among the existing entries is inherited.
    updateRuleBaselines({
      cwd,
      env,
      config,
      counts: { 'new-rule': { 'src/A.test.ts': 1, 'src/B.test.ts': 2 } },
    });
    expect(read(cwd, 'new-rule/src/B.test.ts.json')).toEqual({
      owner: 'presence',
      reason: 'Real daemon',
      count: 2,
    });
  });
});
