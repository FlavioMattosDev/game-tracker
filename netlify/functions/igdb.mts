import { getStore } from "@netlify/blobs";
import type { Config, Context } from "@netlify/functions";
import {
  getIgdbGameTypeLabel,
  getIgdbWebsiteLabel,
  normalizePlatformName,
} from "../../src/config/constants.ts";
import type {
  IgdbGame,
  IgdbReleaseItem,
  IgdbReleasePlatformDate,
  IgdbResponse,
  IgdbSimilarGame,
  IgdbTimeToBeat,
  IgdbWebsite,
} from "../../src/types/models.ts";
import { requireUser } from "../lib/auth.mts";
import {
  cachedJsonResponse,
  errorResponse,
  extractErrorMessage,
  jsonResponse,
  methodNotAllowed,
  readJsonBody,
} from "../lib/http.mts";
import { igdbRequestSchema, isSafeHttpUrl } from "../lib/validation.mts";

const CACHE_STORE_NAME = "igdb-cache";
const TOKEN_CACHE_KEY = "v6:twitch-oauth-token";
const ARTWORK_SCHEMA_VERSION = 3;
const UPSTREAM_TIMEOUT_MS = 8_000;
const SEARCH_TTL_MS = 30 * 60 * 1000; // 30 min
const DETAILS_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const RELEASES_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const PAST_RELEASES_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const SCREENSHOTS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

interface MemoryCacheEntry {
  value: unknown;
  expiresAt: number;
}

const memoryCache = new Map<string, MemoryCacheEntry>();
let memoryToken: { token: string; expiresAt: number } | null = null;
let inFlightTokenPromise: Promise<string> | null = null;

class IgdbUpstreamError extends Error {
  status: number;
  retryAfterMs?: number;

  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message);
    this.name = "IgdbUpstreamError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function getEnv(key: string): string | undefined {
  if (typeof Netlify !== "undefined" && Netlify?.env) {
    return Netlify.env.get(key);
  }
  return process.env[key];
}

function getTwitchCreds(): { clientId: string; clientSecret: string } | null {
  const clientId = getEnv("TWITCH_CLIENT_ID")?.trim();
  const clientSecret = getEnv("TWITCH_CLIENT_SECRET")?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

async function cacheGet<T>(key: string): Promise<T | null> {
  const mem = memoryCache.get(key);
  if (mem && mem.expiresAt > Date.now()) {
    return mem.value as T;
  }
  if (mem) memoryCache.delete(key);

  try {
    const store = getStore(CACHE_STORE_NAME);
    const entry = await store.getWithMetadata(key, { type: "json" });
    if (entry === null) return null;
    const exp = Number(entry.metadata?.expiresAt ?? 0);
    if (!exp || exp <= Date.now()) {
      await store.delete(key).catch(() => {});
      return null;
    }
    memoryCache.set(key, { value: entry.data, expiresAt: exp });
    return entry.data as T;
  } catch {
    // Graceful fallback when Blobs is unavailable in a local environment
    return null;
  }
}

async function cacheSet(key: string, value: unknown, ttlMs: number): Promise<void> {
  const expiresAt = Date.now() + ttlMs;
  memoryCache.set(key, { value, expiresAt });
  if (memoryCache.size > 300) {
    const oldest = memoryCache.keys().next().value;
    if (oldest) memoryCache.delete(oldest);
  }

  try {
    const store = getStore(CACHE_STORE_NAME);
    await store.setJSON(key, value, { metadata: { expiresAt } });
  } catch {
    // Non-fatal: cache write skipped if Blobs is unavailable
  }
}

async function cacheDelete(key: string): Promise<void> {
  memoryCache.delete(key);
  try {
    const store = getStore(CACHE_STORE_NAME);
    await store.delete(key);
  } catch {
    // Non-fatal in local/test environments
  }
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const num = Number(headerVal);
  if (Number.isFinite(num) && num >= 0) {
    return Math.min(Math.round(num * 1000), 10_000);
  }
  const parsedDate = Date.parse(headerVal);
  if (!Number.isNaN(parsedDate)) {
    const diff = parsedDate - Date.now();
    if (diff > 0) return Math.min(diff, 10_000);
  }
  return undefined;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function getAccessToken(
  creds: { clientId: string; clientSecret: string },
  forceRefresh = false,
): Promise<string> {
  if (!forceRefresh) {
    if (memoryToken && memoryToken.expiresAt > Date.now()) {
      return memoryToken.token;
    }

    const cached = await cacheGet<{ token: string; expiresAt: number }>(
      TOKEN_CACHE_KEY,
    );
    if (cached && cached.expiresAt > Date.now()) {
      memoryToken = cached;
      return cached.token;
    }
  } else {
    memoryToken = null;
    await cacheDelete(TOKEN_CACHE_KEY);
  }

  if (inFlightTokenPromise) {
    return inFlightTokenPromise;
  }

  const fetchToken = (async () => {
    const params = new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      grant_type: "client_credentials",
    });
    const res = await fetch(`https://id.twitch.tv/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new IgdbUpstreamError(`Twitch OAuth falhou (${res.status}).`, res.status);
    }
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) {
      throw new IgdbUpstreamError("Twitch OAuth não retornou access_token.", 502);
    }

    const ttlMs = Math.max(60_000, ((data.expires_in ?? 3600) - 180) * 1000);
    const record = { token: data.access_token, expiresAt: Date.now() + ttlMs };
    memoryToken = record;
    await cacheSet(TOKEN_CACHE_KEY, record, ttlMs);
    return data.access_token;
  })();

  inFlightTokenPromise = fetchToken;
  try {
    return await fetchToken;
  } finally {
    if (inFlightTokenPromise === fetchToken) {
      inFlightTokenPromise = null;
    }
  }
}

async function postIgdbUpstream<T>(
  creds: { clientId: string; clientSecret: string },
  endpoint: "games" | "release_dates" | "game_time_to_beats" | "multiquery",
  apicalypseBody: string,
): Promise<T[]> {
  let retriedAuth = false;
  const maxRateRetries = 2;

  for (let attempt = 0; attempt <= maxRateRetries; attempt++) {
    const token = await getAccessToken(creds, retriedAuth && attempt === 0);
    const res = await fetch(`https://api.igdb.com/v4/${endpoint}`, {
      method: "POST",
      headers: {
        "Client-ID": creds.clientId,
        Authorization: `Bearer ${token}`,
        "Content-Type": "text/plain",
        Accept: "application/json",
      },
      body: apicalypseBody,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if (res.status === 401 && !retriedAuth) {
      // Token invalidated early — clear BOTH memory AND Netlify Blobs cache before retrying
      retriedAuth = true;
      memoryToken = null;
      await cacheDelete(TOKEN_CACHE_KEY);
      const freshToken = await getAccessToken(creds, true);
      const retry = await fetch(`https://api.igdb.com/v4/${endpoint}`, {
        method: "POST",
        headers: {
          "Client-ID": creds.clientId,
          Authorization: `Bearer ${freshToken}`,
          "Content-Type": "text/plain",
          Accept: "application/json",
        },
        body: apicalypseBody,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      if (retry.ok) {
        const retryData = await retry.json();
        return Array.isArray(retryData) ? (retryData as T[]) : [];
      }
      const retryAfterMs = parseRetryAfterMs(retry.headers.get("retry-after"));
      if (retry.status === 429 && attempt < maxRateRetries) {
        await sleep(Math.min(retryAfterMs ?? 500 * 2 ** attempt, 2_000));
        continue;
      }
      throw new IgdbUpstreamError(
        `IGDB ${endpoint} falhou (${retry.status}).`,
        retry.status,
        retryAfterMs,
      );
    }

    if (
      (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) &&
      attempt < maxRateRetries
    ) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      const backoff = Math.min(retryAfterMs ?? 450 * 2 ** attempt, 2_000);
      await sleep(backoff);
      continue;
    }

    if (!res.ok) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      throw new IgdbUpstreamError(
        `IGDB ${endpoint} falhou (${res.status}).`,
        res.status,
        retryAfterMs,
      );
    }

    const data = await res.json();
    return Array.isArray(data) ? (data as T[]) : [];
  }

  throw new IgdbUpstreamError(`IGDB ${endpoint} excedeu tentativas.`, 502);
}

interface MultiQueryResultBlock<T = unknown> {
  name: string;
  result: T[];
}

function getMultiBlock<T>(blocks: MultiQueryResultBlock[], name: string): T[] {
  const found = blocks.find((b) => b.name === name);
  return Array.isArray(found?.result) ? (found.result as T[]) : [];
}

function buildIgdbImageUrl(imageId: string, size: string): string {
  const clean = imageId.replace(/[^a-zA-Z0-9_-]/g, "");
  return `https://images.igdb.com/igdb/image/upload/t_${size}/${clean}.jpg`;
}

function unixToIsoDate(ts: number | undefined | null): string | null {
  if (typeof ts !== "number" || !Number.isFinite(ts)) return null;
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function unixToHumanDate(ts: number | undefined | null): string | null {
  if (typeof ts !== "number" || !Number.isFinite(ts)) return null;
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

const GAME_TYPE_NAME_MAP: Record<string, string> = {
  "main game": "Jogo Base",
  dlc: "DLC",
  "dlc / add-on": "DLC",
  expansion: "Expansão",
  bundle: "Bundle",
  "standalone expansion": "Expansão Standalone",
  mod: "Mod",
  episode: "Episódio",
  season: "Temporada",
  remake: "Remake",
  remaster: "Remaster",
  "expanded game": "Edição",
  port: "Port",
  fork: "Fork",
  pack: "Pack",
  "pack / addon": "Pack",
  update: "Atualização",
};

interface RawGameType {
  id?: number;
  type?: string;
}

interface RawIgdbWebsite {
  url?: string;
  category?: number;
  type?: number | { id?: number; type?: string };
}

interface RawIgdbSimilarGame {
  id?: number;
  name?: string;
  cover?: { image_id?: string };
  first_release_date?: number;
  total_rating?: number;
  rating?: number;
}

interface RawIgdbArtwork {
  image_id?: string;
  width?: number;
  height?: number;
  alpha_channel?: boolean;
  artwork_type?: number | { id?: number; name?: string; type?: string };
}

interface RawIgdbGame {
  id: number;
  name: string;
  slug?: string;
  game_type?: number | RawGameType;
  category?: number;
  cover?: { image_id?: string };
  artworks?: RawIgdbArtwork[];
  screenshots?: Array<{ image_id?: string }>;
  summary?: string;
  genres?: Array<{ name?: string }>;
  themes?: Array<{ name?: string }>;
  game_modes?: Array<{ name?: string }>;
  rating?: number;
  aggregated_rating?: number;
  total_rating?: number;
  hypes?: number;
  first_release_date?: number;
  involved_companies?: Array<{
    developer?: boolean;
    publisher?: boolean;
    company?: { name?: string };
  }>;
  platforms?: Array<{ name?: string }>;
  franchise?: { name?: string };
  franchises?: Array<{ name?: string }>;
  collections?: Array<{ name?: string }>;
  similar_games?: RawIgdbSimilarGame[];
  websites?: RawIgdbWebsite[];
  videos?: Array<{ video_id?: string }>;
}

interface RawIgdbTimeToBeat {
  game_id?: number;
  hastily?: number;
  normally?: number;
  completely?: number;
}

interface RawIgdbReleaseDate {
  date?: number;
  human?: string;
  platform?: { name?: string };
  game?: RawIgdbGame;
}

function extractGameType(raw: RawIgdbGame): {
  gameType: string | null;
  gameTypeId: number | null;
} {
  let typeId: number | null = null;
  let rawLabel: string | null = null;

  if (typeof raw.game_type === "number") {
    typeId = raw.game_type;
  } else if (raw.game_type && typeof raw.game_type === "object") {
    if (typeof raw.game_type.id === "number") typeId = raw.game_type.id;
    if (typeof raw.game_type.type === "string" && raw.game_type.type.trim()) {
      rawLabel = raw.game_type.type.trim();
    }
  } else if (typeof raw.category === "number") {
    typeId = raw.category;
  }

  if (rawLabel) {
    const mapped = GAME_TYPE_NAME_MAP[rawLabel.toLowerCase()];
    return { gameType: mapped ?? rawLabel, gameTypeId: typeId };
  }
  const byId = getIgdbGameTypeLabel(typeId);
  return { gameType: byId, gameTypeId: typeId };
}

function extractCompanies(companies: RawIgdbGame["involved_companies"]): {
  developer: string | null;
  developers: string[];
  publishers: string[];
} {
  const developers: string[] = [];
  const publishers: string[] = [];
  let fallback: string | null = null;

  for (const entry of companies ?? []) {
    const name = entry.company?.name?.trim();
    if (!name) continue;
    if (!fallback) fallback = name;
    if (entry.developer && !developers.includes(name)) {
      developers.push(name);
    }
    if (entry.publisher && !publishers.includes(name)) {
      publishers.push(name);
    }
  }

  return {
    developer: developers[0] ?? fallback,
    developers: developers.length ? developers : fallback ? [fallback] : [],
    publishers,
  };
}

function extractNormalizedPlatforms(
  platforms: Array<{ name?: string }> | undefined,
): string[] {
  const out: string[] = [];
  for (const p of platforms ?? []) {
    const norm = normalizePlatformName(p.name);
    if (norm && !out.includes(norm)) out.push(norm);
  }
  return out;
}

function extractUniqueNames(items: Array<{ name?: string }> | undefined): string[] {
  const out: string[] = [];
  for (const item of items ?? []) {
    const name = item?.name?.trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

function extractImageIds(
  items: Array<{ image_id?: string }> | undefined,
  max = 12,
): string[] {
  const out: string[] = [];
  for (const item of items ?? []) {
    const id = item?.image_id?.trim();
    if (id && !out.includes(id)) {
      out.push(id);
      if (out.length >= max) break;
    }
  }
  return out;
}

const BANNER_MIN_WIDTH = 600;
const BANNER_MIN_RATIO = 1.3;
const BANNER_MAX_RATIO = 2.25;
const BANNER_REJECT_TYPE_IDS = new Set([5, 6, 7]);
const BANNER_SCENIC_TYPE_IDS = new Set([1, 2, 3]);
const BANNER_REJECT_NAME_RE = /logo|icon|cover/i;
const BANNER_SCENIC_NAME_RE = /artwork|key art without|concept|banner/i;

function readArtworkType(a: RawIgdbArtwork): { id?: number; name: string } {
  const t = a.artwork_type;
  if (typeof t === "number") return { id: t, name: "" };
  if (t && typeof t === "object") {
    return {
      id: typeof t.id === "number" ? t.id : undefined,
      name: (t.name ?? t.type ?? "").trim(),
    };
  }
  return { name: "" };
}

/**
 * Strict allowlist of banner-worthy artworks. Rejects transparent/alpha art, logos
 * (artwork_type 5/6/7 or names containing logo/icon/cover), missing/small dimensions
 * and anything outside the cinematic 1.30..2.25 aspect-ratio band (drops ultra-wide wordmarks).
 * Ranks scenic types first, then closeness to 16:9 and resolution.
 */
export function selectBannerArtworkIds(
  artworks: RawIgdbArtwork[] | undefined,
  max = 8,
): string[] {
  if (!artworks?.length) return [];

  interface Candidate {
    id: string;
    tier: 1 | 2;
    ratioDelta: number;
    area: number;
  }
  const candidates: Candidate[] = [];

  for (const a of artworks) {
    const id = a?.image_id?.trim();
    if (!id) continue;
    if (a.alpha_channel === true) continue;

    const { id: typeId, name } = readArtworkType(a);
    if (typeId !== undefined && BANNER_REJECT_TYPE_IDS.has(typeId)) continue;
    if (name && BANNER_REJECT_NAME_RE.test(name)) continue;

    const w = a.width;
    const h = a.height;
    if (typeof w !== "number" || typeof h !== "number" || !(w > 0) || !(h > 0)) continue;
    if (w < BANNER_MIN_WIDTH) continue;
    const ratio = w / h;
    if (ratio < BANNER_MIN_RATIO || ratio > BANNER_MAX_RATIO) continue;

    const scenic =
      (typeId !== undefined && BANNER_SCENIC_TYPE_IDS.has(typeId)) ||
      (name !== "" && BANNER_SCENIC_NAME_RE.test(name));

    candidates.push({
      id,
      tier: scenic ? 1 : 2,
      ratioDelta: Math.abs(ratio - 1.778),
      area: w * h,
    });
  }

  candidates.sort(
    (a, b) =>
      a.tier - b.tier || a.ratioDelta - b.ratioDelta || b.area - a.area,
  );

  const out: string[] = [];
  for (const c of candidates) {
    if (!out.includes(c.id)) {
      out.push(c.id);
      if (out.length >= max) break;
    }
  }
  return out;
}

function inferWebsiteLabelFromUrl(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes("steampowered.com")) return "Steam";
    if (host.includes("playstation.com")) return "PlayStation";
    if (host.includes("xbox.com") || host.includes("microsoft.com")) return "Xbox";
    if (host.includes("nintendo.")) return "Nintendo";
    if (host.includes("epicgames.com")) return "Epic Games";
    if (host.includes("gog.com")) return "GOG";
    if (host.includes("itch.io")) return "itch.io";
    if (host.includes("metacritic.com")) return "Metacritic";
    if (host.includes("wikipedia.org")) return "Wikipedia";
    if (host.includes("apple.com")) return "App Store";
    if (host.includes("play.google.com")) return "Google Play";
    if (host.includes("discord.gg") || host.includes("discord.com")) return "Discord";
    return null;
  } catch {
    return null;
  }
}

const PREFERRED_WEBSITE_CATEGORIES = new Set([1, 3, 10, 11, 12, 13, 15, 16, 17, 18, 22, 23, 24]);

function extractWebsites(websites: RawIgdbWebsite[] | undefined): IgdbWebsite[] {
  const out: IgdbWebsite[] = [];
  const seenUrls = new Set<string>();
  const seenLabels = new Set<string>();

  for (const w of websites ?? []) {
    const url = w.url?.trim();
    if (!url || !isSafeHttpUrl(url) || seenUrls.has(url)) continue;

    let category = 0;
    let label: string | null = null;
    if (typeof w.type === "number") {
      category = w.type;
    } else if (w.type && typeof w.type === "object") {
      if (typeof w.type.id === "number") category = w.type.id;
      if (typeof w.type.type === "string" && w.type.type.trim()) {
        label = w.type.type.trim();
      }
    } else if (typeof w.category === "number") {
      category = w.category;
    }

    const mappedByCat = getIgdbWebsiteLabel(category);
    const inferred = inferWebsiteLabelFromUrl(url);
    const finalLabel = inferred ?? mappedByCat ?? label;
    if (!finalLabel) continue;
    if (category > 0 && !PREFERRED_WEBSITE_CATEGORIES.has(category) && !inferred) {
      continue;
    }
    if (seenLabels.has(finalLabel)) continue;

    seenUrls.add(url);
    seenLabels.add(finalLabel);
    out.push({ category, label: finalLabel, url });
    if (out.length >= 10) break;
  }

  return out;
}

function secondsToHours(secs: number | undefined): number | null {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs <= 0) return null;
  return Math.round((secs / 3600) * 10) / 10;
}

function extractTimeToBeat(raw: RawIgdbTimeToBeat | undefined): IgdbTimeToBeat | null {
  if (!raw) return null;
  const hastily = secondsToHours(raw.hastily);
  const normally = secondsToHours(raw.normally);
  const completely = secondsToHours(raw.completely);
  if (hastily === null && normally === null && completely === null) return null;
  return { hastily, normally, completely };
}

function extractPlatformReleases(
  rawReleases: RawIgdbReleaseDate[] | undefined,
): IgdbReleasePlatformDate[] {
  const out: IgdbReleasePlatformDate[] = [];
  const seen = new Set<string>();

  for (const rel of rawReleases ?? []) {
    const platform = normalizePlatformName(rel.platform?.name);
    if (!platform) continue;
    const timestamp = typeof rel.date === "number" ? rel.date : null;
    const date = unixToIsoDate(timestamp);
    const human = rel.human?.trim() || unixToHumanDate(timestamp);
    const dedupKey = `${platform}:${date ?? human ?? ""}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push({ platform, date, human, timestamp });
    if (out.length >= 30) break;
  }

  return out;
}

function extractSimilarGames(
  similar: RawIgdbSimilarGame[] | undefined,
): IgdbSimilarGame[] {
  const out: IgdbSimilarGame[] = [];
  for (const s of similar ?? []) {
    if (!s.id || !s.name?.trim()) continue;
    const coverImageId = s.cover?.image_id?.trim() || null;
    const ratingVal =
      typeof s.total_rating === "number"
        ? Math.round(s.total_rating)
        : typeof s.rating === "number"
          ? Math.round(s.rating)
          : null;
    out.push({
      id: s.id,
      name: s.name.trim(),
      coverImageId,
      cover_url: coverImageId ? buildIgdbImageUrl(coverImageId, "cover_big") : null,
      year: s.first_release_date
        ? new Date(s.first_release_date * 1000).getUTCFullYear()
        : null,
      rating: ratingVal,
    });
    if (out.length >= 10) break;
  }
  return out;
}

function normalizeIgdbGamePayload(
  r: RawIgdbGame,
  options?: {
    ttb?: RawIgdbTimeToBeat;
    releaseDates?: RawIgdbReleaseDate[];
    includeRich?: boolean;
  },
): IgdbGame {
  const coverImageId = r.cover?.image_id?.trim() || null;
  const { developer, developers, publishers } = extractCompanies(r.involved_companies);
  const { gameType, gameTypeId } = extractGameType(r);
  const screenshotImageIds = extractImageIds(r.screenshots, 12);
  const artworkImageIds = selectBannerArtworkIds(r.artworks, 8);
  const releaseDate = unixToIsoDate(r.first_release_date);
  const platformReleases = options?.releaseDates
    ? extractPlatformReleases(options.releaseDates)
    : undefined;

  const firstHuman =
    platformReleases?.find((p) => p.human)?.human ??
    unixToHumanDate(r.first_release_date);

  const franchises = extractUniqueNames([
    ...(r.franchise ? [r.franchise] : []),
    ...(r.franchises ?? []),
  ]);
  const collections = extractUniqueNames(r.collections);

  const youtubeVideoIds = Array.from(
    new Set(
      (r.videos ?? [])
        .map((v) => v.video_id?.trim())
        .filter((id): id is string => Boolean(id)),
    ),
  ).slice(0, 6);

  const base: IgdbGame = {
    id: r.id,
    name: r.name.trim(),
    slug: r.slug?.trim() || null,
    gameType,
    gameTypeId,
    coverImageId,
    cover_url: coverImageId ? buildIgdbImageUrl(coverImageId, "cover_big") : null,
    summary: r.summary?.trim() || null,
    genres: extractUniqueNames(r.genres),
    rating: typeof r.rating === "number" ? Math.round(r.rating) : null,
    aggregatedRating:
      typeof r.aggregated_rating === "number" ? Math.round(r.aggregated_rating) : null,
    totalRating:
      typeof r.total_rating === "number" ? Math.round(r.total_rating) : null,
    hypes: typeof r.hypes === "number" ? Math.max(0, Math.round(r.hypes)) : null,
    year: r.first_release_date
      ? new Date(r.first_release_date * 1000).getUTCFullYear()
      : null,
    releaseDate,
    releaseDateHuman: firstHuman,
    developer,
    developers,
    publishers,
    platforms: extractNormalizedPlatforms(r.platforms),
    screenshots: screenshotImageIds,
    screenshotImageIds,
    syncedAt: Date.now(),
  };

  if (options?.includeRich) {
    base.artworkImageIds = artworkImageIds;
    base.artworkSchemaVersion = ARTWORK_SCHEMA_VERSION;
    base.themes = extractUniqueNames(r.themes);
    base.gameModes = extractUniqueNames(r.game_modes);
    base.timeToBeat = extractTimeToBeat(options.ttb);
    base.franchises = franchises;
    base.collections = collections;
    base.similarGames = extractSimilarGames(r.similar_games);
    base.websites = extractWebsites(r.websites);
    base.youtubeVideoIds = youtubeVideoIds;
    if (platformReleases?.length) {
      base.platformReleases = platformReleases;
    }
  }

  return base;
}

const RICH_GAME_FIELDS = [
  "name",
  "slug",
  "game_type.type",
  "cover.image_id",
  "artworks.image_id",
  "artworks.width",
  "artworks.height",
  "artworks.alpha_channel",
  "artworks.artwork_type.id",
  "artworks.artwork_type.name",
  "screenshots.image_id",
  "summary",
  "genres.name",
  "themes.name",
  "game_modes.name",
  "rating",
  "aggregated_rating",
  "total_rating",
  "hypes",
  "first_release_date",
  "involved_companies.developer",
  "involved_companies.publisher",
  "involved_companies.company.name",
  "platforms.name",
  "franchise.name",
  "franchises.name",
  "collections.name",
  "similar_games.id",
  "similar_games.name",
  "similar_games.cover.image_id",
  "similar_games.first_release_date",
  "similar_games.total_rating",
  "similar_games.rating",
  "websites.url",
  "websites.type.type",
  "videos.video_id",
].join(",");

const SEARCH_GAME_FIELDS = [
  "name",
  "slug",
  "game_type.type",
  "cover.image_id",
  "summary",
  "genres.name",
  "rating",
  "aggregated_rating",
  "total_rating",
  "hypes",
  "first_release_date",
  "involved_companies.developer",
  "involved_companies.publisher",
  "involved_companies.company.name",
  "platforms.name",
].join(",");

function sanitizeSearchTerm(raw: string): string {
  return raw
    .replace(/["\\\r\n;]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function parseGetPayload(url: URL): Record<string, unknown> {
  const action = url.searchParams.get("action")?.trim() ?? "";
  if (action === "status") return { action };
  if (action === "search") {
    const query = url.searchParams.get("query") ?? "";
    const rawLimit = url.searchParams.get("limit");
    return {
      action,
      query,
      ...(rawLimit !== null ? { limit: Number(rawLimit) } : {}),
    };
  }
  if (action === "details" || action === "screenshots") {
    return { action, igdbId: Number(url.searchParams.get("igdbId")) };
  }
  if (action === "releases") {
    return {
      action,
      year: Number(url.searchParams.get("year")),
      month: Number(url.searchParams.get("month")),
    };
  }
  if (action === "batchRefresh") {
    const rawIds = url.searchParams.get("igdbIds") ?? "";
    const igdbIds = rawIds
      .split(",")
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    return { action, igdbIds };
  }
  return { action };
}

function respondIgdb(
  req: Request,
  data: IgdbResponse,
  cachePolicy?: { browserMaxAge: number; cdnSMaxAge: number; swr: number; isPublic?: boolean },
): Response {
  if (req.method === "GET" && cachePolicy) {
    if (cachePolicy.isPublic) {
      return cachedJsonResponse(data, {
        browserCacheControl: `public, max-age=${cachePolicy.browserMaxAge}`,
        cdnCacheControl: `public, s-maxage=${cachePolicy.cdnSMaxAge}, stale-while-revalidate=${cachePolicy.swr}`,
      });
    }
    return cachedJsonResponse(data, {
      browserCacheControl: `private, max-age=${cachePolicy.browserMaxAge}`,
      cdnCacheControl: `public, s-maxage=${cachePolicy.cdnSMaxAge}, stale-while-revalidate=${cachePolicy.swr}`,
      vary: "Authorization, Cookie",
    });
  }
  return jsonResponse(data);
}

export default async (req: Request, context: Context): Promise<Response> => {
  if (req.method !== "POST" && req.method !== "GET") {
    return methodNotAllowed(["GET", "POST"]);
  }

  let rawPayload: unknown;
  if (req.method === "GET") {
    rawPayload = parseGetPayload(new URL(req.url));
  } else {
    const body = await readJsonBody(req, 64 * 1024);
    if (!body.ok) return body.response;
    rawPayload = body.data;
  }

  const parsed = igdbRequestSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return errorResponse(
      "Requisição IGDB inválida.",
      400,
      "VALIDATION_ERROR",
      parsed.error.flatten(),
    );
  }

  const payload = parsed.data;
  const creds = getTwitchCreds();

  if (payload.action === "status") {
    return respondIgdb(
      req,
      { action: "status", configured: Boolean(creds) },
      { browserMaxAge: 60, cdnSMaxAge: 60, swr: 120, isPublic: true },
    );
  }

  // Gate upstream IGDB queries behind authentication to protect Twitch API quota
  const auth = await requireUser(context);
  if (!auth.ok) return auth.response;

  if (!creds) {
    return errorResponse(
      "IGDB não configurado no servidor. Defina TWITCH_CLIENT_ID e TWITCH_CLIENT_SECRET nas variáveis de ambiente da Netlify.",
      503,
      "IGDB_NOT_CONFIGURED",
    );
  }

  try {
    // 1. SEARCH — includes ALL versions/DLCs/Remakes/Editions with gameType (no screenshots)
    if (payload.action === "search") {
      const cleanQuery = sanitizeSearchTerm(payload.query);
      if (cleanQuery.length < 2) {
        return respondIgdb(req, { action: "search", results: [] });
      }

      const cacheKey = `v6:search:${payload.limit}:${cleanQuery.toLowerCase()}`;
      const cached = await cacheGet<IgdbGame[]>(cacheKey);
      if (cached) {
        return respondIgdb(
          req,
          { action: "search", results: cached, cached: true },
          { browserMaxAge: 300, cdnSMaxAge: 1800, swr: 3600 },
        );
      }

      const raw = await postIgdbUpstream<RawIgdbGame>(
        creds,
        "games",
        `search "${cleanQuery}"; fields ${SEARCH_GAME_FIELDS}; limit ${payload.limit};`,
      );
      const results = raw.map((g) => normalizeIgdbGamePayload(g, { includeRich: false }));
      await cacheSet(cacheKey, results, SEARCH_TTL_MS);

      return respondIgdb(
        req,
        { action: "search", results, cached: false },
        { browserMaxAge: 300, cdnSMaxAge: 1800, swr: 3600 },
      );
    }

    // 2. DETAILS — single /v4/multiquery for game + time_to_beats + release_dates
    if (payload.action === "details") {
      const cacheKey = `v6:details:${payload.igdbId}`;
      const cached = await cacheGet<IgdbGame>(cacheKey);
      if (cached) {
        return respondIgdb(
          req,
          { action: "details", game: cached, cached: true },
          { browserMaxAge: 1800, cdnSMaxAge: 43200, swr: 604800 },
        );
      }

      const mqBody = [
        `query games "game" { fields ${RICH_GAME_FIELDS}; where id = ${payload.igdbId}; limit 1; };`,
        `query game_time_to_beats "ttb" { fields game_id,hastily,normally,completely; where game_id = ${payload.igdbId}; limit 1; };`,
        `query release_dates "releases" { fields date,human,platform.name; where game = ${payload.igdbId}; sort date asc; limit 50; };`,
      ].join("\n");

      const blocks = await postIgdbUpstream<MultiQueryResultBlock>(
        creds,
        "multiquery",
        mqBody,
      );
      const rawGames = getMultiBlock<RawIgdbGame>(blocks, "game");
      const rawTtb = getMultiBlock<RawIgdbTimeToBeat>(blocks, "ttb")[0];
      const rawReleases = getMultiBlock<RawIgdbReleaseDate>(blocks, "releases");

      if (!rawGames.length) {
        return respondIgdb(req, { action: "details", game: null, cached: false });
      }

      const game = normalizeIgdbGamePayload(rawGames[0], {
        ttb: rawTtb,
        releaseDates: rawReleases,
        includeRich: true,
      });
      await cacheSet(cacheKey, game, DETAILS_TTL_MS);

      return respondIgdb(
        req,
        { action: "details", game, cached: false },
        { browserMaxAge: 1800, cdnSMaxAge: 43200, swr: 604800 },
      );
    }

    // 3. BATCH REFRESH — up to 500 igdbIds in 1 /v4/multiquery (games + time_to_beats)
    if (payload.action === "batchRefresh") {
      const ids = payload.igdbIds;
      const idList = ids.join(",");
      const mqBody = [
        `query games "games" { fields ${RICH_GAME_FIELDS}; where id = (${idList}); limit ${ids.length}; };`,
        `query game_time_to_beats "ttb" { fields game_id,hastily,normally,completely; where game_id = (${idList}); limit ${ids.length}; };`,
      ].join("\n");

      const blocks = await postIgdbUpstream<MultiQueryResultBlock>(
        creds,
        "multiquery",
        mqBody,
      );
      const rawGames = getMultiBlock<RawIgdbGame>(blocks, "games");
      const rawTtbs = getMultiBlock<RawIgdbTimeToBeat>(blocks, "ttb");
      const ttbByGameId = new Map<number, RawIgdbTimeToBeat>();
      for (const t of rawTtbs) {
        if (typeof t.game_id === "number") ttbByGameId.set(t.game_id, t);
      }

      const games = rawGames.map((g) =>
        normalizeIgdbGamePayload(g, {
          ttb: ttbByGameId.get(g.id),
          includeRich: true,
        }),
      );
      const foundSet = new Set(games.map((g) => g.id));
      const notFoundIds = ids.filter((id) => !foundSet.has(id));

      return respondIgdb(req, {
        action: "batchRefresh",
        games,
        ...(notFoundIds.length ? { notFoundIds } : {}),
        cached: false,
      });
    }

    // 4. RELEASES — contextual sorting + /v4/release_dates ports via multiquery
    if (payload.action === "releases") {
      const { year, month } = payload;
      const monthStr = String(month + 1).padStart(2, "0");
      const cacheKey = `v6:releases:${year}-${monthStr}`;

      const from = Math.floor(Date.UTC(year, month, 1, 0, 0, 0) / 1000);
      const to = Math.floor(Date.UTC(year, month + 1, 0, 23, 59, 59) / 1000);
      const nowSec = Math.floor(Date.now() / 1000);
      const isPastMonth = to < nowSec - 86_400;

      const cachePolicy = isPastMonth
        ? { browserMaxAge: 3600, cdnSMaxAge: 604800, swr: 2592000 }
        : { browserMaxAge: 600, cdnSMaxAge: 21600, swr: 86400 };

      const cached = await cacheGet<IgdbReleaseItem[]>(cacheKey);
      if (cached) {
        return respondIgdb(
          req,
          { action: "releases", releases: cached, cached: true },
          cachePolicy,
        );
      }

      const sortExpr = isPastMonth ? "total_rating_count desc" : "hypes desc";
      const portSortExpr = isPastMonth
        ? "game.total_rating_count desc"
        : "game.hypes desc";

      const releaseGameFields = [
        "name",
        "game_type.type",
        "cover.image_id",
        "genres.name",
        "involved_companies.developer",
        "involved_companies.publisher",
        "involved_companies.company.name",
        "platforms.name",
        "summary",
        "rating",
        "aggregated_rating",
        "total_rating",
        "hypes",
        "first_release_date",
      ].join(",");

      const portFields = [
        "date",
        "human",
        "platform.name",
        "game.id",
        "game.name",
        "game.game_type.type",
        "game.cover.image_id",
        "game.genres.name",
        "game.involved_companies.developer",
        "game.involved_companies.publisher",
        "game.involved_companies.company.name",
        "game.platforms.name",
        "game.summary",
        "game.rating",
        "game.aggregated_rating",
        "game.total_rating",
        "game.hypes",
        "game.first_release_date",
      ].join(",");

      const mqBody = [
        `query games "primary" { fields ${releaseGameFields}; where first_release_date >= ${from} & first_release_date <= ${to} & cover != null & parent_game = null & version_parent = null; sort ${sortExpr}; limit 500; };`,
        `query release_dates "ports" { fields ${portFields}; where date >= ${from} & date <= ${to} & game.cover != null & game.parent_game = null & game.version_parent = null & game.first_release_date < ${from}; sort ${portSortExpr}; limit 200; };`,
      ].join("\n");

      const blocks = await postIgdbUpstream<MultiQueryResultBlock>(
        creds,
        "multiquery",
        mqBody,
      );
      const primaryRaw = getMultiBlock<RawIgdbGame>(blocks, "primary");
      const portsRaw = getMultiBlock<RawIgdbReleaseDate>(blocks, "ports");

      interface CandidateRelease {
        game: RawIgdbGame;
        releaseTs: number;
        human: string | null;
        isPort: boolean;
        releasePlatforms: string[];
      }

      const candidates: CandidateRelease[] = [];
      const primaryIds = new Set<number>();

      for (const g of primaryRaw) {
        if (!g.id || !g.name?.trim() || typeof g.first_release_date !== "number") {
          continue;
        }
        primaryIds.add(g.id);
        candidates.push({
          game: g,
          releaseTs: g.first_release_date,
          human: unixToHumanDate(g.first_release_date),
          isPort: false,
          releasePlatforms: extractNormalizedPlatforms(g.platforms),
        });
      }

      // Group port release_dates by (game.id, utcDay)
      const portMap = new Map<string, CandidateRelease>();
      for (const rd of portsRaw) {
        const g = rd.game;
        if (!g?.id || !g.name?.trim() || typeof rd.date !== "number") continue;
        if (primaryIds.has(g.id)) continue;
        const utcDay = new Date(rd.date * 1000).getUTCDate();
        const key = `${g.id}:${utcDay}`;
        const portPlat = normalizePlatformName(rd.platform?.name);
        const existing = portMap.get(key);
        if (existing) {
          if (portPlat && !existing.releasePlatforms.includes(portPlat)) {
            existing.releasePlatforms.push(portPlat);
          }
        } else {
          portMap.set(key, {
            game: g,
            releaseTs: rd.date,
            human: rd.human?.trim() || unixToHumanDate(rd.date),
            isPort: true,
            releasePlatforms: portPlat ? [portPlat] : [],
          });
        }
      }
      for (const port of portMap.values()) {
        candidates.push(port);
      }

      const scoreOf = (c: CandidateRelease) =>
        isPastMonth
          ? (c.game.total_rating ?? c.game.rating ?? 0) * 10 + (c.game.hypes ?? 0)
          : (c.game.hypes ?? 0) * 10 + (c.game.total_rating ?? c.game.rating ?? 0);

      candidates.sort(
        (a, b) =>
          (a.isPort === b.isPort ? 0 : a.isPort ? 1 : -1) * 0.001 +
          (scoreOf(b) - scoreOf(a)) ||
          a.releaseTs - b.releaseTs,
      );

      const seenNames = new Set<string>();
      const seenIds = new Set<number>();
      const byDay = new Map<number, CandidateRelease[]>();
      const MAX_PER_DAY = 12;

      for (const c of candidates) {
        if (seenIds.has(c.game.id)) continue;
        const normName = c.game.name.trim().toLowerCase().replace(/\s+/g, " ");
        if (!normName || seenNames.has(normName)) continue;

        const utcDay = new Date(c.releaseTs * 1000).getUTCDate();
        const bucket = byDay.get(utcDay) ?? [];
        if (bucket.length >= MAX_PER_DAY) continue;

        seenIds.add(c.game.id);
        seenNames.add(normName);
        bucket.push(c);
        byDay.set(utcDay, bucket);
      }

      // Distribute round-robin across all UTC days up to 180 total games
      const sortedDays = [...byDay.keys()].sort((a, b) => a - b);
      const selected: CandidateRelease[] = [];
      const MAX_RELEASES = 180;
      let round = 0;
      let addedInRound = true;
      while (selected.length < MAX_RELEASES && addedInRound) {
        addedInRound = false;
        for (const day of sortedDays) {
          const bucket = byDay.get(day)!;
          if (round < bucket.length) {
            selected.push(bucket[round]);
            addedInRound = true;
            if (selected.length >= MAX_RELEASES) break;
          }
        }
        round++;
      }

      selected.sort((a, b) => {
        const dayDiff =
          new Date(a.releaseTs * 1000).getUTCDate() -
          new Date(b.releaseTs * 1000).getUTCDate();
        if (dayDiff !== 0) return dayDiff;
        return scoreOf(b) - scoreOf(a) || a.releaseTs - b.releaseTs;
      });

      const releases: IgdbReleaseItem[] = selected.map((c) => {
        const g = c.game;
        const coverImageId = g.cover?.image_id?.trim() || null;
        const { developer, developers, publishers } = extractCompanies(
          g.involved_companies,
        );
        const { gameType } = extractGameType(g);
        const allPlatforms = extractNormalizedPlatforms(g.platforms);
        return {
          id: g.id,
          name: g.name.trim(),
          coverImageId,
          cover_url: coverImageId ? buildIgdbImageUrl(coverImageId, "cover_big") : null,
          cover_small_url: coverImageId
            ? buildIgdbImageUrl(coverImageId, "cover_small")
            : null,
          first_release_date: c.releaseTs,
          releaseDate: unixToIsoDate(c.releaseTs),
          releaseDateHuman: c.human,
          isPort: c.isPort || undefined,
          releasePlatforms: c.releasePlatforms.length ? c.releasePlatforms : undefined,
          platforms: c.isPort && c.releasePlatforms.length
            ? Array.from(new Set([...c.releasePlatforms, ...allPlatforms]))
            : allPlatforms,
          genres: extractUniqueNames(g.genres),
          developer,
          developers,
          publishers,
          summary: g.summary?.trim() || null,
          rating: typeof g.rating === "number" ? Math.round(g.rating) : null,
          aggregatedRating:
            typeof g.aggregated_rating === "number"
              ? Math.round(g.aggregated_rating)
              : null,
          totalRating:
            typeof g.total_rating === "number" ? Math.round(g.total_rating) : null,
          hypes: typeof g.hypes === "number" ? Math.max(0, Math.round(g.hypes)) : null,
          gameType,
        };
      });

      await cacheSet(
        cacheKey,
        releases,
        isPastMonth ? PAST_RELEASES_TTL_MS : RELEASES_TTL_MS,
      );

      return respondIgdb(
        req,
        { action: "releases", releases, cached: false },
        cachePolicy,
      );
    }

    // 5. SCREENSHOTS
    const cacheKey = `v6:screenshots:${payload.igdbId}`;
    const cached = await cacheGet<string[]>(cacheKey);
    if (cached) {
      return respondIgdb(
        req,
        { action: "screenshots", screenshots: cached, cached: true },
        { browserMaxAge: 1800, cdnSMaxAge: 86400, swr: 604800 },
      );
    }

    const raw = await postIgdbUpstream<RawIgdbGame>(
      creds,
      "games",
      `fields screenshots.image_id; where id = ${payload.igdbId}; limit 1;`,
    );
    const screenshots = extractImageIds(raw[0]?.screenshots, 12);

    await cacheSet(cacheKey, screenshots, SCREENSHOTS_TTL_MS);
    return respondIgdb(
      req,
      { action: "screenshots", screenshots, cached: false },
      { browserMaxAge: 1800, cdnSMaxAge: 86400, swr: 604800 },
    );
  } catch (err) {
    console.error("[api/igdb] Error:", err);
    if (err instanceof IgdbUpstreamError && err.status === 429) {
      const retryAfterSec = err.retryAfterMs
        ? Math.max(1, Math.ceil(err.retryAfterMs / 1000))
        : 2;
      return errorResponse(
        "Limite de requisições da API IGDB atingido. Aguarde alguns segundos e tente novamente.",
        429,
        "IGDB_RATE_LIMITED",
        extractErrorMessage(err),
        { "retry-after": String(retryAfterSec) },
      );
    }
    return errorResponse(
      "Erro ao consultar a API IGDB.",
      502,
      "IGDB_UPSTREAM_ERROR",
      extractErrorMessage(err),
    );
  }
};

export const config: Config = {
  path: "/api/igdb",
};
