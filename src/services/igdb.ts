import {
  getIgdbGameTypeLabel,
  normalizePlatformName,
} from "../config/constants";
import type {
  IgdbErrorKind,
  IgdbGame,
  IgdbImageSize,
  IgdbReleaseItem,
  IgdbReleasePlatformDate,
  IgdbRequest,
  IgdbResponse,
  IgdbResult,
  IgdbSimilarGame,
  IgdbTimeToBeat,
  IgdbWebsite,
} from "../types/models";
import { safeUrl } from "../utils/sanitize";

const IGDB_ENDPOINT = "/api/igdb";
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000; // 10 min
const DETAILS_CACHE_TTL_MS = 30 * 60 * 1000; // 30 min
const RELEASES_CACHE_TTL_MS = 15 * 60 * 1000; // 15 min
const SCREENSHOTS_CACHE_TTL_MS = 30 * 60 * 1000; // 30 min

const IGDB_IMAGE_ID_RE =
  /images\.igdb\.com\/igdb\/image\/upload\/t_[a-z0-9_]+\/([a-zA-Z0-9_-]+)\.[a-z0-9]+/i;

export class IgdbServiceError extends Error {
  errorKind: IgdbErrorKind;
  status?: number;
  retryAfterMs?: number;

  constructor(
    errorKind: IgdbErrorKind,
    message: string,
    status?: number,
    retryAfterMs?: number,
  ) {
    super(message);
    this.name = "IgdbServiceError";
    this.errorKind = errorKind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

class LruTtlCache<K, V> {
  private map = new Map<K, CacheEntry<V>>();
  private maxSize: number;

  constructor(maxSize: number) {
    this.maxSize = maxSize;
  }

  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh recency (LRU)
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V, ttlMs: number): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
    while (this.map.size > this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  delete(key: K): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

const searchCache = new LruTtlCache<string, IgdbGame[]>(60);
const detailsCache = new LruTtlCache<number, IgdbGame | null>(100);
const releasesCache = new LruTtlCache<string, IgdbReleaseItem[]>(24);
const screenshotsCache = new LruTtlCache<number, string[]>(60);
let statusCache: CacheEntry<boolean> | null = null;

export function igdbImageUrl(
  imageId: string,
  size: IgdbImageSize = "cover_big",
): string {
  const clean = imageId.replace(/[^a-zA-Z0-9_-]/g, "");
  return `https://images.igdb.com/igdb/image/upload/t_${size}/${clean}.jpg`;
}

export function extractIgdbImageId(url?: string | null): string | null {
  if (!url) return null;
  const match = IGDB_IMAGE_ID_RE.exec(url);
  return match?.[1] ?? null;
}

export function igdbCoverUrl(
  imageId: string,
  size: "cover_small" | "cover_big" | "cover_big_2x" | "720p" = "cover_big",
): string {
  return igdbImageUrl(imageId, size);
}

export function igdbScreenshotUrl(
  imageId: string,
  size:
    | "screenshot_med"
    | "screenshot_big"
    | "screenshot_huge"
    | "720p"
    | "1080p" = "screenshot_big",
): string {
  return igdbImageUrl(imageId, size);
}

function toStringArray(raw: unknown, max = 30): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const val =
      typeof item === "string"
        ? item.trim()
        : item &&
            typeof item === "object" &&
            typeof (item as { name?: unknown }).name === "string"
          ? (item as { name: string }).name.trim()
          : "";
    if (val && !out.includes(val)) {
      out.push(val);
      if (out.length >= max) break;
    }
  }
  return out;
}

function toImageIdArray(raw: unknown, max = 12): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const sid =
      typeof item === "string"
        ? item.trim()
        : item &&
            typeof item === "object" &&
            typeof (item as { image_id?: unknown }).image_id === "string"
          ? (item as { image_id: string }).image_id.trim()
          : "";
    if (sid && !out.includes(sid)) {
      out.push(sid);
      if (out.length >= max) break;
    }
  }
  return out;
}

function toRoundedRating(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.max(0, Math.min(100, Math.round(raw)));
  }
  return null;
}

function normalizeTimeToBeat(raw: unknown): IgdbTimeToBeat | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  const cleanNum = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) && v > 0
      ? Math.round(v * 10) / 10
      : null;
  const hastily = cleanNum(t.hastily);
  const normally = cleanNum(t.normally);
  const completely = cleanNum(t.completely);
  if (hastily === null && normally === null && completely === null) return null;
  return { hastily, normally, completely };
}

function normalizeSimilarGames(raw: unknown): IgdbSimilarGame[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: IgdbSimilarGame[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const s = item as Record<string, unknown>;
    const id = typeof s.id === "number" ? s.id : Number(s.id);
    const name = typeof s.name === "string" ? s.name.trim() : "";
    if (!Number.isFinite(id) || id <= 0 || !name) continue;
    const coverImageId =
      typeof s.coverImageId === "string" && s.coverImageId.trim()
        ? s.coverImageId.trim()
        : s.cover &&
            typeof s.cover === "object" &&
            typeof (s.cover as { image_id?: unknown }).image_id === "string"
          ? ((s.cover as { image_id: string }).image_id).trim()
          : extractIgdbImageId(typeof s.cover_url === "string" ? s.cover_url : null);
    const cover_url = coverImageId
      ? igdbImageUrl(coverImageId, "cover_big")
      : safeUrl(typeof s.cover_url === "string" ? s.cover_url : null);
    const year =
      typeof s.year === "number" && Number.isFinite(s.year)
        ? Math.floor(s.year)
        : typeof s.first_release_date === "number"
          ? new Date(s.first_release_date * 1000).getUTCFullYear()
          : null;
    const rating = toRoundedRating(s.rating ?? s.total_rating);
    out.push({ id: Math.floor(id), name, coverImageId: coverImageId ?? null, cover_url, year, rating });
    if (out.length >= 12) break;
  }
  return out.length ? out : undefined;
}

function normalizeWebsites(raw: unknown): IgdbWebsite[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: IgdbWebsite[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const w = item as Record<string, unknown>;
    const url = safeUrl(typeof w.url === "string" ? w.url : null);
    const label = typeof w.label === "string" ? w.label.trim() : "";
    const category = typeof w.category === "number" ? Math.trunc(w.category) : 0;
    if (!url || !label) continue;
    out.push({ category, label, url });
    if (out.length >= 12) break;
  }
  return out.length ? out : undefined;
}

function normalizePlatformReleases(raw: unknown): IgdbReleasePlatformDate[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: IgdbReleasePlatformDate[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    const platform = normalizePlatformName(
      typeof p.platform === "string" ? p.platform : null,
    );
    if (!platform) continue;
    const date = typeof p.date === "string" && p.date.trim() ? p.date.trim() : null;
    const human = typeof p.human === "string" && p.human.trim() ? p.human.trim() : null;
    const timestamp =
      typeof p.timestamp === "number" && Number.isFinite(p.timestamp)
        ? Math.trunc(p.timestamp)
        : null;
    out.push({ platform, date, human, timestamp });
    if (out.length >= 30) break;
  }
  return out.length ? out : undefined;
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

  // Cover image ID + URL
  let coverImageId: string | null = null;
  if (typeof r.coverImageId === "string" && r.coverImageId.trim()) {
    coverImageId = r.coverImageId.trim();
  } else if (
    r.cover &&
    typeof r.cover === "object" &&
    typeof (r.cover as Record<string, unknown>).image_id === "string"
  ) {
    coverImageId = ((r.cover as Record<string, unknown>).image_id as string).trim();
  } else if (typeof r.cover_url === "string") {
    coverImageId = extractIgdbImageId(r.cover_url);
  }

  let cover_url: string | null = null;
  if (typeof r.cover_url === "string") {
    cover_url = safeUrl(r.cover_url);
  } else if (coverImageId) {
    cover_url = igdbCoverUrl(coverImageId, "cover_big");
  }

  // Genres, themes, gameModes
  const genres = toStringArray(r.genres, 20);
  const themes = toStringArray(r.themes, 20);
  const gameModes = toStringArray(r.gameModes ?? r.game_modes, 15);

  // Platforms (all normalized via normalizePlatformName)
  const platforms: string[] = [];
  if (Array.isArray(r.platforms)) {
    for (const item of r.platforms) {
      const rawName =
        typeof item === "string"
          ? item.trim()
          : item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string"
            ? (item as { name: string }).name.trim()
            : "";
      const norm = normalizePlatformName(rawName);
      if (norm && !platforms.includes(norm)) platforms.push(norm);
    }
  }

  // Developers & Publishers
  const developers: string[] = toStringArray(r.developers, 15);
  const publishers: string[] = toStringArray(r.publishers, 15);
  let developer: string | null =
    typeof r.developer === "string" && r.developer.trim()
      ? r.developer.trim()
      : developers[0] ?? null;

  if (!developer && Array.isArray(r.involved_companies)) {
    const companies = r.involved_companies as Array<{
      developer?: boolean;
      publisher?: boolean;
      company?: { name?: string };
    }>;
    for (const c of companies) {
      const cname = c?.company?.name?.trim();
      if (!cname) continue;
      if (c.developer && !developers.includes(cname)) developers.push(cname);
      if (c.publisher && !publishers.includes(cname)) publishers.push(cname);
    }
    const devEntry =
      companies.find((c) => c?.developer && c?.company?.name) ??
      companies.find((c) => c?.company?.name);
    if (devEntry?.company?.name) {
      developer = devEntry.company.name.trim();
      if (!developers.includes(developer)) developers.unshift(developer);
    }
  }

  // Release date & year
  let releaseDate: string | null =
    typeof r.releaseDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.releaseDate.trim())
      ? r.releaseDate.trim()
      : null;

  let year: number | null = null;
  if (typeof r.year === "number" && Number.isFinite(r.year) && r.year >= 1950) {
    year = Math.floor(r.year);
  } else if (
    typeof r.first_release_date === "number" &&
    Number.isFinite(r.first_release_date)
  ) {
    const dt = new Date(r.first_release_date * 1000);
    year = dt.getUTCFullYear();
    if (!releaseDate) {
      const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
      const d = String(dt.getUTCDate()).padStart(2, "0");
      releaseDate = `${year}-${m}-${d}`;
    }
  } else if (releaseDate) {
    year = Number(releaseDate.slice(0, 4));
  }

  const releaseDateHuman =
    typeof r.releaseDateHuman === "string" && r.releaseDateHuman.trim()
      ? r.releaseDateHuman.trim()
      : null;

  // Game Type
  let gameTypeId: number | null =
    typeof r.gameTypeId === "number"
      ? r.gameTypeId
      : typeof r.game_type === "number"
        ? r.game_type
        : typeof r.category === "number"
          ? r.category
          : null;
  let gameType: string | null =
    typeof r.gameType === "string" && r.gameType.trim()
      ? r.gameType.trim()
      : getIgdbGameTypeLabel(gameTypeId);

  // Ratings & Hypes
  const rating = toRoundedRating(r.rating);
  const aggregatedRating = toRoundedRating(r.aggregatedRating ?? r.aggregated_rating);
  const totalRating = toRoundedRating(r.totalRating ?? r.total_rating);
  const hypes =
    typeof r.hypes === "number" && Number.isFinite(r.hypes) && r.hypes >= 0
      ? Math.round(r.hypes)
      : null;

  // Media IDs
  const screenshotImageIds = toImageIdArray(r.screenshotImageIds ?? r.screenshots, 12);
  const artworkImageIds = toImageIdArray(r.artworkImageIds ?? r.artworks, 8);
  const youtubeVideoIds = toStringArray(r.youtubeVideoIds, 8);

  const summary =
    typeof r.summary === "string" && r.summary.trim() ? r.summary.trim() : null;

  const result: IgdbGame = {
    id: Math.floor(id),
    name,
    cover_url,
    summary,
    genres,
    rating,
    year,
    developer,
    platforms,
    screenshots: screenshotImageIds,
  };

  if (typeof r.slug === "string" && r.slug.trim()) result.slug = r.slug.trim();
  if (gameType) result.gameType = gameType;
  if (gameTypeId !== null) result.gameTypeId = gameTypeId;
  if (coverImageId) result.coverImageId = coverImageId;
  if (artworkImageIds.length) result.artworkImageIds = artworkImageIds;
  if (screenshotImageIds.length) result.screenshotImageIds = screenshotImageIds;
  if (releaseDate) result.releaseDate = releaseDate;
  if (releaseDateHuman) result.releaseDateHuman = releaseDateHuman;
  if (developers.length) result.developers = developers;
  if (publishers.length) result.publishers = publishers;
  if (themes.length) result.themes = themes;
  if (gameModes.length) result.gameModes = gameModes;
  if (aggregatedRating !== null) result.aggregatedRating = aggregatedRating;
  if (totalRating !== null) result.totalRating = totalRating;
  if (hypes !== null) result.hypes = hypes;

  const timeToBeat = normalizeTimeToBeat(r.timeToBeat);
  if (timeToBeat) result.timeToBeat = timeToBeat;

  const franchises = toStringArray(r.franchises, 15);
  if (franchises.length) result.franchises = franchises;

  const collections = toStringArray(r.collections, 15);
  if (collections.length) result.collections = collections;

  const similarGames = normalizeSimilarGames(r.similarGames);
  if (similarGames) result.similarGames = similarGames;

  const websites = normalizeWebsites(r.websites);
  if (websites) result.websites = websites;

  if (youtubeVideoIds.length) result.youtubeVideoIds = youtubeVideoIds;

  const platformReleases = normalizePlatformReleases(r.platformReleases);
  if (platformReleases) result.platformReleases = platformReleases;

  if (typeof r.syncedAt === "number" && Number.isFinite(r.syncedAt)) {
    result.syncedAt = Math.trunc(r.syncedAt);
  }
  if (
    typeof r.artworkSchemaVersion === "number" &&
    Number.isInteger(r.artworkSchemaVersion) &&
    r.artworkSchemaVersion > 0
  ) {
    result.artworkSchemaVersion = r.artworkSchemaVersion;
  }

  return result;
}

function classifyHttpError(
  status: number,
  body?: { error?: string; code?: string } | null,
  retryAfterHeader?: string | null,
): { errorKind: IgdbErrorKind; message: string; retryAfterMs?: number } {
  const serverMsg = typeof body?.error === "string" && body.error.trim() ? body.error.trim() : null;
  if (status === 401) {
    return {
      errorKind: "auth_required",
      message: serverMsg ?? "Faça login para consultar o catálogo IGDB.",
    };
  }
  if (status === 429) {
    const sec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
    const retryAfterMs = Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 2000;
    return {
      errorKind: "rate_limited",
      message:
        serverMsg ??
        "Muitas requisições ao IGDB em pouco tempo. Aguarde alguns segundos e tente novamente.",
      retryAfterMs,
    };
  }
  if (status === 503 || status === 404 || body?.code === "IGDB_NOT_CONFIGURED") {
    return {
      errorKind: "not_configured",
      message: serverMsg ?? "IGDB não configurado no servidor.",
    };
  }
  if (status === 400) {
    return {
      errorKind: "invalid_request",
      message: serverMsg ?? "Requisição IGDB inválida.",
    };
  }
  return {
    errorKind: "upstream_error",
    message: serverMsg ?? "Erro ao consultar a API IGDB.",
  };
}

async function requestIgdb<T extends IgdbResponse>(
  payload: IgdbRequest,
  signal?: AbortSignal,
  preferGet = true,
): Promise<IgdbResult<T>> {
  let res: Response;
  try {
    if (preferGet && payload.action !== "batchRefresh") {
      const params = new URLSearchParams({ action: payload.action });
      if (payload.action === "search") {
        params.set("query", payload.query);
        if (payload.limit !== undefined) params.set("limit", String(payload.limit));
      } else if (payload.action === "details" || payload.action === "screenshots") {
        params.set("igdbId", String(payload.igdbId));
      } else if (payload.action === "releases") {
        params.set("year", String(payload.year));
        params.set("month", String(payload.month));
      }
      res = await fetch(`${IGDB_ENDPOINT}?${params.toString()}`, {
        method: "GET",
        credentials: "include",
        headers: { Accept: "application/json" },
        signal,
      });
    } else {
      res = await fetch(IGDB_ENDPOINT, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal,
      });
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return {
      ok: false,
      errorKind: "network_error",
      message: "Erro de conexão ao consultar o servidor IGDB.",
    };
  }

  const contentType = res.headers.get("content-type") || "";
  let parsedBody: unknown = null;
  if (contentType.includes("application/json")) {
    try {
      parsedBody = await res.json();
    } catch {
      parsedBody = null;
    }
  }

  if (!res.ok) {
    const classified = classifyHttpError(
      res.status,
      parsedBody as { error?: string; code?: string } | null,
      res.headers.get("retry-after"),
    );
    return {
      ok: false,
      errorKind: classified.errorKind,
      message: classified.message,
      status: res.status,
      retryAfterMs: classified.retryAfterMs,
    };
  }

  if (!parsedBody || typeof parsedBody !== "object") {
    return {
      ok: false,
      errorKind: "upstream_error",
      message: "Resposta inválida do servidor IGDB.",
      status: res.status,
    };
  }

  const data = parsedBody as T & { cached?: boolean };
  return { ok: true, data, cached: data.cached };
}

/**
 * Checks whether server-side IGDB proxy credentials are configured.
 */
export async function checkStatus(force = false): Promise<boolean> {
  if (!force && statusCache && statusCache.expiresAt > Date.now()) {
    return statusCache.value;
  }
  const result = await requestIgdb<Extract<IgdbResponse, { action: "status" }>>({
    action: "status",
  });
  if (result.ok && result.data.action === "status") {
    const configured = Boolean(result.data.configured);
    statusCache = { value: configured, expiresAt: Date.now() + 60_000 };
    return configured;
  }
  statusCache = { value: false, expiresAt: Date.now() + 15_000 };
  return false;
}

/**
 * Searches IGDB games via server proxy, returning a typed Result (never swallows 401/429/5xx).
 * Uses a 10-minute client LRU cache.
 */
export async function searchGamesResult(
  query: string,
  signal?: AbortSignal,
  limit = 12,
): Promise<IgdbResult<IgdbGame[]>> {
  const trimmed = query.trim();
  if (trimmed.length < 2) {
    return { ok: true, data: [], cached: true };
  }

  const cacheKey = `${limit}:${trimmed.toLowerCase()}`;
  const cached = searchCache.get(cacheKey);
  if (cached) {
    return { ok: true, data: cached, cached: true };
  }

  const res = await requestIgdb<Extract<IgdbResponse, { action: "search" }>>(
    { action: "search", query: trimmed, limit },
    signal,
  );
  if (!res.ok) return res;
  if (res.data.action !== "search" || !Array.isArray(res.data.results)) {
    return {
      ok: false,
      errorKind: "upstream_error",
      message: "Formato de resposta inesperado na busca IGDB.",
    };
  }

  const normalized = res.data.results
    .map(normalizeIgdbGame)
    .filter((g): g is IgdbGame => g !== null);

  searchCache.set(cacheKey, normalized, SEARCH_CACHE_TTL_MS);
  return { ok: true, data: normalized, cached: res.cached };
}

/**
 * Searches IGDB games and throws `IgdbServiceError` on HTTP/network failure
 * (never silently returning [] for 401/429/5xx). Rethrows AbortError if aborted.
 */
export async function searchGames(
  query: string,
  signal?: AbortSignal,
  limit = 12,
): Promise<IgdbGame[]> {
  const res = await searchGamesResult(query, signal, limit);
  if (!res.ok) {
    throw new IgdbServiceError(res.errorKind, res.message, res.status, res.retryAfterMs);
  }
  return res.data;
}

/**
 * Fetches rich IGDB v4 details for a single game (including artworks, timeToBeat,
 * websites, trailers, franchises, similarGames and platformReleases).
 * Uses a 30-minute client LRU cache.
 */
export async function fetchGameDetails(
  igdbId: number,
  signal?: AbortSignal,
  force = false,
): Promise<IgdbResult<IgdbGame | null>> {
  if (!Number.isInteger(igdbId) || igdbId <= 0) {
    return {
      ok: false,
      errorKind: "invalid_request",
      message: "ID IGDB inválido.",
    };
  }

  if (!force) {
    const cached = detailsCache.get(igdbId);
    if (cached !== undefined) {
      return { ok: true, data: cached, cached: true };
    }
  }

  const res = await requestIgdb<Extract<IgdbResponse, { action: "details" }>>(
    { action: "details", igdbId },
    signal,
  );
  if (!res.ok) return res;
  if (res.data.action !== "details") {
    return {
      ok: false,
      errorKind: "upstream_error",
      message: "Formato inesperado nos detalhes do jogo IGDB.",
    };
  }

  const game = res.data.game ? normalizeIgdbGame(res.data.game) : null;
  detailsCache.set(igdbId, game, DETAILS_CACHE_TTL_MS);
  return { ok: true, data: game, cached: res.cached };
}

export interface BatchRefreshData {
  games: IgdbGame[];
  notFoundIds: number[];
}

/**
 * Refreshes IGDB metadata + timeToBeat for up to 500 igdbIds in a single multiquery request.
 */
export async function batchRefreshGames(
  igdbIds: number[],
  signal?: AbortSignal,
): Promise<IgdbResult<BatchRefreshData>> {
  const uniqueIds = Array.from(
    new Set(igdbIds.filter((id) => Number.isInteger(id) && id > 0)),
  ).slice(0, 500);

  if (!uniqueIds.length) {
    return { ok: true, data: { games: [], notFoundIds: [] } };
  }

  const res = await requestIgdb<Extract<IgdbResponse, { action: "batchRefresh" }>>(
    { action: "batchRefresh", igdbIds: uniqueIds },
    signal,
    false,
  );
  if (!res.ok) return res;
  if (res.data.action !== "batchRefresh" || !Array.isArray(res.data.games)) {
    return {
      ok: false,
      errorKind: "upstream_error",
      message: "Resposta inválida na atualização em lote do IGDB.",
    };
  }

  const games = res.data.games
    .map(normalizeIgdbGame)
    .filter((g): g is IgdbGame => g !== null);

  for (const g of games) {
    detailsCache.delete(g.id);
  }

  return {
    ok: true,
    data: {
      games,
      notFoundIds: Array.isArray(res.data.notFoundIds) ? res.data.notFoundIds : [],
    },
  };
}

/** Convenience alias for `batchRefreshGames`. */
export const batchRefresh = batchRefreshGames;

export interface ReleasesFetchResult {
  releases: IgdbReleaseItem[];
  configured: boolean;
  requiresAuth?: boolean;
  errorKind?: IgdbErrorKind;
  error?: string;
  retryAfterMs?: number;
}

/**
 * Fetches monthly IGDB releases (month is 0-indexed: 0..11) with typed error reporting,
 * LRU memory cache and AbortSignal.
 */
export async function fetchReleases(
  year: number,
  month: number,
  signal?: AbortSignal,
): Promise<ReleasesFetchResult> {
  const key = `${year}-${String(month + 1).padStart(2, "0")}`;
  const cached = releasesCache.get(key);
  if (cached) {
    return { releases: cached, configured: true };
  }

  const res = await requestIgdb<Extract<IgdbResponse, { action: "releases" }>>(
    { action: "releases", year, month },
    signal,
  );

  if (!res.ok) {
    if (res.errorKind === "auth_required") {
      return {
        releases: [],
        configured: true,
        requiresAuth: true,
        errorKind: res.errorKind,
        error: "Faça login para ver o calendário de lançamentos.",
      };
    }
    if (res.errorKind === "not_configured") {
      return {
        releases: [],
        configured: false,
        errorKind: res.errorKind,
      };
    }
    return {
      releases: [],
      configured:
        res.errorKind === "network_error" ? (statusCache?.value ?? false) : true,
      errorKind: res.errorKind,
      error: res.message,
      retryAfterMs: res.retryAfterMs,
    };
  }

  const rawList = Array.isArray(res.data.releases) ? res.data.releases : [];
  const normalized: IgdbReleaseItem[] = rawList.map((r) => {
    const coverImageId = r.coverImageId ?? extractIgdbImageId(r.cover_url);
    const cover_url =
      safeUrl(r.cover_url) ??
      (coverImageId ? igdbCoverUrl(coverImageId, "cover_big") : null);
    const cover_small_url =
      safeUrl(r.cover_small_url) ??
      (coverImageId ? igdbCoverUrl(coverImageId, "cover_small") : cover_url);
    return {
      ...r,
      coverImageId: coverImageId ?? null,
      cover_url,
      cover_small_url,
      platforms: Array.from(
        new Set((r.platforms || []).map((p) => normalizePlatformName(p)).filter(Boolean)),
      ),
      releasePlatforms: r.releasePlatforms
        ? Array.from(
            new Set(r.releasePlatforms.map((p) => normalizePlatformName(p)).filter(Boolean)),
          )
        : undefined,
      genres: Array.isArray(r.genres) ? r.genres : [],
    };
  });

  releasesCache.set(key, normalized, RELEASES_CACHE_TTL_MS);
  return { releases: normalized, configured: true };
}

/**
 * Fetches screenshot image_ids for an IGDB game, returning a typed Result.
 */
export async function fetchScreenshotsResult(
  igdbId: number,
  signal?: AbortSignal,
): Promise<IgdbResult<string[]>> {
  const cached = screenshotsCache.get(igdbId);
  if (cached) {
    return { ok: true, data: cached, cached: true };
  }

  const res = await requestIgdb<Extract<IgdbResponse, { action: "screenshots" }>>(
    { action: "screenshots", igdbId },
    signal,
  );
  if (!res.ok) return res;

  const list =
    res.data.action === "screenshots" && Array.isArray(res.data.screenshots)
      ? res.data.screenshots.filter((s): s is string => typeof s === "string" && s.length > 0)
      : [];
  screenshotsCache.set(igdbId, list, SCREENSHOTS_CACHE_TTL_MS);
  return { ok: true, data: list, cached: res.cached };
}

/**
 * Fetches screenshot image_ids for an IGDB game (throws `IgdbServiceError` on HTTP/network failure).
 */
export async function fetchScreenshots(
  igdbId: number,
  signal?: AbortSignal,
): Promise<string[]> {
  const res = await fetchScreenshotsResult(igdbId, signal);
  if (!res.ok) {
    throw new IgdbServiceError(res.errorKind, res.message, res.status, res.retryAfterMs);
  }
  return res.data;
}

export function clearIgdbCaches(): void {
  searchCache.clear();
  detailsCache.clear();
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
