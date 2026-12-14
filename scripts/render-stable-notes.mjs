#!/usr/bin/env node
/**
 * Render the rolling stable release body within GitHub's size limit.
 *
 * Release Stable aggregates every versioned release body in the range
 * (notesBase, version] into the `stable` release on intent-hq/cloudlands-releases.
 * GitHub rejects a release body over 125,000 characters with HTTP 422
 * ("body is too long"); a large promotion range failed that way after the
 * stable feeds were already live, which skipped the npm `latest` sync
 * (cloudlands-fe Release Stable runs 43109809771 and 49356699471).
 *
 * The renderer always returns a body within the limit:
 *   1. Full notes, unchanged, when they fit.
 *   2. Otherwise a condensed body: the summary, then every version's heading
 *      and a link to its full versioned notes, with as many highlight bullets
 *      (Features first, then Bug Fixes) as the remaining budget allows,
 *      newest version first.
 *   3. If even the headings and links do not fit, a link list that ends with
 *      a link to the full release list.
 * The notes-base marker always leads the body, so an idempotent re-run can
 * still recover the range base.
 *
 * Dependency-free (node builtins only): the workflow stages it before the
 * promoted-tag checkout replaces the workspace.
 *
 * Usage:
 *   node scripts/render-stable-notes.mjs \
 *     --versions-file range-versions.txt \   # newest first, one X.Y.Z per line
 *     --bodies-dir bodies \                  # <bodies-dir>/<X.Y.Z>.md
 *     [--notes-base 2.0.5] \
 *     [--summary stable-summary.md] \
 *     --out aggregated-notes.md
 */

import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';

/** GitHub's hard limit on a release body, in characters. */
export const GITHUB_RELEASE_BODY_LIMIT = 125_000;

/**
 * Default budget. JavaScript string length counts UTF-16 code units, which is
 * never less than the character count GitHub enforces; the margin absorbs any
 * server-side normalization.
 */
export const DEFAULT_MAX_CHARS = 120_000;

export const RELEASES_REPO_URL = 'https://github.com/intent-hq/cloudlands-releases';

const MAX_HIGHLIGHTS_PER_VERSION = 5;
const HIGHLIGHT_HEADINGS = [/^#{2,4}\s+features\b/i, /^#{2,4}\s+bug fixes\b/i];
const MAX_HIGHLIGHT_CHARS = 300;

export function versionNotesUrl(version) {
  return `${RELEASES_REPO_URL}/releases/tag/v${version}`;
}

export function notesBaseMarker(notesBase) {
  return `<!-- notes-base: ${notesBase} -->`;
}

/**
 * Pick the highlight bullets of one versioned body: top-level bullets under
 * its Features headings, then its Bug Fixes headings, in body order.
 * @param {string} body
 * @param {number} [limit]
 * @returns {string[]}
 */
export function extractHighlights(body, limit = MAX_HIGHLIGHTS_PER_VERSION) {
  const lines = String(body ?? '').split(/\r?\n/);
  const byHeading = HIGHLIGHT_HEADINGS.map(() => []);
  let current = -1;
  for (const line of lines) {
    if (/^#{1,6}\s/.test(line)) {
      current = HIGHLIGHT_HEADINGS.findIndex((re) => re.test(line));
      continue;
    }
    if (current >= 0 && /^[-*]\s+\S/.test(line)) {
      const bullet =
        line.length > MAX_HIGHLIGHT_CHARS ? `${line.slice(0, MAX_HIGHLIGHT_CHARS - 1)}…` : line;
      byHeading[current].push(bullet.replace(/^\*\s+/, '- '));
    }
  }
  return byHeading.flat().slice(0, limit);
}

/**
 * Render the full aggregate exactly as Release Stable always has.
 */
function renderFull({ notesBase, summary, versions }) {
  let out = '';
  if (notesBase) out += `${notesBaseMarker(notesBase)}\n`;
  if (summary) out += `${summary.replace(/\n*$/, '\n')}\n---\n\n`;
  for (const { version, body } of versions) {
    out += `## v${version}\n\n${body.replace(/\n*$/, '\n')}\n`;
  }
  return out;
}

/**
 * Trim the summary at a line boundary to fit `budget`, noting the cut.
 */
function boundSummary(summary, budget) {
  if (!summary || summary.length <= budget) return summary;
  const note = '\n\n_Summary truncated to fit the release size limit._\n';
  const room = budget - note.length;
  if (room <= 0) return '';
  const cut = summary.slice(0, room);
  const lastNewline = cut.lastIndexOf('\n');
  return `${(lastNewline > 0 ? cut.slice(0, lastNewline) : cut).trimEnd()}${note}`;
}

/**
 * @param {{
 *   notesBase?: string | null,
 *   summary?: string | null,
 *   versions: Array<{ version: string, body: string }>,  // newest first
 *   maxChars?: number,
 * }} input
 * @returns {{ body: string, mode: 'full' | 'condensed' | 'links' }}
 */
export function renderStableNotes({
  notesBase = null,
  summary = null,
  versions,
  maxChars = DEFAULT_MAX_CHARS,
}) {
  const normalized = versions.map(({ version, body }) => ({ version, body: String(body ?? '') }));
  const trimmedSummary = summary && summary.trim() ? summary : null;

  const full = renderFull({ notesBase, summary: trimmedSummary, versions: normalized });
  if (full.length <= maxChars) return { body: full, mode: 'full' };

  const marker = notesBase ? `${notesBaseMarker(notesBase)}\n` : '';
  const count = normalized.length;
  const intro =
    `> The full notes for these ${count} releases exceed GitHub's release size limit, ` +
    `so each release below lists its highlights. Follow its link for the full notes.\n\n`;

  // Skeleton: marker, intro, and a heading + full-notes link per version.
  const sections = normalized.map(({ version, body }) => ({
    head: `## v${version}\n\n`,
    link: `[Full notes for v${version}](${versionNotesUrl(version)})\n\n`,
    highlights: extractHighlights(body),
    picked: '',
  }));
  const skeletonLength =
    marker.length + intro.length + sections.reduce((n, s) => n + s.head.length + s.link.length, 0);

  if (skeletonLength <= maxChars) {
    // The summary may take at most half of the budget left after the skeleton.
    const summaryBudget = Math.floor((maxChars - skeletonLength) / 2);
    const boundedSummary = trimmedSummary ? boundSummary(trimmedSummary, summaryBudget - 6) : '';
    const summaryBlock = boundedSummary ? `${boundedSummary.replace(/\n*$/, '\n')}\n---\n\n` : '';
    let remaining = maxChars - skeletonLength - summaryBlock.length;

    // Fill highlights newest first, one bullet per version per pass, so a
    // single long release cannot starve the rest.
    for (let i = 0; i < MAX_HIGHLIGHTS_PER_VERSION; i++) {
      for (const section of sections) {
        const bullet = section.highlights[i];
        if (!bullet) continue;
        const line = `${bullet}\n`;
        const extra = line.length + (section.picked ? 0 : 1); // blank line before the link
        if (extra > remaining) continue;
        section.picked += line;
        remaining -= extra;
      }
    }

    let body = marker + summaryBlock + intro;
    for (const s of sections) {
      body += s.head + (s.picked ? `${s.picked}\n` : '') + s.link;
    }
    return { body, mode: 'condensed' };
  }

  // Last resort: a plain link list, cut off with a link to every release.
  const header =
    `> The notes for these ${count} releases exceed GitHub's release size limit. ` +
    `Each link opens a release's full notes.\n\n`;
  const allReleases = (omitted) =>
    `- …and ${omitted} older releases: [all releases](${RELEASES_REPO_URL}/releases)\n`;
  let body = marker + header;
  for (let i = 0; i < count; i++) {
    const { version } = normalized[i];
    const line = `- [v${version}](${versionNotesUrl(version)})\n`;
    const tail = i + 1 < count ? allReleases(count - i - 1).length : 0;
    if (body.length + line.length + tail > maxChars) {
      body += allReleases(count - i);
      break;
    }
    body += line;
  }
  return { body, mode: 'links' };
}

function parseArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const value = argv[i + 1];
      if (value !== undefined && !value.startsWith('--')) {
        parsed[arg.slice(2)] = value;
        i++;
      }
    }
  }
  return parsed;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  for (const key of ['versions-file', 'bodies-dir', 'out']) {
    if (!args[key]) {
      console.error(`Missing required argument: --${key}`);
      process.exit(1);
    }
  }
  const versionList = readFileSync(args['versions-file'], 'utf8')
    .split(/\r?\n/)
    .map((v) => v.trim())
    .filter(Boolean);
  if (versionList.length === 0) {
    console.error('No versions to render');
    process.exit(1);
  }
  const versions = versionList.map((version) => {
    const file = join(args['bodies-dir'], `${version}.md`);
    return { version, body: existsSync(file) ? readFileSync(file, 'utf8') : '' };
  });
  const summary =
    args.summary && existsSync(args.summary) ? readFileSync(args.summary, 'utf8') : null;
  const maxChars = args['max-chars'] ? Number(args['max-chars']) : DEFAULT_MAX_CHARS;
  if (!Number.isInteger(maxChars) || maxChars <= 0 || maxChars > GITHUB_RELEASE_BODY_LIMIT) {
    console.error(`Invalid --max-chars "${args['max-chars']}"`);
    process.exit(1);
  }

  const { body, mode } = renderStableNotes({
    notesBase: args['notes-base'] || null,
    summary,
    versions,
    maxChars,
  });
  writeFileSync(args.out, body);
  console.log(
    `Rendered ${mode} stable notes: ${body.length} characters for ${versions.length} versions`,
  );
  if (mode !== 'full') {
    console.log(
      `::warning::Full stable notes exceed ${maxChars} characters - published ${mode} notes with links`,
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
