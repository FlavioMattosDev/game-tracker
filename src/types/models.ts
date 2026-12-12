export type GameStatus =
  | "playing"
  | "completed"
  | "wishlist"
  | "paused"
  | "dropped";

export type ThemeMode = "dark" | "light";
export type ViewMode = "grid" | "list";
export type SortOption = "recent" | "title" | "rating" | "hours";
export type PageRoute = "library" | "lists" | "stats" | "calendar" | "passport";
export type SyncStatus = "synced" | "saving" | "local" | "error" | "loading";

export type IgdbImageSize =
  | "micro"
  | "thumb"
  | "cover_small"
  | "cover_big"
  | "cover_big_2x"
  | "logo_med"
  | "screenshot_med"
  | "screenshot_big"
  | "screenshot_huge"
  | "720p"
  | "1080p";

export type IgdbErrorKind =
  | "auth_required"
  | "rate_limited"
  | "upstream_error"
  | "not_configured"
  | "network_error"
  | "invalid_request";

export type IgdbResult<T> =
  | { ok: true; data: T; cached?: boolean }
  | {
      ok: false;
      errorKind: IgdbErrorKind;
      message: string;
      status?: number;
      retryAfterMs?: number;
    };

/** Estimated completion times in hours (converted from IGDB seconds). */
export interface IgdbTimeToBeat {
  hastily?: number | null;
  normally?: number | null;
  completely?: number | null;
}

export interface IgdbWebsite {
  category: number;
  label: string;
  url: string;
}

export interface IgdbSimilarGame {
  id: number;
  name: string;
  coverImageId: string | null;
  cover_url?: string | null;
  year?: number | null;
  rating?: number | null;
}

export interface IgdbReleasePlatformDate {
  platform: string;
  date: string | null; // YYYY-MM-DD (UTC)
  human: string | null;
  timestamp: number | null; // unix seconds
}

export interface IgdbGame {
  id: number;
  name: string;
  slug?: string | null;
  /** Friendly PT-BR label mapped from IGDB game_type / category (e.g. "Jogo Base", "DLC", "Remake"). */
  gameType?: string | null;
  gameTypeId?: number | null;
  /** Raw IGDB cover image_id (preferred over fixed cover_url for dynamic sizing / 2x). */
  coverImageId?: string | null;
  cover_url: string | null;
  artworkImageIds?: string[];
  screenshotImageIds?: string[];
  /** Legacy/compat alias for screenshot image_id strings. */
  screenshots: string[];
  summary: string | null;
  genres: string[];
  themes?: string[];
  gameModes?: string[];
  /** IGDB user rating (0..100). */
  rating: number | null;
  /** IGDB critic score (0..100). */
  aggregatedRating?: number | null;
  /** IGDB combined critic + user score (0..100). */
  totalRating?: number | null;
  hypes?: number | null;
  /** Release year (UTC). */
  year: number | null;
  /** Exact UTC release date (YYYY-MM-DD) when known. */
  releaseDate?: string | null;
  /** Human-readable release date (e.g. "Feb 25, 2022", "Q4 2026", "TBD"). */
  releaseDateHuman?: string | null;
  developer: string | null;
  developers?: string[];
  publishers?: string[];
  /** All normalized IGDB platforms for this game. */
  platforms: string[];
  timeToBeat?: IgdbTimeToBeat | null;
  franchises?: string[];
  collections?: string[];
  similarGames?: IgdbSimilarGame[];
  websites?: IgdbWebsite[];
  youtubeVideoIds?: string[];
  platformReleases?: IgdbReleasePlatformDate[];
  /** Epoch ms of last IGDB metadata sync. */
  syncedAt?: number;
  /** Schema version for filtered artwork selection (v2 excludes logos/alpha/vertical artworks). */
  artworkSchemaVersion?: number;
}

export interface NoteImage {
  id: string;
  url: string;
  caption?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  createdAt: string; // ISO-8601 timestamp
}

export interface Playthrough {
  id: string;
  platform: string;
  status: GameStatus;
  hours: number; // >= 0
  dateStart?: string; // YYYY-MM-DD
  dateEnd?: string; // YYYY-MM-DD
  notes?: string;
  createdAt: string; // ISO-8601 timestamp
}

export interface Game {
  id: string;
  title: string;
  platform: string;
  status: GameStatus;
  rating: number; // 0..5
  hours: number; // >= 0
  /** Optional/legacy palette index; fallback cover gradients are deterministic by title/id. */
  colorIdx?: number; // 0..7
  notes: string;
  tags?: string[];
  dateStart?: string; // YYYY-MM-DD
  dateEnd?: string; // YYYY-MM-DD
  coverUrl?: string; // optional manual cover URL (https://)
  igdb?: IgdbGame;
  /** Multiple playthroughs / replays recorded under a single library game entry. */
  playthroughs?: Playthrough[];
  /** Personal screenshots attached to the game's notes (stored in Netlify Blobs). */
  noteImages?: NoteImage[];
  /** Optional user-chosen hero banner (https:// or /api/media?...). Automatic when absent. */
  bannerUrl?: string;
  createdAt: number; // epoch ms
  updatedAt?: number; // epoch ms
  version?: number; // optimistic concurrency version (>=1)
}

export type GameCreateInput = Omit<Game, "id" | "createdAt" | "updatedAt" | "version"> & {
  id?: string;
  createdAt?: number;
};

export type GameUpdateInput = {
  title?: string;
  platform?: string;
  status?: GameStatus;
  rating?: number;
  hours?: number;
  colorIdx?: number;
  notes?: string | null;
  tags?: string[] | null;
  dateStart?: string | null;
  dateEnd?: string | null;
  coverUrl?: string | null;
  igdb?: IgdbGame | null;
  playthroughs?: Playthrough[] | null;
  noteImages?: NoteImage[] | null;
  bannerUrl?: string | null;
  version?: number;
};

export interface ListEntry {
  /** Unique entry key within a list: "game:<gameId>" or "igdb:<igdbId>" */
  entryKey: string;
  source: "library" | "igdb";
  gameId?: string;
  igdbId?: number;
  igdbData?: IgdbGame;
  /** Optional display fallback for library entries */
  title?: string;
  coverUrl?: string | null;
  addedAt?: number; // epoch ms
}

export interface GameList {
  id: string;
  name: string;
  description: string;
  color: string;
  entries: ListEntry[];
  createdAt: number; // epoch ms
  updatedAt?: number; // epoch ms
  version?: number;
}

export interface GameListCreateInput {
  id?: string;
  name: string;
  description?: string;
  color?: string;
  entries?: ListEntry[];
  createdAt?: number;
}

export interface GameListUpdateInput {
  name?: string;
  description?: string;
  color?: string;
  version?: number;
}

export interface UserMeta {
  seeded: boolean;
  annualGoal: number; // >= 0 (0 means unset)
  annualGoalYear?: number;
  theme: ThemeMode;
  migratedFromLocalAt: string | null;
  passportName?: string;
}

export type UserMetaPatch = Partial<UserMeta>;

export interface AuthUser {
  id: string;
  email: string;
  fullName?: string;
  roles?: string[];
  isLocalDev?: boolean;
}

export interface BackupPayloadV1 {
  version: 1;
  exportedAt?: string;
  games: Game[];
  tags?: string[];
  lists?: Array<{
    id: string;
    name: string;
    description?: string;
    color?: string;
    entries?: Array<{
      entryKey?: string;
      source?: "library" | "igdb";
      gameId?: string;
      igdbId?: number;
      igdbData?: Partial<IgdbGame>;
      title?: string;
      coverUrl?: string | null;
      addedAt?: number;
    }>;
    createdAt?: number;
  }>;
}

export interface BackupPayloadV2 {
  version: 2;
  exportedAt: string;
  games: Game[];
  tags: string[];
  lists: GameList[];
  meta?: Partial<UserMeta>;
}

export type BackupPayload = BackupPayloadV1 | BackupPayloadV2;
export type BackupImportMode = "merge" | "replace";

export interface BackupImportRequest {
  mode: BackupImportMode;
  games: Game[];
  tags?: string[];
  lists?: GameList[];
  meta?: Partial<UserMeta>;
}

export interface BackupImportResponse {
  ok: true;
  mode: BackupImportMode;
  counts: {
    games: number;
    tags: number;
    lists: number;
  };
}

export interface BootstrapResponse {
  user: AuthUser;
  games: Game[];
  tags: string[];
  lists: GameList[];
  meta: UserMeta;
  igdbConfigured: boolean;
}

export interface IgdbReleaseItem {
  id: number;
  name: string;
  coverImageId?: string | null;
  cover_url: string | null;
  cover_small_url?: string | null;
  first_release_date: number; // unix seconds (primary or port release timestamp)
  releaseDate?: string | null; // YYYY-MM-DD (UTC)
  releaseDateHuman?: string | null;
  isPort?: boolean;
  releasePlatforms?: string[];
  platforms: string[];
  genres: string[];
  developer: string | null;
  developers?: string[];
  publishers?: string[];
  summary: string | null;
  rating: number | null;
  aggregatedRating?: number | null;
  totalRating?: number | null;
  hypes?: number | null;
  gameType?: string | null;
}

export type IgdbRequest =
  | { action: "status" }
  | { action: "search"; query: string; limit?: number }
  | { action: "details"; igdbId: number }
  | { action: "batchRefresh"; igdbIds: number[] }
  | { action: "releases"; year: number; month: number }
  | { action: "screenshots"; igdbId: number };

export type IgdbResponse =
  | { action: "status"; configured: boolean }
  | { action: "search"; results: IgdbGame[]; cached?: boolean }
  | { action: "details"; game: IgdbGame | null; cached?: boolean }
  | {
      action: "batchRefresh";
      games: IgdbGame[];
      notFoundIds?: number[];
      cached?: boolean;
    }
  | { action: "releases"; releases: IgdbReleaseItem[]; cached?: boolean }
  | { action: "screenshots"; screenshots: string[]; cached?: boolean };

export interface ApiErrorResponse {
  error: string;
  code?: string;
  details?: unknown;
}

export interface ConflictResponse<T> extends ApiErrorResponse {
  code: "CONFLICT";
  current: T;
}
