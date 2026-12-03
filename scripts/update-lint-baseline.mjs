#!/usr/bin/env node
// Rewrites lint ratchet baselines (`eslint-rules/baselines/<rule>/<source>.json`) from a
// fresh lint of each rule's real eslint.config.js scope at zero debt, so nobody
// hand-writes entry files. Counts are lowered and entries at zero are deleted; owner,
// reason and other keys survive. A raised count or a new file is refused unless the
// rule is new at the comparison revision (`LINT_BASELINE_BASE_REF`, else HEAD); see
// `updateRuleBaselines` in eslint-rules/lib/baseline-ratchet.js.
//
// Usage: pnpm run lint:update-baseline [<rule>...] [--owner <team> --reason <why>]
//   <rule>    Rule name, with or without `intent/` (default: every rule with a baseline).
//   --owner, --reason  Metadata for a new rule's added entries; required for a
//             design-system rule or one whose entries carry them, unless its entries
//             already share one pair.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertRulesEnabled,
  baselinesDir,
  lintRuleFromRepoConfig,
  updateRuleBaselines,
} from '../eslint-rules/lib/baseline-ratchet.js';
import { scriptArgs } from './script-args.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const USAGE = 'Usage: pnpm run lint:update-baseline [<rule>...] [--owner <team> --reason <why>]';

function parseArgs(args) {
  const argv = scriptArgs(args);
  const options = { rules: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const flag = /^--(owner|reason)(?:=(.*))?$/.exec(arg);
    if (flag) {
      const value = flag[2] ?? argv[++i];
      if (!value?.trim()) throw new Error(`--${flag[1]} needs a non-empty value`);
      options[flag[1]] = value;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown argument: ${arg}`);
    } else {
      options.rules.push(arg.replace(/^intent\//, ''));
    }
  }
  options.rules = [...new Set(options.rules)];
  return options;
}

function formatChanges({ ref, changes }) {
  const lines = [];
  for (const [rule, { lowered, removed, added }] of Object.entries(changes)) {
    if (!lowered.length && !removed.length && !added.length) {
      lines.push(`${rule}: up to date`);
      continue;
    }
    lines.push(`${rule}:`);
    lines.push(...lowered.map(({ file, from, to }) => `  lowered ${file}: ${from} → ${to}`));
    lines.push(...removed.map((file) => `  removed ${file}`));
    lines.push(
      ...added.map(
        ({ file, from, to }) =>
          `  raised  ${file}: ${from} → ${to === 'uncounted' ? 'exempt' : to} (new rule at ${ref})`,
      ),
    );
  }
  return lines;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  let { rules } = options;
  if (!rules.length) {
    const dir = path.join(ROOT, baselinesDir);
    rules = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  }
  const { default: config } = await import(pathToFileURL(path.join(ROOT, 'eslint.config.js')).href);
  try {
    assertRulesEnabled(config, rules);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  const lint = await lintRuleFromRepoConfig({
    cwd: ROOT,
    ruleIds: rules.map((rule) => `intent/${rule}`),
  });
  const counts = Object.fromEntries(rules.map((rule) => [rule, lint[`intent/${rule}`]]));
  try {
    console.log(
      formatChanges(
        updateRuleBaselines({
          cwd: ROOT,
          counts,
          config,
          owner: options.owner,
          reason: options.reason,
        }),
      ).join('\n'),
    );
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(error);
      process.exitCode = 1;
    },
  );
}
