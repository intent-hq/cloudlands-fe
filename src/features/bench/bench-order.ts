type Rank = { waiting: boolean; sent: number; created?: number };

export function compareBenchRows(a: Rank, b: Rank) {
  return (
    Number(b.waiting) - Number(a.waiting) || b.sent - a.sent || (b.created ?? 0) - (a.created ?? 0)
  );
}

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
