import { STATUS_ORDER, STORAGE_KEYS } from "../config/constants";
import type {
  AuthUser,
  BackupImportMode,
  BackupPayloadV2,
  Game,
  GameCreateInput,
  GameList,
  GameListCreateInput,
  GameListUpdateInput,
  GameStatus,
  GameUpdateInput,
  IgdbGame,
  ListEntry,
  PageRoute,
  SortOption,
  SyncStatus,
  ThemeMode,
  UserMeta,
  ViewMode,
} from "../types/models";
import { getIsoYear, toSortableTimestamp } from "../utils/dates";
import { uid } from "../utils/dom";
import { clampHours, normalizeTag } from "../utils/sanitize";
import * as authService from "../services/auth";
import { downloadBackupJson } from "../services/backup";
import * as igdbService from "../services/igdb";
import {
  ConflictError,
  storage,
  type LegacyLocalData,
  type StorageMode,
} from "../services/storage";

export interface LibraryFilters {
  status: GameStatus | "all";
  search: string;
  platform: string;
  minRating: number; // 0..5
  tag: string | null;
  year: number | null;
  sort: SortOption;
  viewMode: ViewMode;
}

export interface AppState {
  initialized: boolean;
  loading: boolean;
  games: Game[];
  tags: string[];
  lists: GameList[];
  meta: UserMeta;
  user: AuthUser | null;
  igdbConfigured: boolean;
  identityAvailable: boolean;
  authRequired: boolean;
  pendingInviteToken: string | null;
  recoveryMode: boolean;
  syncMode: StorageMode;
  syncStatus: SyncStatus;
  lastSyncedAt: number | null;
  syncError: string | null;
  legacyData: LegacyLocalData | null;
  route: PageRoute;
  currentListId: string | null;
  filters: LibraryFilters;
  hasUndoDelete: boolean;
}

export interface LibraryCounts {
  all: number;
  playing: number;
  completed: number;
  wishlist: number;
  paused: number;
  dropped: number;
  totalHours: number;
}

export interface FilterOptions {
  personalTags: string[];
  igdbGenres: string[];
  years: Array<{ year: number; count: number }>;
  platforms: string[];
}

export interface StatsSnapshot {
  totalGames: number;
  completedCount: number;
  playingCount: number;
  wishlistCount: number;
  totalHours: number;
  avgCompletionHours: number | null;
  ratedCount: number;
  avgRating: number | null;
  topGenre: string | null;
  statusCounts: Record<GameStatus, number>;
  ratingCounts: [number, number, number, number, number];
  platformHours: Array<{ platform: string; hours: number }>;
  genreCounts: Array<{ genre: string; count: number }>;
  timeline: Array<{ label: string; year: number; month: number; count: number }>;
  topByHours: Game[];
  topRated: Game[];
  completedByYear: Array<{ year: number; count: number; titles: string[] }>;
  annualGoal: {
    target: number;
    year: number;
    completed: number;
    percent: number;
  };
}

export interface PassportSnapshot {
  name: string;
  totalHours: number;
  completed: number;
  total: number;
  avgRating: string;
  rated: number;
  topGenres: string[];
  recentGames: Game[];
  annualGoal: {
    target: number;
    year: number;
    completed: number;
    percent: number;
  };
}

type Listener = (state: AppState) => void;

const PAGE_TITLES: Record<PageRoute, string> = {
  library: "Biblioteca — GameVault",
  lists: "Listas — GameVault",
  stats: "Estatísticas — GameVault",
  calendar: "Lançamentos — GameVault",
  passport: "Passport — GameVault",
};

function readInitialViewMode(): ViewMode {
  try {
    if (typeof window !== "undefined") {
      const saved = window.localStorage.getItem(STORAGE_KEYS.VIEW_MODE);
      if (saved === "grid" || saved === "list") return saved;
    }
  } catch {
    // ignore
  }
  return "grid";
}

function readInitialTheme(): ThemeMode {
  try {
    if (typeof window !== "undefined") {
      const saved = window.localStorage.getItem(STORAGE_KEYS.THEME);
      if (saved === "light" || saved === "dark") return saved;
    }
  } catch {
    // ignore
  }
  return "dark";
}

export function parseHashRoute(hash: string): { route: PageRoute; listId: string | null } {
  const clean = hash.replace(/^#\/?/, "").trim();
  if (!clean || clean === "library") return { route: "library", listId: null };
  if (clean === "stats") return { route: "stats", listId: null };
  if (clean === "calendar") return { route: "calendar", listId: null };
  if (clean === "passport") return { route: "passport", listId: null };
  if (clean === "lists") return { route: "lists", listId: null };
  if (clean.startsWith("lists/")) {
    const id = decodeURIComponent(clean.slice("lists/".length));
    return { route: "lists", listId: id || null };
  }
  return { route: "library", listId: null };
}

function applyThemeToDom(theme: ThemeMode): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

function updateDocumentTitle(route: PageRoute, listName?: string): void {
  if (typeof document === "undefined") return;
  if (route === "lists" && listName) {
    document.title = `${listName} — Listas — GameVault`;
    return;
  }
  document.title = PAGE_TITLES[route] ?? "GameVault";
}

interface PendingDelete {
  game: Game;
  index: number;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_FILTERS: LibraryFilters = {
  status: "all",
  search: "",
  platform: "",
  minRating: 0,
  tag: null,
  year: null,
  sort: "recent",
  viewMode: readInitialViewMode(),
};

class GameVaultStore {
  private state: AppState = {
    initialized: false,
    loading: true,
    games: [],
    tags: [],
    lists: [],
    meta: {
      seeded: false,
      annualGoal: 0,
      annualGoalYear: new Date().getFullYear(),
      theme: readInitialTheme(),
      migratedFromLocalAt: null,
    },
    user: null,
    igdbConfigured: false,
    identityAvailable: false,
    authRequired: false,
    pendingInviteToken: null,
    recoveryMode: false,
    syncMode: "local",
    syncStatus: "loading",
    lastSyncedAt: null,
    syncError: null,
    legacyData: null,
    route: "library",
    currentListId: null,
    filters: { ...DEFAULT_FILTERS },
    hasUndoDelete: false,
  };

  private listeners = new Set<Listener>();
  private pendingDelete: PendingDelete | null = null;
  private lastPickedPlayNextId: string | null = null;
  private hashBound = false;
  private unsubSync: (() => void) | null = null;
  private unsubAuth: (() => void) | null = null;

  getState(): AppState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn(this.state));
  }

  private setFilters(patch: Partial<LibraryFilters>): void {
    this.setState({ filters: { ...this.state.filters, ...patch } });
  }

  async init(): Promise<void> {
    applyThemeToDom(this.state.meta.theme);

    // Bind sync state updates
    if (!this.unsubSync) {
      this.unsubSync = storage.onSyncChange((sync) => {
        this.setState({
          syncMode: sync.mode,
          syncStatus: sync.status,
          lastSyncedAt: sync.lastSyncedAt,
          syncError: sync.lastError,
          authRequired: sync.authRequired,
        });
      });
    }

    // Initialize auth first (handles OAuth/invite/recovery hash callbacks before hash router)
    const authInit = await authService.initAuth();

    // Parse initial hash route after Identity callback cleanup
    if (typeof window !== "undefined") {
      const parsed = parseHashRoute(window.location.hash);
      this.state = {
        ...this.state,
        route: parsed.route,
        currentListId: parsed.listId,
      };
      if (!this.hashBound) {
        this.hashBound = true;
        window.addEventListener("hashchange", () => {
          const next = parseHashRoute(window.location.hash);
          if (
            next.route !== this.state.route ||
            next.listId !== this.state.currentListId
          ) {
            this.setState({ route: next.route, currentListId: next.listId });
            const listName = next.listId
              ? this.state.lists.find((l) => l.id === next.listId)?.name
              : undefined;
            updateDocumentTitle(next.route, listName);
          }
        });
      }
    }

    if (!this.unsubAuth) {
      this.unsubAuth = authService.onAuthChange((event, user) => {
        if (event === "recovery") {
          this.setState({ user, recoveryMode: true });
          return;
        }
        this.setState({ user });
        if (event === "login" || event === "logout") {
          void this.refreshFromStorage();
        }
      });
    }

    this.setState({
      user: authInit.user,
      identityAvailable: authInit.identityAvailable,
      pendingInviteToken: authInit.pendingInviteToken,
      recoveryMode: authInit.recoveryMode,
    });

    await this.refreshFromStorage();
  }

  async refreshFromStorage(): Promise<void> {
    this.setState({ loading: true });
    const snap = await storage.bootstrap();
    const igdbConfigured = snap.igdbConfigured || (await igdbService.checkStatus());
    const legacyData = storage.detectLegacyLocalData(snap.meta);

    applyThemeToDom(snap.meta.theme);

    const activeList = this.state.currentListId
      ? snap.lists.find((l) => l.id === this.state.currentListId)
      : undefined;
    const validListId = activeList ? activeList.id : null;

    this.setState({
      initialized: true,
      loading: false,
      games: snap.games,
      tags: snap.tags,
      lists: snap.lists,
      meta: snap.meta,
      user: snap.user ?? this.state.user,
      igdbConfigured,
      authRequired: snap.authRequired,
      syncMode: snap.mode,
      legacyData,
      currentListId: validListId,
    });

    updateDocumentTitle(this.state.route, activeList?.name);
  }

  async retrySync(): Promise<void> {
    await this.refreshFromStorage();
  }

  clearAuthFlags(): void {
    this.setState({ pendingInviteToken: null, recoveryMode: false });
  }

  // ── Navigation ──────────────────────────────────────────────
  navigate(route: PageRoute, listId: string | null = null): void {
    const resolvedListId = route === "lists" ? listId : null;
    this.setState({ route, currentListId: resolvedListId });

    const hash =
      route === "lists" && resolvedListId
        ? `#lists/${encodeURIComponent(resolvedListId)}`
        : `#${route}`;

    if (typeof window !== "undefined" && window.location.hash !== hash) {
      window.history.pushState(null, "", hash);
    }

    const listName = resolvedListId
      ? this.state.lists.find((l) => l.id === resolvedListId)?.name
      : undefined;
    updateDocumentTitle(route, listName);
  }

  // ── Filters & Preferences ───────────────────────────────────
  setStatusFilter(status: GameStatus | "all"): void {
    this.setFilters({ status });
  }

  setSearch(search: string): void {
    this.setFilters({ search });
  }

  setPlatformFilter(platform: string): void {
    this.setFilters({ platform });
  }

  setMinRatingFilter(minRating: number): void {
    const clamped = Math.max(0, Math.min(5, Math.floor(minRating)));
    this.setFilters({ minRating: clamped });
  }

  toggleTagFilter(tag: string | null): void {
    const next = this.state.filters.tag === tag ? null : tag;
    this.setFilters({ tag: next });
  }

  toggleYearFilter(year: number | null): void {
    const next = this.state.filters.year === year ? null : year;
    this.setFilters({ year: next });
  }

  setSort(sort: SortOption): void {
    this.setFilters({ sort });
  }

  setViewMode(viewMode: ViewMode): void {
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem(STORAGE_KEYS.VIEW_MODE, viewMode);
      }
    } catch {
      // ignore
    }
    this.setFilters({ viewMode });
  }

  clearFilters(): void {
    this.setFilters({
      status: "all",
      search: "",
      platform: "",
      minRating: 0,
      tag: null,
      year: null,
    });
  }

  activeFilterCount(): number {
    const f = this.state.filters;
    let count = 0;
    if (f.status !== "all") count++;
    if (f.search.trim()) count++;
    if (f.platform) count++;
    if (f.minRating > 0) count++;
    if (f.tag) count++;
    if (f.year !== null) count++;
    return count;
  }

  async setTheme(theme: ThemeMode): Promise<void> {
    applyThemeToDom(theme);
    this.setState({ meta: { ...this.state.meta, theme } });
    try {
      const updated = await storage.updateMeta({ theme });
      this.setState({ meta: updated });
    } catch {
      // Theme remains applied locally
    }
  }

  async toggleTheme(): Promise<void> {
    const next: ThemeMode = this.state.meta.theme === "dark" ? "light" : "dark";
    await this.setTheme(next);
  }

  async setAnnualGoal(
    target: number,
    year = new Date().getFullYear(),
  ): Promise<void> {
    const cleanTarget = Math.max(0, Math.min(1000, Math.floor(target)));
    const prev = this.state.meta;
    this.setState({
      meta: { ...prev, annualGoal: cleanTarget, annualGoalYear: year },
    });
    try {
      const updated = await storage.updateMeta({
        annualGoal: cleanTarget,
        annualGoalYear: year,
      });
      this.setState({ meta: updated });
    } catch (err) {
      this.setState({ meta: prev });
      throw err;
    }
  }

  async setPassportName(name: string): Promise<void> {
    const clean = name.trim().slice(0, 48);
    const prev = this.state.meta;
    this.setState({ meta: { ...prev, passportName: clean } });
    try {
      const updated = await storage.updateMeta({ passportName: clean });
      this.setState({ meta: updated });
    } catch (err) {
      this.setState({ meta: prev });
      throw err;
    }
  }

  // ── Games CRUD + Quick Actions + Undo ───────────────────────
  async addGame(input: GameCreateInput): Promise<Game> {
    const tempId = input.id || uid();
    const optimistic: Game = {
      ...input,
      id: tempId,
      hours: clampHours(input.hours),
      createdAt: input.createdAt ?? Date.now(),
      version: 1,
    };
    const prev = this.state.games;
    this.setState({ games: [optimistic, ...prev] });

    try {
      const saved = await storage.createGame(optimistic);
      this.setState({
        games: this.state.games.map((g) => (g.id === tempId ? saved : g)),
      });
      return saved;
    } catch (err) {
      this.setState({ games: prev });
      throw err;
    }
  }

  async updateGame(id: string, patch: GameUpdateInput): Promise<Game> {
    const existing = this.state.games.find((g) => g.id === id);
    if (!existing) throw new Error("Jogo não encontrado.");

    const prev = this.state.games;
    const optimistic: Game = {
      ...existing,
      ...patch,
      hours: patch.hours !== undefined ? clampHours(patch.hours) : existing.hours,
      updatedAt: Date.now(),
    };
    this.setState({
      games: prev.map((g) => (g.id === id ? optimistic : g)),
    });

    try {
      const saved = await storage.updateGame(id, {
        ...patch,
        version: patch.version ?? existing.version,
      });
      this.setState({
        games: this.state.games.map((g) => (g.id === id ? saved : g)),
      });
      return saved;
    } catch (err) {
      if (err instanceof ConflictError) {
        const serverGame = err.current as Game;
        this.setState({
          games: this.state.games.map((g) => (g.id === id ? serverGame : g)),
        });
        throw err;
      }
      this.setState({ games: prev });
      throw err;
    }
  }

  async quickAddHours(id: string, delta: number): Promise<Game> {
    const existing = this.state.games.find((g) => g.id === id);
    if (!existing) throw new Error("Jogo não encontrado.");
    const nextHours = clampHours((existing.hours || 0) + delta);
    return this.updateGame(id, { hours: nextHours });
  }

  async quickSetStatus(id: string, status: GameStatus): Promise<Game> {
    return this.updateGame(id, { status });
  }

  /**
   * Optimistically removes a game with a 5-second undo window before finalizing remote delete.
   */
  deleteGame(id: string, undoWindowMs = 5000): Game | null {
    const index = this.state.games.findIndex((g) => g.id === id);
    if (index < 0) return null;

    // Commit any previous pending deletion immediately before queuing a new one
    this.flushPendingDelete();

    const removed = this.state.games[index];
    const nextGames = this.state.games.filter((g) => g.id !== id);
    this.setState({ games: nextGames, hasUndoDelete: true });

    const commit = async () => {
      this.pendingDelete = null;
      this.setState({ hasUndoDelete: false });
      try {
        await storage.deleteGame(id);
      } catch {
        // Rollback on failure
        const restored = [...this.state.games];
        restored.splice(Math.min(index, restored.length), 0, removed);
        this.setState({ games: restored });
      }
    };

    if (undoWindowMs <= 0) {
      void commit();
      return removed;
    }

    const timer = setTimeout(() => {
      void commit();
    }, undoWindowMs);

    this.pendingDelete = { game: removed, index, timer };
    return removed;
  }

  undoDeleteGame(): Game | null {
    if (!this.pendingDelete) return null;
    const { game, index, timer } = this.pendingDelete;
    clearTimeout(timer);
    this.pendingDelete = null;

    const restored = [...this.state.games];
    if (!restored.some((g) => g.id === game.id)) {
      restored.splice(Math.min(index, restored.length), 0, game);
    }
    this.setState({ games: restored, hasUndoDelete: false });
    return game;
  }

  private flushPendingDelete(): void {
    if (!this.pendingDelete) return;
    const { game, timer } = this.pendingDelete;
    clearTimeout(timer);
    this.pendingDelete = null;
    this.setState({ hasUndoDelete: false });
    void storage.deleteGame(game.id).catch(() => {});
  }

  // ── Tags CRUD ───────────────────────────────────────────────
  async addTag(rawName: string): Promise<{ tag: string; created: boolean }> {
    const norm = normalizeTag(rawName);
    if (!norm) throw new Error("Tag inválida.");

    const existing = this.state.tags.find(
      (t) => normalizeTag(t)?.key === norm.key,
    );
    if (existing) {
      return { tag: existing, created: false };
    }

    const prev = this.state.tags;
    this.setState({ tags: [...prev, norm.display] });
    try {
      const res = await storage.addTag(norm.display);
      this.setState({ tags: res.tags });
      return { tag: res.tag, created: res.created };
    } catch (err) {
      this.setState({ tags: prev });
      throw err;
    }
  }

  async deleteTag(name: string): Promise<void> {
    const prev = this.state.tags;
    const targetKey = normalizeTag(name)?.key;
    const next = prev.filter(
      (t) => t !== name && (targetKey ? normalizeTag(t)?.key !== targetKey : true),
    );
    const nextTagFilter =
      this.state.filters.tag &&
      normalizeTag(this.state.filters.tag)?.key === targetKey
        ? null
        : this.state.filters.tag;

    this.setState({
      tags: next,
      filters: { ...this.state.filters, tag: nextTagFilter },
    });

    try {
      const serverTags = await storage.deleteTag(name);
      this.setState({ tags: serverTags });
    } catch (err) {
      this.setState({ tags: prev });
      throw err;
    }
  }

  // ── Lists CRUD + Dual-Source Entries ────────────────────────
  async createList(input: GameListCreateInput): Promise<GameList> {
    const saved = await storage.createList(input);
    this.setState({ lists: [...this.state.lists, saved] });
    return saved;
  }

  async updateList(id: string, patch: GameListUpdateInput): Promise<GameList> {
    const existing = this.state.lists.find((l) => l.id === id);
    if (!existing) throw new Error("Lista não encontrada.");

    const prev = this.state.lists;
    this.setState({
      lists: prev.map((l) => (l.id === id ? { ...l, ...patch } : l)),
    });
    try {
      const saved = await storage.updateList(id, {
        ...patch,
        version: patch.version ?? existing.version,
      });
      this.setState({
        lists: this.state.lists.map((l) => (l.id === id ? saved : l)),
      });
      if (this.state.currentListId === id) {
        updateDocumentTitle("lists", saved.name);
      }
      return saved;
    } catch (err) {
      if (err instanceof ConflictError) {
        const serverList = err.current as GameList;
        this.setState({
          lists: this.state.lists.map((l) => (l.id === id ? serverList : l)),
        });
        throw err;
      }
      this.setState({ lists: prev });
      throw err;
    }
  }

  async deleteList(id: string): Promise<void> {
    const prev = this.state.lists;
    const nextLists = prev.filter((l) => l.id !== id);
    const clearCurrent = this.state.currentListId === id;
    this.setState({
      lists: nextLists,
      currentListId: clearCurrent ? null : this.state.currentListId,
    });
    if (clearCurrent) {
      this.navigate("lists", null);
    }
    try {
      await storage.deleteList(id);
    } catch (err) {
      this.setState({ lists: prev });
      throw err;
    }
  }

  isEntryInList(listId: string, entryKey: string): boolean {
    const list = this.state.lists.find((l) => l.id === listId);
    if (!list) return false;
    return list.entries.some((e) => e.entryKey === entryKey);
  }

  isGameInList(listId: string, gameId: string, igdbId?: number): boolean {
    const list = this.state.lists.find((l) => l.id === listId);
    if (!list) return false;
    return list.entries.some(
      (e) =>
        e.entryKey === `game:${gameId}` ||
        e.gameId === gameId ||
        (igdbId !== undefined &&
          (e.entryKey === `igdb:${igdbId}` || e.igdbId === igdbId)),
    );
  }

  getListsForGame(gameId: string, igdbId?: number): GameList[] {
    return this.state.lists.filter((l) => this.isGameInList(l.id, gameId, igdbId));
  }

  async addLibraryGameToList(listId: string, gameId: string): Promise<GameList> {
    const game = this.state.games.find((g) => g.id === gameId);
    if (!game) throw new Error("Jogo não encontrado na biblioteca.");

    const entry: ListEntry = {
      entryKey: `game:${game.id}`,
      source: "library",
      gameId: game.id,
      ...(game.igdb?.id ? { igdbId: game.igdb.id } : {}),
      ...(game.igdb ? { igdbData: game.igdb } : {}),
      title: game.title,
      coverUrl: game.coverUrl || game.igdb?.cover_url || null,
      addedAt: Date.now(),
    };
    return this.addEntryToList(listId, entry);
  }

  async addIgdbGameToList(listId: string, igdbGame: IgdbGame): Promise<GameList> {
    const entry: ListEntry = {
      entryKey: `igdb:${igdbGame.id}`,
      source: "igdb",
      igdbId: igdbGame.id,
      igdbData: igdbGame,
      title: igdbGame.name,
      coverUrl: igdbGame.cover_url,
      addedAt: Date.now(),
    };
    return this.addEntryToList(listId, entry);
  }

  async toggleLibraryGameInList(
    listId: string,
    gameId: string,
  ): Promise<{ added: boolean; list: GameList }> {
    const game = this.state.games.find((g) => g.id === gameId);
    const list = this.state.lists.find((l) => l.id === listId);
    if (!list) throw new Error("Lista não encontrada.");

    const existingEntry = list.entries.find(
      (e) =>
        e.entryKey === `game:${gameId}` ||
        e.gameId === gameId ||
        (game?.igdb?.id !== undefined && e.entryKey === `igdb:${game.igdb.id}`),
    );
    if (existingEntry) {
      const updated = await this.removeEntryFromList(listId, existingEntry.entryKey);
      return { added: false, list: updated };
    }
    const updated = await this.addLibraryGameToList(listId, gameId);
    return { added: true, list: updated };
  }

  async toggleIgdbGameInList(
    listId: string,
    igdbGame: IgdbGame,
  ): Promise<{ added: boolean; list: GameList }> {
    const key = `igdb:${igdbGame.id}`;
    if (this.isEntryInList(listId, key)) {
      const updated = await this.removeEntryFromList(listId, key);
      return { added: false, list: updated };
    }
    const updated = await this.addIgdbGameToList(listId, igdbGame);
    return { added: true, list: updated };
  }

  private async addEntryToList(
    listId: string,
    entry: ListEntry,
  ): Promise<GameList> {
    const prev = this.state.lists;
    this.setState({
      lists: prev.map((l) => {
        if (l.id !== listId) return l;
        if (l.entries.some((e) => e.entryKey === entry.entryKey)) return l;
        return { ...l, entries: [...l.entries, entry] };
      }),
    });
    try {
      const updated = await storage.addListEntry(listId, entry);
      this.setState({
        lists: this.state.lists.map((l) => (l.id === listId ? updated : l)),
      });
      return updated;
    } catch (err) {
      this.setState({ lists: prev });
      throw err;
    }
  }

  async removeEntryFromList(
    listId: string,
    entryKey: string,
  ): Promise<GameList> {
    const prev = this.state.lists;
    this.setState({
      lists: prev.map((l) =>
        l.id === listId
          ? { ...l, entries: l.entries.filter((e) => e.entryKey !== entryKey) }
          : l,
      ),
    });
    try {
      const updated = await storage.removeListEntry(listId, entryKey);
      this.setState({
        lists: this.state.lists.map((l) => (l.id === listId ? updated : l)),
      });
      return updated;
    } catch (err) {
      this.setState({ lists: prev });
      throw err;
    }
  }

  // ── Backup & Legacy Migration ───────────────────────────────
  async exportAndDownloadBackup(): Promise<BackupPayloadV2> {
    const payload = await storage.exportBackup();
    downloadBackupJson(payload);
    return payload;
  }

  async importBackup(
    payload: BackupPayloadV2,
    mode: BackupImportMode,
  ): Promise<{ games: number; tags: number; lists: number }> {
    const res = await storage.importBackup({
      mode,
      games: payload.games,
      tags: payload.tags,
      lists: payload.lists,
      meta: payload.meta,
    });
    // Reset stale filters & re-sync cleanly
    this.clearFilters();
    this.setState({ currentListId: null });
    await this.refreshFromStorage();
    return res.counts;
  }

  async migrateLegacyData(
    mode: BackupImportMode | "ignore",
  ): Promise<{ games: number; tags: number; lists: number } | null> {
    const res = await storage.migrateLegacyData(mode);
    this.setState({ legacyData: null });
    if (res) {
      await this.refreshFromStorage();
      return res.counts;
    }
    return null;
  }

  // ── Selectors & Derived Computations ────────────────────────
  getLibraryCounts(): LibraryCounts {
    const counts: LibraryCounts = {
      all: this.state.games.length,
      playing: 0,
      completed: 0,
      wishlist: 0,
      paused: 0,
      dropped: 0,
      totalHours: 0,
    };
    for (const g of this.state.games) {
      if (g.status in counts) {
        counts[g.status]++;
      }
      counts.totalHours += clampHours(g.hours);
    }
    counts.totalHours = Math.round(counts.totalHours * 10) / 10;
    return counts;
  }

  getAvailableFilterOptions(): FilterOptions {
    const personalTags = new Set<string>();
    const igdbGenres = new Set<string>();
    const yearMap = new Map<number, number>();
    const platforms = new Set<string>();

    for (const g of this.state.games) {
      for (const t of g.tags ?? []) personalTags.add(t);
      for (const gn of g.igdb?.genres ?? []) igdbGenres.add(gn);
      if (g.platform) platforms.add(g.platform);
      const yr = getIsoYear(g.dateEnd);
      if (yr !== null) {
        yearMap.set(yr, (yearMap.get(yr) ?? 0) + 1);
      }
    }

    const years = Array.from(yearMap.entries())
      .map(([year, count]) => ({ year, count }))
      .sort((a, b) => b.year - a.year);

    return {
      personalTags: Array.from(personalTags).sort((a, b) =>
        a.localeCompare(b, "pt-BR"),
      ),
      igdbGenres: Array.from(igdbGenres).sort((a, b) =>
        a.localeCompare(b, "pt-BR"),
      ),
      years,
      platforms: Array.from(platforms).sort((a, b) =>
        a.localeCompare(b, "pt-BR"),
      ),
    };
  }

  getFilteredGames(): Game[] {
    const f = this.state.filters;
    const q = f.search.trim().toLowerCase();
    const tagKey = f.tag ? normalizeTag(f.tag)?.key ?? f.tag.toLowerCase() : null;

    let result = this.state.games.filter((g) => {
      if (f.status !== "all" && g.status !== f.status) return false;
      if (f.platform && g.platform !== f.platform) return false;
      if (f.minRating > 0 && (g.rating || 0) < f.minRating) return false;

      if (q) {
        const hay = [
          g.title,
          g.platform,
          g.notes,
          g.igdb?.developer ?? "",
          ...(g.tags ?? []),
          ...(g.igdb?.genres ?? []),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      if (tagKey) {
        const tagsMatch = (g.tags ?? []).some(
          (t) => (normalizeTag(t)?.key ?? t.toLowerCase()) === tagKey,
        );
        const genresMatch = (g.igdb?.genres ?? []).some(
          (gn) => (normalizeTag(gn)?.key ?? gn.toLowerCase()) === tagKey,
        );
        if (!tagsMatch && !genresMatch) return false;
      }

      if (f.year !== null) {
        if (getIsoYear(g.dateEnd) !== f.year) return false;
      }

      return true;
    });

    result = [...result];
    if (f.sort === "title") {
      result.sort((a, b) => a.title.localeCompare(b.title, "pt-BR"));
    } else if (f.sort === "rating") {
      result.sort((a, b) => b.rating - a.rating || b.hours - a.hours);
    } else if (f.sort === "hours") {
      result.sort((a, b) => b.hours - a.hours || b.rating - a.rating);
    } else {
      result.sort((a, b) => b.createdAt - a.createdAt);
    }
    return result;
  }

  getFilteredLists(): GameList[] {
    const q = this.state.filters.search.trim().toLowerCase();
    if (!q) return this.state.lists;
    return this.state.lists.filter((l) => {
      if (l.name.toLowerCase().includes(q)) return true;
      if (l.description.toLowerCase().includes(q)) return true;
      return l.entries.some((e) =>
        (e.title ?? e.igdbData?.name ?? "").toLowerCase().includes(q),
      );
    });
  }

  /**
   * Backlog randomizer ("O que jogar?"): picks randomly from wishlist or paused games.
   */
  pickPlayNext(opts?: {
    platform?: string;
    tag?: string;
    statuses?: GameStatus[];
  }): Game | null {
    const allowed = new Set<GameStatus>(opts?.statuses ?? ["wishlist", "paused"]);
    const tagKey = opts?.tag ? normalizeTag(opts.tag)?.key : null;

    let candidates = this.state.games.filter((g) => {
      if (!allowed.has(g.status)) return false;
      if (opts?.platform && g.platform !== opts.platform) return false;
      if (tagKey) {
        const match = [...(g.tags ?? []), ...(g.igdb?.genres ?? [])].some(
          (t) => normalizeTag(t)?.key === tagKey,
        );
        if (!match) return false;
      }
      return true;
    });

    if (!candidates.length) return null;
    if (candidates.length > 1 && this.lastPickedPlayNextId) {
      candidates = candidates.filter((g) => g.id !== this.lastPickedPlayNextId);
    }
    const picked = candidates[Math.floor(Math.random() * candidates.length)];
    this.lastPickedPlayNextId = picked.id;
    return picked;
  }

  /**
   * Unified statistics calculation (fixes genre KPI vs chart mismatch & UTC year drift).
   */
  getStatsSnapshot(): StatsSnapshot {
    const games = this.state.games;
    const statusCounts: Record<GameStatus, number> = {
      playing: 0,
      completed: 0,
      wishlist: 0,
      paused: 0,
      dropped: 0,
    };
    const ratingCounts: [number, number, number, number, number] = [0, 0, 0, 0, 0];
    const platMap = new Map<string, number>();
    const genreMap = new Map<string, { label: string; count: number }>();
    const yearMap = new Map<number, string[]>();

    let totalHours = 0;
    let completedHours = 0;
    let ratedSum = 0;
    let ratedCount = 0;

    for (const g of games) {
      if (g.status in statusCounts) statusCounts[g.status]++;
      const hrs = clampHours(g.hours);
      totalHours += hrs;
      if (g.status === "completed") completedHours += hrs;

      if (g.rating >= 1 && g.rating <= 5) {
        ratingCounts[g.rating - 1]++;
        ratedSum += g.rating;
        ratedCount++;
      }

      if (g.platform && hrs > 0) {
        platMap.set(g.platform, (platMap.get(g.platform) ?? 0) + hrs);
      }

      // Merge both IGDB genres and user tags (dedup per game so one game doesn't double-count)
      const perGameSeen = new Set<string>();
      for (const raw of [...(g.igdb?.genres ?? []), ...(g.tags ?? [])]) {
        const norm = normalizeTag(raw);
        if (!norm || perGameSeen.has(norm.key)) continue;
        perGameSeen.add(norm.key);
        const existing = genreMap.get(norm.key);
        if (existing) {
          existing.count++;
        } else {
          genreMap.set(norm.key, { label: norm.display, count: 1 });
        }
      }

      const endYear = getIsoYear(g.dateEnd);
      if (endYear !== null) {
        const arr = yearMap.get(endYear) ?? [];
        arr.push(g.title);
        yearMap.set(endYear, arr);
      }
    }

    totalHours = Math.round(totalHours * 10) / 10;
    const completedCount = statusCounts.completed;
    const avgCompletionHours =
      completedCount > 0 && completedHours > 0
        ? Math.round(completedHours / completedCount)
        : null;
    const avgRating =
      ratedCount > 0 ? Number((ratedSum / ratedCount).toFixed(1)) : null;

    const genreCounts = Array.from(genreMap.values())
      .map((v) => ({ genre: v.label, count: v.count }))
      .sort((a, b) => b.count - a.count || a.genre.localeCompare(b.genre, "pt-BR"));

    const platformHours = Array.from(platMap.entries())
      .map(([platform, hours]) => ({
        platform,
        hours: Math.round(hours * 10) / 10,
      }))
      .sort((a, b) => b.hours - a.hours)
      .slice(0, 6);

    // 12-month added timeline
    const now = new Date();
    const timeline: StatsSnapshot["timeline"] = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const y = d.getFullYear();
      const m = d.getMonth();
      const count = games.filter((g) => {
        const gd = new Date(g.createdAt);
        return gd.getFullYear() === y && gd.getMonth() === m;
      }).length;
      timeline.push({
        label: d.toLocaleString("pt-BR", { month: "short", year: "2-digit" }),
        year: y,
        month: m,
        count,
      });
    }

    const topByHours = [...games]
      .filter((g) => g.hours > 0)
      .sort((a, b) => b.hours - a.hours)
      .slice(0, 5);

    const topRated = [...games]
      .filter((g) => g.rating > 0)
      .sort((a, b) => b.rating - a.rating || b.hours - a.hours)
      .slice(0, 5);

    const completedByYear = Array.from(yearMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([year, titles]) => ({ year, count: titles.length, titles }));

    const goalYear = this.state.meta.annualGoalYear ?? now.getFullYear();
    const goalTarget = this.state.meta.annualGoal ?? 0;
    const completedInGoalYear = yearMap.get(goalYear)?.length ?? 0;
    const percent =
      goalTarget > 0
        ? Math.min(100, Math.round((completedInGoalYear / goalTarget) * 100))
        : 0;

    return {
      totalGames: games.length,
      completedCount,
      playingCount: statusCounts.playing,
      wishlistCount: statusCounts.wishlist,
      totalHours,
      avgCompletionHours,
      ratedCount,
      avgRating,
      topGenre: genreCounts[0]?.genre ?? null,
      statusCounts,
      ratingCounts,
      platformHours,
      genreCounts: genreCounts.slice(0, 7),
      timeline,
      topByHours,
      topRated,
      completedByYear,
      annualGoal: {
        target: goalTarget,
        year: goalYear,
        completed: completedInGoalYear,
        percent,
      },
    };
  }

  /**
   * Computes Gaming Passport card data with safe timestamp sorting (fixes NaN sort).
   */
  getPassportSnapshot(): PassportSnapshot {
    const stats = this.getStatsSnapshot();
    const completed = this.state.games.filter((g) => g.status === "completed");

    const recentGames = [...completed]
      .sort(
        (a, b) =>
          toSortableTimestamp(b.dateEnd ?? b.createdAt) -
          toSortableTimestamp(a.dateEnd ?? a.createdAt),
      )
      .slice(0, 6);

    if (recentGames.length < 6) {
      const others = this.state.games
        .filter((g) => g.status !== "completed")
        .sort(
          (a, b) =>
            toSortableTimestamp(b.createdAt) - toSortableTimestamp(a.createdAt),
        );
      for (const g of others) {
        if (recentGames.length >= 6) break;
        if (!recentGames.some((x) => x.id === g.id)) recentGames.push(g);
      }
    }

    return {
      name:
        this.state.meta.passportName?.trim() ||
        this.state.user?.fullName ||
        "Gaming Passport",
      totalHours: stats.totalHours,
      completed: stats.completedCount,
      total: stats.totalGames,
      avgRating: stats.avgRating !== null ? stats.avgRating.toFixed(1) : "—",
      rated: stats.ratedCount,
      topGenres: stats.genreCounts.slice(0, 3).map((g) => g.genre),
      recentGames,
      annualGoal: stats.annualGoal,
    };
  }

  /**
   * Test/reset utility to hydrate store synchronously in unit tests.
   */
  _setStateForTesting(patch: Partial<AppState>): void {
    this.setState(patch);
  }
}

export const store = new GameVaultStore();
export { STATUS_ORDER };
