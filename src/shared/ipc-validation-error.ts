const PREFIX = 'Invalid request for IPC channel';
const MAX_LISTED_ISSUES = 5;

/** One schema failure: the dotted field path and its schema message. */
interface IpcValidationIssue {
  path: string;
  message: string;
}

/**
 * The message main's validated IPC handlers throw for a malformed request.
 * Electron sends only the message to the window, so it names the channel and
 * the failing paths but never input values.
 */
export function ipcValidationMessage(channel: string, issues: IpcValidationIssue[]): string {
  const listed = issues
    .slice(0, MAX_LISTED_ISSUES)
    .map((issue) => `${issue.path || '(root)'}: ${issue.message}`);
  if (issues.length > MAX_LISTED_ISSUES)
    listed.push(`(+${issues.length - MAX_LISTED_ISSUES} more)`);
  // i18n-ignore (developer diagnostic error; schema messages are not localized)
  return `${PREFIX} '${channel}': ${listed.join('; ')}`;
}

/** Whether `error` is main (or its browser-build mirror) rejecting a malformed request. */
export function isIpcValidationError(error: unknown): boolean {
  return error instanceof Error && error.message.includes(`${PREFIX} '`);
}
