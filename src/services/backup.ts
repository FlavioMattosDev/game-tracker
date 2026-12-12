import { COLORS, LIST_COLORS, STATUS } from "../config/constants";
import type {
  BackupImportMode,
  BackupPayloadV2,
  Game,
  GameList,
  GameStatus,
  ListEntry,
  Playthrough,
  UserMeta,
} from "../types/models";
import { isValidIsoDate, todayIso, validateDateRange } from "../utils/dates";
import { uid } from "../utils/dom";
import {
  clampHours,
  clampRating,
  normalizeTag,
  safeHexColor,
  safeHttpsUrl,
  safeUrl,
} from "../utils/sanitize";
import { normalizeIgdbGame } from "./igdb";

const VALID_STATUSES = new Set<string>(Object.keys(STATUS));

export function sanitizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const norm = normalizeTag(item);
    if (norm && !seen.has(norm.key)) {
      seen.add(norm.key);
      out.push(norm.display);
    }
  }
  return out;
}

export function sanitizePlaythrough(raw: unknown): Playthrough | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;

  const id =
    typeof p.id === "string" && p.id.trim()
      ? p.id.trim().slice(0, 100)
      : uid();

  const platform =
    typeof p.platform === "string" ? p.platform.trim().slice(0, 80) : "";

  const status: GameStatus =
    typeof p.status === "string" && VALID_STATUSES.has(p.status)
      ? (p.status as GameStatus)
      : "completed";

  const hours = clampHours(p.hours);

  const dateStart = isValidIsoDate(p.dateStart) ? p.dateStart.trim() : undefined;
  let dateEnd = isValidIsoDate(p.dateEnd) ? p.dateEnd.trim() : undefined;
  if (dateStart && dateEnd && !validateDateRange(dateStart, dateEnd).valid) {
    dateEnd = undefined;
  }

  const notes =
    typeof p.notes === "string" && p.notes.trim()
      ? p.notes.trim().slice(0, 2000)
      : undefined;

  const createdAt =
    typeof p.createdAt === "string" &&
    p.createdAt.trim() &&
    !Number.isNaN(Date.parse(p.createdAt))
      ? p.createdAt.trim()
      : new Date().toISOString();

  return {
    id,
    platform,
    status,
    hours,
    ...(dateStart ? { dateStart } : {}),
    ...(dateEnd ? { dateEnd } : {}),
    ...(notes ? { notes } : {}),
    createdAt,
  };
}

export function sanitizePlaythroughs(raw: unknown): Playthrough[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Playthrough[] = [];
  for (const item of raw) {
    const clean = sanitizePlaythrough(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
    if (out.length >= 50) break;
  }
  return out;
}

export function sanitizeGame(raw: unknown, _index = 0): Game | null {
  if (!raw || typeof raw !== "object") return null;
  const g = raw as Record<string, unknown>;

  const title = typeof g.title === "string" ? g.title.trim().slice(0, 200) : "";
  if (!title) return null;

  const id =
    typeof g.id === "string" && g.id.trim()
      ? g.id.trim().slice(0, 120)
      : uid();

  const status: GameStatus =
    typeof g.status === "string" && VALID_STATUSES.has(g.status)
      ? (g.status as GameStatus)
      : "playing";

  const platform =
    typeof g.platform === "string" ? g.platform.trim().slice(0, 80) : "";

  const rating = clampRating(g.rating);
  const hours = clampHours(g.hours);

  const colorIdx =
    typeof g.colorIdx === "number" && Number.isFinite(g.colorIdx)
      ? (((Math.floor(g.colorIdx) % COLORS.length) + COLORS.length) %
          COLORS.length)
      : undefined;

  const notes = typeof g.notes === "string" ? g.notes.trim().slice(0, 10000) : "";
  const tags = sanitizeTags(g.tags);
  const playthroughs = sanitizePlaythroughs(g.playthroughs);

  const dateStart = isValidIsoDate(g.dateStart) ? g.dateStart.trim() : undefined;
  let dateEnd = isValidIsoDate(g.dateEnd) ? g.dateEnd.trim() : undefined;
  if (dateStart && dateEnd && !validateDateRange(dateStart, dateEnd).valid) {
    dateEnd = undefined;
  }

  const coverUrl = safeHttpsUrl(g.coverUrl) ?? undefined;
  const igdb = normalizeIgdbGame(g.igdb) ?? undefined;

  const createdAt =
    typeof g.createdAt === "number" && Number.isFinite(g.createdAt) && g.createdAt > 0
      ? Math.floor(g.createdAt)
      : Date.now();

  const updatedAt =
    typeof g.updatedAt === "number" && Number.isFinite(g.updatedAt) && g.updatedAt > 0
      ? Math.floor(g.updatedAt)
      : undefined;

  const version =
    typeof g.version === "number" && Number.isFinite(g.version) && g.version >= 1
      ? Math.floor(g.version)
      : undefined;

  return {
    id,
    title,
    platform,
    status,
    rating,
    hours,
    ...(colorIdx !== undefined ? { colorIdx } : {}),
    notes,
    ...(tags.length ? { tags } : {}),
    ...(dateStart ? { dateStart } : {}),
    ...(dateEnd ? { dateEnd } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    ...(igdb ? { igdb } : {}),
    ...(playthroughs.length ? { playthroughs } : {}),
    createdAt,
    ...(updatedAt ? { updatedAt } : {}),
    ...(version ? { version } : {}),
  };
}

export function sanitizeListEntry(raw: unknown): ListEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;

  const source =
    e.source === "library" || (typeof e.gameId === "string" && e.gameId.trim())
      ? "library"
      : "igdb";

  if (source === "library") {
    const gameId = typeof e.gameId === "string" ? e.gameId.trim() : "";
    if (!gameId) return null;
    const igdbData = normalizeIgdbGame(e.igdbData) ?? undefined;
    const title =
      typeof e.title === "string" && e.title.trim()
        ? e.title.trim().slice(0, 200)
        : igdbData?.name;
    const coverUrl = safeUrl(e.coverUrl) ?? igdbData?.cover_url ?? null;
    const igdbId =
      typeof e.igdbId === "number" && Number.isFinite(e.igdbId)
        ? Math.floor(e.igdbId)
        : igdbData?.id;

    return {
      entryKey: `game:${gameId}`,
      source: "library",
      gameId,
      ...(igdbId ? { igdbId } : {}),
      ...(igdbData ? { igdbData } : {}),
      ...(title ? { title } : {}),
      coverUrl,
      addedAt:
        typeof e.addedAt === "number" && Number.isFinite(e.addedAt)
          ? Math.floor(e.addedAt)
          : Date.now(),
    };
  }

  // IGDB entry (handles both V1 `{ igdbId, igdbData }` and V2)
  const rawIgdbId =
    typeof e.igdbId === "number"
      ? e.igdbId
      : typeof e.igdbId === "string"
        ? Number(e.igdbId)
        : NaN;
  const igdbData = normalizeIgdbGame(
    e.igdbData && typeof e.igdbData === "object"
      ? { id: rawIgdbId, ...(e.igdbData as Record<string, unknown>) }
      : null,
  );
  const igdbId =
    Number.isFinite(rawIgdbId) && rawIgdbId > 0
      ? Math.floor(rawIgdbId)
      : igdbData?.id;
  if (!igdbId) return null;

  const title =
    typeof e.title === "string" && e.title.trim()
      ? e.title.trim().slice(0, 200)
      : igdbData?.name;

  return {
    entryKey: `igdb:${igdbId}`,
    source: "igdb",
    igdbId,
    ...(igdbData ? { igdbData } : {}),
    ...(title ? { title } : {}),
    coverUrl: safeUrl(e.coverUrl) ?? igdbData?.cover_url ?? null,
    addedAt:
      typeof e.addedAt === "number" && Number.isFinite(e.addedAt)
        ? Math.floor(e.addedAt)
        : Date.now(),
  };
}

export function sanitizeList(raw: unknown, index = 0): GameList | null {
  if (!raw || typeof raw !== "object") return null;
  const l = raw as Record<string, unknown>;
  const name = typeof l.name === "string" ? l.name.trim().slice(0, 80) : "";
  if (!name) return null;

  const id =
    typeof l.id === "string" && l.id.trim() ? l.id.trim().slice(0, 100) : uid();
  const description =
    typeof l.description === "string" ? l.description.trim().slice(0, 240) : "";
  const color = safeHexColor(
    l.color,
    LIST_COLORS[index % LIST_COLORS.length],
  );

  const seenKeys = new Set<string>();
  const entries: ListEntry[] = [];
  if (Array.isArray(l.entries)) {
    for (const rawEntry of l.entries) {
      const entry = sanitizeListEntry(rawEntry);
      if (entry && !seenKeys.has(entry.entryKey)) {
        seenKeys.add(entry.entryKey);
        entries.push(entry);
      }
    }
  }

  const createdAt =
    typeof l.createdAt === "number" && Number.isFinite(l.createdAt) && l.createdAt > 0
      ? Math.floor(l.createdAt)
      : Date.now();

  const updatedAt =
    typeof l.updatedAt === "number" && Number.isFinite(l.updatedAt) && l.updatedAt > 0
      ? Math.floor(l.updatedAt)
      : undefined;

  const version =
    typeof l.version === "number" && Number.isFinite(l.version) && l.version >= 1
      ? Math.floor(l.version)
      : undefined;

  return {
    id,
    name,
    description,
    color,
    entries,
    createdAt,
    ...(updatedAt ? { updatedAt } : {}),
    ...(version ? { version } : {}),
  };
}

export function sanitizeMetaPatch(raw: unknown): Partial<UserMeta> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const m = raw as Record<string, unknown>;
  const out: Partial<UserMeta> = {};
  if (typeof m.annualGoal === "number" && Number.isFinite(m.annualGoal) && m.annualGoal >= 0) {
    out.annualGoal = Math.min(1000, Math.floor(m.annualGoal));
  }
  if (
    typeof m.annualGoalYear === "number" &&
    Number.isFinite(m.annualGoalYear) &&
    m.annualGoalYear >= 2000 &&
    m.annualGoalYear <= 2100
  ) {
    out.annualGoalYear = Math.floor(m.annualGoalYear);
  }
  if (m.theme === "dark" || m.theme === "light") {
    out.theme = m.theme;
  }
  if (typeof m.passportName === "string") {
    out.passportName = m.passportName.trim().slice(0, 48);
  }
  return Object.keys(out).length ? out : undefined;
}

export interface BackupSummaryStats {
  version: number;
  exportedAt: string | null;
  games: number;
  tags: number;
  lists: number;
  skippedGames: number;
  skippedLists: number;
}

export type ParsedBackupResult =
  | {
      ok: true;
      payload: BackupPayloadV2;
      stats: BackupSummaryStats;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Parses and validates V1 or V2 backup JSON safely, sanitizing every entity.
 */
export function parseAndValidateBackup(rawJson: string): ParsedBackupResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "Arquivo JSON inválido ou corrompido." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Estrutura de backup inválida." };
  }

  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.games)) {
    return {
      ok: false,
      error: 'Formato inválido: campo "games" não encontrado.',
    };
  }

  const version = obj.version === 2 ? 2 : 1;
  const seenGameIds = new Set<string>();
  const games: Game[] = [];
  let skippedGames = 0;

  obj.games.forEach((rawGame, idx) => {
    const clean = sanitizeGame(rawGame, idx);
    if (!clean) {
      skippedGames++;
      return;
    }
    if (seenGameIds.has(clean.id)) {
      clean.id = uid();
    }
    seenGameIds.add(clean.id);
    games.push(clean);
  });

  const tags = sanitizeTags(obj.tags);

  const seenListIds = new Set<string>();
  const lists: GameList[] = [];
  let skippedLists = 0;
  if (Array.isArray(obj.lists)) {
    obj.lists.forEach((rawList, idx) => {
      const clean = sanitizeList(rawList, idx);
      if (!clean) {
        skippedLists++;
        return;
      }
      if (seenListIds.has(clean.id)) {
        clean.id = uid();
      }
      seenListIds.add(clean.id);
      lists.push(clean);
    });
  }

  const meta = sanitizeMetaPatch(obj.meta);
  const exportedAt =
    typeof obj.exportedAt === "string" && !Number.isNaN(Date.parse(obj.exportedAt))
      ? obj.exportedAt
      : new Date().toISOString();

  return {
    ok: true,
    payload: {
      version: 2,
      exportedAt,
      games,
      tags,
      lists,
      ...(meta ? { meta } : {}),
    },
    stats: {
      version,
      exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : null,
      games: games.length,
      tags: tags.length,
      lists: lists.length,
      skippedGames,
      skippedLists,
    },
  };
}

export function buildBackupPayload(
  games: Game[],
  tags: string[],
  lists: GameList[],
  meta?: Partial<UserMeta>,
): BackupPayloadV2 {
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    games,
    tags,
    lists,
    ...(meta
      ? {
          meta: {
            annualGoal: meta.annualGoal,
            annualGoalYear: meta.annualGoalYear,
            theme: meta.theme,
            passportName: meta.passportName,
          },
        }
      : {}),
  };
}

export function estimateBackupSizeKb(payload: BackupPayloadV2): string {
  const bytes = new Blob([JSON.stringify(payload)]).size;
  return (bytes / 1024).toFixed(1);
}

export function downloadBackupJson(payload: BackupPayloadV2): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const date = todayIso();
  a.href = url;
  a.download = `gamevault-backup-${date}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface BackupMergeDataset {
  games: Game[];
  tags: string[];
  lists: GameList[];
  meta: UserMeta;
}

function mergePlaythroughLists(
  prev?: Playthrough[],
  inc?: Playthrough[],
): Playthrough[] | undefined {
  const map = new Map<string, Playthrough>();
  for (const p of prev ?? []) map.set(p.id, p);
  for (const p of inc ?? []) map.set(p.id, p);
  const merged = Array.from(map.values());
  return merged.length ? merged : undefined;
}

/**
 * Pure merge/replace logic used in local mode and tests.
 */
export function applyBackupToDataset(
  current: BackupMergeDataset,
  incoming: {
    games: Game[];
    tags?: string[];
    lists?: GameList[];
    meta?: Partial<UserMeta>;
  },
  mode: BackupImportMode,
): BackupMergeDataset {
  if (mode === "replace") {
    return {
      games: [...incoming.games],
      tags: Array.isArray(incoming.tags) ? sanitizeTags(incoming.tags) : [],
      lists: Array.isArray(incoming.lists) ? [...incoming.lists] : [],
      meta: {
        ...current.meta,
        ...(incoming.meta ? sanitizeMetaPatch(incoming.meta) : {}),
        seeded: true,
      },
    };
  }

  // Merge games by id (or igdb.id if not already matched)
  const gameMap = new Map<string, Game>();
  const igdbToId = new Map<number, string>();
  for (const g of current.games) {
    gameMap.set(g.id, g);
    if (g.igdb?.id) igdbToId.set(g.igdb.id, g.id);
  }
  for (const inc of incoming.games) {
    const existingId =
      gameMap.has(inc.id)
        ? inc.id
        : inc.igdb?.id && igdbToId.has(inc.igdb.id)
          ? igdbToId.get(inc.igdb.id)!
          : null;
    if (existingId) {
      const prev = gameMap.get(existingId)!;
      const mergedTags = sanitizeTags([...(prev.tags ?? []), ...(inc.tags ?? [])]);
      const mergedPlaythroughs = mergePlaythroughLists(
        prev.playthroughs,
        inc.playthroughs,
      );
      gameMap.set(existingId, {
        ...prev,
        ...inc,
        id: existingId,
        igdb: inc.igdb ?? prev.igdb,
        ...(mergedTags.length ? { tags: mergedTags } : { tags: undefined }),
        ...(mergedPlaythroughs ? { playthroughs: mergedPlaythroughs } : {}),
      });
    } else {
      gameMap.set(inc.id, inc);
      if (inc.igdb?.id) igdbToId.set(inc.igdb.id, inc.id);
    }
  }

  // Merge tags (accent-insensitive dedup)
  const mergedTags = sanitizeTags([
    ...current.tags,
    ...(incoming.tags ?? []),
  ]);

  // Merge lists by id (combining entries by entryKey)
  const listMap = new Map<string, GameList>();
  for (const l of current.lists) {
    listMap.set(l.id, { ...l, entries: [...l.entries] });
  }
  for (const inc of incoming.lists ?? []) {
    const prev = listMap.get(inc.id);
    if (prev) {
      const entryMap = new Map<string, ListEntry>();
      for (const e of prev.entries) entryMap.set(e.entryKey, e);
      for (const e of inc.entries) entryMap.set(e.entryKey, e);
      listMap.set(inc.id, {
        ...prev,
        name: inc.name || prev.name,
        description: inc.description || prev.description,
        color: inc.color || prev.color,
        entries: Array.from(entryMap.values()),
      });
    } else {
      listMap.set(inc.id, { ...inc, entries: [...inc.entries] });
    }
  }

  return {
    games: Array.from(gameMap.values()),
    tags: mergedTags,
    lists: Array.from(listMap.values()),
    meta: {
      ...current.meta,
      ...(incoming.meta ? sanitizeMetaPatch(incoming.meta) : {}),
      seeded: true,
    },
  };
}
