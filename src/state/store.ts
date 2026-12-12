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
  IgdbErrorKind,
  IgdbGame,
  ListEntry,
  NoteImage,
  PageRoute,
  Playthrough,
  SortOption,
  SyncStatus,
  ThemeMode,
  UserMeta,
  ViewMode,
} from "../types/models";
import {
  getIsoYear,
  todayIso,
  toSortableTimestamp,
  validateDateRange,
} from "../utils/dates";
import { uid } from "../utils/dom";
import { clampHours, normalizeTag } from "../utils/sanitize";
import * as authService from "../services/auth";
import { downloadBackupJson } from "../services/backup";
import * as igdbService from "../services/igdb";
import * as mediaService from "../services/media";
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
  /** Personal user tag filter (strictly `game.tags`). */
  tag: string | null;
  /** IGDB genre filter (strictly `game.igdb?.genres`). */
  genre: string | null;
  /** Completion year filter (strictly completed games / playthroughs). */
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
  routeSearch: Record<PageRoute, string>;
  selectedStatsYear: number | null;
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
  /** Strictly top IGDB genre (never polluted by personal tags). */
  topGenre: string | null;
  /** Strictly top personal tag. */
  topTag: string | null;
  statusCounts: Record<GameStatus, number>;
  ratingCounts: [number, number, number, number, number];
  platformHours: Array<{ platform: string; hours: number }>;
  /** Strictly IGDB genres counts. */
  genreCounts: Array<{ genre: string; count: number }>;
  /** Strictly personal tags counts. */
  tagCounts: Array<{ tag: string; count: number }>;
  timeline: Array<{ label: string; year: number; month: number; count: number }>;
  topByHours: Game[];
  topRated: Game[];
  completedByYear: Array<{ year: number; count: number; titles: string[] }>;
  availableGoalYears: number[];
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

export type PlaythroughCreateInput = Omit<Playthrough, "id" | "createdAt"> & {
  id?: string;
  createdAt?: string;
};

export type PlaythroughUpdateInput = {
  platform?: string;
  status?: GameStatus;
  hours?: number;
  dateStart?: string | null;
  dateEnd?: string | null;
  notes?: string | null;
};

export interface BatchRefreshSummary {
  requested: number;
  updated: number;
  failed: number;
  errorKind?: IgdbErrorKind;
  message?: string;
}

type Listener = (state: AppState) => void;

const AUTO_SYNC_INTERVAL_MS = 75_000;
const VISIBILITY_RECONCILE_MIN_AGE_MS = 30_000;

const PAGE_TITLES: Record<PageRoute, string> = {
  library: "Biblioteca — GameVault",
  lists: "Listas — GameVault",
  stats: "Estatísticas — GameVault",
  calendar: "Lançamentos — GameVault",
  passport: "Estatísticas — GameVault",
};

function createEmptyRouteSearch(): Record<PageRoute, string> {
  return {
    library: "",
    lists: "",
    stats: "",
    calendar: "",
    passport: "",
  };
}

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

/**
 * Total hours played for a game: primary run `game.hours` + sum of all recorded `playthroughs`.
 */
export function getGameTotalHours(game: Game): number {
  let total = clampHours(game.hours);
  for (const p of game.playthroughs ?? []) {
    total += clampHours(p.hours);
  }
  return Math.round(total * 100) / 100;
}

function getGameCompletionYears(game: Game): number[] {
  const years: number[] = [];
  if (game.status === "completed") {
    const yr = getIsoYear(game.dateEnd);
    if (yr !== null) years.push(yr);
  }
  for (const p of game.playthroughs ?? []) {
    if (p.status === "completed") {
      const yr = getIsoYear(p.dateEnd);
      if (yr !== null) years.push(yr);
    }
  }
  return years;
}

function getLatestCompletionDate(game: Game): string | number {
  let best = 0;
  let bestRaw: string | number = game.createdAt;
  if (game.status === "completed" && game.dateEnd) {
    const ts = toSortableTimestamp(game.dateEnd);
    if (ts > best) {
      best = ts;
      bestRaw = game.dateEnd;
    }
  }
  for (const p of game.playthroughs ?? []) {
    if (p.status === "completed" && p.dateEnd) {
      const ts = toSortableTimestamp(p.dateEnd);
      if (ts > best) {
        best = ts;
        bestRaw = p.dateEnd;
      }
    }
  }
  return best > 0 ? bestRaw : game.dateEnd ?? game.createdAt;
}

function applyAutoDatesOnCreate(
  status: GameStatus,
  dateStart?: string,
  dateEnd?: string,
): { dateStart?: string; dateEnd?: string } {
  const today = todayIso();
  let nextStart = dateStart?.trim() || undefined;
  let nextEnd = dateEnd?.trim() || undefined;

  if (status === "playing" && !nextStart) {
    nextStart = today;
  }
  if (status === "completed" && !nextEnd) {
    if (!nextStart || today >= nextStart) {
      nextEnd = today;
    }
  }
  return { dateStart: nextStart, dateEnd: nextEnd };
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
  removedEntries: Array<{ listId: string; entry: ListEntry }>;
  timer: ReturnType<typeof setTimeout> | null;
  remainingMs: number;
  startedAt: number;
  paused: boolean;
}

const DEFAULT_FILTERS: LibraryFilters = {
  status: "all",
  search: "",
  platform: "",
  minRating: 0,
  tag: null,
  genre: null,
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
    routeSearch: createEmptyRouteSearch(),
    selectedStatsYear: null,
    filters: { ...DEFAULT_FILTERS },
    hasUndoDelete: false,
  };

  private listeners = new Set<Listener>();
  private pendingDelete: PendingDelete | null = null;
  private lastPickedPlayNextId: string | null = null;
  private hashBound = false;
  private lifecycleBound = false;
  private autoSyncTimer: ReturnType<typeof setInterval> | null = null;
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
            const nextRouteSearch = {
              ...this.state.routeSearch,
              [this.state.route]: this.state.filters.search,
            };
            this.setState({
              route: next.route,
              currentListId: next.listId,
              routeSearch: nextRouteSearch,
              filters: {
                ...this.state.filters,
                search: nextRouteSearch[next.route] ?? "",
              },
            });
            const listName = next.listId
              ? this.state.lists.find((l) => l.id === next.listId)?.name
              : undefined;
            updateDocumentTitle(next.route, listName);
          }
        });
      }
    }

    this.bindBrowserLifecycle();

    if (!this.unsubAuth) {
      this.unsubAuth = authService.onAuthChange((event, user) => {
        if (event === "recovery") {
          this.setState({ user, recoveryMode: true });
          return;
        }
        if (event === "logout") {
          this.stopAutoSync();
          storage.clearLocalCacheOnLogout();
          igdbService.clearIgdbCaches();
          this.setState({
            user: null,
            games: [],
            tags: [],
            lists: [],
            legacyData: null,
            currentListId: null,
          });
          void this.refreshFromStorage();
          return;
        }
        this.setState({ user });
        if (event === "login") {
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
    this.startAutoSync();
  }

  private bindBrowserLifecycle(): void {
    if (this.lifecycleBound || typeof window === "undefined") return;
    this.lifecycleBound = true;

    window.addEventListener("beforeunload", () => {
      if (this.pendingDelete) {
        this.flushPendingDelete(true);
      }
      if (storage.getPendingRetryCount() > 0) {
        void storage.flushPendingRetries({ keepalive: true });
      }
    });

    window.addEventListener("online", () => {
      if (this.state.syncMode === "cloud") {
        void this.reconcileInBackground();
      }
    });

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
          if (this.pendingDelete) {
            this.flushPendingDelete(true);
          }
          if (storage.getPendingRetryCount() > 0) {
            void storage.flushPendingRetries({ keepalive: true });
          }
        } else if (document.visibilityState === "visible") {
          if (this.state.syncMode !== "cloud") return;
          const age = this.state.lastSyncedAt
            ? Date.now() - this.state.lastSyncedAt
            : Infinity;
          if (age >= VISIBILITY_RECONCILE_MIN_AGE_MS || storage.getPendingRetryCount() > 0) {
            void this.reconcileInBackground();
          }
        }
      });
    }
  }

  startAutoSync(intervalMs = AUTO_SYNC_INTERVAL_MS): void {
    this.stopAutoSync();
    if (typeof window === "undefined") return;
    this.autoSyncTimer = setInterval(() => {
      if (this.state.syncMode !== "cloud") return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return;
      }
      void this.reconcileInBackground();
    }, intervalMs);
  }

  stopAutoSync(): void {
    if (this.autoSyncTimer !== null) {
      clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
  }

  async reconcileInBackground(): Promise<boolean> {
    if (this.state.syncMode !== "cloud" || this.pendingDelete) return false;
    const snap = await storage.reconcileFromCloud();
    if (!snap) return false;

    applyThemeToDom(snap.meta.theme);
    const activeList = this.state.currentListId
      ? snap.lists.find((l) => l.id === this.state.currentListId)
      : undefined;

    this.setState({
      games: snap.games,
      tags: snap.tags,
      lists: snap.lists,
      meta: snap.meta,
      user: snap.user ?? this.state.user,
      igdbConfigured: snap.igdbConfigured || this.state.igdbConfigured,
      authRequired: snap.authRequired,
      syncMode: snap.mode,
      currentListId: activeList ? activeList.id : null,
    });
    return true;
  }

  async logout(): Promise<void> {
    this.stopAutoSync();
    if (this.pendingDelete) {
      this.flushPendingDelete(true);
    }
    try {
      await authService.logout();
    } finally {
      storage.clearLocalCacheOnLogout();
      igdbService.clearIgdbCaches();
      mediaService.clearMediaCache();
      this.setState({
        user: null,
        games: [],
        tags: [],
        lists: [],
        legacyData: null,
        currentListId: null,
        routeSearch: createEmptyRouteSearch(),
        filters: { ...this.state.filters, search: "" },
        syncMode: "local",
        syncStatus: "local",
        lastSyncedAt: null,
        syncError: null,
      });
    }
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
      user: snap.mode === "cloud" ? (snap.user ?? this.state.user) : null,
      igdbConfigured,
      authRequired: snap.authRequired,
      syncMode: snap.mode,
      legacyData,
      currentListId: validListId,
    });

    updateDocumentTitle(this.state.route, activeList?.name);
  }

  async retrySync(): Promise<void> {
    await storage.retrySync();
    await this.refreshFromStorage();
  }

  clearAuthFlags(): void {
    this.setState({ pendingInviteToken: null, recoveryMode: false });
  }

  // ── Navigation ──────────────────────────────────────────────
  navigate(route: PageRoute, listId: string | null = null): void {
    const resolvedListId = route === "lists" ? listId : null;
    const prevRoute = this.state.route;
    const nextRouteSearch = {
      ...this.state.routeSearch,
      [prevRoute]: this.state.filters.search,
    };
    const nextSearch = nextRouteSearch[route] ?? "";

    this.setState({
      route,
      currentListId: resolvedListId,
      routeSearch: nextRouteSearch,
      filters: {
        ...this.state.filters,
        search: nextSearch,
      },
    });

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

  getRouteSearch(route: PageRoute = this.state.route): string {
    if (route === this.state.route) return this.state.filters.search;
    return this.state.routeSearch[route] ?? "";
  }

  setSearch(search: string, route: PageRoute = this.state.route): void {
    const nextRouteSearch = {
      ...this.state.routeSearch,
      [route]: search,
    };
    if (route === this.state.route) {
      this.setState({
        routeSearch: nextRouteSearch,
        filters: { ...this.state.filters, search },
      });
    } else {
      this.setState({ routeSearch: nextRouteSearch });
    }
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

  toggleGenreFilter(genre: string | null): void {
    const next = this.state.filters.genre === genre ? null : genre;
    this.setFilters({ genre: next });
  }

  setGenreFilter(genre: string | null): void {
    this.setFilters({ genre });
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
    this.setState({
      routeSearch: { ...this.state.routeSearch, library: "" },
      filters: {
        ...this.state.filters,
        status: "all",
        search: this.state.route === "library" ? "" : this.state.filters.search,
        platform: "",
        minRating: 0,
        tag: null,
        genre: null,
        year: null,
      },
    });
  }

  activeFilterCount(): number {
    const f = this.state.filters;
    const libSearch = this.getRouteSearch("library");
    let count = 0;
    if (f.status !== "all") count++;
    if (libSearch.trim()) count++;
    if (f.platform) count++;
    if (f.minRating > 0) count++;
    if (f.tag) count++;
    if (f.genre) count++;
    if (f.year !== null) count++;
    return count;
  }

  setSelectedStatsYear(year: number | null): void {
    const clean =
      year !== null && Number.isFinite(year) && year >= 2000 && year <= 2100
        ? Math.floor(year)
        : null;
    this.setState({ selectedStatsYear: clean });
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
    year = this.state.selectedStatsYear ??
      this.state.meta.annualGoalYear ??
      new Date().getFullYear(),
  ): Promise<void> {
    const cleanTarget = Math.max(0, Math.min(1000, Math.floor(target)));
    const prev = this.state.meta;
    this.setState({
      selectedStatsYear: year,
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

  // ── Games CRUD, Playthroughs, Quick Actions & Undo ──────────
  findGameByIgdbId(igdbId: number): Game | undefined {
    if (!Number.isFinite(igdbId) || igdbId <= 0) return undefined;
    return this.state.games.find((g) => g.igdb?.id === igdbId);
  }

  async addGame(input: GameCreateInput): Promise<Game> {
    const tempId = input.id || uid();
    const autoDates = applyAutoDatesOnCreate(
      input.status,
      input.dateStart,
      input.dateEnd,
    );
    const optimistic: Game = {
      ...input,
      id: tempId,
      hours: clampHours(input.hours),
      ...(autoDates.dateStart ? { dateStart: autoDates.dateStart } : {}),
      ...(autoDates.dateEnd ? { dateEnd: autoDates.dateEnd } : {}),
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

      // Automatically promote any `igdb:<id>` list entries to linked `game:<id>` entries
      if (saved.igdb?.id) {
        void this.promoteIgdbEntriesInLists(saved);
      }
      return saved;
    } catch (err) {
      this.setState({ games: prev });
      throw err;
    }
  }

  private async promoteIgdbEntriesInLists(game: Game): Promise<void> {
    const igdbId = game.igdb?.id;
    if (!igdbId) return;
    const igdbKey = `igdb:${igdbId}`;
    const affectedLists = this.state.lists.filter((l) =>
      l.entries.some((e) => e.entryKey === igdbKey || (e.source === "igdb" && e.igdbId === igdbId)),
    );
    for (const list of affectedLists) {
      try {
        await this.removeEntryFromList(list.id, igdbKey);
        await this.addLibraryGameToList(list.id, game.id);
      } catch {
        // Non-blocking best-effort promotion
      }
    }
  }

  async updateGame(id: string, patch: GameUpdateInput): Promise<Game> {
    const existing = this.state.games.find((g) => g.id === id);
    if (!existing) throw new Error("Jogo não encontrado.");

    const effectivePatch: GameUpdateInput = { ...patch };

    // Auto-fill dates on status transitions when not explicitly cleared/provided
    const today = todayIso();
    if (
      effectivePatch.status === "playing" &&
      existing.status !== "playing" &&
      effectivePatch.dateStart === undefined &&
      !existing.dateStart
    ) {
      effectivePatch.dateStart = today;
    }
    if (
      effectivePatch.status === "completed" &&
      existing.status !== "completed" &&
      effectivePatch.dateEnd === undefined &&
      !existing.dateEnd
    ) {
      const resolvedStart =
        effectivePatch.dateStart !== undefined
          ? effectivePatch.dateStart || undefined
          : existing.dateStart;
      if (!resolvedStart || today >= resolvedStart) {
        effectivePatch.dateEnd = today;
      }
    }

    const prev = this.state.games;
    const nextDateStart =
      effectivePatch.dateStart !== undefined
        ? effectivePatch.dateStart || undefined
        : existing.dateStart;
    const nextDateEnd =
      effectivePatch.dateEnd !== undefined
        ? effectivePatch.dateEnd || undefined
        : existing.dateEnd;
    const nextTags =
      effectivePatch.tags !== undefined
        ? effectivePatch.tags && effectivePatch.tags.length
          ? effectivePatch.tags
          : undefined
        : existing.tags;
    const nextPlaythroughs =
      effectivePatch.playthroughs !== undefined
        ? effectivePatch.playthroughs && effectivePatch.playthroughs.length
          ? effectivePatch.playthroughs
          : undefined
        : existing.playthroughs;
    const nextNoteImages =
      effectivePatch.noteImages !== undefined
        ? effectivePatch.noteImages && effectivePatch.noteImages.length
          ? effectivePatch.noteImages
          : undefined
        : existing.noteImages;

    const optimistic: Game = {
      ...existing,
      ...(effectivePatch.title !== undefined ? { title: effectivePatch.title } : {}),
      ...(effectivePatch.platform !== undefined ? { platform: effectivePatch.platform } : {}),
      ...(effectivePatch.status !== undefined ? { status: effectivePatch.status } : {}),
      ...(effectivePatch.rating !== undefined ? { rating: effectivePatch.rating } : {}),
      hours:
        effectivePatch.hours !== undefined
          ? clampHours(effectivePatch.hours)
          : existing.hours,
      ...(effectivePatch.colorIdx !== undefined ? { colorIdx: effectivePatch.colorIdx } : {}),
      notes:
        effectivePatch.notes !== undefined
          ? (effectivePatch.notes ?? "")
          : existing.notes,
      tags: nextTags,
      dateStart: nextDateStart,
      dateEnd: nextDateEnd,
      coverUrl:
        effectivePatch.coverUrl !== undefined
          ? effectivePatch.coverUrl || undefined
          : existing.coverUrl,
      igdb:
        effectivePatch.igdb !== undefined
          ? (effectivePatch.igdb ?? undefined)
          : existing.igdb,
      playthroughs: nextPlaythroughs,
      noteImages: nextNoteImages,
      bannerUrl:
        effectivePatch.bannerUrl !== undefined
          ? effectivePatch.bannerUrl || undefined
          : existing.bannerUrl,
      updatedAt: Date.now(),
    };

    this.setState({
      games: prev.map((g) => (g.id === id ? optimistic : g)),
    });

    try {
      const saved = await storage.updateGame(id, {
        ...effectivePatch,
        version: effectivePatch.version ?? existing.version,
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

  async addPlaythrough(
    gameId: string,
    input: PlaythroughCreateInput,
  ): Promise<Game> {
    const existing = this.state.games.find((g) => g.id === gameId);
    if (!existing) throw new Error("Jogo não encontrado.");

    const autoDates = applyAutoDatesOnCreate(
      input.status,
      input.dateStart,
      input.dateEnd,
    );
    const range = validateDateRange(autoDates.dateStart, autoDates.dateEnd);
    if (!range.valid) {
      throw new Error(range.error || "Intervalo de datas inválido.");
    }

    const pt: Playthrough = {
      id: input.id?.trim() || uid(),
      platform: (input.platform ?? existing.platform ?? "").trim().slice(0, 80),
      status: input.status,
      hours: clampHours(input.hours),
      ...(autoDates.dateStart ? { dateStart: autoDates.dateStart } : {}),
      ...(autoDates.dateEnd ? { dateEnd: autoDates.dateEnd } : {}),
      ...(input.notes?.trim() ? { notes: input.notes.trim().slice(0, 2000) } : {}),
      createdAt: input.createdAt || new Date().toISOString(),
    };

    const nextPlaythroughs = [...(existing.playthroughs ?? []), pt];
    return this.updateGame(gameId, { playthroughs: nextPlaythroughs });
  }

  async updatePlaythrough(
    gameId: string,
    playthroughId: string,
    patch: PlaythroughUpdateInput,
  ): Promise<Game> {
    const existing = this.state.games.find((g) => g.id === gameId);
    if (!existing) throw new Error("Jogo não encontrado.");
    const list = existing.playthroughs ?? [];
    const target = list.find((p) => p.id === playthroughId);
    if (!target) throw new Error("Jogada não encontrada.");

    const today = todayIso();
    const nextStatus = patch.status ?? target.status;
    let nextStart =
      patch.dateStart !== undefined ? patch.dateStart || undefined : target.dateStart;
    let nextEnd =
      patch.dateEnd !== undefined ? patch.dateEnd || undefined : target.dateEnd;

    if (
      patch.status === "playing" &&
      target.status !== "playing" &&
      patch.dateStart === undefined &&
      !nextStart
    ) {
      nextStart = today;
    }
    if (
      patch.status === "completed" &&
      target.status !== "completed" &&
      patch.dateEnd === undefined &&
      !nextEnd
    ) {
      if (!nextStart || today >= nextStart) {
        nextEnd = today;
      }
    }

    const range = validateDateRange(nextStart, nextEnd);
    if (!range.valid) {
      throw new Error(range.error || "Intervalo de datas inválido.");
    }

    const nextNotes =
      patch.notes !== undefined
        ? patch.notes?.trim().slice(0, 2000) || undefined
        : target.notes;

    const updatedPt: Playthrough = {
      ...target,
      platform:
        patch.platform !== undefined
          ? patch.platform.trim().slice(0, 80)
          : target.platform,
      status: nextStatus,
      hours: patch.hours !== undefined ? clampHours(patch.hours) : target.hours,
      ...(nextStart ? { dateStart: nextStart } : { dateStart: undefined }),
      ...(nextEnd ? { dateEnd: nextEnd } : { dateEnd: undefined }),
      ...(nextNotes ? { notes: nextNotes } : { notes: undefined }),
    };

    // Strip undefined optional fields cleanly
    if (!updatedPt.dateStart) delete updatedPt.dateStart;
    if (!updatedPt.dateEnd) delete updatedPt.dateEnd;
    if (!updatedPt.notes) delete updatedPt.notes;

    const nextPlaythroughs = list.map((p) =>
      p.id === playthroughId ? updatedPt : p,
    );
    return this.updateGame(gameId, { playthroughs: nextPlaythroughs });
  }

  async deletePlaythrough(gameId: string, playthroughId: string): Promise<Game> {
    const existing = this.state.games.find((g) => g.id === gameId);
    if (!existing) throw new Error("Jogo não encontrado.");
    const nextPlaythroughs = (existing.playthroughs ?? []).filter(
      (p) => p.id !== playthroughId,
    );
    return this.updateGame(gameId, {
      playthroughs: nextPlaythroughs.length ? nextPlaythroughs : null,
    });
  }

  async addNoteImage(
    gameId: string,
    file: File | Blob,
    caption?: string,
  ): Promise<NoteImage> {
    const existing = this.state.games.find((g) => g.id === gameId);
    if (!existing) throw new Error("Jogo não encontrado.");

    if (this.state.syncMode !== "cloud" || !this.state.user) {
      throw new Error("Entre na sua conta para anexar prints na nuvem.");
    }

    const currentCount = existing.noteImages?.length ?? 0;
    if (currentCount >= mediaService.MAX_NOTE_IMAGES_PER_GAME) {
      throw new Error(
        `Limite máximo de ${mediaService.MAX_NOTE_IMAGES_PER_GAME} prints por jogo atingido.`,
      );
    }

    const uploaded = await mediaService.uploadNoteImage(gameId, file, caption);
    try {
      const latest = this.state.games.find((g) => g.id === gameId);
      const currentImages = latest?.noteImages ?? [];
      if (currentImages.length >= mediaService.MAX_NOTE_IMAGES_PER_GAME) {
        throw new Error(
          `Limite máximo de ${mediaService.MAX_NOTE_IMAGES_PER_GAME} prints por jogo atingido.`,
        );
      }
      await this.updateGame(gameId, {
        noteImages: [...currentImages, uploaded],
      });
      return uploaded;
    } catch (err) {
      // Best-effort cleanup of the uploaded blob if persisting metadata failed
      void mediaService.deleteNoteImage(gameId, uploaded.id).catch(() => {});
      throw err;
    }
  }

  async removeNoteImage(gameId: string, imageId: string): Promise<void> {
    const existing = this.state.games.find((g) => g.id === gameId);
    if (!existing) throw new Error("Jogo não encontrado.");

    const nextImages = (existing.noteImages ?? []).filter(
      (img) => img.id !== imageId,
    );
    const removed = (existing.noteImages ?? []).find((img) => img.id === imageId);
    const bannerWasRemoved =
      Boolean(removed) && Boolean(existing.bannerUrl) && existing.bannerUrl === removed!.url;
    await this.updateGame(gameId, {
      noteImages: nextImages.length ? nextImages : null,
      ...(bannerWasRemoved ? { bannerUrl: null } : {}),
    });

    try {
      await mediaService.deleteNoteImage(gameId, imageId);
    } catch {
      // Non-fatal: game metadata was already updated and orphaned blobs are cleaned on game delete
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
   * Refreshes IGDB metadata in batch for linked library games without ever overwriting
   * personal fields (title, platform, status, rating, hours, dates, notes, tags, playthroughs).
   */
  async refreshLibraryIgdbMetadata(gameIds?: string[]): Promise<BatchRefreshSummary> {
    const targetGames = this.state.games.filter((g) => {
      if (!g.igdb?.id) return false;
      if (gameIds && !gameIds.includes(g.id)) return false;
      return true;
    });

    if (!targetGames.length) {
      return { requested: 0, updated: 0, failed: 0 };
    }

    const uniqueIgdbIds = Array.from(
      new Set(targetGames.map((g) => g.igdb!.id)),
    );

    const fetchedById = new Map<number, IgdbGame>();

    for (let i = 0; i < uniqueIgdbIds.length; i += 500) {
      const chunk = uniqueIgdbIds.slice(i, i + 500);
      const res = await igdbService.batchRefreshGames(chunk);
      if (!res.ok) {
        return {
          requested: targetGames.length,
          updated: 0,
          failed: targetGames.length,
          errorKind: res.errorKind,
          message: res.message,
        };
      }
      for (const item of res.data.games) {
        fetchedById.set(item.id, item);
      }
    }

    let updated = 0;
    let failed = 0;
    for (const game of targetGames) {
      const freshIgdb = fetchedById.get(game.igdb!.id);
      if (!freshIgdb) continue;
      try {
        await this.updateGame(game.id, {
          igdb: {
            ...game.igdb,
            ...freshIgdb,
            syncedAt: freshIgdb.syncedAt ?? Date.now(),
          },
        });
        updated++;
      } catch {
        failed++;
      }
    }

    return { requested: targetGames.length, updated, failed };
  }

  /**
   * Optimistically removes a game (and its library list entries) with an undo window
   * that can pause/resume in sync with the Undo toast and flushes on page unload.
   */
  deleteGame(id: string, undoWindowMs = 5000): Game | null {
    const index = this.state.games.findIndex((g) => g.id === id);
    if (index < 0) return null;

    // Commit any previous pending deletion immediately before queuing a new one
    this.flushPendingDelete();

    const removed = this.state.games[index];
    const nextGames = this.state.games.filter((g) => g.id !== id);

    // Optimistically clean orphan library references in lists (restorable on undo!)
    const removedEntries: Array<{ listId: string; entry: ListEntry }> = [];
    const nextLists = this.state.lists.map((l) => {
      const matching = l.entries.filter(
        (e) => e.source === "library" && e.gameId === id,
      );
      if (!matching.length) return l;
      for (const entry of matching) {
        removedEntries.push({ listId: l.id, entry });
      }
      return {
        ...l,
        entries: l.entries.filter(
          (e) => !(e.source === "library" && e.gameId === id),
        ),
      };
    });

    this.setState({ games: nextGames, lists: nextLists, hasUndoDelete: true });

    const pending: PendingDelete = {
      game: removed,
      index,
      removedEntries,
      timer: null,
      remainingMs: Math.max(0, undoWindowMs),
      startedAt: Date.now(),
      paused: false,
    };
    this.pendingDelete = pending;

    if (undoWindowMs <= 0) {
      void this.commitPendingDelete(pending, false);
      return removed;
    }

    pending.timer = setTimeout(() => {
      void this.commitPendingDelete(pending, false);
    }, undoWindowMs);

    return removed;
  }

  pausePendingDelete(): void {
    const p = this.pendingDelete;
    if (!p || p.paused) return;
    if (p.timer !== null) {
      clearTimeout(p.timer);
      p.timer = null;
    }
    p.remainingMs = Math.max(800, p.remainingMs - (Date.now() - p.startedAt));
    p.paused = true;
  }

  resumePendingDelete(remainingMs?: number): void {
    const p = this.pendingDelete;
    if (!p || !p.paused) return;
    // Add 250ms buffer so clicking "Desfazer" just before toast disappears always succeeds
    const delay =
      remainingMs !== undefined
        ? Math.max(800, remainingMs + 250)
        : Math.max(800, p.remainingMs + 250);
    p.remainingMs = delay;
    p.startedAt = Date.now();
    p.paused = false;
    p.timer = setTimeout(() => {
      void this.commitPendingDelete(p, false);
    }, delay);
  }

  private async commitPendingDelete(
    pending: PendingDelete,
    keepalive: boolean,
  ): Promise<void> {
    if (this.pendingDelete === pending) {
      if (pending.timer !== null) clearTimeout(pending.timer);
      this.pendingDelete = null;
      this.setState({ hasUndoDelete: false });
    }

    try {
      await storage.deleteGame(pending.game.id, { keepalive });
    } catch {
      // Rollback both the game and any list memberships on delete failure
      this.restoreDeletedGameSnapshot(pending);
    }
  }

  private restoreDeletedGameSnapshot(pending: PendingDelete): void {
    const restoredGames = [...this.state.games];
    if (!restoredGames.some((g) => g.id === pending.game.id)) {
      restoredGames.splice(
        Math.min(pending.index, restoredGames.length),
        0,
        pending.game,
      );
    }

    let restoredLists = this.state.lists;
    if (pending.removedEntries.length > 0) {
      const byList = new Map<string, ListEntry[]>();
      for (const item of pending.removedEntries) {
        const arr = byList.get(item.listId) ?? [];
        arr.push(item.entry);
        byList.set(item.listId, arr);
      }
      restoredLists = this.state.lists.map((l) => {
        const toAdd = byList.get(l.id);
        if (!toAdd?.length) return l;
        const existingKeys = new Set(l.entries.map((e) => e.entryKey));
        const missing = toAdd.filter((e) => !existingKeys.has(e.entryKey));
        return missing.length ? { ...l, entries: [...l.entries, ...missing] } : l;
      });
    }

    this.setState({
      games: restoredGames,
      lists: restoredLists,
      hasUndoDelete: false,
    });
  }

  undoDeleteGame(): Game | null {
    if (!this.pendingDelete) return null;
    const pending = this.pendingDelete;
    if (pending.timer !== null) clearTimeout(pending.timer);
    this.pendingDelete = null;

    this.restoreDeletedGameSnapshot(pending);
    return pending.game;
  }

  flushPendingDelete(keepalive = false): void {
    if (!this.pendingDelete) return;
    const pending = this.pendingDelete;
    if (pending.timer !== null) clearTimeout(pending.timer);
    this.pendingDelete = null;
    this.setState({ hasUndoDelete: false });
    void this.commitPendingDelete(pending, keepalive);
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
    const prevTags = this.state.tags;
    const prevGames = this.state.games;
    const targetKey = normalizeTag(name)?.key;

    const nextTags = prevTags.filter(
      (t) => t !== name && (targetKey ? normalizeTag(t)?.key !== targetKey : true),
    );
    const nextGames = prevGames.map((g) => {
      if (!g.tags?.length) return g;
      const remaining = g.tags.filter(
        (t) => t !== name && (targetKey ? normalizeTag(t)?.key !== targetKey : true),
      );
      if (remaining.length === g.tags.length) return g;
      return {
        ...g,
        tags: remaining.length ? remaining : undefined,
      };
    });
    const nextTagFilter =
      this.state.filters.tag &&
      normalizeTag(this.state.filters.tag)?.key === targetKey
        ? null
        : this.state.filters.tag;

    this.setState({
      tags: nextTags,
      games: nextGames,
      filters: { ...this.state.filters, tag: nextTagFilter },
    });

    try {
      const serverTags = await storage.deleteTag(name);
      this.setState({ tags: serverTags });
    } catch (err) {
      this.setState({ tags: prevTags, games: prevGames });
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

  isGameInList(listId: string, gameId?: string, igdbId?: number): boolean {
    const list = this.state.lists.find((l) => l.id === listId);
    if (!list) return false;

    const libGame =
      gameId
        ? this.state.games.find((g) => g.id === gameId)
        : igdbId !== undefined
          ? this.findGameByIgdbId(igdbId)
          : undefined;

    const resolvedGameId = gameId ?? libGame?.id;
    const resolvedIgdbId = igdbId ?? libGame?.igdb?.id;

    return list.entries.some(
      (e) =>
        (resolvedGameId !== undefined &&
          (e.entryKey === `game:${resolvedGameId}` || e.gameId === resolvedGameId)) ||
        (resolvedIgdbId !== undefined &&
          (e.entryKey === `igdb:${resolvedIgdbId}` ||
            e.igdbId === resolvedIgdbId ||
            e.igdbData?.id === resolvedIgdbId)),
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
    // If game already exists in library, add as a linked library entry instead of duplicate IGDB entry
    const existingLib = this.findGameByIgdbId(igdbGame.id);
    if (existingLib) {
      return this.addLibraryGameToList(listId, existingLib.id);
    }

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
        (game?.igdb?.id !== undefined &&
          (e.entryKey === `igdb:${game.igdb.id}` || e.igdbId === game.igdb.id)),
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
    const list = this.state.lists.find((l) => l.id === listId);
    if (!list) throw new Error("Lista não encontrada.");

    const existingLib = this.findGameByIgdbId(igdbGame.id);
    const existingEntry = list.entries.find(
      (e) =>
        e.entryKey === `igdb:${igdbGame.id}` ||
        e.igdbId === igdbGame.id ||
        e.igdbData?.id === igdbGame.id ||
        (existingLib &&
          (e.entryKey === `game:${existingLib.id}` || e.gameId === existingLib.id)),
    );
    if (existingEntry) {
      const updated = await this.removeEntryFromList(listId, existingEntry.entryKey);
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
        if (
          l.entries.some(
            (e) =>
              e.entryKey === entry.entryKey ||
              (entry.igdbId !== undefined && e.igdbId === entry.igdbId) ||
              (entry.gameId !== undefined && e.gameId === entry.gameId),
          )
        ) {
          return l;
        }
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
      counts.totalHours += getGameTotalHours(g);
    }
    counts.totalHours = Math.round(counts.totalHours * 10) / 10;
    return counts;
  }

  /**
   * Returns all distinct platforms present across library games and playthroughs,
   * ordered by frequency descending then alphabetically (pt-BR).
   */
  getAvailablePlatforms(): string[] {
    const counts = new Map<string, number>();
    for (const g of this.state.games) {
      if (g.platform?.trim()) {
        const p = g.platform.trim();
        counts.set(p, (counts.get(p) ?? 0) + 1);
      }
      for (const pt of g.playthroughs ?? []) {
        if (pt.platform?.trim()) {
          const p = pt.platform.trim();
          counts.set(p, (counts.get(p) ?? 0) + 1);
        }
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR"))
      .map(([platform]) => platform);
  }

  getAvailableFilterOptions(): FilterOptions {
    const personalTags = new Set<string>();
    const igdbGenres = new Set<string>();
    const yearMap = new Map<number, number>();

    for (const g of this.state.games) {
      for (const t of g.tags ?? []) personalTags.add(t);
      for (const gn of g.igdb?.genres ?? []) igdbGenres.add(gn);

      // Count unique games completed in each year (strictly status === 'completed')
      const completedYears = new Set(getGameCompletionYears(g));
      for (const yr of completedYears) {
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
      platforms: this.getAvailablePlatforms(),
    };
  }

  getFilteredGames(): Game[] {
    const f = this.state.filters;
    const q = this.getRouteSearch("library").trim().toLowerCase();
    const tagKey = f.tag ? normalizeTag(f.tag)?.key ?? f.tag.toLowerCase() : null;
    const genreKey = f.genre
      ? normalizeTag(f.genre)?.key ?? f.genre.toLowerCase()
      : null;

    let result = this.state.games.filter((g) => {
      if (f.status !== "all" && g.status !== f.status) return false;
      if (f.platform) {
        const matchesPrimary = g.platform === f.platform;
        const matchesPt = (g.playthroughs ?? []).some(
          (p) => p.platform === f.platform,
        );
        if (!matchesPrimary && !matchesPt) return false;
      }
      if (f.minRating > 0 && (g.rating || 0) < f.minRating) return false;

      if (q) {
        const hay = [
          g.title,
          g.platform,
          g.notes,
          g.igdb?.developer ?? "",
          ...(g.igdb?.developers ?? []),
          ...(g.igdb?.franchises ?? []),
          ...(g.tags ?? []),
          ...(g.igdb?.genres ?? []),
          ...(g.playthroughs ?? []).map((p) => p.platform),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      // Personal tag filter: strictly checks `g.tags`
      if (tagKey) {
        const tagsMatch = (g.tags ?? []).some(
          (t) => (normalizeTag(t)?.key ?? t.toLowerCase()) === tagKey,
        );
        if (!tagsMatch) return false;
      }

      // IGDB genre filter: strictly checks `g.igdb?.genres`
      if (genreKey) {
        const genresMatch = (g.igdb?.genres ?? []).some(
          (gn) => (normalizeTag(gn)?.key ?? gn.toLowerCase()) === genreKey,
        );
        if (!genresMatch) return false;
      }

      if (f.year !== null) {
        if (!getGameCompletionYears(g).includes(f.year)) return false;
      }

      return true;
    });

    result = [...result];
    if (f.sort === "title") {
      result.sort((a, b) => a.title.localeCompare(b.title, "pt-BR"));
    } else if (f.sort === "rating") {
      result.sort(
        (a, b) =>
          b.rating - a.rating || getGameTotalHours(b) - getGameTotalHours(a),
      );
    } else if (f.sort === "hours") {
      result.sort(
        (a, b) =>
          getGameTotalHours(b) - getGameTotalHours(a) || b.rating - a.rating,
      );
    } else {
      result.sort((a, b) => b.createdAt - a.createdAt);
    }
    return result;
  }

  getFilteredLists(): GameList[] {
    const q = this.getRouteSearch("lists").trim().toLowerCase();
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
    genre?: string;
    statuses?: GameStatus[];
  }): Game | null {
    const allowed = new Set<GameStatus>(opts?.statuses ?? ["wishlist", "paused"]);
    const tagKey = opts?.tag ? normalizeTag(opts.tag)?.key : null;
    const genreKey = opts?.genre ? normalizeTag(opts.genre)?.key : null;

    let candidates = this.state.games.filter((g) => {
      if (!allowed.has(g.status)) return false;
      if (opts?.platform && g.platform !== opts.platform) return false;
      if (tagKey) {
        const match = (g.tags ?? []).some(
          (t) => normalizeTag(t)?.key === tagKey,
        );
        if (!match) return false;
      }
      if (genreKey) {
        const match = (g.igdb?.genres ?? []).some(
          (gn) => normalizeTag(gn)?.key === genreKey,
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
   * Unified statistics calculation:
   * - Strictly separates IGDB Genres (`genreCounts`/`topGenre`) from Personal Tags (`tagCounts`/`topTag`).
   * - Counts Annual Goal and Completed by Year strictly for `status === "completed"` games AND completed playthroughs.
   * - Includes playthrough hours in totalHours and platformHours.
   */
  getStatsSnapshot(yearOverride?: number): StatsSnapshot {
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
    const tagMap = new Map<string, { label: string; count: number }>();
    const yearMap = new Map<number, string[]>();

    let totalHours = 0;
    let completedHours = 0;
    let ratedSum = 0;
    let ratedCount = 0;

    for (const g of games) {
      if (g.status in statusCounts) statusCounts[g.status]++;
      const primaryHrs = clampHours(g.hours);
      const gameTotalHrs = getGameTotalHours(g);
      totalHours += gameTotalHrs;
      if (g.status === "completed") completedHours += gameTotalHrs;

      if (g.rating >= 1 && g.rating <= 5) {
        ratingCounts[g.rating - 1]++;
        ratedSum += g.rating;
        ratedCount++;
      }

      if (g.platform && primaryHrs > 0) {
        platMap.set(g.platform, (platMap.get(g.platform) ?? 0) + primaryHrs);
      }
      for (const pt of g.playthroughs ?? []) {
        const ptHrs = clampHours(pt.hours);
        const ptPlat = pt.platform || g.platform;
        if (ptPlat && ptHrs > 0) {
          platMap.set(ptPlat, (platMap.get(ptPlat) ?? 0) + ptHrs);
        }
      }

      // Strictly IGDB genres
      const seenGenres = new Set<string>();
      for (const raw of g.igdb?.genres ?? []) {
        const norm = normalizeTag(raw);
        if (!norm || seenGenres.has(norm.key)) continue;
        seenGenres.add(norm.key);
        const existing = genreMap.get(norm.key);
        if (existing) existing.count++;
        else genreMap.set(norm.key, { label: norm.display, count: 1 });
      }

      // Strictly personal tags
      const seenTags = new Set<string>();
      for (const raw of g.tags ?? []) {
        const norm = normalizeTag(raw);
        if (!norm || seenTags.has(norm.key)) continue;
        seenTags.add(norm.key);
        const existing = tagMap.get(norm.key);
        if (existing) existing.count++;
        else tagMap.set(norm.key, { label: norm.display, count: 1 });
      }

      // Strictly count completed primary run + completed playthroughs
      if (g.status === "completed") {
        const endYear = getIsoYear(g.dateEnd);
        if (endYear !== null) {
          const arr = yearMap.get(endYear) ?? [];
          arr.push(g.title);
          yearMap.set(endYear, arr);
        }
      }
      for (const pt of g.playthroughs ?? []) {
        if (pt.status === "completed") {
          const ptYear = getIsoYear(pt.dateEnd);
          if (ptYear !== null) {
            const arr = yearMap.get(ptYear) ?? [];
            arr.push(`${g.title} (Replay)`);
            yearMap.set(ptYear, arr);
          }
        }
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

    const tagCounts = Array.from(tagMap.values())
      .map((v) => ({ tag: v.label, count: v.count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "pt-BR"));

    const platformHours = Array.from(platMap.entries())
      .map(([platform, hours]) => ({
        platform,
        hours: Math.round(hours * 10) / 10,
      }))
      .sort((a, b) => b.hours - a.hours)
      .slice(0, 8);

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
      .filter((g) => getGameTotalHours(g) > 0)
      .sort((a, b) => getGameTotalHours(b) - getGameTotalHours(a))
      .slice(0, 5);

    const topRated = [...games]
      .filter((g) => g.rating > 0)
      .sort(
        (a, b) =>
          b.rating - a.rating || getGameTotalHours(b) - getGameTotalHours(a),
      )
      .slice(0, 5);

    const completedByYear = Array.from(yearMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([year, titles]) => ({ year, count: titles.length, titles }));

    const currentYear = now.getFullYear();
    const goalYear =
      yearOverride ??
      this.state.selectedStatsYear ??
      this.state.meta.annualGoalYear ??
      currentYear;
    const goalTarget = this.state.meta.annualGoal ?? 0;
    const completedInGoalYear = yearMap.get(goalYear)?.length ?? 0;
    const percent =
      goalTarget > 0
        ? Math.min(100, Math.round((completedInGoalYear / goalTarget) * 100))
        : 0;

    const goalYearsSet = new Set<number>([currentYear, goalYear]);
    if (this.state.meta.annualGoalYear) goalYearsSet.add(this.state.meta.annualGoalYear);
    for (const yr of yearMap.keys()) goalYearsSet.add(yr);
    const availableGoalYears = Array.from(goalYearsSet).sort((a, b) => b - a);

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
      topTag: tagCounts[0]?.tag ?? null,
      statusCounts,
      ratingCounts,
      platformHours,
      genreCounts: genreCounts.slice(0, 7),
      tagCounts: tagCounts.slice(0, 7),
      timeline,
      topByHours,
      topRated,
      completedByYear,
      availableGoalYears,
      annualGoal: {
        target: goalTarget,
        year: goalYear,
        completed: completedInGoalYear,
        percent,
      },
    };
  }

  /**
   * Computes Gaming Passport card data with safe timestamp sorting.
   */
  getPassportSnapshot(): PassportSnapshot {
    const stats = this.getStatsSnapshot();
    const completed = this.state.games.filter((g) => g.status === "completed");

    const recentGames = [...completed]
      .sort(
        (a, b) =>
          toSortableTimestamp(getLatestCompletionDate(b)) -
          toSortableTimestamp(getLatestCompletionDate(a)),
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

    const topGenres = stats.genreCounts.length
      ? stats.genreCounts.slice(0, 3).map((g) => g.genre)
      : stats.tagCounts.slice(0, 3).map((t) => t.tag);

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
      topGenres,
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
