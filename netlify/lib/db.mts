import { getDatabase, type DatabaseConnection } from "@netlify/database";
import type { Game, GameList, IgdbGame, ListEntry, UserMeta } from "../../src/types/models.ts";
import { defaultUserMeta } from "./validation.mts";

let cachedDb: DatabaseConnection | null = null;

export function getDb(): DatabaseConnection {
  if (!cachedDb) {
    cachedDb = getDatabase();
  }
  return cachedDb;
}

export interface GameRow {
  user_id: string;
  id: string;
  title: string;
  platform: string;
  status: Game["status"];
  rating: number;
  hours: number;
  color_idx: number;
  notes: string;
  tags: string[] | string | null;
  date_start: string | null;
  date_end: string | null;
  cover_url: string | null;
  igdb: IgdbGame | string | null;
  version: number;
  created_at: string | number;
  updated_at: string | number;
}

export interface ListRow {
  user_id: string;
  id: string;
  name: string;
  description: string;
  color: string;
  version: number;
  created_at: string | number;
  updated_at: string | number;
}

export interface ListEntryRow {
  user_id: string;
  list_id: string;
  entry_key: string;
  source: "library" | "igdb";
  game_id: string | null;
  igdb_id: string | number | null;
  igdb_data: IgdbGame | string | null;
  title: string | null;
  cover_url: string | null;
  position: number;
  added_at: string | number;
}

export interface UserMetaRow {
  user_id: string;
  seeded: boolean;
  annual_goal: number;
  annual_goal_year: number | null;
  theme: "dark" | "light";
  migrated_from_local_at: string | null;
  passport_name: string | null;
  updated_at: string | number;
}

function parseJsonField<T>(val: T | string | null | undefined): T | undefined {
  if (val === null || val === undefined) return undefined;
  if (typeof val === "string") {
    try {
      return JSON.parse(val) as T;
    } catch {
      return undefined;
    }
  }
  return val;
}

export function rowToGame(row: GameRow): Game {
  const tags = parseJsonField<string[]>(row.tags) ?? [];
  const igdb = parseJsonField<IgdbGame>(row.igdb);
  return {
    id: row.id,
    title: row.title,
    platform: row.platform ?? "",
    status: row.status,
    rating: Number(row.rating) || 0,
    hours: Number(row.hours) || 0,
    colorIdx: Number(row.color_idx) || 0,
    notes: row.notes ?? "",
    tags: tags.length ? tags : undefined,
    dateStart: row.date_start ?? undefined,
    dateEnd: row.date_end ?? undefined,
    coverUrl: row.cover_url ?? undefined,
    igdb: igdb ?? undefined,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    version: Number(row.version) || 1,
  };
}

export function rowToListEntry(row: ListEntryRow): ListEntry {
  const igdbData = parseJsonField<IgdbGame>(row.igdb_data);
  return {
    entryKey: row.entry_key,
    source: row.source,
    gameId: row.game_id ?? undefined,
    igdbId: row.igdb_id !== null && row.igdb_id !== undefined ? Number(row.igdb_id) : undefined,
    igdbData: igdbData ?? undefined,
    title: row.title ?? undefined,
    coverUrl: row.cover_url ?? null,
    addedAt: Number(row.added_at),
  };
}

export function rowsToLists(listRows: ListRow[], entryRows: ListEntryRow[]): GameList[] {
  const byList = new Map<string, ListEntry[]>();
  for (const er of entryRows) {
    const arr = byList.get(er.list_id) ?? [];
    arr.push(rowToListEntry(er));
    byList.set(er.list_id, arr);
  }
  return listRows.map((lr) => ({
    id: lr.id,
    name: lr.name,
    description: lr.description ?? "",
    color: lr.color || "#00FF94",
    entries: byList.get(lr.id) ?? [],
    createdAt: Number(lr.created_at),
    updatedAt: Number(lr.updated_at),
    version: Number(lr.version) || 1,
  }));
}

export function rowToUserMeta(row: UserMetaRow | undefined): UserMeta {
  if (!row) return defaultUserMeta();
  return {
    seeded: Boolean(row.seeded),
    annualGoal: Number(row.annual_goal) || 0,
    annualGoalYear: row.annual_goal_year ?? new Date().getFullYear(),
    theme: row.theme === "light" ? "light" : "dark",
    migratedFromLocalAt: row.migrated_from_local_at ?? null,
    passportName: row.passport_name ?? undefined,
  };
}

export async function fetchUserLists(db: DatabaseConnection, userId: string): Promise<GameList[]> {
  const [listRows, entryRows] = await Promise.all([
    db.sql<ListRow>`
      SELECT user_id, id, name, description, color, version, created_at, updated_at
      FROM lists
      WHERE user_id = ${userId}
      ORDER BY created_at DESC
    `,
    db.sql<ListEntryRow>`
      SELECT user_id, list_id, entry_key, source, game_id, igdb_id, igdb_data, title, cover_url, position, added_at
      FROM list_entries
      WHERE user_id = ${userId}
      ORDER BY position ASC, added_at ASC
    `,
  ]);
  return rowsToLists(listRows, entryRows);
}

export async function fetchSingleList(
  db: DatabaseConnection,
  userId: string,
  listId: string,
): Promise<GameList | null> {
  const [lr] = await db.sql<ListRow>`
    SELECT user_id, id, name, description, color, version, created_at, updated_at
    FROM lists
    WHERE user_id = ${userId} AND id = ${listId}
  `;
  if (!lr) return null;
  const entryRows = await db.sql<ListEntryRow>`
    SELECT user_id, list_id, entry_key, source, game_id, igdb_id, igdb_data, title, cover_url, position, added_at
    FROM list_entries
    WHERE user_id = ${userId} AND list_id = ${listId}
    ORDER BY position ASC, added_at ASC
  `;
  return rowsToLists([lr], entryRows)[0] ?? null;
}

export async function fetchUserTags(db: DatabaseConnection, userId: string): Promise<string[]> {
  const rows = await db.sql<{ name: string }>`
    SELECT name
    FROM user_tags
    WHERE user_id = ${userId}
    ORDER BY created_at ASC, name ASC
  `;
  return rows.map((r) => r.name);
}

export async function fetchUserMeta(db: DatabaseConnection, userId: string): Promise<UserMeta> {
  const [row] = await db.sql<UserMetaRow>`
    SELECT user_id, seeded, annual_goal, annual_goal_year, theme, migrated_from_local_at, passport_name, updated_at
    FROM user_meta
    WHERE user_id = ${userId}
  `;
  return rowToUserMeta(row);
}
