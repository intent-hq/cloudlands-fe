type Rank = { waiting: boolean; sent: number };

export function compareBenchRows(a: Rank, b: Rank) {
  return Number(b.waiting) - Number(a.waiting) || b.sent - a.sent;
}
