/** Wire `period` mode for `stats.getUsage`. */
export type UsageStatsPeriod = '24h' | 'month' | 'year';

/**
 * The separate token counters for one `stats.getUsage` aggregation cell —
 * five disjoint buckets since intentd 0.8.20 (§5.23 / §5.36).
 */
export interface UsageTokenTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /**
   * Reasoning ("thought") tokens — a counter disjoint from `outputTokens`,
   * **omitted when zero or unreported** (§5.23), so an absent field means no
   * provider reported reasoning tokens.
   */
  thoughtTokens?: number;
}

/** Per-model rollup row (sorted desc by total tokens by the daemon). */
export interface UsageModelStats extends UsageTokenTotals {
  model: string;
  runs: number;
}

/** Per-provider rollup row (raw provider id; sorted desc by total tokens by the daemon). */
export interface UsageProviderStats extends UsageTokenTotals {
  provider: string;
  runs: number;
}

/** One of the 24 `byHourOfDay` cells (`hour` is the local-time hour label). */
export interface UsageHourStats extends UsageTokenTotals {
  hour: number;
}

/** One of the 12 `byMonth` cells (`month` is 1-based). */
export interface UsageMonthStats extends UsageTokenTotals {
  month: number;
}

/** One `byDay` cell: a local calendar day with any recorded activity. */
export interface UsageDayStats extends UsageTokenTotals {
  /** Local date, "YYYY-MM-DD". */
  date: string;
  runs: number;
}

/**
 * `stats.getUsage` result — aggregated usage for one period. The activity
 * fields (`toolCalls` … `activityTrackedSince`) are optional: an older daemon
 * omits them, which means "unknown", not zero.
 */
export interface UsageStatsResult {
  totals: UsageTokenTotals;
  runs: number;
  sessions: number;
  longestRunMs: number;
  linesAdded: number;
  linesDeleted: number;
  /** Tool calls that reached a terminal status. */
  toolCalls?: number;
  /** The subset of `toolCalls` that ended in an error. */
  toolCallsFailed?: number;
  /** Sum of completed-turn durations (agent time, not wall-clock time). */
  totalRunMs?: number;
  /** The subset of `sessions` created with a parent agent. */
  subAgentSessions?: number;
  /** Local days with activity, ascending; empty for 24h. */
  byDay?: UsageDayStats[];
  /** Local "YYYY-MM-DD" the activity counters started recording, or null. */
  activityTrackedSince?: string | null;
  byModel: UsageModelStats[];
  byProvider: UsageProviderStats[];
  byHourOfDay: UsageHourStats[];
  byMonth: UsageMonthStats[];
  /** Periods with any data at all (computed over ALL rows, not the request). */
  availablePeriods: { months: string[]; years: string[] };
}

/** `stats.getUsage` parameters; `key` is required for month/year and omitted for 24h. */
export interface MachineUsageParams {
  period: UsageStatsPeriod;
  key?: string;
  tzOffsetMinutes: number;
}

/** One saved machine's usage, read from its own daemon. */
export interface MachineUsageReading {
  /**
   * The daemon's normalized certificate fingerprint. The same computer saved
   * both as local and as a remote has one fingerprint.
   */
  fingerprint: string | null;
  usage: UsageStatsResult;
}
