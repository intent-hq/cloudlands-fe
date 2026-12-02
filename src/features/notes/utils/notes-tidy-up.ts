import { m } from '$shared/paraglide/messages.js';
import type { Note } from '$shared/types';

/** Above this many characters the rich editor shows a note as plain text. */
export const RICH_EDITOR_MAX_NOTE_CHARS = 200 * 1024;

/** From this size the top-level note offers the tidy-up agent. */
export const SPEC_TIDY_UP_WARNING_CHARS = RICH_EDITOR_MAX_NOTE_CHARS / 2;

export function toKb(size: number): number {
  return Math.round(size / 1024);
}

/** Full size of a note, whichever read shape the store holds; undefined when unknown. */
export function noteSize(
  note: Pick<Note, 'content' | 'contentLength' | 'contentTruncated' | 'contentBytes'> | undefined,
): number | undefined {
  if (!note) return undefined;
  if (note.contentTruncated && typeof note.contentBytes === 'number') return note.contentBytes;
  if (note.content) return note.content.length;
  return typeof note.contentLength === 'number' ? note.contentLength : undefined;
}

export function formatNotesTidyUpAgentName(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const startedAt = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return m.workspace_notesTidyUp_agentName({ startedAt });
}

// Agent-facing prompt, kept in English.
export function buildNotesTidyUpPrompt({
  agentName,
  title,
  size,
}: {
  agentName: string;
  title: string;
  size?: number;
}): string {
  const limitKb = toKb(RICH_EDITOR_MAX_NOTE_CHARS);
  // i18n-ignore
  let sizeLine = `Above ${limitKb} KB, the app shows the top-level note "${title}" only as plain text.`;
  if (size !== undefined) {
    // i18n-ignore
    sizeLine = `The top-level note "${title}" is ${toKb(size)} KB. Above ${limitKb} KB, the app shows it only as plain text.`;
  }
  // i18n-ignore
  return `Tidy up the notes in this workspace.

${sizeLine}

0. Your name is "${agentName}". Do not rename yourself.
1. Analyze. Do not change anything yet.
   1. Read the top-level note: ws.note.read("spec").
   2. List all notes and task notes, with their status.
   3. List the agents (ws.agent.list(true)). Read each one's summary to find which work is done, in progress, or abandoned.
   4. For each note, decide: keep, merge into the top-level note, or delete.
      A note is obsolete when its work is complete, another note replaces it,
      or it no longer relates to the workspace goal.
   5. In the top-level note, find stale sections, duplicate text, finished
      checklists, long progress logs, and content that belongs in its own note.
2. If nothing needs to change, tell me, then go to step 6.
3. Ask me before you change anything. Use ws.app.question.ask, one question per decision:
   1. Delete obsolete notes: list each note with a one-line reason, and let me select which ones to delete.
   2. Rewrite the top-level note: summarize what you will remove, merge, or move.
      If the note is no longer a spec (for example, it is now a report, a runbook,
      or a research log), propose a new title.
   If ws.app.question.ask is unavailable, ask the same questions in chat.
   Then end your turn and wait for my answers.
4. Do only what I approve.
   - Never delete a note that has a running agent, a task note that is not
     complete or cancelled, or a note that a kept note links to.
   - Rewrite in proper Markdown, in Simplified Technical English (ASD-STE100):
     short sentences, active voice, one instruction per sentence, numbered and
     nested lists, and tables where they help.
   - Keep all decisions, open questions, task links (intent:// links and
     @@@task blocks), and links to PRs and issues. Remove progress logs and duplicate text.
   - Use ws.note.setContent("spec", ...) for the rewrite, and
     ws.note.updateMetadata for a new title.
5. Tell me in plain language what you changed: the notes you deleted, the new
   size of the top-level note, and its new title if it changed.
6. When you are done, retire yourself: ws.agent.retire("Notes tidy-up complete").
   This is your last action. Nothing runs after it, so report first.
   If I decline every change, retire after you confirm that.
   If the retire call is unavailable or refused, end your turn.`;
}
