/**
 * One lightweight user-message index item (`agent.listUserMessages`, §5.5).
 * `preview` is the daemon-extracted plain text of the message,
 * server-truncated (default 300 chars); `metadata` carries the persisted
 * `messageMetadata` classification fields (`type`, `source`, `fromAgentId`,
 * `fromPrincipalId`, `queueInfo` timing) when present (omitted when absent,
 * never null) so callers can keep filtering automated rows. Older daemons
 * sent the whole metadata object; the same fields read the same way.
 */
export interface UserMessageIndexItem {
  id: string;
  preview: string;
  createdAt: string;
  metadata?: Record<string, unknown>;
}

/**
 * Result of `agents.listUserMessages`. Failures are typed instead of thrown
 * so the navigator can silently degrade to its tail-derived items:
 * `unsupported: true` marks a daemon that predates the method (-32601
 * Method not found); any other transport/daemon failure keeps
 * `unsupported: false`.
 */
export type UserMessageIndexResult =
  | {
      ok: true;
      items: UserMessageIndexItem[];
      total: number;
      /**
       * The opaque cursor for the next older page, `null` once none remain.
       * Current daemons page every read; absent only from daemons that
       * predate default paging (which return the whole index unless `limit`
       * or `nextToken` is sent), so absent means "complete".
       */
      nextToken?: string | null;
    }
  | { ok: false; unsupported: boolean; error: string };

/** Optional newest-first paging for `agents.listUserMessages` (§5.5). */
export interface UserMessageIndexPageOptions {
  /** Newest rows per page (daemon-clamped into [1, 500]). */
  limit?: number;
  /** Cursor from a previous page's `nextToken`, passed back verbatim. */
  nextToken?: string;
}
