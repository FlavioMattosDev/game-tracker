import { normalizePlatform } from "../config/constants";
import type {
  IgdbGame,
  IgdbReleaseItem,
  IgdbRequest,
  IgdbResponse,
} from "../types/models";
import { safeUrl } from "../utils/sanitize";

const IGDB_ENDPOINT = "/api/igdb";
const CACHE_TTL_MS = 15 * 60 * 1000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const releasesCache = new Map<string, CacheEntry<IgdbReleaseItem[]>>();
const screenshotsCache = new Map<number, CacheEntry<string[]>>();
let statusCache: CacheEntry<boolean> | null = null;

export function igdbCoverUrl(
  imageId: string,
  size: "cover_small" | "cover_big" | "720p" = "cover_big",
): string {
  const clean = imageId.replace(/[^a-zA-Z0-9_-]/g, "");
  return `https://images.igdb.com/igdb/image/upload/t_${size}/${clean}.jpg`;
}

export function igdbScreenshotUrl(
  imageId: string,
  size: "screenshot_med" | "screenshot_big" | "screenshot_huge" = "screenshot_big",
): string {
  const clean = imageId.replace(/[^a-zA-Z0-9_-]/g, "");
  return `https://images.igdb.com/igdb/image/upload/t_${size}/${clean}.jpg`;
}

/**
 * Normalizes either a pre-normalized IgdbGame or a raw IGDB v4 API payload
 * into one consistent IgdbGame schema.
 */
export function normalizeIgdbGame(raw: unknown): IgdbGame | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;

  const id = typeof r.id === "number" ? r.id : Number(r.id);
  const name = typeof r.name === "string" ? r.name.trim() : "";
  if (!Number.isFinite(id) || id <= 0 || !name) return null;

  // Cover URL (already normalized or raw cover.image_id)
  let cover_url: string | null = null;
  if (typeof r.cover_url === "string") {
    cover_url = safeUrl(r.cover_url);
  } else if (
    r.cover &&
    typeof r.cover === "object" &&
    typeof (r.cover as Record<string, unknown>).image_id === "string"
  ) {
    cover_url = igdbCoverUrl(
      (r.cover as Record<string, unknown>).image_id as string,
      "cover_big",
    );
  }

  // Genres (string[] or { name }[])
  const genres: string[] = [];
  if (Array.isArray(r.genres)) {
    for (const item of r.genres) {
      const val =
        typeof item === "string"
          ? item.trim()
          : item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string"
            ? (item as { name: string }).name.trim()
            : "";
      if (val && !genres.includes(val)) genres.push(val);
    }
  }

  // Platforms (string[] or { name }[])
  const platforms: string[] = [];
  if (Array.isArray(r.platforms)) {
    for (const item of r.platforms) {
      const rawName =
        typeof item === "string"
          ? item.trim()
          : item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string"
            ? (item as { name: string }).name.trim()
            : "";
      const norm = normalizePlatform(rawName);
      if (norm && !platforms.includes(norm)) platforms.push(norm);
    }
  }

  // Developer (string or involved_companies[])
  let developer: string | null = null;
  if (typeof r.developer === "string" && r.developer.trim()) {
    developer = r.developer.trim();
  } else if (Array.isArray(r.involved_companies)) {
    const companies = r.involved_companies as Array<{
      developer?: boolean;
      company?: { name?: string };
    }>;
    const devEntry =
      companies.find((c) => c?.developer && c?.company?.name) ??
      companies.find((c) => c?.company?.name);
    if (devEntry?.company?.name) {
      developer = devEntry.company.name.trim();
    }
  }

  // Release year (numeric year or first_release_date unix seconds)
  let year: number | null = null;
  if (typeof r.year === "number" && Number.isFinite(r.year) && r.year >= 1950) {
    year = Math.floor(r.year);
  } else if (
    typeof r.first_release_date === "number" &&
    Number.isFinite(r.first_release_date)
  ) {
    year = new Date(r.first_release_date * 1000).getUTCFullYear();
  }

  // Rating (rounded 0..100)
  let rating: number | null = null;
  if (typeof r.rating === "number" && Number.isFinite(r.rating) && r.rating > 0) {
    rating = Math.max(0, Math.min(100, Math.round(r.rating)));
  }

  // Screenshots (string[] image_ids or { image_id }[])
  const screenshots: string[] = [];
  if (Array.isArray(r.screenshots)) {
    for (const item of r.screenshots) {
      const sid =
        typeof item === "string"
          ? item.trim()
          : item &&
              typeof item === "object" &&
              typeof (item as { image_id?: unknown }).image_id === "string"
            ? (item as { image_id: string }).image_id.trim()
            : "";
      if (sid && !screenshots.includes(sid)) screenshots.push(sid);
    }
  }

  const summary =
    typeof r.summary === "string" && r.summary.trim() ? r.summary.trim() : null;

  return {
    id: Math.floor(id),
    name,
    cover_url,
    summary,
    genres,
    rating,
    year,
    developer,
    platforms,
    screenshots: screenshots.slice(0, 12),
  };
}

async function postIgdb<T extends IgdbResponse>(
  payload: IgdbRequest,
  signal?: AbortSignal,
): Promise<T | null> {
  const res = await fetch(IGDB_ENDPOINT, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    return null;
  }

  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    return null;
  }

  return (await res.json()) as T;
}

/**
 * Checks whether server-side IGDB proxy credentials are configured.
 */
export async function checkStatus(force = false): Promise<boolean> {
  if (!force && statusCache && statusCache.expiresAt > Date.now()) {
    return statusCache.value;
  }
  try {
    const data = await postIgdb<Extract<IgdbResponse, { action: "status" }>>({
      action: "status",
    });
    const configured = Boolean(data && data.action === "status" && data.configured);
    statusCache = { value: configured, expiresAt: Date.now() + 60_000 };
    return configured;
  } catch {
    statusCache = { value: false, expiresAt: Date.now() + 15_000 };
    return false;
  }
}

/**
 * Searches IGDB games via server proxy. Rethrows AbortError if signal aborted.
 */
export async function searchGames(
  query: string,
  signal?: AbortSignal,
  limit = 8,
): Promise<IgdbGame[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  try {
    const data = await postIgdb<Extract<IgdbResponse, { action: "search" }>>(
      { action: "search", query: trimmed, limit },
      signal,
    );
    if (!data || data.action !== "search" || !Array.isArray(data.results)) {
      return [];
    }
    return data.results
      .map(normalizeIgdbGame)
      .filter((g): g is IgdbGame => g !== null);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return [];
  }
}

export interface ReleasesFetchResult {
  releases: IgdbReleaseItem[];
  configured: boolean;
  requiresAuth?: boolean;
  error?: string;
}

/**
 * Fetches monthly IGDB releases (month is 0-indexed: 0..11) with in-memory cache and AbortSignal.
 */
export async function fetchReleases(
  year: number,
  month: number,
  signal?: AbortSignal,
): Promise<ReleasesFetchResult> {
  const key = `${year}-${String(month + 1).padStart(2, "0")}`;
  const cached = releasesCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { releases: cached.value, configured: true };
  }

  try {
    const res = await fetch(IGDB_ENDPOINT, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "releases", year, month } satisfies IgdbRequest),
      signal,
    });

    if (res.status === 401) {
      return {
        releases: [],
        configured: true,
        requiresAuth: true,
        error: "Faça login para ver o calendário de lançamentos.",
      };
    }
    if (res.status === 503 || res.status === 404) {
      return { releases: [], configured: false };
    }
    if (!res.ok) {
      return {
        releases: [],
        configured: true,
        error: "Não foi possível carregar os lançamentos do IGDB.",
      };
    }

    const data = (await res.json()) as Extract<
      IgdbResponse,
      { action: "releases" }
    >;
    const rawList = Array.isArray(data.releases) ? data.releases : [];
    const normalized: IgdbReleaseItem[] = rawList.map((r) => ({
      ...r,
      cover_url: safeUrl(r.cover_url),
      cover_small_url: safeUrl(r.cover_small_url ?? r.cover_url),
      platforms: Array.from(
        new Set((r.platforms || []).map((p) => normalizePlatform(p)).filter(Boolean)),
      ),
      genres: Array.isArray(r.genres) ? r.genres : [],
    }));

    releasesCache.set(key, {
      value: normalized,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return { releases: normalized, configured: true };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return {
      releases: [],
      configured: statusCache?.value ?? false,
      error: "Erro de conexão ao buscar lançamentos.",
    };
  }
}

/**
 * Fetches screenshot image_ids for an IGDB game with in-memory cache and AbortSignal.
 */
export async function fetchScreenshots(
  igdbId: number,
  signal?: AbortSignal,
): Promise<string[]> {
  const cached = screenshotsCache.get(igdbId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  try {
    const data = await postIgdb<
      Extract<IgdbResponse, { action: "screenshots" }>
    >({ action: "screenshots", igdbId }, signal);
    const list =
      data && data.action === "screenshots" && Array.isArray(data.screenshots)
        ? data.screenshots.filter((s): s is string => typeof s === "string" && s.length > 0)
        : [];
    screenshotsCache.set(igdbId, {
      value: list,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return list;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return [];
  }
}

export function clearIgdbCaches(): void {
  releasesCache.clear();
  screenshotsCache.clear();
  statusCache = null;
}

/**
 * Helper that aborts the previous in-flight request before starting a new one.
 */
export function createAbortableController() {
  let current: AbortController | null = null;
  return {
    next(): AbortSignal {
      if (current) current.abort();
      current = new AbortController();
      return current.signal;
    },
    abort(): void {
      if (current) {
        current.abort();
        current = null;
      }
    },
  };
}
