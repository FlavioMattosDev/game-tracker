import { z } from "zod";
import type {
  Game,
  GameList,
  IgdbGame,
  ListEntry,
  UserMeta,
} from "../../src/types/models.ts";

export const GAME_STATUSES = [
  "playing",
  "completed",
  "wishlist",
  "paused",
  "dropped",
] as const;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function sanitizeOptionalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  return isSafeHttpUrl(trimmed) ? trimmed : null;
}

export function normalizeTagName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").slice(0, 28);
}

export function normalizeTagKey(raw: string): string {
  return normalizeTagName(raw)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function dedupeTags(tags: readonly string[] | undefined): string[] {
  if (!tags?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = normalizeTagName(raw);
    const key = normalizeTagKey(clean);
    if (!clean || !key || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 30) break;
  }
  return out;
}

const safeUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((v) => v === "" || isSafeHttpUrl(v), {
    message: "URL deve usar protocolo http:// ou https://",
  });

export const igdbGameSchema: z.ZodType<IgdbGame> = z.object({
  id: z.number().int().positive(),
  name: z.string().trim().min(1).max(300),
  cover_url: safeUrlSchema.nullable().optional().transform((v) => (v ? v : null)),
  summary: z.string().max(10000).nullable().optional().transform((v) => v ?? null),
  genres: z.array(z.string().trim().min(1).max(80)).max(20).optional().default([]),
  rating: z
    .number()
    .min(0)
    .max(100)
    .nullable()
    .optional()
    .transform((v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null)),
  year: z
    .number()
    .int()
    .min(1950)
    .max(2100)
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  developer: z.string().trim().max(200).nullable().optional().transform((v) => (v ? v : null)),
  platforms: z.array(z.string().trim().min(1).max(100)).max(30).optional().default([]),
  screenshots: z.array(z.string().trim().min(1).max(120)).max(20).optional().default([]),
});

const optionalDateSchema = z
  .string()
  .trim()
  .refine((v) => v === "" || ISO_DATE_RE.test(v), {
    message: "Data deve estar no formato YYYY-MM-DD",
  })
  .optional()
  .transform((v) => (v ? v : undefined));

export const gameCreateSchema = z
  .object({
    id: z.string().trim().min(1).max(100).optional(),
    title: z.string().trim().min(1, "Título é obrigatório").max(200),
    platform: z.string().trim().max(80).optional().default(""),
    status: z.enum(GAME_STATUSES).optional().default("playing"),
    rating: z.number().int().min(0).max(5).optional().default(0),
    hours: z.number().min(0).max(100000).optional().default(0),
    colorIdx: z.number().int().min(0).max(7).optional().default(0),
    notes: z.string().max(10000).optional().default(""),
    tags: z.array(z.string().max(40)).max(30).optional().transform(dedupeTags),
    dateStart: optionalDateSchema,
    dateEnd: optionalDateSchema,
    coverUrl: safeUrlSchema.optional().transform((v) => (v ? v : undefined)),
    igdb: igdbGameSchema.nullable().optional().transform((v) => v ?? undefined),
    createdAt: z.number().int().positive().optional(),
  })
  .refine(
    (data) => !(data.dateStart && data.dateEnd && data.dateEnd < data.dateStart),
    {
      message: "Data de fim não pode ser anterior à data de início.",
      path: ["dateEnd"],
    },
  );

export const gameUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    platform: z.string().trim().max(80).optional(),
    status: z.enum(GAME_STATUSES).optional(),
    rating: z.number().int().min(0).max(5).optional(),
    hours: z.number().min(0).max(100000).optional(),
    colorIdx: z.number().int().min(0).max(7).optional(),
    notes: z.string().max(10000).optional(),
    tags: z.array(z.string().max(40)).max(30).optional().transform((v) => (v === undefined ? undefined : dedupeTags(v))),
    dateStart: optionalDateSchema.nullable(),
    dateEnd: optionalDateSchema.nullable(),
    coverUrl: safeUrlSchema.nullable().optional(),
    igdb: igdbGameSchema.nullable().optional(),
    version: z.number().int().positive().optional(),
  })
  .refine(
    (data) =>
      !(
        typeof data.dateStart === "string" &&
        typeof data.dateEnd === "string" &&
        data.dateStart &&
        data.dateEnd &&
        data.dateEnd < data.dateStart
      ),
    {
      message: "Data de fim não pode ser anterior à data de início.",
      path: ["dateEnd"],
    },
  );

export const tagCreateSchema = z.object({
  name: z
    .string()
    .transform(normalizeTagName)
    .refine((v) => v.length >= 1 && normalizeTagKey(v).length >= 1, {
      message: "Nome da tag inválido.",
    }),
});

export function buildListEntryKey(entry: {
  entryKey?: string;
  source?: "library" | "igdb";
  gameId?: string;
  igdbId?: number;
}): string | null {
  if (entry.source === "library" && entry.gameId) return `game:${entry.gameId}`;
  if (entry.source === "igdb" && typeof entry.igdbId === "number") return `igdb:${entry.igdbId}`;
  if (entry.gameId) return `game:${entry.gameId}`;
  if (typeof entry.igdbId === "number") return `igdb:${entry.igdbId}`;
  if (entry.entryKey?.trim()) return entry.entryKey.trim().slice(0, 120);
  return null;
}

export const listEntryInputSchema = z
  .object({
    entryKey: z.string().trim().min(1).max(120).optional(),
    source: z.enum(["library", "igdb"]).optional(),
    gameId: z.string().trim().min(1).max(100).optional(),
    igdbId: z.number().int().positive().optional(),
    igdbData: igdbGameSchema.nullable().optional(),
    title: z.string().trim().max(200).optional(),
    coverUrl: safeUrlSchema.nullable().optional(),
    addedAt: z.number().int().positive().optional(),
  })
  .transform((val, ctx): ListEntry => {
    const source: "library" | "igdb" =
      val.source ?? (val.gameId ? "library" : "igdb");
    const entryKey = buildListEntryKey({ ...val, source });
    if (!entryKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Entrada da lista requer gameId ou igdbId.",
      });
      return z.NEVER;
    }
    if (source === "library" && !val.gameId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Entrada de biblioteca requer gameId.",
      });
      return z.NEVER;
    }
    if (source === "igdb" && !val.igdbId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Entrada IGDB requer igdbId.",
      });
      return z.NEVER;
    }
    return {
      entryKey,
      source,
      gameId: val.gameId,
      igdbId: val.igdbId,
      igdbData: val.igdbData ?? undefined,
      title: val.title || val.igdbData?.name,
      coverUrl:
        val.coverUrl !== undefined
          ? sanitizeOptionalUrl(val.coverUrl)
          : val.igdbData?.cover_url ?? null,
      addedAt: val.addedAt ?? Date.now(),
    };
  });

export const listCreateSchema = z.object({
  id: z.string().trim().min(1).max(100).optional(),
  name: z.string().trim().min(1, "Nome da lista é obrigatório").max(48),
  description: z.string().trim().max(120).optional().default(""),
  color: z
    .string()
    .trim()
    .regex(HEX_COLOR_RE, "Cor inválida")
    .optional()
    .default("#00FF94"),
  entries: z.array(listEntryInputSchema).max(500).optional().default([]),
  createdAt: z.number().int().positive().optional(),
});

export const listUpdateSchema = z.object({
  name: z.string().trim().min(1).max(48).optional(),
  description: z.string().trim().max(120).optional(),
  color: z.string().trim().regex(HEX_COLOR_RE, "Cor inválida").optional(),
  version: z.number().int().positive().optional(),
});

export const userMetaPatchSchema = z.object({
  seeded: z.boolean().optional(),
  annualGoal: z.number().int().min(0).max(1000).optional(),
  annualGoalYear: z.number().int().min(2000).max(2100).optional(),
  theme: z.enum(["dark", "light"]).optional(),
  migratedFromLocalAt: z.string().max(64).nullable().optional(),
  passportName: z.string().trim().max(48).optional(),
});

export const backupImportSchema = z.object({
  mode: z.enum(["merge", "replace"]).default("merge"),
  games: z.array(z.unknown()).max(5000),
  tags: z.array(z.string().max(40)).max(500).optional().default([]),
  lists: z.array(z.unknown()).max(500).optional().default([]),
  meta: userMetaPatchSchema.optional(),
});

export const igdbRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }),
  z.object({
    action: z.literal("search"),
    query: z.string().trim().min(2).max(120),
    limit: z.number().int().min(1).max(20).optional().default(8),
  }),
  z.object({
    action: z.literal("releases"),
    year: z.number().int().min(1970).max(2100),
    month: z.number().int().min(0).max(11),
  }),
  z.object({
    action: z.literal("screenshots"),
    igdbId: z.number().int().positive(),
  }),
]);

/** Lenient sanitizer for legacy v1/v2 backup game items (skips unrecoverable entries instead of crashing). */
export function sanitizeImportedGame(raw: unknown): Game | null {
  if (!raw || typeof raw !== "object") return null;
  const g = raw as Record<string, unknown>;
  const title = typeof g.title === "string" ? g.title.trim().slice(0, 200) : "";
  if (!title) return null;

  const statusRaw = typeof g.status === "string" ? g.status : "playing";
  const status = (GAME_STATUSES as readonly string[]).includes(statusRaw)
    ? (statusRaw as Game["status"])
    : "playing";

  const ratingNum = Number(g.rating);
  const rating = Number.isFinite(ratingNum)
    ? Math.max(0, Math.min(5, Math.round(ratingNum)))
    : 0;

  const hoursNum = Number(g.hours);
  const hours = Number.isFinite(hoursNum)
    ? Math.max(0, Math.min(100000, hoursNum))
    : 0;

  const colorNum = Number(g.colorIdx);
  const colorIdx = Number.isFinite(colorNum)
    ? Math.abs(Math.trunc(colorNum)) % 8
    : 0;

  const dateStart =
    typeof g.dateStart === "string" && ISO_DATE_RE.test(g.dateStart.trim())
      ? g.dateStart.trim()
      : undefined;
  let dateEnd =
    typeof g.dateEnd === "string" && ISO_DATE_RE.test(g.dateEnd.trim())
      ? g.dateEnd.trim()
      : undefined;
  if (dateStart && dateEnd && dateEnd < dateStart) {
    dateEnd = undefined;
  }

  let igdb: IgdbGame | undefined;
  if (g.igdb && typeof g.igdb === "object") {
    const parsedIgdb = igdbGameSchema.safeParse(g.igdb);
    if (parsedIgdb.success) {
      igdb = parsedIgdb.data;
    } else {
      // Salvage partial v1 IGDB payloads (e.g. null/empty strings)
      const rawIg = g.igdb as Record<string, unknown>;
      const igId = Number(rawIg.id);
      if (Number.isInteger(igId) && igId > 0) {
        igdb = {
          id: igId,
          name:
            typeof rawIg.name === "string" && rawIg.name.trim()
              ? rawIg.name.trim().slice(0, 300)
              : title,
          cover_url: sanitizeOptionalUrl(
            typeof rawIg.cover_url === "string" ? rawIg.cover_url : null,
          ),
          summary:
            typeof rawIg.summary === "string" && rawIg.summary.trim()
              ? rawIg.summary.slice(0, 10000)
              : null,
          genres: Array.isArray(rawIg.genres)
            ? rawIg.genres
                .filter((x): x is string => typeof x === "string" && !!x.trim())
                .map((x) => x.trim().slice(0, 80))
                .slice(0, 20)
            : [],
          rating:
            typeof rawIg.rating === "number" && Number.isFinite(rawIg.rating) && rawIg.rating > 0
              ? Math.max(0, Math.min(100, Math.round(rawIg.rating)))
              : null,
          year:
            typeof rawIg.year === "number" &&
            Number.isInteger(rawIg.year) &&
            rawIg.year >= 1950 &&
            rawIg.year <= 2100
              ? rawIg.year
              : null,
          developer:
            typeof rawIg.developer === "string" && rawIg.developer.trim()
              ? rawIg.developer.trim().slice(0, 200)
              : null,
          platforms: Array.isArray(rawIg.platforms)
            ? rawIg.platforms
                .filter((x): x is string => typeof x === "string" && !!x.trim())
                .map((x) => x.trim().slice(0, 100))
                .slice(0, 30)
            : [],
          screenshots: Array.isArray(rawIg.screenshots)
            ? rawIg.screenshots
                .filter((x): x is string => typeof x === "string" && !!x.trim())
                .map((x) => x.trim().slice(0, 120))
                .slice(0, 20)
            : [],
        };
      }
    }
  }

  const now = Date.now();
  const createdAt =
    typeof g.createdAt === "number" && Number.isFinite(g.createdAt) && g.createdAt > 0
      ? Math.trunc(g.createdAt)
      : now;

  const id =
    typeof g.id === "string" && g.id.trim()
      ? g.id.trim().slice(0, 100)
      : crypto.randomUUID();

  const coverUrl =
    typeof g.coverUrl === "string"
      ? sanitizeOptionalUrl(g.coverUrl) ?? undefined
      : undefined;

  const tags = Array.isArray(g.tags)
    ? dedupeTags(g.tags.filter((t): t is string => typeof t === "string"))
    : [];

  return {
    id,
    title,
    platform: typeof g.platform === "string" ? g.platform.trim().slice(0, 80) : "",
    status,
    rating,
    hours,
    colorIdx,
    notes: typeof g.notes === "string" ? g.notes.trim().slice(0, 10000) : "",
    tags: tags.length ? tags : undefined,
    dateStart,
    dateEnd,
    coverUrl,
    igdb,
    createdAt,
    updatedAt: now,
    version: 1,
  };
}

/** Lenient sanitizer for legacy v1/v2 backup list items. */
export function sanitizeImportedList(raw: unknown): GameList | null {
  if (!raw || typeof raw !== "object") return null;
  const l = raw as Record<string, unknown>;
  const name = typeof l.name === "string" ? l.name.trim().slice(0, 48) : "";
  if (!name) return null;

  const now = Date.now();
  const id =
    typeof l.id === "string" && l.id.trim()
      ? l.id.trim().slice(0, 100)
      : crypto.randomUUID();
  const description =
    typeof l.description === "string" ? l.description.trim().slice(0, 120) : "";
  const color =
    typeof l.color === "string" && HEX_COLOR_RE.test(l.color.trim())
      ? l.color.trim()
      : "#00FF94";
  const createdAt =
    typeof l.createdAt === "number" && Number.isFinite(l.createdAt) && l.createdAt > 0
      ? Math.trunc(l.createdAt)
      : now;

  const entries: ListEntry[] = [];
  const seenKeys = new Set<string>();
  if (Array.isArray(l.entries)) {
    for (const rawEntry of l.entries) {
      if (!rawEntry || typeof rawEntry !== "object") continue;
      const e = rawEntry as Record<string, unknown>;
      const parsed = listEntryInputSchema.safeParse(e);
      if (parsed.success && !seenKeys.has(parsed.data.entryKey)) {
        seenKeys.add(parsed.data.entryKey);
        entries.push(parsed.data);
        continue;
      }
      // Salvage legacy v1 entry: { igdbId, igdbData }
      const igdbIdNum = Number(e.igdbId);
      if (Number.isInteger(igdbIdNum) && igdbIdNum > 0) {
        const entryKey = `igdb:${igdbIdNum}`;
        if (seenKeys.has(entryKey)) continue;
        seenKeys.add(entryKey);
        const rawD = (e.igdbData && typeof e.igdbData === "object"
          ? e.igdbData
          : {}) as Record<string, unknown>;
        const igName =
          typeof rawD.name === "string" && rawD.name.trim()
            ? rawD.name.trim().slice(0, 300)
            : `IGDB #${igdbIdNum}`;
        const cover_url = sanitizeOptionalUrl(
          typeof rawD.cover_url === "string" ? rawD.cover_url : null,
        );
        entries.push({
          entryKey,
          source: "igdb",
          igdbId: igdbIdNum,
          igdbData: {
            id: igdbIdNum,
            name: igName,
            cover_url,
            summary: typeof rawD.summary === "string" ? rawD.summary.slice(0, 10000) : null,
            genres: Array.isArray(rawD.genres)
              ? rawD.genres.filter((x): x is string => typeof x === "string").slice(0, 20)
              : [],
            rating:
              typeof rawD.rating === "number" && Number.isFinite(rawD.rating)
                ? Math.round(rawD.rating)
                : null,
            year:
              typeof rawD.year === "number" && Number.isInteger(rawD.year)
                ? rawD.year
                : null,
            developer:
              typeof rawD.developer === "string" ? rawD.developer.slice(0, 200) : null,
            platforms: Array.isArray(rawD.platforms)
              ? rawD.platforms.filter((x): x is string => typeof x === "string").slice(0, 30)
              : [],
            screenshots: [],
          },
          title: igName,
          coverUrl: cover_url,
          addedAt: now,
        });
      }
    }
  }

  return {
    id,
    name,
    description,
    color,
    entries,
    createdAt,
    updatedAt: now,
    version: 1,
  };
}

export function defaultUserMeta(): UserMeta {
  return {
    seeded: false,
    annualGoal: 0,
    annualGoalYear: new Date().getFullYear(),
    theme: "dark",
    migratedFromLocalAt: null,
  };
}
