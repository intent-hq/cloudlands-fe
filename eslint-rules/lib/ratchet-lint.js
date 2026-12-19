import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { inject, vi } from 'vitest';
import { designSystemRules } from '../design-system/index.js';
import { lintRuleFromRepoConfig } from './baseline-ratchet.js';
import { RATCHET_LINT_DIR_KEY } from './ratchet-lint-global-setup.js';

export { RATCHET_LINT_DIR_KEY };

/**
 * Every ratchet suite compares a lint of the real tree against its baseline. Each one
 * used to lint the tree for its own rule, so a lint-setup change paid for the same full
 * parse a dozen times. Within one Vitest run the first suite to ask now lints every rule
 * below in one pass and the others read its counts. None of them reads TypeScript types,
 * so the pass skips building the type-aware program: a rule added here must not read
 * parser services, or it would count differently from `pnpm lint`.
 */
export const ratchetedRuleIds = [
  'no-bare-selector-mock',
  'no-class-name-assertions-in-tests',
  'no-fixed-wait-timeout-in-tests',
  'no-hand-rolled-backend-transport-mock',
  'no-hand-rolled-selectors-mock',
  'no-hand-rolled-slice-mock',
  'no-hand-rolled-store-mock',
  'no-hover-then-click-in-ct',
  'no-module-level-svelte-store',
  'no-source-literal-assertions-in-tests',
  'no-wait-for-timeout-in-ct',
  'no-wall-clock-assertions-in-tests',
  'require-host-scoped-settings-write',
  ...Object.keys(designSystemRules).sort(),
].map((rule) => `intent/${rule}`);

/** The shared pass lints the whole ratchet scope, so the first caller pays for all of it. */
export const RATCHET_LINT_TIMEOUT = 480_000;

export function sharedLintPaths(dir, cwd) {
  const key = createHash('sha256').update(cwd).digest('hex').slice(0, 16);
  return { lock: path.join(dir, `${key}.lock`), result: path.join(dir, `${key}.json`) };
}

function injectedDir() {
  try {
    return inject(RATCHET_LINT_DIR_KEY);
  } catch {
    return undefined;
  }
}

function readResult(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function writeResult(file, payload) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(payload));
  fs.renameSync(temporary, file);
}

// A lock that never got a pid this long after it was created belongs to a dead leader.
const pidlessLockGraceMs = 30_000;

// Lock mtimes come from the OS clock, not a shifted or faked `Date`.
function realNowMs() {
  try {
    return vi.getRealSystemTime();
  } catch {
    return Date.now();
  }
}

/** The pid of a leader that is gone, or `undefined` while it may still be linting. */
function exitedLeader(lock) {
  let contents;
  let stat;
  try {
    contents = fs.readFileSync(lock, 'utf8');
    stat = fs.statSync(lock);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  const pid = Number.parseInt(contents, 10);
  if (!Number.isInteger(pid)) {
    return realNowMs() - stat.mtimeMs > pidlessLockGraceMs ? 'unknown' : undefined;
  }
  try {
    process.kill(pid, 0);
    return undefined;
  } catch (error) {
    return error.code === 'ESRCH' ? pid : undefined;
  }
}

async function sharedCounts({ cwd, dir, lint, pollMs }) {
  const { lock, result } = sharedLintPaths(dir, cwd);
  for (;;) {
    const payload = readResult(result);
    if (payload?.error !== undefined) {
      throw new Error(`The shared ratchet lint failed:\n${payload.error}`);
    }
    if (payload) return payload.counts;

    let fd;
    try {
      fd = fs.openSync(lock, 'wx');
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    if (fd !== undefined) {
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      let lead;
      try {
        lead = { counts: await lint({ cwd, ruleIds: ratchetedRuleIds, typeInformation: false }) };
      } catch (error) {
        lead = { error: error?.stack ?? String(error) };
      }
      writeResult(result, lead);
      continue;
    }

    const exited = exitedLeader(lock);
    // Taking over would start a second full lint after every waiting suite has spent its
    // budget, so fail at once. A result written just before the leader exited still wins.
    if (exited !== undefined && readResult(result) === undefined) {
      throw new Error(
        `The shared ratchet lint leader (pid ${exited}) exited without writing counts to ` +
          `${result}; its suite probably timed out or crashed, see that failure.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * Per-file counts for `ruleIds` from a lint of the repo config, as
 * `lintRuleFromRepoConfig` returns them. Under the global setup every caller in the run
 * shares one lint of all `ratchetedRuleIds` in the injected `dir`; without one (or with
 * an explicit `dir: undefined`) the call lints just `ruleIds`.
 */
export async function ratchetLintCounts(ruleIds, options = {}) {
  const { cwd = process.cwd(), lint = lintRuleFromRepoConfig, pollMs = 250 } = options;
  const dir = 'dir' in options ? options.dir : injectedDir();
  const ids = [ruleIds].flat();
  const missing = ids.filter((id) => !ratchetedRuleIds.includes(id));
  if (missing.length) {
    throw new Error(
      `${missing.join(', ')} not in ratchetedRuleIds (eslint-rules/lib/ratchet-lint.js); ` +
        'add it so the shared lint covers it',
    );
  }
  const counts = dir
    ? await sharedCounts({ cwd, dir, lint, pollMs })
    : await lint({ cwd, ruleIds: ids, typeInformation: false });
  return Object.fromEntries(ids.map((id) => [id, counts[id] ?? {}]));
}
