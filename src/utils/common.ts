const DATE_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();
const DEFAULT_TIMEZONE = 'Asia/Shanghai';
const DAY_MS = 86_400_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sleep(ms: number): Promise<void> {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  return new Promise((resolve) => setTimeout(resolve, safeMs));
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function clampInt(value: number, min: number, max: number): number {
  const lo = Math.trunc(min);
  const hi = Math.trunc(max);
  const low = Math.min(lo, hi);
  const high = Math.max(lo, hi);
  if (!Number.isFinite(value)) return low;
  return Math.max(low, Math.min(high, Math.trunc(value)));
}

export function pickFrom<T>(items: readonly T[], rng: (() => number) | number = Math.random): T {
  if (items.length === 0) {
    throw new RangeError('pickFrom requires a non-empty array');
  }
  const raw = typeof rng === 'number' ? rng : rng();
  const unit = clampUnit(raw);
  const idx = Math.min(items.length - 1, Math.floor(unit * items.length));
  return items[idx]!;
}

export function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getCachedFormatter(
  timezone: string,
  mode: 'date' | 'minute',
): Intl.DateTimeFormat {
  const tz = timezone.trim() || DEFAULT_TIMEZONE;
  const cacheKey = `${mode}:${tz}`;
  const cached = DATE_FORMATTER_CACHE.get(cacheKey);
  if (cached) return cached;

  const options: Intl.DateTimeFormatOptions =
    mode === 'date'
      ? {
          timeZone: tz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }
      : {
          timeZone: tz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
          hourCycle: 'h23',
        };

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', options);
  } catch {
    formatter = new Intl.DateTimeFormat('en-CA', {
      ...options,
      timeZone: DEFAULT_TIMEZONE,
    });
  }
  DATE_FORMATTER_CACHE.set(cacheKey, formatter);
  return formatter;
}

export function formatDateKeyInTz(nowMs: number, timezone = DEFAULT_TIMEZONE): string {
  const safeMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const parts = getCachedFormatter(timezone, 'date').formatToParts(new Date(safeMs));
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  if (!year || !month || !day) {
    return new Date(safeMs).toISOString().slice(0, 10);
  }
  return `${year}-${month}-${day}`;
}

export function formatPreviousDateKeyInTz(nowMs: number, timezone = DEFAULT_TIMEZONE): string {
  const safeMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  return formatDateKeyInTz(safeMs - DAY_MS, timezone);
}

export function formatMinuteTimestampInTz(nowMs: number, timezone = DEFAULT_TIMEZONE): string {
  if (!Number.isFinite(nowMs)) {
    return '';
  }
  const parts = getCachedFormatter(timezone, 'minute').formatToParts(new Date(nowMs));
  let year = '';
  let month = '';
  let day = '';
  let hour = '';
  let minute = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
    else if (part.type === 'hour') hour = part.value === '24' ? '00' : part.value;
    else if (part.type === 'minute') minute = part.value;
  }
  if (!year || !month || !day || !hour || !minute) {
    return '';
  }
  return `${year}-${month}-${day} ${hour}:${minute}`;
}
