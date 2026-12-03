import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The `provide` key for the per-run directory ratchet-lint.js reads. */
export const RATCHET_LINT_DIR_KEY = 'eslintRatchetLintDir';

/**
 * Vitest global setup: one directory per run where the ratchet suites share a single
 * lint (see ratchet-lint.js). A watch rerun clears it so the tree is linted again.
 */
export default function setup(project) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-ratchet-'));
  const clear = () => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir);
  };
  project.provide(RATCHET_LINT_DIR_KEY, dir);
  project.onTestsRerun(clear);
  return () => fs.rmSync(dir, { recursive: true, force: true });
}
