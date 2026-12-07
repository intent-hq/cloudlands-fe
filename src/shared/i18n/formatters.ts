/**
 * Locale-aware formatting core — the single implementation behind all
 * date/time/number formatting in the app. Pure and cross-process safe: the
 * active locale is injected via `createFormatters(getLocale)`, so the renderer
 * binds it to the i18n locale service while tests (and the main process) can
 * pin any locale explicitly.
 *
 * Absolute dates/times and numbers use cached `Intl.DateTimeFormat` /
 * `Intl.NumberFormat` instances; relative times use `Intl.RelativeTimeFormat`;
 * "3 days ago"-style distances and pattern formatting wrap date-fns v4, whose
 * locale data is loaded on demand via `loadDateFnsLocale()` (the base `en`
 * needs no data — it is date-fns' default).
 */
import {
  format as dateFnsFormat,
  formatDistanceToNow as dateFnsFormatDistanceToNow,
  type Locale as DateFnsLocale,
} from 'date-fns';

// ── Intl instance caches ────────────────────────────────────────────────────

const numberFormats = new Map<string, Intl.NumberFormat>();
const dateTimeFormats = new Map<string, Intl.DateTimeFormat>();
const relativeTimeFormats = new Map<string, Intl.RelativeTimeFormat>();

function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let cached = numberFormats.get(key);
  if (!cached) {
    cached = new Intl.NumberFormat(locale, options);
    numberFormats.set(key, cached);
  }
  return cached;
}

function dateTimeFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let cached = dateTimeFormats.get(key);
  if (!cached) {
    cached = new Intl.DateTimeFormat(locale, options);
    dateTimeFormats.set(key, cached);
  }
  return cached;
}

function relativeTimeFormat(
  locale: string,
  options: Intl.RelativeTimeFormatOptions,
): Intl.RelativeTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let cached = relativeTimeFormats.get(key);
  if (!cached) {
    cached = new Intl.RelativeTimeFormat(locale, options);
    relativeTimeFormats.set(key, cached);
  }
  return cached;
}

// ── date-fns dynamic locale loading ─────────────────────────────────────────

const dateFnsLocales = new Map<string, DateFnsLocale | undefined>();

/**
 * Load the date-fns locale data for a BCP-47 tag into the registry.
 * `en` (date-fns' default) is a no-op. The full locale index is imported
 * lazily as one chunk, so no per-locale loader map has to be maintained —
 * any catalog locale date-fns ships works automatically.
 */
export async function loadDateFnsLocale(tag: string): Promise<void> {
  if (tag === 'en' || dateFnsLocales.has(tag)) return;
  const index = (await import('date-fns/locale')) as Record<string, unknown>;
  const [language] = tag.split('-');
  const candidates = [tag.replace(/-/g, ''), language];
  const found = candidates
    .map((key) => index[key])
    .find((entry): entry is DateFnsLocale => entry != null && typeof entry === 'object');
  dateFnsLocales.set(tag, found);
}

/** Loaded date-fns locale for `tag`, or undefined (→ date-fns default enUS). */
function getDateFnsLocale(tag: string): DateFnsLocale | undefined {
  return dateFnsLocales.get(tag);
}

// ── Helpers ─────────────────────────────────────────────────────────────────

export type DateInput = Date | string | number;

function toDate(input: DateInput): Date | null {
  const date = input instanceof Date ? input : new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}

type RelativeUnit = 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';

/**
 * Pick the natural unit for a signed offset (negative = past). Mirrors the
 * thresholds the app has always used: seconds → minutes → hours → days (<7)
 * → weeks (<~1 month) → months (<12) → years. Offsets under 10s become
 * "now" (value 0 with numeric:"auto").
 */
function selectRelativeUnit(diffMs: number): { value: number; unit: RelativeUnit } {
  const seconds = Math.round(diffMs / 1000);
  const abs = Math.abs(seconds);
  if (abs < 10) return { value: 0, unit: 'second' };
  if (abs < 60) return { value: seconds, unit: 'second' };
  const minutes = Math.trunc(seconds / 60);
  if (Math.abs(minutes) < 60) return { value: minutes, unit: 'minute' };
  const hours = Math.trunc(seconds / 3600);
  if (Math.abs(hours) < 24) return { value: hours, unit: 'hour' };
  const days = Math.trunc(seconds / 86400);
  if (Math.abs(days) < 7) return { value: days, unit: 'day' };
  if (Math.abs(days) < 30) return { value: Math.trunc(days / 7), unit: 'week' };
  const months = Math.trunc(days / 30);
  if (Math.abs(months) < 12) return { value: months, unit: 'month' };
  return { value: Math.trunc(days / 365), unit: 'year' };
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function capitalize(text: string, locale: string): string {
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

export interface RelativeTimeOptions {
  /** "long" → "5 minutes ago" (default); "narrow" → "5m ago". */
  style?: 'long' | 'narrow';
  /** Reference instant, defaults to now. */
  now?: Date;
}

export interface CompactNumberOptions {
  /** Maximum digits after the decimal separator; compact units default to one. */
  maximumFractionDigits?: number;
}

export interface CurrencyFormatOptions {
  /** Exact digits after the decimal separator; currency defaults apply when omitted. */
  fractionDigits?: number;
}

// ── Factory ─────────────────────────────────────────────────────────────────

/**
 * Build the formatting API around a locale getter. All functions read the
 * locale at call time, so output follows the active locale as it changes.
 * Invalid date inputs format to the empty string — callers keep their own
 * placeholder semantics ("Never", "--:--:--", …).
 */
export function createFormatters(getLocale: () => string) {
  /** Locale-grouped number, e.g. 1234567.89 → "1,234,567.89" / "1.234.567,89". */
  function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
    return numberFormat(getLocale(), options ?? {}).format(value);
  }

  /** Locale-grouped integer (rounds); NaN-safe → "0". */
  function formatInteger(value: number): string {
    if (!Number.isFinite(value)) return '0';
    return numberFormat(getLocale(), { maximumFractionDigits: 0 }).format(value);
  }

  /** Locale-aware compact number; compact units keep one fractional digit by default. */
  function formatCompactNumber(value: number, options?: CompactNumberOptions): string {
    if (!Number.isFinite(value)) return formatInteger(0);
    const maximumFractionDigits =
      options?.maximumFractionDigits ?? (Math.abs(value) < 1_000 ? 0 : 1);
    return numberFormat(getLocale(), {
      notation: 'compact',
      compactDisplay: 'short',
      minimumFractionDigits: 0,
      maximumFractionDigits,
    }).format(value);
  }

  /**
   * Locale currency amount for an ISO 4217 code, e.g. 1.5 / "USD" → "$1.50".
   * Sub-unit amounts keep up to 4 fraction digits so small provider-reported
   * costs do not collapse to "$0.00"; larger amounts use the currency's own
   * decimal convention (JPY → "¥100", JOD → 3 digits). Invalid amounts → "";
   * a currency code `Intl` rejects falls back to a plain number plus the code.
   */
  function formatCurrency(
    amount: number,
    currency: string,
    options?: CurrencyFormatOptions,
  ): string {
    if (!Number.isFinite(amount)) return '';
    const locale = getLocale();
    const subUnit = amount !== 0 && Math.abs(amount) < 1;
    const digits =
      options?.fractionDigits !== undefined
        ? {
            minimumFractionDigits: options.fractionDigits,
            maximumFractionDigits: options.fractionDigits,
          }
        : subUnit
          ? { minimumFractionDigits: 2, maximumFractionDigits: 4 }
          : {};
    try {
      return numberFormat(locale, {
        style: 'currency',
        currency,
        ...digits,
      }).format(amount);
    } catch {
      const formatted = numberFormat(locale, {
        minimumFractionDigits: options?.fractionDigits ?? 2,
        maximumFractionDigits: options?.fractionDigits ?? (subUnit ? 4 : 2),
      }).format(amount);
      return `${formatted} ${currency}`;
    }
  }

  /**
   * Binary (base-1024) byte size with `B/Ki/Mi/Gi/Ti` suffix, 3 significant
   * digits (e.g. 2330000000 → "2.17Gi"). Invalid input → "".
   */
  function formatBytesBinary(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    // i18n-ignore (binary unit suffixes are technical notation)
    const units = ['B', 'Ki', 'Mi', 'Gi', 'Ti'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex++;
    }
    const formatted = numberFormat(getLocale(), {
      maximumSignificantDigits: 3,
      useGrouping: false,
    }).format(value);
    return `${formatted}${units[unitIndex]}`;
  }

  /** Relative time in the natural unit: "now", "5 minutes ago", "yesterday", "in 2 days". */
  function formatRelativeTime(input: DateInput, options?: RelativeTimeOptions): string {
    const date = toDate(input);
    if (!date) return '';
    const now = options?.now ?? new Date();
    const { value, unit } = selectRelativeUnit(date.getTime() - now.getTime());
    const rtf = relativeTimeFormat(getLocale(), {
      numeric: 'auto',
      style: options?.style === 'narrow' ? 'narrow' : 'long',
    });
    return rtf.format(value, unit);
  }

  /** Unit-only compact age for badges: "now", "5m", "3h", "2d", "3w", then a short date. */
  function formatCompactRelativeTime(input: DateInput, options?: { now?: Date }): string {
    const date = toDate(input);
    if (!date) return '';
    const now = options?.now ?? new Date();
    const locale = getLocale();
    const ageMs = now.getTime() - date.getTime();
    const diffMinutes = Math.floor(ageMs / 60_000);
    const unitOf = (unit: string, value: number) =>
      numberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value);
    if (ageMs <= 0) {
      return relativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'second');
    }
    if (diffMinutes < 1) return unitOf('second', Math.floor(ageMs / 1000));
    if (diffMinutes < 60) return unitOf('minute', diffMinutes);
    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) return unitOf('hour', diffHours);
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return unitOf('day', diffDays);
    const diffWeeks = Math.floor(diffDays / 7);
    if (diffWeeks < 5) return unitOf('week', diffWeeks);
    return formatShortDate(date, { now });
  }

  /**
   * Compact duration for countdowns/elapsed badges: narrow units, showing the
   * most significant unit plus its immediately adjacent smaller unit ("42s",
   * "12m 30s", "1h 5m", "2d 3h"). The adjacent unit is omitted when zero, and
   * any remainder below it is truncated rather than rounded — "1h 0m 30s" →
   * "1h", "1d 23h 59m" → "1d 23h" — so a countdown never overstates the time
   * remaining. (Sub-minute values still round to the nearest second, carrying
   * upward: 59.6s → "1m".) Negative durations clamp to "0s"; invalid input → "".
   */
  function formatCompactDuration(durationMs: number): string {
    if (!Number.isFinite(durationMs)) return '';
    const locale = getLocale();
    const unitOf = (unit: string, value: number) =>
      numberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value);
    const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
    const seconds = totalSeconds % 60;
    const totalMinutes = Math.floor(totalSeconds / 60);
    if (totalMinutes === 0) return unitOf('second', seconds);
    const minutes = totalMinutes % 60;
    const totalHours = Math.floor(totalMinutes / 60);
    if (totalHours === 0) {
      return seconds === 0
        ? unitOf('minute', minutes)
        : `${unitOf('minute', minutes)} ${unitOf('second', seconds)}`;
    }
    const hours = totalHours % 24;
    const days = Math.floor(totalHours / 24);
    if (days === 0) {
      return minutes === 0
        ? unitOf('hour', hours)
        : `${unitOf('hour', hours)} ${unitOf('minute', minutes)}`;
    }
    return hours === 0 ? unitOf('day', days) : `${unitOf('day', days)} ${unitOf('hour', hours)}`;
  }

  /**
   * Compact duration using only the largest salient unit. Sub-minute values
   * round to the nearest second; larger values truncate to whole minutes,
   * hours, or days so countdowns never overstate the remaining time.
   * Elapsed-time labels can opt into nearest-unit rounding, carrying into
   * the next unit when needed ("59m 40s" → "1h").
   */
  function formatSalientDuration(
    durationMs: number,
    options?: { rounding?: 'truncate' | 'nearest' },
  ): string {
    if (!Number.isFinite(durationMs)) return '';
    const locale = getLocale();
    const unitOf = (unit: string, value: number) =>
      numberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value);
    let clampedMs = Math.max(0, durationMs);
    if (options?.rounding === 'nearest') {
      const unitMs =
        clampedMs >= 86_400_000
          ? 86_400_000
          : clampedMs >= 3_600_000
            ? 3_600_000
            : clampedMs >= 60_000
              ? 60_000
              : 1000;
      clampedMs = Math.round(clampedMs / unitMs) * unitMs;
    }
    if (clampedMs < 60_000) return unitOf('second', Math.round(clampedMs / 1000));
    if (clampedMs < 3_600_000) return unitOf('minute', Math.floor(clampedMs / 60_000));
    if (clampedMs < 86_400_000) return unitOf('hour', Math.floor(clampedMs / 3_600_000));
    return unitOf('day', Math.floor(clampedMs / 86_400_000));
  }

  /** Clock time, e.g. "2:30 PM" / "14:30"; `seconds` → "02:30:05 PM". */
  function formatTime(input: DateInput, options?: { seconds?: boolean }): string {
    const date = toDate(input);
    if (!date) return '';
    const dtfOptions: Intl.DateTimeFormatOptions = options?.seconds
      ? { hour: '2-digit', minute: '2-digit', second: '2-digit' }
      : { hour: 'numeric', minute: '2-digit' };
    return dateTimeFormat(getLocale(), dtfOptions).format(date);
  }

  /** Medium date, e.g. "Jan 15, 2024" / "15.01.2024". */
  function formatDate(input: DateInput): string {
    const date = toDate(input);
    if (!date) return '';
    return dateTimeFormat(getLocale(), { dateStyle: 'medium' }).format(date);
  }

  /** Short month + day, adding the year when it differs from now: "Jan 5" / "Jan 5, 2023". */
  function formatShortDate(input: DateInput, options?: { now?: Date }): string {
    const date = toDate(input);
    if (!date) return '';
    const now = options?.now ?? new Date();
    const sameYear = date.getFullYear() === now.getFullYear();
    return dateTimeFormat(getLocale(), {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(date);
  }

  /** Medium date + short time, e.g. "Jan 15, 2024, 2:30 PM". */
  function formatDateTime(input: DateInput): string {
    const date = toDate(input);
    if (!date) return '';
    return dateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  }

  /** Tooltip timestamp: "Sat, Dec 13, 2025, 10:00:00 AM". */
  function formatFullDateTime(input: DateInput): string {
    const date = toDate(input);
    if (!date) return '';
    return dateTimeFormat(getLocale(), {
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(date);
  }

  /** Long weekday name, e.g. "Monday". */
  function formatWeekday(input: DateInput): string {
    const date = toDate(input);
    if (!date) return '';
    return dateTimeFormat(getLocale(), { weekday: 'long' }).format(date);
  }

  /** Chat date-separator label: "Today", "Yesterday", a weekday, or the full date. */
  function formatDaySeparator(input: DateInput, options?: { now?: Date }): string {
    const date = toDate(input);
    if (!date) return '';
    const now = options?.now ?? new Date();
    const locale = getLocale();
    const rtf = relativeTimeFormat(locale, { numeric: 'auto' });
    if (isSameDay(date, now)) return capitalize(rtf.format(0, 'day'), locale);
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    if (isSameDay(date, yesterday)) return capitalize(rtf.format(-1, 'day'), locale);
    const weekAgo = new Date(now);
    weekAgo.setDate(weekAgo.getDate() - 7);
    if (date > weekAgo && date < now) return formatWeekday(date);
    return dateTimeFormat(locale, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    }).format(date);
  }

  /** date-fns distance to now with suffix: "3 days ago", "about 1 hour ago". */
  function formatDistanceToNow(input: DateInput, options?: { addSuffix?: boolean }): string {
    const date = toDate(input);
    if (!date) return '';
    return dateFnsFormatDistanceToNow(date, {
      addSuffix: options?.addSuffix ?? true,
      locale: getDateFnsLocale(getLocale()),
    });
  }

  /** date-fns pattern formatting ("MMM d", "PPpp", …) in the active locale. */
  function formatDatePattern(input: DateInput, pattern: string): string {
    const date = toDate(input);
    if (!date) return '';
    return dateFnsFormat(date, pattern, { locale: getDateFnsLocale(getLocale()) });
  }

  return {
    formatNumber,
    formatInteger,
    formatCompactNumber,
    formatCurrency,
    formatBytesBinary,
    formatRelativeTime,
    formatCompactRelativeTime,
    formatCompactDuration,
    formatSalientDuration,
    formatTime,
    formatDate,
    formatShortDate,
    formatDateTime,
    formatFullDateTime,
    formatWeekday,
    formatDaySeparator,
    formatDistanceToNow,
    formatDatePattern,
  };
}
