import { isSpecNote } from '$shared/constants/notes';
import { specDisplayTitle } from '$lib/notes/spec-title';
import type { Note } from '$shared/types';

const MAX_FILE_STEM_LENGTH = 120;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function sanitizeFileStem(raw: string): string {
  const withoutExtension = raw
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/-{2,}/g, '-')
    .trim()
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .replace(/\.(?:md|markdown)$/i, '')
    .replace(/[.\s-]+$/g, '');

  if (!withoutExtension) return '';

  const bounded = withoutExtension.slice(0, MAX_FILE_STEM_LENGTH).replace(/[.\s-]+$/g, '');
  if (!bounded) return '';

  return WINDOWS_RESERVED_NAME_RE.test(bounded) ? `${bounded}-note` : bounded;
}

/** Build a filesystem-safe `.md` filename from a spec or note's title and ID. */
export function buildNoteMarkdownFileName(note: Pick<Note, 'id' | 'title'>): string {
  const displayTitle = isSpecNote(note.id) ? specDisplayTitle(note.title) : (note.title ?? '');
  const fromTitle = sanitizeFileStem(displayTitle);
  if (fromTitle) return `${fromTitle}.md`;

  const fallback = isSpecNote(note.id) ? 'spec' : sanitizeFileStem(note.id) || 'note';
  return `${fallback}.md`;
}

/** Trigger a UTF-8 Markdown file download in browser builds without a native save dialog. */
export function triggerBrowserMarkdownDownload(content: string, fileName: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(url);
  }
}
