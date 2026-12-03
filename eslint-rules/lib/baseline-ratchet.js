import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';

/**
 * Ratchet baselines live as one small file per tolerated source file,
 * `eslint-rules/baselines/<rule>/<package-relative source path>.json`, so parallel
 * debt-reduction PRs each delete their own files and never conflict on a shared JSON
 * document. An entry is `{ owner, reason }` for a whole-file exemption or
 * `{ owner, reason, count }` for a per-file violation cap; rules without ownership
 * metadata (the source-literal ratchet) use `{ count }`. A rule with no directory is
 * enforced at zero debt.
 */
export const baselinesDir = 'eslint-rules/baselines';
const legacyDesignSystemBaselinePath = 'eslint-rules/design-system/baseline.json';
const legacySourceLiteralBaselinePath =
  'eslint-rules/no-source-literal-assertions-in-tests.baseline.json';
const rulesIndexPath = 'eslint-rules/design-system/index.js';
const configPath = 'eslint.config.js';

function parseEntry(file, contents) {
  const entry = JSON.parse(contents);
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`${file}: a baseline entry must be a JSON object`);
  }
  for (const key of ['owner', 'reason']) {
    if (key in entry && (typeof entry[key] !== 'string' || entry[key].trim() === '')) {
      throw new Error(`${file}: "${key}" must be a non-empty string`);
    }
  }
  if ('count' in entry && !(Number.isInteger(entry.count) && entry.count >= 1)) {
    throw new Error(`${file}: "count" must be an integer >= 1`);
  }
  return entry;
}

/**
 * Group `<rule>/<source>.json` entry files into the in-memory baseline shape,
 * `{ [rule]: [{ owner?, reason?, files }, { owner?, reason?, counts }] }`, one group per
 * owner/reason pair in first-seen order; files within a group are sorted.
 */
export function parseBaselineTree(files, { rules } = {}) {
  const baseline = {};
  const groups = new Map();
  for (const [relative, contents] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const [rule, ...rest] = relative.split('/');
    const source = rest.join('/');
    if (!source.endsWith('.json') || source === '.json') {
      throw new Error(`${baselinesDir}/${relative}: expected <rule>/<source path>.json`);
    }
    if (rules && !rules.includes(rule)) continue;
    const entry = parseEntry(`${baselinesDir}/${relative}`, contents);
    const file = source.slice(0, -'.json'.length);
    const kind = 'count' in entry ? 'counts' : 'files';
    const key = JSON.stringify([rule, entry.owner ?? null, entry.reason ?? null, kind]);
    let group = groups.get(key);
    if (!group) {
      group = {
        ...(entry.owner !== undefined && { owner: entry.owner }),
        ...(entry.reason !== undefined && { reason: entry.reason }),
        [kind]: kind === 'counts' ? {} : [],
      };
      groups.set(key, group);
      (baseline[rule] ??= []).push(group);
    }
    if (kind === 'counts') group.counts[file] = entry.count;
    else group.files.push(file);
  }
  return baseline;
}

/** The checked-out baseline tree, optionally narrowed to `rules`. */
export function loadBaseline({ cwd, rules } = {}) {
  const dir = path.join(cwd, baselinesDir);
  if (!fs.existsSync(dir)) return {};
  const files = fs
    .readdirSync(dir, { recursive: true })
    .map((relative) => relative.split(path.sep).join('/'))
    .filter((relative) => fs.statSync(path.join(dir, relative)).isFile())
    .map((relative) => [relative, fs.readFileSync(path.join(dir, relative), 'utf8')]);
  return parseBaselineTree(files, { rules });
}

export function baselineFiles(entries = []) {
  if (entries.every((entry) => typeof entry === 'string')) return entries;
  return entries.flatMap((entry) => entry.files ?? Object.keys(entry.counts ?? {}));
}

export function baselineCounts(entries = []) {
  if (!entries.some((entry) => typeof entry === 'object' && entry.counts)) return undefined;
  return Object.assign({}, ...entries.map((entry) => entry.counts ?? {}));
}

/**
 * Per-file exemption for one rule: the allowed violation count, or `'uncounted'` for a
 * file exemption (which also wins when a file appears in both representations).
 */
function exemptionsByFile(entries = []) {
  const exemptions = new Map();
  for (const entry of entries) {
    if (typeof entry === 'string') {
      exemptions.set(entry, 'uncounted');
      continue;
    }
    for (const file of entry.files ?? []) exemptions.set(file, 'uncounted');
    for (const [file, count] of Object.entries(entry.counts ?? {})) {
      if (exemptions.get(file) !== 'uncounted') exemptions.set(file, count);
    }
  }
  return exemptions;
}

function compareFiles([a], [b]) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Rule names registered in a design-system `index.js` source. */
export function parseRegisteredRules(source) {
  return [...source.matchAll(/^\s*'([a-z][a-z0-9-]*)':\s*[A-Za-z_$][\w$]*,?$/gm)].map(
    ([, rule]) => rule,
  );
}

/**
 * Only rules absent from the comparison rule set (`newRules`) may establish an initial
 * baseline; a registered rule with no baseline entry is enforced at zero debt.
 */
export function findBaselineGrowth(base, current, { newRules = [] } = {}) {
  const growth = {};
  for (const [rule, entries] of Object.entries(current)) {
    if (!(rule in base)) {
      if (newRules.includes(rule)) continue;
      const added = [...baselineFiles(entries)].sort();
      if (added.length) growth[rule] = added;
      continue;
    }
    const previousExemptions = exemptionsByFile(base[rule]);
    const currentExemptions = exemptionsByFile(entries);
    const counted = [...previousExemptions.values(), ...currentExemptions.values()].some(
      (exemption) => exemption !== 'uncounted',
    );
    if (!counted) {
      const added = [...currentExemptions.keys()]
        .filter((file) => !previousExemptions.has(file))
        .sort();
      if (added.length) growth[rule] = added;
      continue;
    }
    // Compared per file: a file exemption may convert to a counted one, but dropping a
    // per-file cap (or adding an uncounted file) is growth even while other counts remain.
    const grown = [...currentExemptions]
      .filter(([file, exemption]) => {
        const before = previousExemptions.get(file);
        if (before === 'uncounted') return false;
        if (exemption === 'uncounted') return true;
        return exemption > (before ?? 0);
      })
      .sort(compareFiles)
      .map(([file, exemption]) => ({
        file,
        previous: previousExemptions.get(file) ?? 0,
        current: exemption,
      }));
    if (grown.length) growth[rule] = grown;
  }
  return growth;
}

export function assertBaselineOnlyShrinks(base, current, options) {
  const growth = findBaselineGrowth(base, current, options);
  if (Object.keys(growth).length) {
    throw new Error(
      `Baseline entries and counts may only shrink:\n${JSON.stringify(growth, null, 2)}`,
    );
  }
}

function gitShow(ref, cwd, file) {
  try {
    return execFileSync('git', ['show', `${ref}:${file}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return undefined;
  }
}

// Node's default 1 MiB would truncate the listing of a few thousand long entry paths.
const gitOutputBudget = 64 * 1024 * 1024;

/** `[path relative to dir, contents]` for every blob under `dir` at `ref`, in one batch. */
function gitReadTree(ref, cwd, dir) {
  const listing = execFileSync('git', ['ls-tree', '-r', '-z', ref, '--', dir], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: gitOutputBudget,
  });
  const blobs = listing
    .split('\0')
    .filter(Boolean)
    .map((record) => {
      // `<mode> <type> <sha>\t<path>`; the path itself may contain tabs.
      const pathStart = record.indexOf('\t') + 1;
      return {
        sha: record.slice(0, pathStart - 1).split(' ')[2],
        file: record.slice(pathStart + dir.length + 1),
      };
    });
  if (!blobs.length) return [];
  const batch = execFileSync('git', ['cat-file', '--batch'], {
    cwd,
    input: blobs.map(({ sha }) => `${sha}\n`).join(''),
    stdio: ['pipe', 'pipe', 'ignore'],
    maxBuffer: gitOutputBudget,
  });
  const files = [];
  let offset = 0;
  for (const { file } of blobs) {
    const headerEnd = batch.indexOf(0x0a, offset);
    const size = Number(batch.toString('utf8', offset, headerEnd).split(' ')[2]);
    const start = headerEnd + 1;
    files.push([file, batch.toString('utf8', start, start + size)]);
    offset = start + size + 1;
  }
  return files;
}

// A PR's comparison revision can predate the per-file migration even after main has
// migrated. Read its original debt; the checked-out baseline still uses only the tree.
function readLegacyBaseline(ref, cwd) {
  const baseline = {};
  const designSystem = gitShow(ref, cwd, legacyDesignSystemBaselinePath);
  if (designSystem !== undefined) Object.assign(baseline, JSON.parse(designSystem));
  const sourceLiteral = gitShow(ref, cwd, legacySourceLiteralBaselinePath);
  if (sourceLiteral !== undefined) {
    const counts = JSON.parse(sourceLiteral);
    if (Object.keys(counts).length) {
      baseline['no-source-literal-assertions-in-tests'] = [{ counts }];
    }
  }
  return baseline;
}

/**
 * The baseline tree as committed at the comparison revision — `LINT_BASELINE_BASE_REF`
 * (the PR / merge-queue base on CI) or `HEAD` locally — optionally narrowed to `rules`.
 * When the entire tree is absent, read the legacy documents at that same revision.
 * A rule absent from that baseline was enforced at zero debt there, so only rules
 * absent from the returned design-system `rules` registry (`undefined` when the index
 * is unreadable) may establish an initial baseline.
 */
export function readComparisonBaseline({ cwd, env = process.env, rules } = {}) {
  // DESIGN_SYSTEM_BASELINE_BASE_REF is the pre-rename spelling, honored for one release
  // so a workflow pinned to it keeps comparing against the PR base; remove afterwards.
  const configuredBase = env.LINT_BASELINE_BASE_REF || env.DESIGN_SYSTEM_BASELINE_BASE_REF;
  const ref = configuredBase || 'HEAD';
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
      cwd,
      stdio: 'ignore',
    });
  } catch {
    throw new Error(`Could not resolve baseline comparison revision ${ref}`);
  }
  const files = gitReadTree(ref, cwd, baselinesDir);
  let baseline = parseBaselineTree(files, { rules });
  if (!files.length) {
    baseline = readLegacyBaseline(ref, cwd);
    if (rules) {
      baseline = Object.fromEntries(
        Object.entries(baseline).filter(([rule]) => rules.includes(rule)),
      );
    }
  }
  const rulesIndex = gitShow(ref, cwd, rulesIndexPath);
  return {
    ref,
    baseline,
    rules: rulesIndex === undefined ? undefined : parseRegisteredRules(rulesIndex),
  };
}

/** The supported way to rewrite `rules`' baselines from a fresh lint. */
export function updateBaselineCommand(rules) {
  return `pnpm run lint:update-baseline ${[rules].flat().join(' ')}`;
}

/**
 * Plan one rule's baseline from a fresh lint. `entries` maps each tolerated file to its
 * entry object and `current` maps each linted file to its violation count. A counted
 * entry is lowered (other keys kept) or deleted at zero; a file exemption is deleted at
 * zero and otherwise kept. A raised count or a new file is `growth`, which is written
 * only with `allowGrowth`; a new file gets `newEntry`'s keys, plus its count when the
 * rule is `counted`.
 */
export function planBaselineUpdate(
  entries,
  current,
  { allowGrowth = false, newEntry = {}, counted = true } = {},
) {
  const writes = {};
  const deletes = [];
  const growth = [];
  const files = [...new Set([...Object.keys(entries), ...Object.keys(current)])].sort();
  for (const file of files) {
    const entry = entries[file];
    const count = current[file] ?? 0;
    if (entry && count === 0) {
      deletes.push(file);
      continue;
    }
    if (entry && !('count' in entry)) continue;
    const baseline = entry?.count ?? 0;
    if (count === baseline) continue;
    if (count > baseline) {
      growth.push({ file, baseline, current: count });
      if (!allowGrowth) continue;
    }
    writes[file] = entry ? { ...entry, count } : { ...newEntry, ...(counted && { count }) };
  }
  return { writes, deletes, growth };
}

/** Throws for rules that no `eslint.config.js` entry enables: a lint would find nothing. */
export function assertRulesEnabled(config, rules) {
  const missing = rules.filter((rule) => !ruleScopeOverrides(config, `intent/${rule}`).length);
  if (missing.length) {
    throw new Error(`Rules not enabled in eslint.config.js: ${missing.join(', ')}`);
  }
}

/** `{ [source]: entry }` for one rule's checked-out entry files. */
function readRuleEntries(cwd, rule) {
  const dir = path.join(cwd, baselinesDir, rule);
  if (!fs.existsSync(dir)) return {};
  const entries = {};
  for (const relative of fs.readdirSync(dir, { recursive: true })) {
    const file = path.join(dir, relative);
    if (!fs.statSync(file).isFile()) continue;
    const name = `${baselinesDir}/${rule}/${relative.split(path.sep).join('/')}`;
    if (!name.endsWith('.json')) throw new Error(`${name}: expected <rule>/<source path>.json`);
    const source = relative.split(path.sep).join('/').slice(0, -'.json'.length);
    entries[source] = parseEntry(name, fs.readFileSync(file, 'utf8'));
  }
  return entries;
}

function removeEmptyDirs(dir, stop) {
  for (let current = dir; current.startsWith(stop); current = path.dirname(current)) {
    if (!fs.existsSync(current) || fs.readdirSync(current).length) return;
    fs.rmdirSync(current);
    if (current === stop) return;
  }
}

function applyBaselinePlan(cwd, rule, { writes, deletes }) {
  const dir = path.join(cwd, baselinesDir, rule);
  for (const [file, entry] of Object.entries(writes)) {
    const target = path.join(dir, `${file}.json`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(entry, null, 2)}\n`);
  }
  for (const file of deletes) {
    const target = path.join(dir, `${file}.json`);
    fs.rmSync(target);
    removeEmptyDirs(path.dirname(target), dir);
  }
}

/** Whether a config entry passes the rule a `baseline` option, which honors counts. */
function takesCountedBaseline(config, rule) {
  return config.some((entry) => {
    const setting = entry.rules?.[`intent/${rule}`];
    const options = Array.isArray(setting) ? setting[1] : undefined;
    return options !== null && typeof options === 'object' && 'baseline' in options;
  });
}

/**
 * The keys a new rule's added entries start from: `owner` / `reason` when given, else
 * the one pair the rule's entries share. Throws when the rule needs them (a
 * design-system rule, or one whose entries carry them) and none is available.
 */
function newEntryTemplate(rule, entries, { owner, reason, required }) {
  if (owner === undefined && reason === undefined) {
    const pairs = new Set(
      Object.values(entries).map((entry) => JSON.stringify([entry.owner, entry.reason])),
    );
    if (pairs.size === 1) [owner, reason] = JSON.parse([...pairs][0]);
  }
  if (required && (!owner || !reason)) {
    throw new Error(
      `${rule}: new entries need an owner and a reason: pass --owner <team> --reason <why>`,
    );
  }
  return { ...(owner && { owner }), ...(reason && { reason }) };
}

/**
 * Rewrite each rule's entry files from `counts` (`{ [rule]: { [file]: violations } }`,
 * a fresh lint at zero debt). Counts only go down unless the rule is new at the
 * comparison revision (see `readComparisonBaseline`): its `eslint.config.js` does not
 * name the rule and its design-system registry does not list it. A new rule's added
 * entries are counted only when `config` passes the rule a `baseline` option (or its
 * entries are counted), else whole-file exemptions, and carry `owner` / `reason` (see
 * `newEntryTemplate`). Any refusal throws before a file is written.
 */
export function updateRuleBaselines({ cwd, counts, config, env = process.env, owner, reason }) {
  const rules = Object.keys(counts);
  const comparison = readComparisonBaseline({ cwd, env, rules });
  const comparisonConfig = gitShow(comparison.ref, cwd, configPath);
  const isNew = (rule) =>
    comparisonConfig !== undefined &&
    !comparisonConfig.includes(`'intent/${rule}'`) &&
    !(comparison.rules ?? []).includes(rule);
  const indexPath = path.join(cwd, rulesIndexPath);
  const designSystem = fs.existsSync(indexPath)
    ? parseRegisteredRules(fs.readFileSync(indexPath, 'utf8'))
    : [];
  const errors = [];
  const plans = rules.map((rule) => {
    const entries = readRuleEntries(cwd, rule);
    const allowGrowth = isNew(rule);
    const values = Object.values(entries);
    const counted = takesCountedBaseline(config, rule) || values.some((entry) => 'count' in entry);
    let newEntry = {};
    if (allowGrowth && Object.keys(counts[rule]).some((file) => !entries[file])) {
      try {
        newEntry = newEntryTemplate(rule, entries, {
          owner,
          reason,
          required:
            designSystem.includes(rule) ||
            values.some((entry) => 'owner' in entry || 'reason' in entry),
        });
      } catch (error) {
        errors.push(error.message);
      }
    }
    const plan = planBaselineUpdate(entries, counts[rule], { allowGrowth, counted, newEntry });
    return { rule, entries, allowGrowth, plan };
  });
  const refused = plans.filter(({ allowGrowth, plan }) => !allowGrowth && plan.growth.length);
  if (refused.length) {
    errors.unshift(
      [
        `Refusing to raise a baseline that exists at ${comparison.ref}.`,
        'Fix these new violations instead (only a rule new at that revision may grow):',
        ...refused.flatMap(({ rule, plan }) => [
          `${rule}:`,
          ...plan.growth.map(
            ({ file, baseline, current }) => `  ${file}: ${baseline} → ${current}`,
          ),
        ]),
      ].join('\n'),
    );
  }
  if (errors.length) throw new Error(`${errors.join('\n')}\nNothing was written.`);
  const changes = {};
  for (const { rule, entries, plan } of plans) {
    applyBaselinePlan(cwd, rule, plan);
    const lowered = [];
    const added = [];
    for (const [file, entry] of Object.entries(plan.writes)) {
      const from = entries[file]?.count ?? 0;
      const to = entry.count ?? 'uncounted';
      (to !== 'uncounted' && to < from ? lowered : added).push({ file, from, to });
    }
    changes[rule] = { lowered, removed: plan.deletes, added };
  }
  return { ref: comparison.ref, changes };
}

function isEnabled(setting) {
  const severity = Array.isArray(setting) ? setting[0] : setting;
  return severity !== undefined && severity !== 'off' && severity !== 0;
}

/**
 * The config entries that enable `ruleIds`, reduced to their `files` / `ignores` scope
 * and the rule's own setting. A `baseline` option is reset to `{}` (other options and
 * any further option items survive); a setting without one is copied verbatim, since
 * rules with `schema: []` reject any options object. Appended to the repo config these
 * win over later per-file
 * `'off'` entries, so every file the rule applies to is linted at zero debt — the scope
 * comes from the config only.
 */
export function ruleScopeOverrides(config, ruleIds) {
  const ids = [ruleIds].flat();
  return config.flatMap((entry) => {
    const rules = {};
    for (const ruleId of ids) {
      const setting = entry.rules?.[ruleId];
      if (!isEnabled(setting)) continue;
      const [severity, options, ...rest] = Array.isArray(setting) ? setting : [setting];
      rules[ruleId] =
        options !== null && typeof options === 'object' && 'baseline' in options
          ? [severity, { ...options, baseline: {} }, ...rest]
          : setting;
    }
    if (!Object.keys(rules).length) return [];
    return [
      {
        ...(entry.files !== undefined && { files: entry.files }),
        ...(entry.ignores !== undefined && { ignores: entry.ignores }),
        rules,
      },
    ];
  });
}

/**
 * The `lintFiles` patterns for a set of scope overrides: the union of their `files`
 * globs, so ESLint walks only the files the rule(s) can apply to (the config's global
 * ignores still apply to glob matches). Falls back to the whole tree when an entry is
 * unscoped or uses a nested AND-glob array, which has no single-pattern equivalent.
 */
export function lintPatterns(overrides) {
  const patterns = new Set();
  for (const { files } of overrides) {
    if (files === undefined) return ['.'];
    for (const pattern of files) {
      if (typeof pattern !== 'string') return ['.'];
      patterns.add(pattern);
    }
  }
  return patterns.size ? [...patterns] : ['.'];
}

export const untypedParsing = {
  files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
  languageOptions: { parserOptions: { project: null, projectService: false } },
};

/**
 * Lint `ruleIds` over the repo's real flat config: file resolution and global ignores
 * (incl. `.gitignore`) come from `eslint.config.js`, only the rule(s) under ratchet run,
 * and the result maps each rule id to `{ [packageRelativeFile]: violationCount }`.
 * A config-derived glob that a global ignore covers entirely (or that matches nothing)
 * contributes no files rather than failing the run, as `lintFiles(['.'])` would.
 * `typeInformation: false` parses the type-aware files without a TypeScript program,
 * which only rules that read types need. Throws when a linted file cannot be parsed.
 * `eslintClass` is injectable for tests.
 */
export async function lintRuleFromRepoConfig({
  cwd,
  ruleIds,
  typeInformation = true,
  eslintClass = ESLint,
}) {
  const ids = [ruleIds].flat();
  const { default: config } = await import(pathToFileURL(path.join(cwd, configPath)).href);
  const overrides = ruleScopeOverrides(config, ids);
  const eslint = new eslintClass({
    cwd,
    overrideConfig: typeInformation ? overrides : [...overrides, untypedParsing],
    ruleFilter: ({ ruleId }) => ids.includes(ruleId),
    cache: false,
    errorOnUnmatchedPattern: false,
  });
  const results = await eslint.lintFiles(lintPatterns(overrides));
  const counts = Object.fromEntries(ids.map((ruleId) => [ruleId, {}]));
  const fatal = [];
  for (const result of results) {
    const file = path.relative(cwd, result.filePath).split(path.sep).join('/');
    for (const message of result.messages) {
      if (message.fatal) fatal.push(`${file}:${message.line}: ${message.message}`);
      const perFile = counts[message.ruleId];
      if (perFile) perFile[file] = (perFile[file] ?? 0) + 1;
    }
  }
  // A file ESLint cannot parse reports no rule messages; counting it as clean would
  // delete or under-report its baseline.
  if (fatal.length) throw new Error(`Could not lint ${fatal.join('\n')}`);
  return counts;
}
