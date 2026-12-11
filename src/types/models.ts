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

export interface IgdbGame {
  id: number;
  name: string;
  cover_url: string | null;
  summary: string | null;
  genres: string[];
  rating: number | null; // 0..100
  year: number | null;
  developer: string | null;
  platforms: string[];
  screenshots: string[]; // IGDB image_id strings
}

export interface Game {
  id: string;
  title: string;
  platform: string;
  status: GameStatus;
  rating: number; // 0..5
  hours: number; // >= 0
  colorIdx: number; // 0..7
  notes: string;
  tags?: string[];
  dateStart?: string; // YYYY-MM-DD
  dateEnd?: string; // YYYY-MM-DD
  coverUrl?: string; // optional manual cover URL (https://)
  igdb?: IgdbGame;
  createdAt: number; // epoch ms
  updatedAt?: number; // epoch ms
  version?: number; // optimistic concurrency version (>=1)
}

export type GameCreateInput = Omit<Game, "id" | "createdAt" | "updatedAt" | "version"> & {
  id?: string;
  createdAt?: number;
};

export type GameUpdateInput = Partial<Omit<Game, "id" | "createdAt">> & {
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
  cover_url: string | null;
  cover_small_url?: string | null;
  first_release_date: number; // unix seconds
  platforms: string[];
  genres: string[];
  developer: string | null;
  summary: string | null;
  rating: number | null;
}

export type IgdbRequest =
  | { action: "status" }
  | { action: "search"; query: string; limit?: number }
  | { action: "releases"; year: number; month: number }
  | { action: "screenshots"; igdbId: number };

export type IgdbResponse =
  | { action: "status"; configured: boolean }
  | { action: "search"; results: IgdbGame[]; cached?: boolean }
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
