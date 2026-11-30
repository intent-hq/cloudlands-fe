/**
 * Copied error reports.
 *
 * Every error text a user can copy is built here, so each report names the
 * release it came from. Production stacks point into minified chunks whose
 * names change per release; `pnpm resolve-stack v<version>` maps them back to
 * source only when the report carries that version.
 */
import { writeTextToClipboard } from '$lib/utils/clipboard';
import { currentBuildInfo, loadBuildInfo, type BuildInfo } from '$lib/utils/build-info';

export { currentBuildInfo, type BuildInfo };

export interface ErrorReportFields {
  message: string;
  stack?: string | null;
  /** Free-form details (often a stack) when the caller cannot tell which. */
  details?: string | null;
  title?: string;
  id?: string;
  time?: string;
}

/** `Intent v2.406.0 (23c8f3aa1)`: the release tag `pnpm resolve-stack` takes, plus the commit. */
export function formatBuildLine(build: BuildInfo): string {
  // i18n-ignore (diagnostic text copied for bug reports)
  return `Intent v${build.version} (${build.commit ?? 'commit unknown'})`;
}

function formatErrorReport(fields: ErrorReportFields, build: BuildInfo): string {
  const lines = [
    formatBuildLine(build),
    '',
    // i18n-ignore (diagnostic text copied for bug reports)
    `Error: ${fields.title ? `${fields.title}: ` : ''}${fields.message}`,
  ];
  if (fields.id) lines.push(`ID: ${fields.id}`);
  if (fields.time) lines.push(`Time: ${fields.time}`);
  if (fields.stack) lines.push('', 'Stack Trace:', fields.stack); // i18n-ignore
  if (fields.details) lines.push('', 'Details:', fields.details); // i18n-ignore
  return lines.join('\n');
}

/** Copy an error report, headed by the app version and build commit. */
export async function copyErrorReport(fields: ErrorReportFields): Promise<void> {
  await writeTextToClipboard(formatErrorReport(fields, await loadBuildInfo()));
}
