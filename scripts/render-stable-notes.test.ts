// @verify-changed-triggers: scripts/render-stable-notes.mjs, .github/workflows/release-stable.yml
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  DEFAULT_MAX_CHARS,
  GITHUB_RELEASE_BODY_LIMIT,
  extractHighlights,
  renderStableNotes,
  versionNotesUrl,
} from './render-stable-notes.mjs';

const SCRIPT = join(__dirname, 'render-stable-notes.mjs');
const WORKFLOW = join(__dirname, '..', '.github', 'workflows', 'release-stable.yml');

function versionBody(version: string, extraBullets = 0): string {
  const filler = Array.from(
    { length: extraBullets },
    (_, i) =>
      `- internal change ${i} for ${version} ([#${i}](https://github.com/intent-hq/cloudlands-fe/pull/${i}))`,
  ).join('\n');
  return [
    `Intent v${version}`,
    '',
    '## Desktop app (cloudlands-fe)',
    '',
    '### Features',
    '',
    `- feature one in ${version}`,
    `- feature two in ${version}`,
    '',
    '### Bug Fixes',
    '',
    `- fix one in ${version}`,
    '',
    '### Other',
    '',
    filler,
    '',
  ].join('\n');
}

/** Newest first, like range-versions.txt. */
function versionRange(count: number, extraBullets = 0) {
  return Array.from({ length: count }, (_, i) => {
    const version = `2.${500 - i}.0`;
    return { version, body: versionBody(version, extraBullets) };
  });
}

describe('renderStableNotes', () => {
  it('keeps normal notes in full, in the historical layout', () => {
    const versions = versionRange(2);
    const { body, mode } = renderStableNotes({
      notesBase: '2.400.0',
      summary: '# Intent v2.500.0 — stable promotion\n\nPrevious stable: v2.400.0.\n',
      versions,
    });

    expect(mode).toBe('full');
    expect(body).toBe(
      '<!-- notes-base: 2.400.0 -->\n' +
        '# Intent v2.500.0 — stable promotion\n\nPrevious stable: v2.400.0.\n\n---\n\n' +
        `## v2.500.0\n\n${versions[0].body.replace(/\n*$/, '\n')}\n` +
        `## v2.499.0\n\n${versions[1].body.replace(/\n*$/, '\n')}\n`,
    );
  });

  it('omits the marker and summary when absent (first promotion)', () => {
    const { body, mode } = renderStableNotes({ versions: [{ version: '1.0.0', body: 'Hello' }] });
    expect(mode).toBe('full');
    expect(body).toBe('## v1.0.0\n\nHello\n\n');
  });

  it('condenses oversized notes to highlights and links within the limit', () => {
    const versions = versionRange(60, 40);
    const summary = '# Intent v2.500.0 — stable promotion\n\nPrevious stable: v2.440.0.\n';
    const fullLength = versions.reduce((n, v) => n + v.body.length, 0);
    expect(fullLength).toBeGreaterThan(GITHUB_RELEASE_BODY_LIMIT);

    const { body, mode } = renderStableNotes({ notesBase: '2.440.0', summary, versions });

    expect(mode).toBe('condensed');
    expect(body.length).toBeLessThanOrEqual(DEFAULT_MAX_CHARS);
    expect(body.length).toBeLessThan(GITHUB_RELEASE_BODY_LIMIT);
    expect(body.startsWith('<!-- notes-base: 2.440.0 -->\n')).toBe(true);
    expect(body).toContain(summary.trim());
    for (const { version } of versions) {
      expect(body).toContain(`## v${version}\n`);
      expect(body).toContain(`[Full notes for v${version}](${versionNotesUrl(version)})`);
      expect(body).toContain(`- feature one in ${version}`);
      expect(body).toContain(`- fix one in ${version}`);
    }
    expect(body).not.toContain('internal change');
  });

  it('trims highlights and an oversized summary to fit a tight budget', () => {
    const versions = versionRange(30, 40);
    const summary = `# Summary\n\n${'- consolidated intentd change\n'.repeat(5000)}`;
    const { body, mode } = renderStableNotes({
      notesBase: '2.470.0',
      summary,
      versions,
      maxChars: 8000,
    });

    expect(mode).toBe('condensed');
    expect(body.length).toBeLessThanOrEqual(8000);
    expect(body.startsWith('<!-- notes-base: 2.470.0 -->\n')).toBe(true);
    expect(body).toContain('_Summary truncated to fit the release size limit._');
    for (const { version } of versions) {
      expect(body).toContain(`[Full notes for v${version}](${versionNotesUrl(version)})`);
    }
    // The newest release keeps its highlights first.
    expect(body).toContain('- feature one in 2.500.0');
  });

  it('falls back to a bounded link list when headings alone do not fit', () => {
    const versions = versionRange(400, 0);
    const { body, mode } = renderStableNotes({ notesBase: '2.0.0', versions, maxChars: 4000 });

    expect(mode).toBe('links');
    expect(body.length).toBeLessThanOrEqual(4000);
    expect(body.startsWith('<!-- notes-base: 2.0.0 -->\n')).toBe(true);
    expect(body).toContain(`- [v2.500.0](${versionNotesUrl('2.500.0')})`);
    expect(body).toMatch(
      /older releases: \[all releases\]\(https:\/\/github\.com\/intent-hq\/cloudlands-releases\/releases\)\n$/,
    );
  });

  it('counts non-ASCII bodies conservatively', () => {
    const versions = versionRange(40, 0).map((v) => ({
      ...v,
      body: `${v.body}${'🚀 '.repeat(2000)}`,
    }));
    const { body } = renderStableNotes({ notesBase: '2.400.0', versions });
    expect(body.length).toBeLessThanOrEqual(DEFAULT_MAX_CHARS);
    expect([...body].length).toBeLessThan(GITHUB_RELEASE_BODY_LIMIT);
  });
});

describe('extractHighlights', () => {
  it('prefers Features, then Bug Fixes, ignoring other sections and nested bullets', () => {
    const body = [
      '### Other',
      '- other',
      '### Bug Fixes',
      '- fix',
      '### Features',
      '- feat',
      '  - nested',
      '* starred feat',
    ].join('\n');
    expect(extractHighlights(body)).toEqual(['- feat', '- starred feat', '- fix']);
  });
});

describe('render-stable-notes CLI', () => {
  it('renders from a versions file and bodies directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'render-stable-notes-'));
    try {
      const versions = versionRange(80, 40);
      mkdirSync(join(dir, 'bodies'));
      for (const v of versions) writeFileSync(join(dir, 'bodies', `${v.version}.md`), v.body);
      writeFileSync(join(dir, 'versions.txt'), `${versions.map((v) => v.version).join('\n')}\n`);
      const out = join(dir, 'notes.md');

      const stdout = execFileSync(
        process.execPath,
        [
          SCRIPT,
          '--versions-file',
          join(dir, 'versions.txt'),
          '--bodies-dir',
          join(dir, 'bodies'),
          '--summary',
          join(dir, 'missing-summary.md'),
          '--notes-base',
          '2.420.0',
          '--out',
          out,
        ],
        { encoding: 'utf8' },
      );

      const body = readFileSync(out, 'utf8');
      expect(stdout).toContain('Rendered condensed stable notes');
      expect(body.length).toBeLessThan(GITHUB_RELEASE_BODY_LIMIT);
      expect(body.startsWith('<!-- notes-base: 2.420.0 -->\n')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('release-stable.yml notes wiring', () => {
  const workflow = readFileSync(WORKFLOW, 'utf8');

  it('stages the renderer from the workflow ref before the promoted-tag checkout', () => {
    const stage = workflow.indexOf(
      'cp .release-tools/scripts/render-stable-notes.mjs "$RUNNER_TEMP/render-stable-notes.mjs"',
    );
    const tagCheckout = workflow.indexOf('ref: refs/tags/v${{ inputs.version }}');
    expect(stage).toBeGreaterThan(-1);
    expect(tagCheckout).toBeGreaterThan(stage);
  });

  it('publishes the rendered body rather than a raw concatenation', () => {
    expect(workflow).toContain('node "$RUNNER_TEMP/render-stable-notes.mjs" "${ARGS[@]}"');
    expect(workflow).toContain('--notes-file "$RUNNER_TEMP/aggregated-notes.md"');
    expect(workflow).not.toMatch(/echo "<!-- notes-base:/);
  });
});
