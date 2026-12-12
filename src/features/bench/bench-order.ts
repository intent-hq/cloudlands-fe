type Rank = { waiting: boolean; sent: number; created?: number };

export function compareBenchRows(a: Rank, b: Rank) {
  return (
    Number(b.waiting) - Number(a.waiting) || b.sent - a.sent || (b.created ?? 0) - (a.created ?? 0)
  );
}

export function createBenchOrder() {
  let workspace: string | undefined;
  const ranks = new Map<string, Rank & { index: number }>();
  return function order<T extends Rank & { connection: string; id: string }>(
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
      .sort((a, b) => compareBenchRows(a.rank, b.rank) || a.rank.index - b.rank.index)
      .map((item) => item.row);
  };
}
