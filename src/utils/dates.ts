const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Checks whether a value is a valid calendar date in YYYY-MM-DD format.
 */
export function isValidIsoDate(iso: unknown): iso is string {
  if (typeof iso !== "string") return false;
  const match = ISO_DATE_RE.exec(iso.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Parses a YYYY-MM-DD string as local midnight (avoids UTC shift bug in UTC-3/Brazil).
 */
export function parseLocalDate(iso: string | null | undefined): Date | null {
  if (!isValidIsoDate(iso)) return null;
  const [y, m, d] = iso.trim().split("-").map(Number);
  return new Date(y, m - 1, d);
}

/**
 * Extracts the 4-digit year from a YYYY-MM-DD string without UTC timezone drift.
 */
export function getIsoYear(iso: string | null | undefined): number | null {
  if (!isValidIsoDate(iso)) return null;
  return Number(iso.trim().slice(0, 4));
}

/**
 * Formats a YYYY-MM-DD string to Brazilian DD/MM/YYYY format.
 */
export function formatDateBR(iso: string | null | undefined): string {
  if (!isValidIsoDate(iso)) return "";
  const [y, m, d] = iso.trim().split("-");
  return `${d}/${m}/${y}`;
}

/**
 * Returns the exact number of calendar days between two YYYY-MM-DD dates (DST-safe).
 * Returns null if either date is missing or invalid.
 */
export function diffDays(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
): number | null {
  if (!isValidIsoDate(startIso) || !isValidIsoDate(endIso)) return null;
  const [sy, sm, sd] = startIso.trim().split("-").map(Number);
  const [ey, em, ed] = endIso.trim().split("-").map(Number);
  const startUtc = Date.UTC(sy, sm - 1, sd);
  const endUtc = Date.UTC(ey, em - 1, ed);
  return Math.round((endUtc - startUtc) / 86_400_000);
}

export interface DateRangeValidation {
  valid: boolean;
  error?: string;
}

/**
 * Validates optional start/end YYYY-MM-DD dates and ensures dateEnd >= dateStart.
 */
export function validateDateRange(
  startIso?: string | null,
  endIso?: string | null,
): DateRangeValidation {
  const s = startIso?.trim() || "";
  const e = endIso?.trim() || "";
  if (s && !isValidIsoDate(s)) {
    return { valid: false, error: "Data de início inválida." };
  }
  if (e && !isValidIsoDate(e)) {
    return { valid: false, error: "Data de fim inválida." };
  }
  if (s && e && e < s) {
    return {
      valid: false,
      error: "A data de fim não pode ser anterior à data de início.",
    };
  }
  return { valid: true };
}

/**
 * Converts either an ISO YYYY-MM-DD string, ISO datetime string, or numeric ms timestamp
 * into a finite numeric timestamp for safe sorting (fixes NaN subtraction bugs).
 */
export function toSortableTimestamp(
  value: string | number | null | undefined,
): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    if (isValidIsoDate(trimmed)) {
      const [y, m, d] = trimmed.split("-").map(Number);
      return Date.UTC(y, m - 1, d);
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/**
 * Returns today's local date as YYYY-MM-DD.
 */
export function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Formats hours cleanly (e.g. 12 -> "12h", 12.5 -> "12.5h").
 */
export function formatHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return "0h";
  return hours % 1 === 0 ? `${hours}h` : `${hours.toFixed(1)}h`;
}
