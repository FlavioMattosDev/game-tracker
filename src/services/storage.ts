import {
  LIST_COLORS,
  STORAGE_KEYS,
} from "../config/constants";
import type {
  ApiErrorResponse,
  AuthUser,
  BackupImportMode,
  BackupImportRequest,
  BackupImportResponse,
  BackupPayloadV2,
  BootstrapResponse,
  ConflictResponse,
  Game,
  GameCreateInput,
  GameList,
  GameListCreateInput,
  GameListUpdateInput,
  GameUpdateInput,
  ListEntry,
  NoteImage,
  SyncStatus,
  UserMeta,
  UserMetaPatch,
} from "../types/models";
import { validateDateRange } from "../utils/dates";
import { uid } from "../utils/dom";
import { normalizeTag, safeHexColor } from "../utils/sanitize";
import {
  applyBackupToDataset,
  buildBackupPayload,
  sanitizeGame as sanitizeBaseGame,
  sanitizeList,
  sanitizeListEntry,
  sanitizeMetaPatch,
  sanitizeTags,
} from "./backup";

function isAllowedNoteImageUrl(raw: string): boolean {
  if (!raw || raw.length > 2048) return false;
  if (raw.startsWith("/api/media?")) return true;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function sanitizeNoteImages(raw: unknown): NoteImage[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: NoteImage[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const img = item as Record<string, unknown>;
    const id = typeof img.id === "string" ? img.id.trim().slice(0, 100) : "";
    const url = typeof img.url === "string" ? img.url.trim().slice(0, 2048) : "";
    if (!id || !url || seen.has(id) || !isAllowedNoteImageUrl(url)) continue;
    seen.add(id);
    const caption =
      typeof img.caption === "string" && img.caption.trim()
        ? img.caption.trim().slice(0, 200)
        : undefined;
    const width =
      typeof img.width === "number" && Number.isFinite(img.width) && img.width > 0
        ? Math.round(img.width)
        : undefined;
    const height =
      typeof img.height === "number" && Number.isFinite(img.height) && img.height > 0
        ? Math.round(img.height)
        : undefined;
    const sizeBytes =
      typeof img.sizeBytes === "number" && Number.isFinite(img.sizeBytes) && img.sizeBytes > 0
        ? Math.round(img.sizeBytes)
        : undefined;
    const createdAt =
      typeof img.createdAt === "string" && img.createdAt.trim()
        ? img.createdAt.trim().slice(0, 64)
        : new Date().toISOString();
    out.push({
      id,
      url,
      ...(caption ? { caption } : {}),
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(sizeBytes ? { sizeBytes } : {}),
      createdAt,
    });
    if (out.length >= 12) break;
  }
  return out.length ? out : undefined;
}

function sanitizeGame(raw: unknown, index = 0): Game | null {
  const base = sanitizeBaseGame(raw, index);
  if (!base) return null;
  if (raw && typeof raw === "object") {
    const noteImages = sanitizeNoteImages(
      (raw as Record<string, unknown>).noteImages,
    );
    if (noteImages?.length) {
      base.noteImages = noteImages;
    }
    const rawBanner = (raw as Record<string, unknown>).bannerUrl;
    if (typeof rawBanner === "string" && isAllowedNoteImageUrl(rawBanner.trim())) {
      base.bannerUrl = rawBanner.trim();
    }
  }
  return base;
}

export type StorageMode = "cloud" | "local";

export interface SyncState {
  mode: StorageMode;
  status: SyncStatus;
  lastSyncedAt: number | null;
  lastError: string | null;
  authRequired: boolean;
}

export interface LegacyLocalData {
  games: Game[];
  tags: string[];
  lists: GameList[];
  hasLegacyIgdbCreds: boolean;
  source?: "v1" | "v2" | "mixed";
}

export interface StorageSnapshot {
  user: AuthUser | null;
  games: Game[];
  tags: string[];
  lists: GameList[];
  meta: UserMeta;
  igdbConfigured: boolean;
  mode: StorageMode;
  authRequired: boolean;
}

export class ApiRequestError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

export class ConflictError<T> extends ApiRequestError {
  current: T;
  constructor(message: string, current: T) {
    super(message, 409, "CONFLICT");
    this.name = "ConflictError";
    this.current = current;
  }
}

const DEFAULT_META: UserMeta = {
  seeded: false,
  annualGoal: 0,
  annualGoalYear: new Date().getFullYear(),
  theme: "dark",
  migratedFromLocalAt: null,
};

/**
 * Deterministic IDs previously created by the removed v2 demo seed.
 */
const LEGACY_DEMO_GAME_IDS = new Set([
  "seed-elden-ring",
  "seed-baldurs-gate-3",
  "seed-hollow-knight",
  "seed-gow-ragnarok",
  "seed-hades-2",
  "seed-silksong",
  "seed-cyberpunk-2077",
  "seed-forspoken",
]);

/**
 * Exact signatures from the original v1 monolith demo seed (which used random uids).
 */
const LEGACY_V1_DEMO_SIGNATURES = new Set([
  "Elden Ring|PC|completed|5|87|Uma obra-prima absoluta.",
  "Baldur's Gate 3|PC|playing|5|120|Classe Bardock é incrível.",
  "Baldur's Gate 3|PC|playing|5|120|Classe Bardo é incrível.",
  "Hollow Knight|Switch|completed|5|42|",
  "God of War Ragnarök|PS5|completed|5|34|",
  "Hades II|PC|playing|4|18|Early Access incrível.",
  "Hollow Knight: Silksong||wishlist|0|0|QUANDO???",
  "Cyberpunk 2077|PC|paused|4|25|Phantom Liberty depois.",
  "Forspoken|PS5|dropped|2|5|Diálogos terríveis.",
]);

const LEGACY_DEMO_TAG_KEYS = new Set([
  "soulslike",
  "favorito",
  "rpg",
  "metroidvania",
  "indie",
  "roguelike",
]);

function isLegacyDemoGame(g: Game): boolean {
  if (LEGACY_DEMO_GAME_IDS.has(g.id)) return true;
  if (g.igdb) return false;
  const sig = `${g.title}|${g.platform}|${g.status}|${g.rating}|${g.hours}|${g.notes}`;
  return LEGACY_V1_DEMO_SIGNATURES.has(sig);
}

function stripLegacyDemoData(
  games: Game[],
  tags: string[],
  lists: GameList[],
): {
  games: Game[];
  tags: string[];
  lists: GameList[];
  removedCount: number;
} {
  const removedIds = new Set<string>();
  const keptGames: Game[] = [];
  for (const g of games) {
    if (isLegacyDemoGame(g)) {
      removedIds.add(g.id);
    } else {
      keptGames.push(g);
    }
  }

  if (removedIds.size === 0) {
    return { games, tags, lists, removedCount: 0 };
  }

  // Keep any tag still used by a real game or not part of the demo tag set
  const usedRealTagKeys = new Set<string>();
  for (const g of keptGames) {
    for (const t of g.tags ?? []) {
      const k = normalizeTag(t)?.key;
      if (k) usedRealTagKeys.add(k);
    }
  }
  const keptTags = tags.filter((t) => {
    const k = normalizeTag(t)?.key;
    if (!k) return false;
    return usedRealTagKeys.has(k) || !LEGACY_DEMO_TAG_KEYS.has(k);
  });

  // Remove list entries referencing stripped demo game IDs
  const keptLists = lists.map((l) => {
    const filteredEntries = l.entries.filter(
      (e) => !(e.source === "library" && e.gameId && removedIds.has(e.gameId)),
    );
    return filteredEntries.length === l.entries.length
      ? l
      : { ...l, entries: filteredEntries };
  });

  return {
    games: keptGames,
    tags: keptTags,
    lists: keptLists,
    removedCount: removedIds.size,
  };
}

function hasLocalStorage(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
  } catch {
    return false;
  }
}

export function safeReadJson<T>(key: string, fallback: T): T {
  if (!hasLocalStorage()) return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function safeWriteJson(key: string, value: unknown): boolean {
  if (!hasLocalStorage()) return false;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function safeRemoveKey(key: string): void {
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

interface LocalCacheV2 {
  games: Game[];
  tags: string[];
  lists: GameList[];
  meta: UserMeta;
  savedAt: number;
  /** Cloud user ID that owns this mirror, or null when written in unauthenticated local mode. */
  ownerUserId?: string | null;
}

interface PendingRetryOp {
  key: string;
  path: string;
  method: string;
  body?: string;
  attempts: number;
  nextRetryAt: number;
}

function getInitialTheme(): "dark" | "light" {
  if (!hasLocalStorage()) return "dark";
  try {
    const saved = window.localStorage.getItem(STORAGE_KEYS.THEME);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore
  }
  return "dark";
}

function createEmptyLocalDataset(): {
  games: Game[];
  tags: string[];
  lists: GameList[];
  meta: UserMeta;
} {
  return {
    games: [],
    tags: [],
    lists: [],
    meta: {
      ...DEFAULT_META,
      theme: getInitialTheme(),
      seeded: true,
    },
  };
}

function loadLocalDataset(): {
  games: Game[];
  tags: string[];
  lists: GameList[];
  meta: UserMeta;
} {
  const cached = safeReadJson<LocalCacheV2 | null>(STORAGE_KEYS.CACHE_V2, null);
  const storedMeta = safeReadJson<Partial<UserMeta> | null>(
    STORAGE_KEYS.LOCAL_META,
    null,
  );

  if (cached && Array.isArray(cached.games)) {
    const rawGames = cached.games
      .map((g, i) => sanitizeGame(g, i))
      .filter((g): g is Game => g !== null);
    const rawTags = sanitizeTags(cached.tags);
    const rawLists = Array.isArray(cached.lists)
      ? cached.lists
          .map((l, i) => sanitizeList(l, i))
          .filter((l): l is GameList => l !== null)
      : [];
    const cleaned = stripLegacyDemoData(rawGames, rawTags, rawLists);
    const meta: UserMeta = {
      ...DEFAULT_META,
      ...(cached.meta ?? {}),
      ...(storedMeta ?? {}),
      theme: storedMeta?.theme ?? cached.meta?.theme ?? getInitialTheme(),
      seeded: true,
    };
    if (cleaned.removedCount > 0) {
      persistLocalDataset(
        {
          games: cleaned.games,
          tags: cleaned.tags,
          lists: cleaned.lists,
          meta,
        },
        cached.ownerUserId ?? null,
      );
    }
    return {
      games: cleaned.games,
      tags: cleaned.tags,
      lists: cleaned.lists,
      meta,
    };
  }

  // Fallback to legacy v1 keys if present (stripping untouched v1 demo games)
  const legacyGamesRaw = safeReadJson<unknown[] | null>(
    STORAGE_KEYS.LEGACY_GAMES,
    null,
  );
  const legacyTagsRaw = safeReadJson<unknown[] | null>(
    STORAGE_KEYS.LEGACY_TAGS,
    null,
  );
  const legacyListsRaw = safeReadJson<unknown[] | null>(
    STORAGE_KEYS.LEGACY_LISTS,
    null,
  );

  const hasLegacy =
    (Array.isArray(legacyGamesRaw) && legacyGamesRaw.length > 0) ||
    (Array.isArray(legacyTagsRaw) && legacyTagsRaw.length > 0) ||
    (Array.isArray(legacyListsRaw) && legacyListsRaw.length > 0);

  if (hasLegacy) {
    const rawGames = (legacyGamesRaw ?? [])
      .map((g, i) => sanitizeGame(g, i))
      .filter((g): g is Game => g !== null);
    const rawTags = sanitizeTags(legacyTagsRaw ?? []);
    const rawLists = (legacyListsRaw ?? [])
      .map((l, i) => sanitizeList(l, i))
      .filter((l): l is GameList => l !== null);
    const cleaned = stripLegacyDemoData(rawGames, rawTags, rawLists);
    const meta: UserMeta = {
      ...DEFAULT_META,
      ...(storedMeta ?? {}),
      theme: storedMeta?.theme ?? getInitialTheme(),
      seeded: true,
    };
    const next = {
      games: cleaned.games,
      tags: cleaned.tags,
      lists: cleaned.lists,
      meta,
    };
    persistLocalDataset(next, null);
    return next;
  }

  const meta: UserMeta = {
    ...DEFAULT_META,
    ...(storedMeta ?? {}),
    theme: storedMeta?.theme ?? getInitialTheme(),
    seeded: true,
  };

  const empty = {
    games: [] as Game[],
    tags: [] as string[],
    lists: [] as GameList[],
    meta,
  };
  persistLocalDataset(empty, null);
  return empty;
}

function persistLocalDataset(
  data: {
    games: Game[];
    tags: string[];
    lists: GameList[];
    meta: UserMeta;
  },
  ownerUserId: string | null = null,
): boolean {
  const ok1 = safeWriteJson(STORAGE_KEYS.CACHE_V2, {
    ...data,
    savedAt: Date.now(),
    ownerUserId,
  } satisfies LocalCacheV2);
  const ok2 = safeWriteJson(STORAGE_KEYS.LOCAL_META, data.meta);
  return ok1 && ok2;
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof ConflictError) return false;
  if (err instanceof ApiRequestError) {
    return err.status >= 500 || err.status === 408 || err.status === 429;
  }
  // Network/fetch failures (TypeError, offline, aborted timeout, etc.)
  return true;
}

async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(path, {
    credentials: "include",
    ...init,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });

  const contentType = res.headers.get("content-type") || "";
  const isJson = contentType.includes("application/json");

  if (!res.ok) {
    if (res.status === 409 && isJson) {
      const body = (await res.json()) as ConflictResponse<unknown>;
      throw new ConflictError(
        body.error || "Conflito de versão. Dados atualizados do servidor.",
        body.current,
      );
    }
    const errBody = isJson ? ((await res.json()) as ApiErrorResponse) : null;
    throw new ApiRequestError(
      errBody?.error || `Erro na requisição (${res.status})`,
      res.status,
      errBody?.code,
    );
  }

  if (!isJson) {
    throw new ApiRequestError("Resposta inesperada do servidor.", res.status);
  }

  return (await res.json()) as T;
}

function applyGamePatchLocally(existing: Game, patch: GameUpdateInput): Game {
  const nextDateStart =
    patch.dateStart !== undefined ? (patch.dateStart || undefined) : existing.dateStart;
  const nextDateEnd =
    patch.dateEnd !== undefined ? (patch.dateEnd || undefined) : existing.dateEnd;

  const dateCheck = validateDateRange(nextDateStart, nextDateEnd);
  if (!dateCheck.valid) {
    throw new Error(dateCheck.error || "Data de fim não pode ser anterior à data de início.");
  }

  const candidate: Record<string, unknown> = {
    ...existing,
    title: patch.title !== undefined ? patch.title : existing.title,
    platform: patch.platform !== undefined ? patch.platform : existing.platform,
    status: patch.status !== undefined ? patch.status : existing.status,
    rating: patch.rating !== undefined ? patch.rating : existing.rating,
    hours: patch.hours !== undefined ? patch.hours : existing.hours,
    colorIdx: patch.colorIdx !== undefined ? patch.colorIdx : existing.colorIdx,
    notes: patch.notes !== undefined ? (patch.notes ?? "") : existing.notes,
    tags: patch.tags !== undefined ? (patch.tags ?? []) : existing.tags,
    dateStart: nextDateStart,
    dateEnd: nextDateEnd,
    coverUrl: patch.coverUrl !== undefined ? (patch.coverUrl || undefined) : existing.coverUrl,
    igdb: patch.igdb !== undefined ? (patch.igdb ?? undefined) : existing.igdb,
    playthroughs:
      patch.playthroughs !== undefined
        ? (patch.playthroughs ?? [])
        : existing.playthroughs,
    noteImages:
      patch.noteImages !== undefined
        ? (patch.noteImages ?? [])
        : existing.noteImages,
    bannerUrl:
      patch.bannerUrl !== undefined
        ? (patch.bannerUrl || undefined)
        : existing.bannerUrl,
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: Date.now(),
    version: (existing.version ?? 1) + 1,
  };

  const merged = sanitizeGame(candidate);
  if (!merged) throw new Error("Dados do jogo inválidos.");
  return merged;
}

class StorageAdapter {
  private syncState: SyncState = {
    mode: "local",
    status: "loading",
    lastSyncedAt: null,
    lastError: null,
    authRequired: false,
  };

  private listeners = new Set<(state: SyncState) => void>();
  private localData = loadLocalDataset();
  private currentCloudUserId: string | null = null;
  private lastCloudUser: AuthUser | null = null;
  private lastIgdbConfigured = false;
  private inFlightMutations = 0;
  private pendingRetries: PendingRetryOp[] = [];
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private flushingRetries = false;
  private unsyncedLocalV2: {
    games: Game[];
    tags: string[];
    lists: GameList[];
  } | null = null;

  getSyncState(): SyncState {
    return { ...this.syncState };
  }

  onSyncChange(listener: (state: SyncState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  hasPendingWrites(): boolean {
    return this.inFlightMutations > 0 || this.pendingRetries.length > 0;
  }

  getPendingRetryCount(): number {
    return this.pendingRetries.length;
  }

  private setSync(patch: Partial<SyncState>): void {
    this.syncState = { ...this.syncState, ...patch };
    const snap = this.getSyncState();
    this.listeners.forEach((fn) => fn(snap));
  }

  private mirrorCloudSnapshot(
    data: {
      games: Game[];
      tags: string[];
      lists: GameList[];
      meta: UserMeta;
    },
    ownerUserId: string | null = this.currentCloudUserId,
  ): void {
    this.localData = data;
    persistLocalDataset(data, ownerUserId);
  }

  private captureUnsyncedLocalV2BeforeMirror(cloudUserId: string): void {
    if (!hasLocalStorage()) return;
    const cached = safeReadJson<LocalCacheV2 | null>(STORAGE_KEYS.CACHE_V2, null);
    if (!cached || !Array.isArray(cached.games)) return;

    // Only treat CACHE_V2 as unsynced local data when it was NOT mirrored from a cloud account
    if (cached.ownerUserId && cached.ownerUserId === cloudUserId) return;
    if (cached.ownerUserId) return;

    const rawGames = cached.games
      .map((g, i) => sanitizeGame(g, i))
      .filter((g): g is Game => g !== null);
    const rawTags = sanitizeTags(cached.tags);
    const rawLists = Array.isArray(cached.lists)
      ? cached.lists
          .map((l, i) => sanitizeList(l, i))
          .filter((l): l is GameList => l !== null)
      : [];

    const cleaned = stripLegacyDemoData(rawGames, rawTags, rawLists);
    if (cleaned.games.length || cleaned.tags.length || cleaned.lists.length) {
      this.unsyncedLocalV2 = {
        games: cleaned.games,
        tags: cleaned.tags,
        lists: cleaned.lists,
      };
    }
  }

  private enqueueRetry(op: Omit<PendingRetryOp, "attempts" | "nextRetryAt">): void {
    const existingIdx = this.pendingRetries.findIndex((p) => p.key === op.key);
    const entry: PendingRetryOp = {
      ...op,
      attempts: 1,
      nextRetryAt: Date.now() + 2000,
    };
    if (existingIdx >= 0) {
      this.pendingRetries[existingIdx] = entry;
    } else {
      this.pendingRetries.push(entry);
    }
    this.scheduleRetryFlush();
  }

  private scheduleRetryFlush(): void {
    if (this.retryTimer !== null || !this.pendingRetries.length) return;
    const soonest = Math.min(...this.pendingRetries.map((p) => p.nextRetryAt));
    const delay = Math.max(250, soonest - Date.now());
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flushPendingRetries();
    }, delay);
  }

  async flushPendingRetries(opts?: { keepalive?: boolean }): Promise<boolean> {
    if (this.syncState.mode !== "cloud" || !this.pendingRetries.length) {
      return true;
    }
    if (this.flushingRetries && !opts?.keepalive) return false;
    this.flushingRetries = true;

    try {
      const remaining: PendingRetryOp[] = [];
      let allOk = true;

      for (const op of this.pendingRetries) {
        try {
          const canKeepalive =
            Boolean(opts?.keepalive) && (!op.body || op.body.length < 60_000);
          await apiFetch(op.path, {
            method: op.method,
            ...(op.body !== undefined ? { body: op.body } : {}),
            ...(canKeepalive ? { keepalive: true } : {}),
          });
        } catch (err) {
          if (err instanceof ApiRequestError && !isRetryableError(err)) {
            // Non-retryable (400/401/404/409): drop op so queue doesn't deadlock
            continue;
          }
          allOk = false;
          const nextAttempts = op.attempts + 1;
          const backoffMs = Math.min(60_000, 2000 * Math.pow(2, Math.min(nextAttempts - 1, 5)));
          remaining.push({
            ...op,
            attempts: nextAttempts,
            nextRetryAt: Date.now() + backoffMs,
          });
        }
      }

      this.pendingRetries = remaining;
      if (remaining.length === 0) {
        this.setSync({ status: "synced", lastSyncedAt: Date.now(), lastError: null });
      } else {
        this.scheduleRetryFlush();
      }
      return allOk;
    } finally {
      this.flushingRetries = false;
    }
  }

  /**
   * Clears cached local data, retry queue, and cloud session markers on logout
   * so no private user data remains visible on shared browsers.
   */
  clearLocalCacheOnLogout(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.pendingRetries = [];
    this.inFlightMutations = 0;
    this.currentCloudUserId = null;
    this.lastCloudUser = null;
    this.lastIgdbConfigured = false;
    this.unsyncedLocalV2 = null;

    safeRemoveKey(STORAGE_KEYS.CACHE_V2);
    safeRemoveKey(STORAGE_KEYS.LOCAL_META);
    this.localData = createEmptyLocalDataset();

    this.setSync({
      mode: "local",
      status: "local",
      lastSyncedAt: null,
      lastError: null,
      authRequired: false,
    });
  }

  /**
   * Probes `/api/bootstrap`. Enters cloud mode on 200, flags authRequired on 401,
   * preserves cloud mode on transient 5xx/network errors when already synced,
   * and falls back cleanly to localStorage on initial offline/static preview boot.
   */
  async bootstrap(): Promise<StorageSnapshot> {
    this.setSync({ status: "loading", lastError: null });
    try {
      const data = await apiFetch<BootstrapResponse>("/api/bootstrap");
      const snapshot = {
        games: data.games
          .map((g, i) => sanitizeGame(g, i))
          .filter((g): g is Game => g !== null),
        tags: sanitizeTags(data.tags),
        lists: data.lists
          .map((l, i) => sanitizeList(l, i))
          .filter((l): l is GameList => l !== null),
        meta: {
          ...DEFAULT_META,
          ...data.meta,
        },
      };

      // Capture any unauthenticated local v2 games BEFORE mirroring cloud data over CACHE_V2
      this.captureUnsyncedLocalV2BeforeMirror(data.user.id);

      this.currentCloudUserId = data.user.id;
      this.lastCloudUser = data.user;
      this.lastIgdbConfigured = Boolean(data.igdbConfigured);
      this.syncState = { ...this.syncState, mode: "cloud" };

      // Automatically clean up previously auto-seeded demo games without touching user games
      const cleaned = stripLegacyDemoData(
        snapshot.games,
        snapshot.tags,
        snapshot.lists,
      );
      if (cleaned.removedCount > 0) {
        snapshot.games = cleaned.games;
        snapshot.tags = cleaned.tags;
        snapshot.lists = cleaned.lists;
        snapshot.meta = { ...snapshot.meta, seeded: true };
        try {
          await apiFetch<BackupImportResponse>("/api/backup/import", {
            method: "POST",
            body: JSON.stringify({
              mode: "replace",
              games: snapshot.games,
              tags: snapshot.tags,
              lists: snapshot.lists,
              meta: snapshot.meta,
            } satisfies BackupImportRequest),
          });
        } catch {
          // Proceed gracefully with cleaned snapshot if transient error occurs
        }
      }

      this.mirrorCloudSnapshot(snapshot, data.user.id);
      this.setSync({
        mode: "cloud",
        status: "synced",
        lastSyncedAt: Date.now(),
        lastError: null,
        authRequired: false,
      });
      return {
        user: data.user,
        ...snapshot,
        igdbConfigured: Boolean(data.igdbConfigured),
        mode: "cloud",
        authRequired: false,
      };
    } catch (err) {
      const isAuth401 = err instanceof ApiRequestError && err.status === 401;
      const errMessage = isAuth401
        ? null
        : err instanceof Error
          ? err.message
          : "Erro ao conectar ao servidor.";

      // If already authenticated in cloud mode and hit a transient 5xx/network error,
      // stay in cloud mode with last known mirrored snapshot rather than silently dropping sync.
      if (!isAuth401 && this.syncState.mode === "cloud" && this.currentCloudUserId) {
        this.setSync({
          mode: "cloud",
          status: "error",
          lastError: errMessage,
          authRequired: false,
        });
        return {
          user: this.lastCloudUser,
          ...this.localData,
          igdbConfigured: this.lastIgdbConfigured,
          mode: "cloud",
          authRequired: false,
        };
      }

      this.currentCloudUserId = null;
      this.lastCloudUser = null;
      this.localData = loadLocalDataset();
      this.setSync({
        mode: "local",
        status: "local",
        lastError: errMessage,
        authRequired: isAuth401,
      });
      return {
        user: null,
        ...this.localData,
        igdbConfigured: false,
        mode: "local",
        authRequired: isAuth401,
      };
    }
  }

  /**
   * Silent background cloud reconciliation. Flushes pending retries first and
   * never overwrites in-flight local mutations.
   */
  async reconcileFromCloud(): Promise<StorageSnapshot | null> {
    if (this.syncState.mode !== "cloud") return null;

    if (this.pendingRetries.length > 0) {
      const flushed = await this.flushPendingRetries();
      if (!flushed) return null;
    }
    if (this.hasPendingWrites()) return null;

    try {
      const data = await apiFetch<BootstrapResponse>("/api/bootstrap");
      // Guard again in case a mutation started while /api/bootstrap was in flight
      if (this.hasPendingWrites()) return null;

      const snapshot = {
        games: data.games
          .map((g, i) => sanitizeGame(g, i))
          .filter((g): g is Game => g !== null),
        tags: sanitizeTags(data.tags),
        lists: data.lists
          .map((l, i) => sanitizeList(l, i))
          .filter((l): l is GameList => l !== null),
        meta: {
          ...DEFAULT_META,
          ...data.meta,
        },
      };

      this.currentCloudUserId = data.user.id;
      this.lastCloudUser = data.user;
      this.lastIgdbConfigured = Boolean(data.igdbConfigured);
      this.mirrorCloudSnapshot(snapshot, data.user.id);
      this.setSync({
        mode: "cloud",
        status: "synced",
        lastSyncedAt: Date.now(),
        lastError: null,
        authRequired: false,
      });
      return {
        user: data.user,
        ...snapshot,
        igdbConfigured: Boolean(data.igdbConfigured),
        mode: "cloud",
        authRequired: false,
      };
    } catch (err) {
      const isAuth401 = err instanceof ApiRequestError && err.status === 401;
      if (isAuth401) {
        this.setSync({
          mode: "local",
          status: "local",
          authRequired: true,
          lastError: null,
        });
        return null;
      }
      this.setSync({
        status: "error",
        lastError: err instanceof Error ? err.message : "Erro ao sincronizar.",
      });
      return null;
    }
  }

  async retrySync(): Promise<StorageSnapshot> {
    if (this.pendingRetries.length > 0) {
      await this.flushPendingRetries();
    }
    return this.bootstrap();
  }

  async createGame(input: GameCreateInput): Promise<Game> {
    const clean = sanitizeGame({
      ...input,
      id: input.id || uid(),
      createdAt: input.createdAt || Date.now(),
    });
    if (!clean) throw new Error("Dados do jogo inválidos.");

    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      const body = JSON.stringify(clean);
      try {
        const res = await apiFetch<{ game: Game }>("/api/games", {
          method: "POST",
          body,
        });
        this.localData.games = [
          res.game,
          ...this.localData.games.filter((g) => g.id !== res.game.id),
        ];
        persistLocalDataset(this.localData, this.currentCloudUserId);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.game;
      } catch (err) {
        if (isRetryableError(err)) {
          const optimistic: Game = { ...clean, version: 1, updatedAt: Date.now() };
          this.localData.games = [
            optimistic,
            ...this.localData.games.filter((g) => g.id !== optimistic.id),
          ];
          persistLocalDataset(this.localData, this.currentCloudUserId);
          this.enqueueRetry({
            key: `game:upsert:${optimistic.id}`,
            path: "/api/games",
            method: "POST",
            body,
          });
          this.setSync({
            status: "error",
            lastError: err instanceof Error ? err.message : "Erro ao salvar jogo.",
          });
          return optimistic;
        }
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao salvar jogo.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    const created: Game = { ...clean, version: 1, updatedAt: Date.now() };
    this.localData.games = [
      created,
      ...this.localData.games.filter((g) => g.id !== created.id),
    ];
    if (!persistLocalDataset(this.localData, null)) {
      throw new Error("Espaço insuficiente no armazenamento local (QuotaExceeded).");
    }
    return created;
  }

  async updateGame(id: string, patch: GameUpdateInput): Promise<Game> {
    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      const path = `/api/games/${encodeURIComponent(id)}`;
      const body = JSON.stringify(patch);
      try {
        const res = await apiFetch<{ game: Game }>(path, {
          method: "PATCH",
          body,
        });
        this.localData.games = this.localData.games.map((g) =>
          g.id === id ? res.game : g,
        );
        persistLocalDataset(this.localData, this.currentCloudUserId);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.game;
      } catch (err) {
        if (err instanceof ConflictError) {
          const current = err.current as Game;
          this.localData.games = this.localData.games.map((g) =>
            g.id === id ? current : g,
          );
          persistLocalDataset(this.localData, this.currentCloudUserId);
          this.setSync({ status: "synced", lastSyncedAt: Date.now() });
          throw err;
        }
        if (isRetryableError(err)) {
          const existing = this.localData.games.find((g) => g.id === id);
          if (existing) {
            const optimistic = applyGamePatchLocally(existing, patch);
            this.localData.games = this.localData.games.map((g) =>
              g.id === id ? optimistic : g,
            );
            persistLocalDataset(this.localData, this.currentCloudUserId);
            // Retry without stale optimistic version so queued update succeeds cleanly
            const { version: _v, ...retryPatch } = patch;
            this.enqueueRetry({
              key: `game:patch:${id}`,
              path,
              method: "PATCH",
              body: JSON.stringify(retryPatch),
            });
            this.setSync({
              status: "error",
              lastError: err instanceof Error ? err.message : "Erro ao atualizar jogo.",
            });
            return optimistic;
          }
        }
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao atualizar jogo.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    const existing = this.localData.games.find((g) => g.id === id);
    if (!existing) throw new Error("Jogo não encontrado.");
    const merged = applyGamePatchLocally(existing, patch);
    this.localData.games = this.localData.games.map((g) =>
      g.id === id ? merged : g,
    );
    if (!persistLocalDataset(this.localData, null)) {
      throw new Error("Espaço insuficiente no armazenamento local.");
    }
    return merged;
  }

  async deleteGame(id: string, opts?: { keepalive?: boolean }): Promise<void> {
    const cleanOrphanEntries = (lists: GameList[]) =>
      lists.map((l) => {
        const nextEntries = l.entries.filter(
          (e) => !(e.source === "library" && e.gameId === id),
        );
        return nextEntries.length === l.entries.length
          ? l
          : { ...l, entries: nextEntries, updatedAt: Date.now() };
      });

    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      const path = `/api/games/${encodeURIComponent(id)}`;
      try {
        await apiFetch<{ ok: true; id: string }>(path, {
          method: "DELETE",
          ...(opts?.keepalive ? { keepalive: true } : {}),
        });
        this.localData.games = this.localData.games.filter((g) => g.id !== id);
        this.localData.lists = cleanOrphanEntries(this.localData.lists);
        persistLocalDataset(this.localData, this.currentCloudUserId);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao remover jogo.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    this.localData.games = this.localData.games.filter((g) => g.id !== id);
    this.localData.lists = cleanOrphanEntries(this.localData.lists);
    persistLocalDataset(this.localData, null);
  }

  async addTag(
    rawName: string,
  ): Promise<{ tag: string; created: boolean; tags: string[] }> {
    const norm = normalizeTag(rawName);
    if (!norm) throw new Error("Tag inválida.");

    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<{
          tag: string;
          created: boolean;
          tags: string[];
        }>("/api/tags", {
          method: "POST",
          body: JSON.stringify({ name: norm.display }),
        });
        this.localData.tags = sanitizeTags(res.tags);
        persistLocalDataset(this.localData, this.currentCloudUserId);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return { ...res, tags: this.localData.tags };
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao criar tag.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    const existing = this.localData.tags.find(
      (t) => normalizeTag(t)?.key === norm.key,
    );
    if (existing) {
      return { tag: existing, created: false, tags: [...this.localData.tags] };
    }
    this.localData.tags = [...this.localData.tags, norm.display];
    persistLocalDataset(this.localData, null);
    return { tag: norm.display, created: true, tags: [...this.localData.tags] };
  }

  async deleteTag(name: string): Promise<string[]> {
    const targetKey = normalizeTag(name)?.key;
    const stripTagFromGames = (games: Game[]) =>
      games.map((g) => {
        if (!g.tags?.length) return g;
        const filtered = g.tags.filter(
          (t) => t !== name && (targetKey ? normalizeTag(t)?.key !== targetKey : true),
        );
        if (filtered.length === g.tags.length) return g;
        return {
          ...g,
          tags: filtered.length ? filtered : undefined,
        };
      });

    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<{ ok: true; name: string; tags: string[] }>(
          `/api/tags/${encodeURIComponent(name)}`,
          { method: "DELETE" },
        );
        this.localData.tags = sanitizeTags(res.tags);
        this.localData.games = stripTagFromGames(this.localData.games);
        persistLocalDataset(this.localData, this.currentCloudUserId);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return this.localData.tags;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao remover tag.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    this.localData.tags = this.localData.tags.filter(
      (t) => t !== name && (targetKey ? normalizeTag(t)?.key !== targetKey : true),
    );
    this.localData.games = stripTagFromGames(this.localData.games);
    persistLocalDataset(this.localData, null);
    return [...this.localData.tags];
  }

  async createList(input: GameListCreateInput): Promise<GameList> {
    const clean = sanitizeList({
      id: input.id || uid(),
      name: input.name,
      description: input.description ?? "",
      color: safeHexColor(input.color, LIST_COLORS[0]),
      entries: input.entries ?? [],
      createdAt: input.createdAt ?? Date.now(),
    });
    if (!clean) throw new Error("Nome da lista inválido.");

    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      const body = JSON.stringify(clean);
      try {
        const res = await apiFetch<{ list: GameList }>("/api/lists", {
          method: "POST",
          body,
        });
        this.localData.lists = [...this.localData.lists, res.list];
        persistLocalDataset(this.localData, this.currentCloudUserId);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.list;
      } catch (err) {
        if (isRetryableError(err)) {
          const optimistic: GameList = { ...clean, version: 1, updatedAt: Date.now() };
          this.localData.lists = [...this.localData.lists, optimistic];
          persistLocalDataset(this.localData, this.currentCloudUserId);
          this.enqueueRetry({
            key: `list:create:${optimistic.id}`,
            path: "/api/lists",
            method: "POST",
            body,
          });
          this.setSync({
            status: "error",
            lastError: err instanceof Error ? err.message : "Erro ao criar lista.",
          });
          return optimistic;
        }
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao criar lista.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    const created: GameList = { ...clean, version: 1, updatedAt: Date.now() };
    this.localData.lists = [...this.localData.lists, created];
    persistLocalDataset(this.localData, null);
    return created;
  }

  async updateList(id: string, patch: GameListUpdateInput): Promise<GameList> {
    const cleanPatch: GameListUpdateInput = {
      ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, 80) } : {}),
      ...(patch.description !== undefined
        ? { description: patch.description.trim().slice(0, 240) }
        : {}),
      ...(patch.color !== undefined ? { color: safeHexColor(patch.color, LIST_COLORS[0]) } : {}),
      ...(patch.version !== undefined ? { version: patch.version } : {}),
    };

    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      const path = `/api/lists/${encodeURIComponent(id)}`;
      try {
        const res = await apiFetch<{ list: GameList }>(path, {
          method: "PATCH",
          body: JSON.stringify(cleanPatch),
        });
        this.localData.lists = this.localData.lists.map((l) =>
          l.id === id ? res.list : l,
        );
        persistLocalDataset(this.localData, this.currentCloudUserId);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.list;
      } catch (err) {
        if (err instanceof ConflictError) {
          const current = err.current as GameList;
          this.localData.lists = this.localData.lists.map((l) =>
            l.id === id ? current : l,
          );
          persistLocalDataset(this.localData, this.currentCloudUserId);
          this.setSync({ status: "synced", lastSyncedAt: Date.now() });
          throw err;
        }
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao atualizar lista.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    const existing = this.localData.lists.find((l) => l.id === id);
    if (!existing) throw new Error("Lista não encontrada.");
    const updated = sanitizeList({
      ...existing,
      ...cleanPatch,
      id: existing.id,
      entries: existing.entries,
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
      version: (existing.version ?? 1) + 1,
    });
    if (!updated) throw new Error("Dados da lista inválidos.");
    this.localData.lists = this.localData.lists.map((l) =>
      l.id === id ? updated : l,
    );
    persistLocalDataset(this.localData, null);
    return updated;
  }

  async deleteList(id: string): Promise<void> {
    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      try {
        await apiFetch<{ ok: true; id: string }>(
          `/api/lists/${encodeURIComponent(id)}`,
          { method: "DELETE" },
        );
        this.localData.lists = this.localData.lists.filter((l) => l.id !== id);
        persistLocalDataset(this.localData, this.currentCloudUserId);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao excluir lista.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    this.localData.lists = this.localData.lists.filter((l) => l.id !== id);
    persistLocalDataset(this.localData, null);
  }

  async addListEntry(listId: string, rawEntry: ListEntry): Promise<GameList> {
    const entry = sanitizeListEntry(rawEntry);
    if (!entry) throw new Error("Item da lista inválido.");

    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<{ list: GameList }>(
          `/api/lists/${encodeURIComponent(listId)}/entries`,
          {
            method: "POST",
            body: JSON.stringify(entry),
          },
        );
        this.localData.lists = this.localData.lists.map((l) =>
          l.id === listId ? res.list : l,
        );
        persistLocalDataset(this.localData, this.currentCloudUserId);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.list;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao adicionar item à lista.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    const list = this.localData.lists.find((l) => l.id === listId);
    if (!list) throw new Error("Lista não encontrada.");
    const exists = list.entries.some((e) => e.entryKey === entry.entryKey);
    const updated: GameList = {
      ...list,
      entries: exists ? list.entries : [...list.entries, entry],
      updatedAt: Date.now(),
    };
    this.localData.lists = this.localData.lists.map((l) =>
      l.id === listId ? updated : l,
    );
    persistLocalDataset(this.localData, null);
    return updated;
  }

  async removeListEntry(listId: string, entryKey: string): Promise<GameList> {
    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<{ list: GameList }>(
          `/api/lists/${encodeURIComponent(listId)}/entries/${encodeURIComponent(entryKey)}`,
          { method: "DELETE" },
        );
        this.localData.lists = this.localData.lists.map((l) =>
          l.id === listId ? res.list : l,
        );
        persistLocalDataset(this.localData, this.currentCloudUserId);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.list;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao remover item da lista.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    const list = this.localData.lists.find((l) => l.id === listId);
    if (!list) throw new Error("Lista não encontrada.");
    const updated: GameList = {
      ...list,
      entries: list.entries.filter((e) => e.entryKey !== entryKey),
      updatedAt: Date.now(),
    };
    this.localData.lists = this.localData.lists.map((l) =>
      l.id === listId ? updated : l,
    );
    persistLocalDataset(this.localData, null);
    return updated;
  }

  async updateMeta(patch: UserMetaPatch): Promise<UserMeta> {
    if (patch.theme && hasLocalStorage()) {
      try {
        window.localStorage.setItem(STORAGE_KEYS.THEME, patch.theme);
      } catch {
        // ignore
      }
    }

    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      const body = JSON.stringify(patch);
      try {
        const res = await apiFetch<{ meta: UserMeta }>("/api/meta", {
          method: "PATCH",
          body,
        });
        this.localData.meta = { ...this.localData.meta, ...res.meta };
        persistLocalDataset(this.localData, this.currentCloudUserId);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return this.localData.meta;
      } catch (err) {
        if (isRetryableError(err)) {
          this.localData.meta = {
            ...this.localData.meta,
            ...(sanitizeMetaPatch(patch) ?? {}),
            ...(patch.seeded !== undefined ? { seeded: patch.seeded } : {}),
            ...(patch.migratedFromLocalAt !== undefined
              ? { migratedFromLocalAt: patch.migratedFromLocalAt }
              : {}),
          };
          persistLocalDataset(this.localData, this.currentCloudUserId);
          this.enqueueRetry({
            key: "meta:patch",
            path: "/api/meta",
            method: "PATCH",
            body,
          });
          this.setSync({
            status: "error",
            lastError: err instanceof Error ? err.message : "Erro ao salvar preferências.",
          });
          return { ...this.localData.meta };
        }
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao salvar preferências.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    this.localData.meta = {
      ...this.localData.meta,
      ...(sanitizeMetaPatch(patch) ?? {}),
      ...(patch.seeded !== undefined ? { seeded: patch.seeded } : {}),
      ...(patch.migratedFromLocalAt !== undefined
        ? { migratedFromLocalAt: patch.migratedFromLocalAt }
        : {}),
    };
    persistLocalDataset(this.localData, null);
    return { ...this.localData.meta };
  }

  async exportBackup(): Promise<BackupPayloadV2> {
    if (this.syncState.mode === "cloud") {
      try {
        return await apiFetch<BackupPayloadV2>("/api/backup");
      } catch {
        // fallback to mirrored data if transient error
      }
    }
    return buildBackupPayload(
      this.localData.games,
      this.localData.tags,
      this.localData.lists,
      this.localData.meta,
    );
  }

  async importBackup(
    req: BackupImportRequest,
  ): Promise<BackupImportResponse> {
    if (this.syncState.mode === "cloud") {
      this.inFlightMutations++;
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<BackupImportResponse>("/api/backup/import", {
          method: "POST",
          body: JSON.stringify(req),
        });
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao importar backup.",
        });
        throw err;
      } finally {
        this.inFlightMutations = Math.max(0, this.inFlightMutations - 1);
      }
    }

    const next = applyBackupToDataset(this.localData, req, req.mode);
    this.localData = next;
    if (!persistLocalDataset(next, null)) {
      throw new Error("Espaço insuficiente no armazenamento local.");
    }
    return {
      ok: true,
      mode: req.mode,
      counts: {
        games: next.games.length,
        tags: next.tags.length,
        lists: next.lists.length,
      },
    };
  }

  /**
   * Detects unsynced local data stored in browser localStorage (both v1 legacy keys
   * and unauthenticated v2 CACHE_V2 data captured before cloud login).
   */
  detectLegacyLocalData(meta?: UserMeta): LegacyLocalData | null {
    if (!hasLocalStorage()) return null;
    if (this.syncState.mode !== "cloud") return null;

    const hasLegacyIgdbCreds = Boolean(
      window.localStorage.getItem(STORAGE_KEYS.LEGACY_IGDB_CREDS),
    );

    const v2 = this.unsyncedLocalV2;
    const hasV2 = Boolean(
      v2 && (v2.games.length || v2.tags.length || v2.lists.length),
    );

    let v1Games: Game[] = [];
    let v1Tags: string[] = [];
    let v1Lists: GameList[] = [];

    const v1AlreadyMigrated =
      Boolean(window.localStorage.getItem(STORAGE_KEYS.MIGRATED_V1)) ||
      Boolean(meta?.migratedFromLocalAt);

    if (!v1AlreadyMigrated) {
      const rawGames = safeReadJson<unknown[]>(STORAGE_KEYS.LEGACY_GAMES, []);
      const rawTags = safeReadJson<unknown[]>(STORAGE_KEYS.LEGACY_TAGS, []);
      const rawLists = safeReadJson<unknown[]>(STORAGE_KEYS.LEGACY_LISTS, []);

      const cleanedV1 = stripLegacyDemoData(
        rawGames
          .map((g, i) => sanitizeGame(g, i))
          .filter((g): g is Game => g !== null),
        sanitizeTags(rawTags),
        rawLists
          .map((l, i) => sanitizeList(l, i))
          .filter((l): l is GameList => l !== null),
      );
      v1Games = cleanedV1.games;
      v1Tags = cleanedV1.tags;
      v1Lists = cleanedV1.lists;
    }

    const hasV1 = Boolean(v1Games.length || v1Tags.length || v1Lists.length);
    if (!hasV1 && !hasV2) return null;

    if (hasV2 && !hasV1 && v2) {
      return {
        games: v2.games,
        tags: v2.tags,
        lists: v2.lists,
        hasLegacyIgdbCreds,
        source: "v2",
      };
    }

    if (hasV1 && !hasV2) {
      return {
        games: v1Games,
        tags: v1Tags,
        lists: v1Lists,
        hasLegacyIgdbCreds,
        source: "v1",
      };
    }

    // Merge v1 and unsynced v2 cleanly without duplicates
    const combined = applyBackupToDataset(
      {
        games: v1Games,
        tags: v1Tags,
        lists: v1Lists,
        meta: DEFAULT_META,
      },
      {
        games: v2!.games,
        tags: v2!.tags,
        lists: v2!.lists,
      },
      "merge",
    );

    return {
      games: combined.games,
      tags: combined.tags,
      lists: combined.lists,
      hasLegacyIgdbCreds,
      source: "mixed",
    };
  }

  /**
   * Migrates detected local browser data (v1 and/or unsynced v2) to cloud (merge | replace | ignore).
   */
  async migrateLegacyData(
    mode: BackupImportMode | "ignore",
  ): Promise<BackupImportResponse | null> {
    const legacy = this.detectLegacyLocalData();
    const nowIso = new Date().toISOString();

    if (mode === "ignore" || !legacy) {
      this.unsyncedLocalV2 = null;
      safeWriteJson(STORAGE_KEYS.MIGRATED_V1, {
        status: "ignored",
        at: nowIso,
      });
      if (this.syncState.mode === "cloud") {
        await this.updateMeta({ migratedFromLocalAt: nowIso }).catch(() => {});
      }
      return null;
    }

    const res = await this.importBackup({
      mode,
      games: legacy.games,
      tags: legacy.tags,
      lists: legacy.lists,
    });

    this.unsyncedLocalV2 = null;
    safeWriteJson(STORAGE_KEYS.MIGRATED_V1, {
      status: mode,
      at: nowIso,
      counts: res.counts,
    });

    await this.updateMeta({ migratedFromLocalAt: nowIso }).catch(() => {});
    return res;
  }

  hasLegacyIgdbCreds(): boolean {
    if (!hasLocalStorage()) return false;
    return Boolean(
      window.localStorage.getItem(STORAGE_KEYS.LEGACY_IGDB_CREDS) ||
        window.localStorage.getItem(STORAGE_KEYS.LEGACY_IGDB_TOKEN),
    );
  }

  clearLegacyIgdbCreds(): void {
    safeRemoveKey(STORAGE_KEYS.LEGACY_IGDB_CREDS);
    safeRemoveKey(STORAGE_KEYS.LEGACY_IGDB_TOKEN);
  }
}

export const storage = new StorageAdapter();
