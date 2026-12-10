import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The `provide` key for the per-run directory ratchet-lint.js reads. */
export const RATCHET_LINT_DIR_KEY = 'eslintRatchetLintDir';

/**
 * Vitest global setup: one directory per run where the ratchet suites share a single
 * lint (see ratchet-lint.js). Each watch rerun gets a new directory, so a lint still
 * running from the cancelled run cannot hand its counts to the next one.
 */
export default function setup(project) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-ratchet-'));
  let generation = 0;
  const next = () => {
    for (const entry of fs.readdirSync(root)) {
      fs.rmSync(path.join(root, entry), { recursive: true, force: true });
    }
    generation += 1;
    const dir = path.join(root, String(generation));
    fs.mkdirSync(dir);
    project.provide(RATCHET_LINT_DIR_KEY, dir);
  };
  next();
  project.onTestsRerun(next);
  return () => fs.rmSync(root, { recursive: true, force: true });
}
