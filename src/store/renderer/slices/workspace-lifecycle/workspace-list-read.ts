/**
 * Admission context of the workspace list read in flight, or null. The read
 * journals entity upserts and rebuilds the list from them, so writers that
 * would otherwise skip an unchanged row must dispatch it while this is set.
 */
let context: string | null = null;

export const workspaceListRead = {
  current: (): string | null => context,
  begin(next: string | null): void {
    context = next;
  },
  end(previous: string | null): void {
    if (context === previous) context = null;
  },
};
