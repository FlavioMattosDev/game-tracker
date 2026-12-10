import {
  COLORS,
  LIST_COLORS,
  SEED_GAMES,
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
  SyncStatus,
  UserMeta,
  UserMetaPatch,
} from "../types/models";
import { uid } from "../utils/dom";
import { normalizeTag, safeHexColor } from "../utils/sanitize";
import {
  applyBackupToDataset,
  buildBackupPayload,
  sanitizeGame,
  sanitizeList,
  sanitizeListEntry,
  sanitizeMetaPatch,
  sanitizeTags,
} from "./backup";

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
    const games = cached.games
      .map((g, i) => sanitizeGame(g, i))
      .filter((g): g is Game => g !== null);
    const tags = sanitizeTags(cached.tags);
    const lists = Array.isArray(cached.lists)
      ? cached.lists
          .map((l, i) => sanitizeList(l, i))
          .filter((l): l is GameList => l !== null)
      : [];
    const meta: UserMeta = {
      ...DEFAULT_META,
      ...(cached.meta ?? {}),
      ...(storedMeta ?? {}),
      theme: storedMeta?.theme ?? cached.meta?.theme ?? getInitialTheme(),
      seeded: true,
    };
    return { games, tags, lists, meta };
  }

  // Fallback to legacy v1 keys if present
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
    const games = (legacyGamesRaw ?? [])
      .map((g, i) => sanitizeGame(g, i))
      .filter((g): g is Game => g !== null);
    const tags = sanitizeTags(legacyTagsRaw ?? []);
    const lists = (legacyListsRaw ?? [])
      .map((l, i) => sanitizeList(l, i))
      .filter((l): l is GameList => l !== null);
    const meta: UserMeta = {
      ...DEFAULT_META,
      ...(storedMeta ?? {}),
      theme: storedMeta?.theme ?? getInitialTheme(),
      seeded: true,
    };
    persistLocalDataset({ games, tags, lists, meta });
    return { games, tags, lists, meta };
  }

  const alreadySeeded = Boolean(storedMeta?.seeded);
  const meta: UserMeta = {
    ...DEFAULT_META,
    theme: getInitialTheme(),
    ...(storedMeta ?? {}),
    seeded: true,
  };

  const games: Game[] = alreadySeeded
    ? []
    : SEED_GAMES.map((g, i) => ({
        ...g,
        tags: g.tags ? [...g.tags] : undefined,
        colorIdx: g.colorIdx % COLORS.length,
        version: 1,
        createdAt: g.createdAt ?? Date.now() - i * 1000,
      }));
  const tags = alreadySeeded
    ? []
    : sanitizeTags(games.flatMap((g) => g.tags ?? []));
  const lists: GameList[] = [];

  persistLocalDataset({ games, tags, lists, meta });
  return { games, tags, lists, meta };
}

function persistLocalDataset(data: {
  games: Game[];
  tags: string[];
  lists: GameList[];
  meta: UserMeta;
}): boolean {
  const ok1 = safeWriteJson(STORAGE_KEYS.CACHE_V2, {
    ...data,
    savedAt: Date.now(),
  } satisfies LocalCacheV2);
  const ok2 = safeWriteJson(STORAGE_KEYS.LOCAL_META, data.meta);
  return ok1 && ok2;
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

  getSyncState(): SyncState {
    return { ...this.syncState };
  }

  onSyncChange(listener: (state: SyncState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setSync(patch: Partial<SyncState>): void {
    this.syncState = { ...this.syncState, ...patch };
    const snap = this.getSyncState();
    this.listeners.forEach((fn) => fn(snap));
  }

  private mirrorCloudSnapshot(data: {
    games: Game[];
    tags: string[];
    lists: GameList[];
    meta: UserMeta;
  }): void {
    this.localData = data;
    persistLocalDataset(data);
  }

  /**
   * Probes `/api/bootstrap`. Enters cloud mode on 200, flags authRequired on 401,
   * and falls back cleanly to localStorage when offline or running static preview.
   */
  async bootstrap(): Promise<StorageSnapshot> {
    this.setSync({ status: "loading", lastError: null });
    try {
      const data = await apiFetch<BootstrapResponse>("/api/bootstrap");
      const snapshot = {
        games: data.games.map((g, i) => sanitizeGame(g, i)).filter((g): g is Game => g !== null),
        tags: sanitizeTags(data.tags),
        lists: data.lists.map((l, i) => sanitizeList(l, i)).filter((l): l is GameList => l !== null),
        meta: {
          ...DEFAULT_META,
          ...data.meta,
        },
      };

      // Mark mode as cloud before checking legacy localStorage data
      this.syncState = { ...this.syncState, mode: "cloud" };

      if (
        snapshot.games.length === 0 &&
        !snapshot.meta.seeded &&
        !this.detectLegacyLocalData(snapshot.meta)
      ) {
        const seededGames: Game[] = SEED_GAMES.map((g, i) => ({
          ...g,
          tags: g.tags ? [...g.tags] : undefined,
          colorIdx: g.colorIdx % COLORS.length,
          version: 1,
          createdAt: g.createdAt ?? Date.now() - i * 1000,
        }));
        const seededTags = sanitizeTags(
          seededGames.flatMap((g) => g.tags ?? []),
        );
        try {
          await apiFetch<BackupImportResponse>("/api/backup/import", {
            method: "POST",
            body: JSON.stringify({
              mode: "merge",
              games: seededGames,
              tags: seededTags,
              lists: [],
            } satisfies BackupImportRequest),
          });
          snapshot.games = seededGames;
          snapshot.tags = sanitizeTags([...snapshot.tags, ...seededTags]);
          snapshot.meta = { ...snapshot.meta, seeded: true };
        } catch {
          // Proceed gracefully with empty cloud snapshot if transient error occurs
        }
      }

      this.mirrorCloudSnapshot(snapshot);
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
      this.localData = loadLocalDataset();
      this.setSync({
        mode: "local",
        status: "local",
        lastError: isAuth401 ? null : null,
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

  async retrySync(): Promise<StorageSnapshot> {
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
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<{ game: Game }>("/api/games", {
          method: "POST",
          body: JSON.stringify(clean),
        });
        this.localData.games = [
          res.game,
          ...this.localData.games.filter((g) => g.id !== res.game.id),
        ];
        persistLocalDataset(this.localData);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.game;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao salvar jogo.",
        });
        throw err;
      }
    }

    const created: Game = { ...clean, version: 1, updatedAt: Date.now() };
    this.localData.games = [
      created,
      ...this.localData.games.filter((g) => g.id !== created.id),
    ];
    if (!persistLocalDataset(this.localData)) {
      throw new Error("Espaço insuficiente no armazenamento local (QuotaExceeded).");
    }
    return created;
  }

  async updateGame(id: string, patch: GameUpdateInput): Promise<Game> {
    if (this.syncState.mode === "cloud") {
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<{ game: Game }>(
          `/api/games/${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            body: JSON.stringify(patch),
          },
        );
        this.localData.games = this.localData.games.map((g) =>
          g.id === id ? res.game : g,
        );
        persistLocalDataset(this.localData);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.game;
      } catch (err) {
        if (err instanceof ConflictError) {
          const current = err.current as Game;
          this.localData.games = this.localData.games.map((g) =>
            g.id === id ? current : g,
          );
          persistLocalDataset(this.localData);
          this.setSync({ status: "synced", lastSyncedAt: Date.now() });
          throw err;
        }
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao atualizar jogo.",
        });
        throw err;
      }
    }

    const existing = this.localData.games.find((g) => g.id === id);
    if (!existing) throw new Error("Jogo não encontrado.");
    const merged = sanitizeGame({
      ...existing,
      ...patch,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
      version: (existing.version ?? 1) + 1,
    });
    if (!merged) throw new Error("Dados do jogo inválidos.");
    this.localData.games = this.localData.games.map((g) =>
      g.id === id ? merged : g,
    );
    if (!persistLocalDataset(this.localData)) {
      throw new Error("Espaço insuficiente no armazenamento local.");
    }
    return merged;
  }

  async deleteGame(id: string): Promise<void> {
    if (this.syncState.mode === "cloud") {
      this.setSync({ status: "saving", lastError: null });
      try {
        await apiFetch<{ ok: true; id: string }>(
          `/api/games/${encodeURIComponent(id)}`,
          { method: "DELETE" },
        );
        this.localData.games = this.localData.games.filter((g) => g.id !== id);
        persistLocalDataset(this.localData);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao remover jogo.",
        });
        throw err;
      }
    }

    this.localData.games = this.localData.games.filter((g) => g.id !== id);
    persistLocalDataset(this.localData);
  }

  async addTag(
    rawName: string,
  ): Promise<{ tag: string; created: boolean; tags: string[] }> {
    const norm = normalizeTag(rawName);
    if (!norm) throw new Error("Tag inválida.");

    if (this.syncState.mode === "cloud") {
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
        persistLocalDataset(this.localData);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return { ...res, tags: this.localData.tags };
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao criar tag.",
        });
        throw err;
      }
    }

    const existing = this.localData.tags.find(
      (t) => normalizeTag(t)?.key === norm.key,
    );
    if (existing) {
      return { tag: existing, created: false, tags: [...this.localData.tags] };
    }
    this.localData.tags = [...this.localData.tags, norm.display];
    persistLocalDataset(this.localData);
    return { tag: norm.display, created: true, tags: [...this.localData.tags] };
  }

  async deleteTag(name: string): Promise<string[]> {
    if (this.syncState.mode === "cloud") {
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<{ ok: true; name: string; tags: string[] }>(
          `/api/tags/${encodeURIComponent(name)}`,
          { method: "DELETE" },
        );
        this.localData.tags = sanitizeTags(res.tags);
        persistLocalDataset(this.localData);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return this.localData.tags;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao remover tag.",
        });
        throw err;
      }
    }

    const targetKey = normalizeTag(name)?.key;
    this.localData.tags = this.localData.tags.filter(
      (t) => t !== name && (targetKey ? normalizeTag(t)?.key !== targetKey : true),
    );
    persistLocalDataset(this.localData);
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
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<{ list: GameList }>("/api/lists", {
          method: "POST",
          body: JSON.stringify(clean),
        });
        this.localData.lists = [...this.localData.lists, res.list];
        persistLocalDataset(this.localData);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.list;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao criar lista.",
        });
        throw err;
      }
    }

    const created: GameList = { ...clean, version: 1, updatedAt: Date.now() };
    this.localData.lists = [...this.localData.lists, created];
    persistLocalDataset(this.localData);
    return created;
  }

  async updateList(id: string, patch: GameListUpdateInput): Promise<GameList> {
    if (this.syncState.mode === "cloud") {
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<{ list: GameList }>(
          `/api/lists/${encodeURIComponent(id)}`,
          {
            method: "PATCH",
            body: JSON.stringify(patch),
          },
        );
        this.localData.lists = this.localData.lists.map((l) =>
          l.id === id ? res.list : l,
        );
        persistLocalDataset(this.localData);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.list;
      } catch (err) {
        if (err instanceof ConflictError) {
          const current = err.current as GameList;
          this.localData.lists = this.localData.lists.map((l) =>
            l.id === id ? current : l,
          );
          persistLocalDataset(this.localData);
          this.setSync({ status: "synced", lastSyncedAt: Date.now() });
          throw err;
        }
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao atualizar lista.",
        });
        throw err;
      }
    }

    const existing = this.localData.lists.find((l) => l.id === id);
    if (!existing) throw new Error("Lista não encontrada.");
    const updated = sanitizeList({
      ...existing,
      ...patch,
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
    persistLocalDataset(this.localData);
    return updated;
  }

  async deleteList(id: string): Promise<void> {
    if (this.syncState.mode === "cloud") {
      this.setSync({ status: "saving", lastError: null });
      try {
        await apiFetch<{ ok: true; id: string }>(
          `/api/lists/${encodeURIComponent(id)}`,
          { method: "DELETE" },
        );
        this.localData.lists = this.localData.lists.filter((l) => l.id !== id);
        persistLocalDataset(this.localData);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao excluir lista.",
        });
        throw err;
      }
    }

    this.localData.lists = this.localData.lists.filter((l) => l.id !== id);
    persistLocalDataset(this.localData);
  }

  async addListEntry(listId: string, rawEntry: ListEntry): Promise<GameList> {
    const entry = sanitizeListEntry(rawEntry);
    if (!entry) throw new Error("Item da lista inválido.");

    if (this.syncState.mode === "cloud") {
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
        persistLocalDataset(this.localData);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.list;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao adicionar item à lista.",
        });
        throw err;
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
    persistLocalDataset(this.localData);
    return updated;
  }

  async removeListEntry(listId: string, entryKey: string): Promise<GameList> {
    if (this.syncState.mode === "cloud") {
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<{ list: GameList }>(
          `/api/lists/${encodeURIComponent(listId)}/entries/${encodeURIComponent(entryKey)}`,
          { method: "DELETE" },
        );
        this.localData.lists = this.localData.lists.map((l) =>
          l.id === listId ? res.list : l,
        );
        persistLocalDataset(this.localData);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return res.list;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao remover item da lista.",
        });
        throw err;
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
    persistLocalDataset(this.localData);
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
      this.setSync({ status: "saving", lastError: null });
      try {
        const res = await apiFetch<{ meta: UserMeta }>("/api/meta", {
          method: "PATCH",
          body: JSON.stringify(patch),
        });
        this.localData.meta = { ...this.localData.meta, ...res.meta };
        persistLocalDataset(this.localData);
        this.setSync({ status: "synced", lastSyncedAt: Date.now() });
        return this.localData.meta;
      } catch (err) {
        this.setSync({
          status: "error",
          lastError: err instanceof Error ? err.message : "Erro ao salvar preferências.",
        });
        throw err;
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
    persistLocalDataset(this.localData);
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
      }
    }

    const next = applyBackupToDataset(this.localData, req, req.mode);
    this.localData = next;
    if (!persistLocalDataset(next)) {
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
   * Detects pre-cloud legacy data stored in browser localStorage.
   */
  detectLegacyLocalData(meta?: UserMeta): LegacyLocalData | null {
    if (!hasLocalStorage()) return null;
    if (this.syncState.mode !== "cloud") return null;
    if (window.localStorage.getItem(STORAGE_KEYS.MIGRATED_V1)) return null;
    if (meta?.migratedFromLocalAt) return null;

    const rawGames = safeReadJson<unknown[]>(STORAGE_KEYS.LEGACY_GAMES, []);
    const rawTags = safeReadJson<unknown[]>(STORAGE_KEYS.LEGACY_TAGS, []);
    const rawLists = safeReadJson<unknown[]>(STORAGE_KEYS.LEGACY_LISTS, []);
    const hasLegacyIgdbCreds = Boolean(
      window.localStorage.getItem(STORAGE_KEYS.LEGACY_IGDB_CREDS),
    );

    const games = rawGames
      .map((g, i) => sanitizeGame(g, i))
      .filter((g): g is Game => g !== null);
    const tags = sanitizeTags(rawTags);
    const lists = rawLists
      .map((l, i) => sanitizeList(l, i))
      .filter((l): l is GameList => l !== null);

    if (!games.length && !tags.length && !lists.length) {
      return null;
    }

    return { games, tags, lists, hasLegacyIgdbCreds };
  }

  /**
   * Migrates detected legacy localStorage data to cloud Postgres (merge | replace | ignore).
   * Keeps legacy keys archived as a safety net and records gv_migrated_v1.
   */
  async migrateLegacyData(
    mode: BackupImportMode | "ignore",
  ): Promise<BackupImportResponse | null> {
    const legacy = this.detectLegacyLocalData();
    const nowIso = new Date().toISOString();

    if (mode === "ignore" || !legacy) {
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
