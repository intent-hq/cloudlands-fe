/**
 * The reason a `workspace.retire` refusal gives, as a sentence, or `null` for
 * any other failure. The daemon refuses a standalone checkout's purge with
 * `-32602` and the message `invalid input: workspace <id> cannot be
 * retired[ yet]: <reason>` (intentd `retire.rs`: `refuse_standalone_work`,
 * `remote_holds_message`); the `invalid input: ` prefix is the router's.
 */
export function purgeRefusalReason(error: string | undefined): string | null {
  const match =
    /^(?:invalid (?:input|params): )?workspace \S+ cannot be retired(?: yet)?: ([\s\S]+)$/.exec(
      error ?? '',
    );
  const reason = match?.[1]?.trim();
  if (!reason) return null;
  const sentence = reason.charAt(0).toUpperCase() + reason.slice(1);
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}
