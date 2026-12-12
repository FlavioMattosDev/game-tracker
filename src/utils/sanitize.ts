const ESC_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "\\": "&#92;",
};

const ESC_RE = /[&<>"'\\]/g;

/**
 * Strictly escapes HTML special characters, quotes, and backslashes.
 */
export function esc(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(ESC_RE, (ch) => ESC_MAP[ch] ?? ch);
}

/**
 * Validates and normalizes URLs for safe use in href/src/CSS url().
 * Only permits http(s) URLs or safe relative paths (/foo, ./foo, ../foo).
 * Rejects javascript:, data:, vbscript:, protocol-relative //, and control characters.
 */
export function safeUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Reject ASCII control characters and whitespace inside URLs
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;

  // Allow safe relative paths (not protocol-relative "//")
  if (
    (trimmed.startsWith("/") && !trimmed.startsWith("//")) ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Validates and normalizes strictly HTTPS URLs (used for external cover URLs).
 */
export function safeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export interface NormalizedTag {
  display: string;
  key: string;
}

export const MAX_TAG_LENGTH = 28;

/**
 * Normalizes a custom tag: trims, collapses whitespace, limits to 28 chars,
 * and computes an accent-insensitive lowercase deduplication key.
 */
export function normalizeTag(raw: unknown): NormalizedTag | null {
  if (typeof raw !== "string") return null;
  const display = raw.replace(/\s+/g, " ").trim().slice(0, MAX_TAG_LENGTH);
  if (!display) return null;

  const key = display
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!key) return null;
  return { display, key };
}

/**
 * Parses and clamps hours played to a safe non-negative number (max 100,000h).
 */
export function clampHours(raw: unknown): number {
  const n = typeof raw === "number" ? raw : parseFloat(String(raw ?? ""));
  if (!Number.isFinite(n) || n <= 0) return 0;
  const clamped = Math.min(n, 100_000);
  return Math.round(clamped * 100) / 100;
}

/**
 * Parses and clamps a star rating to integer 0..5.
 */
export function clampRating(raw: unknown): number {
  const n = typeof raw === "number" ? raw : parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(5, Math.round(n)));
}

/**
 * Returns the first character of a title uppercased, or "?" if empty.
 */
export function safeInitial(title: unknown): string {
  if (typeof title !== "string") return "?";
  const trimmed = title.trim();
  if (!trimmed) return "?";
  const first = Array.from(trimmed)[0];
  return first ? first.toUpperCase() : "?";
}

/**
 * Validates a hex color string (#RGB or #RRGGBB) or falls back to default.
 */
export function safeHexColor(raw: unknown, fallback = "#00FF94"): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)
    ? trimmed
    : fallback;
}
