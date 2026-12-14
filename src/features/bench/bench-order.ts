export function orderedBenchGroups(saved: string[], keys: string[]) {
  const visible = new Set(keys);
  return [...new Set(['pinned', ...saved, ...keys])].filter((key) => visible.has(key));
}

export function moveBenchGroup(
  saved: string[],
  keys: string[],
  from: string,
  to: string,
  after: boolean,
) {
  if (
    from === to ||
    from === 'pinned' ||
    to === 'pinned' ||
    !keys.includes(from) ||
    !keys.includes(to)
  )
    return saved;
  const next = [...new Set([...saved, ...keys])].filter((key) => key !== from && key !== 'pinned');
  next.splice(next.indexOf(to) + Number(after), 0, from);
  return next;
}

type Rank = { waiting: boolean; sent: number; created?: number };

export function compareBenchRows(a: Rank, b: Rank) {
  return (
    Number(b.waiting) - Number(a.waiting) || b.sent - a.sent || (b.created ?? 0) - (a.created ?? 0)
  );
}

/** @internal Retained for the unread ordering compatibility suite. */
export function createUnreadOrder() {
  let scope: string | null = null;
  let positions = new Map<string, number>();
  return function order<T extends Rank & { connection: string; id: string }>(
    rows: T[],
    current: string | null,
  ): T[] {
    if (current !== scope) positions.clear();
    scope = current;
    if (current === null) return [];
    const ranked = rows.map((row) => {
      const key = JSON.stringify([row.connection, row.id]);
      return { key, row, position: positions.get(key) ?? positions.size };
    });
    ranked.sort((a, b) => a.position - b.position || compareBenchRows(a.row, b.row));
    positions = new Map(ranked.map(({ key }, index) => [key, index]));
    return ranked.map(({ row }) => row);
  };
}

export function createBenchOrder() {
  let workspace: string | undefined;
  const ranks = new Map<string, Rank & { index: number }>();
  function order<T extends Rank & { connection: string; id: string; manualPosition?: number }>(
    rows: T[],
    current: string,
  ) {
    if (current !== workspace) {
      ranks.clear();
      workspace = current;
    }
    return rows
      .map((row) => {
        const key = JSON.stringify([row.connection, row.id]);
        const rank = ranks.get(key) ?? {
          waiting: row.waiting,
          sent: row.sent,
          created: row.created,
          index: ranks.size,
        };
        if (!rank.sent && row.waiting === rank.waiting) rank.sent = row.sent;
        ranks.set(key, rank);
        return { row, rank };
      })
      .sort(
        (a, b) =>
          Number(b.rank.waiting) - Number(a.rank.waiting) ||
          (a.row.manualPosition ?? Number.MAX_SAFE_INTEGER) -
            (b.row.manualPosition ?? Number.MAX_SAFE_INTEGER) ||
          compareBenchRows(a.rank, b.rank) ||
          a.rank.index - b.rank.index,
      )
      .map((item) => item.row);
  }
  return Object.assign(order, {
    waitingGroup(row: { connection: string; id: string }) {
      return ranks.get(JSON.stringify([row.connection, row.id]))?.waiting;
    },
  });
}

// Cache identities only. Keep live badges and never retain a disconnected host's data.
export function createBenchListGuard() {
  let keys: string[] = [];
  return function visible<T extends { connection: string; id: string }>(
    rows: T[],
    interacting: boolean,
  ) {
    const key = (row: T) => JSON.stringify([row.connection, row.id]);
    if (!interacting || !keys.length) {
      keys = rows.map(key);
      return rows;
    }
    const live = new Map(rows.map((row) => [key(row), row]));
    keys = keys.filter((id) => live.has(id));
    if (!keys.length) keys = rows.map(key);
    return keys.map((id) => live.get(id)).filter((row): row is T => row !== undefined);
  };
}
