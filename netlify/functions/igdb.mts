import { getStore } from "@netlify/blobs";
import type { Config, Context } from "@netlify/functions";
import type { IgdbGame, IgdbReleaseItem, IgdbResponse } from "../../src/types/models.ts";
import { requireUser } from "../lib/auth.mts";
import {
  errorResponse,
  extractErrorMessage,
  jsonResponse,
  methodNotAllowed,
  readJsonBody,
} from "../lib/http.mts";
import { igdbRequestSchema } from "../lib/validation.mts";

const CACHE_STORE_NAME = "igdb-cache";
const SEARCH_TTL_MS = 30 * 60 * 1000; // 30 min
const RELEASES_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const SCREENSHOTS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

interface MemoryCacheEntry {
  value: unknown;
  expiresAt: number;
}

const memoryCache = new Map<string, MemoryCacheEntry>();
let memoryToken: { token: string; expiresAt: number } | null = null;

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
  if (memoryCache.size > 200) {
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

async function getAccessToken(creds: { clientId: string; clientSecret: string }): Promise<string> {
  if (memoryToken && memoryToken.expiresAt > Date.now()) {
    return memoryToken.token;
  }

  const cached = await cacheGet<{ token: string; expiresAt: number }>("twitch-oauth-token");
  if (cached && cached.expiresAt > Date.now()) {
    memoryToken = cached;
    return cached.token;
  }

  const params = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    grant_type: "client_credentials",
  });
  const res = await fetch(`https://id.twitch.tv/oauth2/token?${params.toString()}`, {
    method: "POST",
  });
  if (!res.ok) {
    throw new Error(`Twitch OAuth falhou (${res.status}).`);
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error("Twitch OAuth não retornou access_token.");
  }

  const ttlMs = Math.max(60_000, ((data.expires_in ?? 3600) - 180) * 1000);
  const record = { token: data.access_token, expiresAt: Date.now() + ttlMs };
  memoryToken = record;
  await cacheSet("twitch-oauth-token", record, ttlMs);
  return data.access_token;
}

async function queryIgdb<T>(
  creds: { clientId: string; clientSecret: string },
  endpoint: "games" | "release_dates",
  apicalypseBody: string,
): Promise<T[]> {
  const token = await getAccessToken(creds);
  const res = await fetch(`https://api.igdb.com/v4/${endpoint}`, {
    method: "POST",
    headers: {
      "Client-ID": creds.clientId,
      Authorization: `Bearer ${token}`,
      "Content-Type": "text/plain",
      Accept: "application/json",
    },
    body: apicalypseBody,
  });

  if (res.status === 401) {
    // Token invalidated early — clear cache and retry once
    memoryToken = null;
    const freshToken = await getAccessToken(creds);
    const retry = await fetch(`https://api.igdb.com/v4/${endpoint}`, {
      method: "POST",
      headers: {
        "Client-ID": creds.clientId,
        Authorization: `Bearer ${freshToken}`,
        "Content-Type": "text/plain",
        Accept: "application/json",
      },
      body: apicalypseBody,
    });
    if (!retry.ok) {
      throw new Error(`IGDB ${endpoint} falhou (${retry.status}).`);
    }
    const retryData = await retry.json();
    return Array.isArray(retryData) ? (retryData as T[]) : [];
  }

  if (!res.ok) {
    throw new Error(`IGDB ${endpoint} falhou (${res.status}).`);
  }
  const data = await res.json();
  return Array.isArray(data) ? (data as T[]) : [];
}

function igdbImageUrl(imageId: string, size: string): string {
  return `https://images.igdb.com/igdb/image/upload/t_${size}/${imageId}.jpg`;
}

interface RawIgdbGame {
  id: number;
  name: string;
  cover?: { image_id?: string };
  summary?: string;
  genres?: Array<{ name?: string }>;
  rating?: number;
  hypes?: number;
  first_release_date?: number;
  involved_companies?: Array<{ developer?: boolean; company?: { name?: string } }>;
  platforms?: Array<{ name?: string }>;
  screenshots?: Array<{ image_id?: string }>;
}

function extractDeveloper(companies: RawIgdbGame["involved_companies"]): string | null {
  if (!companies?.length) return null;
  const dev = companies.find((c) => c.developer && c.company?.name)?.company?.name;
  if (dev) return dev;
  return companies.find((c) => c.company?.name)?.company?.name ?? null;
}

function normalizeSearchResult(r: RawIgdbGame): IgdbGame {
  return {
    id: r.id,
    name: r.name,
    cover_url: r.cover?.image_id ? igdbImageUrl(r.cover.image_id, "cover_big") : null,
    summary: r.summary ?? null,
    genres: (r.genres ?? []).map((g) => g.name).filter((n): n is string => Boolean(n)),
    rating: typeof r.rating === "number" ? Math.round(r.rating) : null,
    year: r.first_release_date ? new Date(r.first_release_date * 1000).getUTCFullYear() : null,
    developer: extractDeveloper(r.involved_companies),
    platforms: (r.platforms ?? []).map((p) => p.name).filter((n): n is string => Boolean(n)),
    screenshots: (r.screenshots ?? [])
      .map((s) => s.image_id)
      .filter((id): id is string => Boolean(id)),
  };
}

function sanitizeSearchTerm(raw: string): string {
  return raw
    .replace(/["\\\r\n;]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

export default async (req: Request, context: Context): Promise<Response> => {
  if (req.method !== "POST") {
    return methodNotAllowed(["POST"]);
  }

  const body = await readJsonBody(req, 32 * 1024);
  if (!body.ok) return body.response;

  const parsed = igdbRequestSchema.safeParse(body.data);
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
    const res: IgdbResponse = { action: "status", configured: Boolean(creds) };
    return jsonResponse(res);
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
    if (payload.action === "search") {
      const cleanQuery = sanitizeSearchTerm(payload.query);
      if (cleanQuery.length < 2) {
        return jsonResponse<IgdbResponse>({ action: "search", results: [] });
      }

      const cacheKey = `search:${payload.limit}:${cleanQuery.toLowerCase()}`;
      const cached = await cacheGet<IgdbGame[]>(cacheKey);
      if (cached) {
        return jsonResponse<IgdbResponse>({
          action: "search",
          results: cached,
          cached: true,
        });
      }

      const raw = await queryIgdb<RawIgdbGame>(
        creds,
        "games",
        `search "${cleanQuery}"; fields name,cover.image_id,summary,genres.name,rating,first_release_date,involved_companies.developer,involved_companies.company.name,platforms.name,screenshots.image_id; limit ${payload.limit};`,
      );
      const results = raw.map(normalizeSearchResult);
      await cacheSet(cacheKey, results, SEARCH_TTL_MS);

      return jsonResponse<IgdbResponse>({
        action: "search",
        results,
        cached: false,
      });
    }

    if (payload.action === "releases") {
      const { year, month } = payload;
      const cacheKey = `releases:v3:${year}-${String(month + 1).padStart(2, "0")}`;
      const cached = await cacheGet<IgdbReleaseItem[]>(cacheKey);
      if (cached) {
        return jsonResponse<IgdbResponse>({
          action: "releases",
          releases: cached,
          cached: true,
        });
      }

      const from = Math.floor(Date.UTC(year, month, 1, 0, 0, 0) / 1000);
      const to = Math.floor(Date.UTC(year, month + 1, 0, 23, 59, 59) / 1000);

      // Query /v4/games directly (1 row per unique main game, excluding DLCs/editions,
      // sorted by hypes desc across ALL days of the month).
      const gRaw = await queryIgdb<RawIgdbGame>(
        creds,
        "games",
        `fields name,cover.image_id,genres.name,involved_companies.developer,involved_companies.company.name,platforms.name,summary,rating,hypes,first_release_date; where first_release_date >= ${from} & first_release_date <= ${to} & cover != null & parent_game = null & version_parent = null; sort hypes desc; limit 500;`,
      );

      // Sort deterministically by hypes desc, rating desc before deduplicating by normalized title
      const ranked = gRaw
        .filter(
          (g): g is RawIgdbGame & { first_release_date: number } =>
            Boolean(g.id && g.name?.trim() && typeof g.first_release_date === "number"),
        )
        .sort(
          (a, b) =>
            (b.hypes ?? 0) - (a.hypes ?? 0) ||
            (b.rating ?? 0) - (a.rating ?? 0) ||
            a.first_release_date - b.first_release_date,
        );

      const seenNames = new Set<string>();
      const seenIds = new Set<number>();
      const byDay = new Map<number, Array<RawIgdbGame & { first_release_date: number }>>();
      const MAX_PER_DAY = 12;

      for (const g of ranked) {
        if (seenIds.has(g.id)) continue;
        const normName = g.name.trim().toLowerCase().replace(/\s+/g, " ");
        if (!normName || seenNames.has(normName)) continue;

        const utcDay = new Date(g.first_release_date * 1000).getUTCDate();
        const bucket = byDay.get(utcDay) ?? [];
        if (bucket.length >= MAX_PER_DAY) continue;

        seenIds.add(g.id);
        seenNames.add(normName);
        bucket.push(g);
        byDay.set(utcDay, bucket);
      }

      // Distribute round-robin across all UTC days up to 180 total games
      const sortedDays = [...byDay.keys()].sort((a, b) => a - b);
      const selected: Array<RawIgdbGame & { first_release_date: number }> = [];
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

      // Order chronologically by UTC day, preserving hypes desc / rating desc priority within each day
      selected.sort((a, b) => {
        const dayDiff =
          new Date(a.first_release_date * 1000).getUTCDate() -
          new Date(b.first_release_date * 1000).getUTCDate();
        if (dayDiff !== 0) return dayDiff;
        return (
          (b.hypes ?? 0) - (a.hypes ?? 0) ||
          (b.rating ?? 0) - (a.rating ?? 0) ||
          a.first_release_date - b.first_release_date
        );
      });

      const releases: IgdbReleaseItem[] = selected.map((g) => ({
        id: g.id,
        name: g.name.trim(),
        cover_url: g.cover?.image_id ? igdbImageUrl(g.cover.image_id, "cover_big") : null,
        cover_small_url: g.cover?.image_id
          ? igdbImageUrl(g.cover.image_id, "cover_small")
          : null,
        first_release_date: g.first_release_date,
        platforms: (g.platforms ?? [])
          .map((p) => p.name)
          .filter((n): n is string => Boolean(n)),
        genres: (g.genres ?? [])
          .map((gn) => gn.name)
          .filter((n): n is string => Boolean(n)),
        developer: extractDeveloper(g.involved_companies),
        summary: g.summary ?? null,
        rating: typeof g.rating === "number" ? Math.round(g.rating) : null,
      }));

      await cacheSet(cacheKey, releases, RELEASES_TTL_MS);

      return jsonResponse<IgdbResponse>({
        action: "releases",
        releases,
        cached: false,
      });
    }

    // screenshots
    const cacheKey = `screenshots:${payload.igdbId}`;
    const cached = await cacheGet<string[]>(cacheKey);
    if (cached) {
      return jsonResponse<IgdbResponse>({
        action: "screenshots",
        screenshots: cached,
        cached: true,
      });
    }

    const raw = await queryIgdb<RawIgdbGame>(
      creds,
      "games",
      `fields screenshots.image_id; where id = ${payload.igdbId}; limit 1;`,
    );
    const screenshots = (raw[0]?.screenshots ?? [])
      .map((s) => s.image_id)
      .filter((id): id is string => Boolean(id))
      .slice(0, 12);

    await cacheSet(cacheKey, screenshots, SCREENSHOTS_TTL_MS);
    return jsonResponse<IgdbResponse>({
      action: "screenshots",
      screenshots,
      cached: false,
    });
  } catch (err) {
    console.error("[api/igdb] Error:", err);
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
