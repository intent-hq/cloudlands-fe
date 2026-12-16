// @verify-changed-triggers: src/**, messages/en.json, scripts/check-toast-title-length.mjs, scripts/toast-title-baselines/**, package.json

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BASELINES_DIR,
  MAX_TITLE_CHARS,
  MAX_TITLE_WITH_ACTION_CHARS,
  SCRIPT_PATH,
  UPDATE_COMMAND,
  checkToastTitleLength,
  compareCounts,
  findBaselineGrowth,
  isScannedPath,
  loadBaseline,
  parseArgs,
  parseBaselineEntries,
  readCommittedBaseline,
  readRenames,
  scanFile,
} from './check-toast-title-length.mjs';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function tree(files: Record<string, string | string[]>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'toast-title-')));
  roots.push(root);
  writeFiles(root, files);
  return root;
}

function writeFiles(root: string, files: Record<string, string | string[]>) {
  for (const [file, content] of Object.entries(files)) {
    const absolute = path.join(root, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, Array.isArray(content) ? content.join('\n') : content);
  }
}

const MESSAGES = {
  short_title: 'Saved changes',
  exact_standard: 'a'.repeat(MAX_TITLE_CHARS),
  over_standard: 'a'.repeat(MAX_TITLE_CHARS + 1),
  exact_action: 'b'.repeat(MAX_TITLE_WITH_ACTION_CHARS),
  over_action: 'b'.repeat(MAX_TITLE_WITH_ACTION_CHARS + 1),
  long_warning:
    'A leftover intentd daemon from a previous app session is still running{version}. Restart it to use the bundled version.',
  long_120: 'X'.repeat(120),
};

const scan = (lines: string | string[], filePath = 'src/example.ts', messages = MESSAGES) =>
  scanFile(Array.isArray(lines) ? lines.join('\n') : lines, filePath, messages);

describe('toast title length scanner', () => {
  it('allows short titles across all four notify methods and at exact budget boundaries', () => {
    const result = scan([
      "import { m } from '$shared/paraglide/messages.js';",
      'notify.success(m.short_title());',
      'notify.info(m.exact_standard());',
      'notify.warning(m.exact_action(), { action: { label: "Retry", onClick } });',
      'notify.error("Short literal error");',
      'notify.error({ message: m.short_title(), details: "stack" });',
      'notify.warning(dynamicMessage);',
    ]);
    expect(result).toEqual({ violations: [], parseError: null });
  });

  it('flags long Paraglide titles without description and recommends splitting copy', () => {
    const { violations, parseError } = scan([
      "import { m } from '$shared/paraglide/messages.js';",
      'notify.warning(m.long_warning({ version: "" }));',
      'notify.info(m.over_standard());',
      'notify.success(m.over_standard());',
      'notify.error(m.over_standard());',
    ]);
    expect(parseError).toBeNull();
    expect(violations).toHaveLength(4);
    expect(violations.map((v) => v.method)).toEqual(['warning', 'info', 'success', 'error']);
    expect(violations[0]).toMatchObject({
      line: 2,
      method: 'warning',
      key: 'long_warning',
      length: MESSAGES.long_warning.length,
      budget: MAX_TITLE_CHARS,
      hasDescription: false,
      hasAction: false,
    });
  });

  it('flags long static string literals and notify.error object messages', () => {
    const title120 = 'Z'.repeat(120);
    const { violations } = scan([
      `notify.error('${title120}');`,
      'notify.error({ message: m.long_120(), details: "trace" });',
    ]);
    expect(violations).toHaveLength(2);
    expect(violations[0]).toMatchObject({
      line: 1,
      key: null,
      length: 120,
      budget: MAX_TITLE_CHARS,
      hasDescription: false,
    });
    expect(violations[1]).toMatchObject({
      line: 2,
      key: 'long_120',
      length: 120,
      budget: MAX_TITLE_CHARS,
    });
  });

  it('enforces the tighter header-row budget when an action or cancel button is present', () => {
    const { violations } = scan([
      "import { m } from '$shared/paraglide/messages.js';",
      'notify.warning(m.over_action());',
      'notify.warning(m.over_action(), { action: { label: "Fix", onClick } });',
      'notify.info(m.over_action(), { cancel: { label: "Dismiss", onClick } });',
      'notify.error(m.over_action(), { ...(canFix ? { action: { label: "Fix", onClick } } : {}) });',
      'notify.warning(m.over_action(), withToastCountdown({ action: { label: "Undo", onClick } }));',
    ]);
    expect(violations.map((v) => [v.line, v.budget, v.hasAction])).toEqual([
      [3, MAX_TITLE_WITH_ACTION_CHARS, true],
      [4, MAX_TITLE_WITH_ACTION_CHARS, true],
      [5, MAX_TITLE_WITH_ACTION_CHARS, true],
      [6, MAX_TITLE_WITH_ACTION_CHARS, true],
    ]);
  });

  it('tracks whether a non-empty description is provided', () => {
    const { violations } = scan([
      "import { m } from '$shared/paraglide/messages.js';",
      'notify.warning(m.over_standard(), { description: "Details" });',
      'notify.warning(m.over_standard(), { description: undefined });',
      "notify.warning(m.over_standard(), { description: '' });",
    ]);
    expect(violations.map((v) => [v.line, v.hasDescription])).toEqual([
      [2, true],
      [3, false],
      [4, false],
    ]);
  });

  it('inspects saga effects, Function.prototype.call/apply, optional chains, branches, templates, and local bindings', () => {
    const { violations } = scan([
      "import { m as msg } from '$shared/paraglide/messages.js';",
      'function* saga() {',
      '  yield* call(notify.warning, msg.over_standard());',
      '  yield* call([notify, notify.info], msg["over_standard"]());',
      '  yield* call({ context: notify, fn: notify.error }, msg.over_standard());',
      '  yield* fork(notify.success, msg.over_standard());',
      '  yield* apply(notify, notify.warning, [msg.over_action(), { action: { label: "Go", onClick } }]);',
      '}',
      'notify.warning.call(notify, msg.over_standard());',
      'notify.error.apply(notify, [msg.over_standard()]);',
      'notify?.warning(cond ? msg.short_title() : msg.over_standard());',
      'notify.error(err?.message || msg.over_standard());',
      `notify.info(\`Prefix: \${dynamic} ${'w'.repeat(65)}\`);`,
      'function scoped() {',
      '  const title = msg.over_action();',
      '  const opts = { action: { label: "Restart", onClick } };',
      '  notify.warning(title, opts);',
      '}',
      'function shadowed() {',
      '  const title = msg.short_title();',
      '  notify.warning(title);',
      '}',
    ]);
    expect(violations.map((v) => v.line)).toEqual([3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 17]);
  });

  it('scans Svelte script blocks and inline markup handlers with exact line numbers', () => {
    const component = [
      '<script lang="ts">',
      "  import { m } from '$shared/paraglide/messages.js';",
      '  const longTitle = m.over_standard();',
      '  const trigger = () => notify.warning(m.over_standard());',
      '</script>',
      '<button onclick={() => notify.error(longTitle)}>Go</button>',
      '<button onclick={() => notify.info(m.short_title())}>Ok</button>',
      '<Button {...{ onclick: () => notify.info(m.short_title()) }} />',
      '<Button {...{ onclick: () => notify.error(m.over_standard()) }} />',
      '{#snippet btn(onClick = () => notify.info(m.short_title()))}',
      '  <button onclick={onClick}>Ok</button>',
      '{/snippet}',
      '<button onclick={() => notify',
      '  .warning(m.over_standard())}>Multi</button>',
    ];
    const { violations, parseError } = scan(component, 'src/Component.svelte');
    expect(parseError).toBeNull();
    expect(violations.map((v) => [v.line, v.method, v.key])).toEqual([
      [4, 'warning', 'over_standard'],
      [6, 'error', 'over_standard'],
      [9, 'error', 'over_standard'],
      [13, 'warning', 'over_standard'],
    ]);
  });

  it('does not treat the left operand of && as a toast title candidate', () => {
    const { violations } = scan([
      "import { m } from '$shared/paraglide/messages.js';",
      'const detail = m.long_warning();',
      "notify.info(`Done${detail && ' (details)'}`);",
      'notify.warning(detail && m.short_title());',
      'notify.warning(flag && m.over_standard());',
    ]);
    expect(violations.map((v) => [v.line, v.key])).toEqual([[5, 'over_standard']]);
  });

  it('tracks destructured bindings for shadowing and default initializers', () => {
    const { violations } = scan([
      "import { m } from '$shared/paraglide/messages.js';",
      'const title = m.long_warning();',
      'function shadowedParam({ title }: { title: string }) {',
      '  notify.warning(title);',
      '}',
      'function shadowedLocal(obj: { title: string }, arr: string[]) {',
      '  const { title } = obj;',
      '  notify.info(title);',
      '  const [first = m.over_standard()] = arr;',
      '  notify.error(first);',
      '}',
      'function defaultedParam({ title = m.over_standard() }: { title?: string }) {',
      '  notify.warning(title);',
      '}',
    ]);
    expect(violations.map((v) => [v.line, v.key])).toEqual([
      [10, 'over_standard'],
      [13, 'over_standard'],
    ]);
  });

  it('detects aliased notify imports, bracket-accessed calls, and notify.undoable', () => {
    const { violations } = scan([
      "import { notify as notifyService } from '$lib/components/patterns/notify';",
      "import { m } from '$shared/paraglide/messages.js';",
      'notifyService.warning(m.over_standard());',
      'async function dynamicAlias() {',
      "  const { notify: toastLib } = await import('$lib/components/patterns/notify');",
      '  toastLib.error(m.over_standard());',
      '}',
      "notify[count > 0 ? 'success' : 'info'](m.over_standard());",
      'notify.undoable(m.exact_action(), { undoLabel: "Undo", onUndo });',
      'notify.undoable(m.over_action(), { undoLabel: "Undo", onUndo });',
    ]);
    expect(violations.map((v) => [v.line, v.method, v.budget, v.hasAction])).toEqual([
      [3, 'warning', MAX_TITLE_CHARS, false],
      [6, 'error', MAX_TITLE_CHARS, false],
      [8, 'success', MAX_TITLE_CHARS, false],
      [10, 'undoable', MAX_TITLE_WITH_ACTION_CHARS, true],
    ]);
  });

  it('fails closed on syntax errors and skips test, mock, and preview paths', () => {
    expect(scan('notify.warning(m.short_title(', 'src/broken.ts').parseError).not.toBeNull();
    expect(isScannedPath('src/features/foo.ts')).toBe(true);
    expect(isScannedPath('src/features/foo.svelte')).toBe(true);
    expect(isScannedPath('src/features/foo.test.ts')).toBe(false);
    expect(isScannedPath('src/features/__tests__/foo.ts')).toBe(false);
    expect(isScannedPath('src/lib/components/ui/toast/toast-header.preview.svelte')).toBe(false);
    expect(isScannedPath('src/lib/__mocks__/notify.ts')).toBe(false);
  });
});

describe('baseline comparison and shrink-only ratchet', () => {
  it('detects grown and shrunk file counts and validates entry format', () => {
    const baseline = new Map([
      ['src/a.ts', 2],
      ['src/b.ts', 1],
      ['src/c.ts', 1],
    ]);
    const counts = new Map([
      ['src/a.ts', 3],
      ['src/c.ts', 1],
      ['src/new.ts', 1],
    ]);
    expect(compareCounts(baseline, counts)).toEqual({
      grown: [
        { file: 'src/a.ts', allowed: 2, current: 3 },
        { file: 'src/new.ts', allowed: 0, current: 1 },
      ],
      shrunk: [{ file: 'src/b.ts', allowed: 1, current: 0 }],
    });

    expect(() => parseBaselineEntries([['src/a.ts.json', '{"count":0}']], 'x')).toThrow(/count/);
    expect(() => parseBaselineEntries([['src/a.ts.json', '{"count":1,"extra":1}']], 'x')).toThrow();
    expect(() => parseBaselineEntries([['src/a.ts', '{"count":1}']], 'x')).toThrow(/\.json/);
    expect(parseBaselineEntries([['src/a.ts.json', '{ "count": 2 }\n']], 'x')).toEqual(
      new Map([['src/a.ts', 2]]),
    );
  });

  it('rejects a newly added 120-character title and locks in shrinks via --update-baseline', () => {
    const root = tree({
      'messages/en.json': JSON.stringify(MESSAGES),
      'src/existing.ts': [
        "import { m } from '$shared/paraglide/messages.js';",
        'notify.warning(m.long_warning());',
      ],
      'src/clean.ts': [
        "import { m } from '$shared/paraglide/messages.js';",
        'notify.success(m.short_title());',
      ],
    });

    // Initial check fails until baselined.
    const initial = checkToastTitleLength({ root });
    expect(initial.ok).toBe(false);
    expect(initial.lines.join('\n')).toContain('src/existing.ts: 1 oversized toast title(s)');
    expect(initial.lines.join('\n')).toContain(
      'split into a short title and `{ description: ... }`',
    );

    // Establish baseline -> passes.
    expect(checkToastTitleLength({ root, update: true }).ok).toBe(true);
    expect(loadBaseline(root)).toEqual(new Map([['src/existing.ts', 1]]));
    expect(checkToastTitleLength({ root }).ok).toBe(true);

    // Adding a new 120-character title is rejected immediately.
    writeFiles(root, {
      'src/clean.ts': `notify.warning('${'L'.repeat(120)}');\n`,
    });
    const regressed = checkToastTitleLength({ root });
    expect(regressed.ok).toBe(false);
    expect(regressed.lines.join('\n')).toContain('src/clean.ts: 1 oversized toast title(s)');
    expect(regressed.lines.join('\n')).toContain('120 chars > 65-char budget');

    // Revert clean.ts and fix existing.ts -> fails until baseline shrinks.
    writeFiles(root, {
      'src/clean.ts': "notify.success('Done');\n",
      'src/existing.ts': [
        "import { m } from '$shared/paraglide/messages.js';",
        'notify.warning(m.short_title(), { description: m.long_warning() });',
      ],
    });
    const fixed = checkToastTitleLength({ root });
    expect(fixed.ok).toBe(false);
    expect(fixed.lines.join('\n')).toMatch(/src\/existing\.ts: 1 -> 0[\s\S]*--update-baseline/);

    // Lock in the shrink -> baseline file is deleted and check passes.
    expect(checkToastTitleLength({ root, update: true }).ok).toBe(true);
    expect(loadBaseline(root)).toEqual(new Map());
    expect(checkToastTitleLength({ root }).ok).toBe(true);
  });

  it('passes with a removal hint when a baseline entry names a deleted file', () => {
    const root = tree({
      'messages/en.json': JSON.stringify(MESSAGES),
      'src/clean.ts': "notify.info('Ok');\n",
      [`${BASELINES_DIR}/src/deleted.ts.json`]: '{ "count": 1 }\n',
    });
    const result = checkToastTitleLength({ root });
    expect(result.ok).toBe(true);
    expect(result.lines.join('\n')).toContain(`${BASELINES_DIR}/src/deleted.ts.json`);
  });

  it('allows initial baseline creation before the script existed and forbids growth afterwards', () => {
    const git = (root: string, ...args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

    const root = tree({ 'README.md': 'init\n' });
    git(root, 'init', '-q');
    git(root, 'add', '-A');
    git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
    const beforeScript = git(root, 'rev-parse', 'HEAD');

    writeFiles(root, {
      [SCRIPT_PATH]: '// check\n',
      'src/old.ts': 'export const value = 1;\n'.repeat(20),
      [`${BASELINES_DIR}/src/old.ts.json`]: '{ "count": 2 }\n',
    });
    git(root, 'add', '-A');
    git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'add check');

    expect(readCommittedBaseline(root, beforeScript)).toBeNull();
    expect(findBaselineGrowth(null, new Map([['src/old.ts', 2]]))).toEqual([]);

    const committed = readCommittedBaseline(root, 'HEAD');
    expect(committed).toEqual(new Map([['src/old.ts', 2]]));
    expect(findBaselineGrowth(committed, new Map([['src/old.ts', 3]]))).toEqual([
      { file: 'src/old.ts', allowed: 2, current: 3 },
    ]);
    expect(findBaselineGrowth(committed, new Map([['src/old.ts', 1]]))).toEqual([]);

    git(root, 'mv', 'src/old.ts', 'src/new.ts');
    const renames = readRenames(root, 'HEAD');
    expect(renames).toEqual(new Map([['src/old.ts', 'src/new.ts']]));
    expect(findBaselineGrowth(committed, new Map([['src/new.ts', 2]]), renames)).toEqual([]);
    expect(findBaselineGrowth(committed, new Map([['src/new.ts', 3]]), renames)).toEqual([
      { file: 'src/new.ts', allowed: 2, current: 3 },
    ]);
  });
});

describe('CLI arguments and repository wiring', () => {
  it('accepts UPDATE_COMMAND, strips pnpm --, and rejects unknown arguments', () => {
    expect(UPDATE_COMMAND).not.toContain(' -- ');
    const words = UPDATE_COMMAND.split(' ');
    expect(parseArgs(words.slice(words.indexOf('lint:toast-title-length') + 1))).toEqual({
      update: true,
    });
    expect(parseArgs(['--', '--update-baseline'])).toEqual({ update: true });
    expect(() => parseArgs(['--', '--bogus'])).toThrow('Unknown argument: --bogus');
  });

  it('is wired into lint:architecture in package.json', () => {
    const scripts = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts;
    expect(scripts['lint:toast-title-length']).toBe(`node ${SCRIPT_PATH}`);
    expect(scripts['lint:architecture']).toContain('pnpm-run.mjs lint:toast-title-length');
  });

  it('passes on the repository with zero new oversized toast titles', () => {
    const result = checkToastTitleLength({ root: process.cwd() });
    expect(result.ok, result.lines.join('\n')).toBe(true);
    expect(result.unreadable).toEqual([]);
  });

  it('keeps no baseline entry for a deleted source file', () => {
    const stale = [...loadBaseline(process.cwd()).keys()]
      .filter((file) => !fs.existsSync(file))
      .map((file) => `${BASELINES_DIR}/${file}.json`);
    expect(stale, 'delete stale toast-title baseline files').toEqual([]);
  });

  // CI sets LINT_BASELINE_BASE_REF to the PR or merge-group base; locally HEAD.
  it('only shrinks the baseline against the comparison revision', () => {
    const ref = process.env.LINT_BASELINE_BASE_REF || 'HEAD';
    const committed = readCommittedBaseline(process.cwd(), ref);
    const renames = readRenames(process.cwd(), ref);
    expect(findBaselineGrowth(committed, loadBaseline(process.cwd()), renames)).toEqual([]);
  });
});
