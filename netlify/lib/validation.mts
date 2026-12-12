import { z } from "zod";
import type {
  Game,
  GameList,
  IgdbGame,
  ListEntry,
  NoteImage,
  Playthrough,
  UserMeta,
} from "../../src/types/models.ts";

export const GAME_STATUSES = [
  "playing",
  "completed",
  "wishlist",
  "paused",
  "dropped",
] as const;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const IGDB_IMAGE_ID_FROM_URL_RE = /images\.igdb\.com\/igdb\/image\/upload\/t_[a-z0-9_]+\/([a-zA-Z0-9_-]+)\.[a-z0-9]+/i;

export function isValidIsoDate(value: string): boolean {
  const m = ISO_DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function isSafeHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isAllowedNoteImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (trimmed.startsWith("/api/media?") && !trimmed.includes("..")) {
    return true;
  }
  return isSafeHttpsUrl(trimmed);
}

export function sanitizeOptionalUrl(
  url: string | null | undefined,
  requireHttps = false,
): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  const ok = requireHttps ? isSafeHttpsUrl(trimmed) : isSafeHttpUrl(trimmed);
  return ok ? trimmed : null;
}

export function extractImageIdFromIgdbUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = IGDB_IMAGE_ID_FROM_URL_RE.exec(url);
  return match?.[1] ?? null;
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

const safeHttpsUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((v) => v === "" || isSafeHttpsUrl(v), {
    message: "URL da capa deve usar protocolo https://",
  });

const optionalDateSchema = z
  .string()
  .trim()
  .refine((v) => v === "" || isValidIsoDate(v), {
    message: "Data inválida. Use uma data real no formato YYYY-MM-DD.",
  })
  .optional()
  .transform((v) => (v ? v : undefined));

const nullableDateSchema = z
  .string()
  .trim()
  .refine((v) => v === "" || isValidIsoDate(v), {
    message: "Data inválida. Use uma data real no formato YYYY-MM-DD.",
  })
  .nullable()
  .optional()
  .transform((v) => (v === undefined ? undefined : v ? v : null));

const timeToBeatSchema = z
  .object({
    hastily: z.number().min(0).max(10000).nullable().optional(),
    normally: z.number().min(0).max(10000).nullable().optional(),
    completely: z.number().min(0).max(10000).nullable().optional(),
  })
  .nullable()
  .optional();

const igdbWebsiteSchema = z.object({
  category: z.number().int().min(0).max(100),
  label: z.string().trim().min(1).max(60),
  url: z
    .string()
    .trim()
    .max(2048)
    .refine((v) => isSafeHttpUrl(v), { message: "URL de website inválida." }),
});

const igdbSimilarGameSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().trim().min(1).max(300),
  coverImageId: z.string().trim().max(120).nullable().default(null),
  cover_url: safeUrlSchema.nullable().optional().transform((v) => (v ? v : null)),
  year: z.number().int().min(1950).max(2100).nullable().optional(),
  rating: z.number().min(0).max(100).nullable().optional(),
});

const igdbReleasePlatformDateSchema = z.object({
  platform: z.string().trim().min(1).max(100),
  date: z
    .string()
    .trim()
    .refine((v) => isValidIsoDate(v), { message: "Data de lançamento inválida." })
    .nullable(),
  human: z.string().trim().max(80).nullable(),
  timestamp: z.number().int().nullable(),
});

const stringList = (maxItem: number, maxLen: number) =>
  z.array(z.string().trim().min(1).max(maxItem)).max(maxLen).optional();

export const igdbGameSchema: z.ZodType<IgdbGame> = z
  .object({
    id: z.number().int().positive(),
    name: z.string().trim().min(1).max(300),
    slug: z.string().trim().max(200).nullable().optional(),
    gameType: z.string().trim().max(60).nullable().optional(),
    gameTypeId: z.number().int().min(0).max(100).nullable().optional(),
    coverImageId: z.string().trim().max(120).nullable().optional(),
    cover_url: safeUrlSchema.nullable().optional().transform((v) => (v ? v : null)),
    artworkImageIds: stringList(120, 20),
    screenshotImageIds: stringList(120, 20),
    screenshots: z.array(z.string().trim().min(1).max(120)).max(20).optional().default([]),
    summary: z.string().max(10000).nullable().optional().transform((v) => v ?? null),
    genres: z.array(z.string().trim().min(1).max(80)).max(20).optional().default([]),
    themes: stringList(80, 20),
    gameModes: stringList(80, 15),
    rating: z
      .number()
      .min(0)
      .max(100)
      .nullable()
      .optional()
      .transform((v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null)),
    aggregatedRating: z
      .number()
      .min(0)
      .max(100)
      .nullable()
      .optional()
      .transform((v) =>
        v === undefined ? undefined : typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null,
      ),
    totalRating: z
      .number()
      .min(0)
      .max(100)
      .nullable()
      .optional()
      .transform((v) =>
        v === undefined ? undefined : typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null,
      ),
    hypes: z.number().int().min(0).max(10_000_000).nullable().optional(),
    year: z
      .number()
      .int()
      .min(1950)
      .max(2100)
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    releaseDate: z
      .string()
      .trim()
      .refine((v) => v === "" || isValidIsoDate(v), {
        message: "releaseDate inválida.",
      })
      .nullable()
      .optional()
      .transform((v) => (v === undefined ? undefined : v ? v : null)),
    releaseDateHuman: z.string().trim().max(80).nullable().optional(),
    developer: z.string().trim().max(200).nullable().optional().transform((v) => (v ? v : null)),
    developers: stringList(200, 15),
    publishers: stringList(200, 15),
    platforms: z.array(z.string().trim().min(1).max(100)).max(50).optional().default([]),
    timeToBeat: timeToBeatSchema,
    franchises: stringList(160, 15),
    collections: stringList(160, 15),
    similarGames: z.array(igdbSimilarGameSchema).max(20).optional(),
    websites: z.array(igdbWebsiteSchema).max(20).optional(),
    youtubeVideoIds: stringList(64, 10),
    platformReleases: z.array(igdbReleasePlatformDateSchema).max(50).optional(),
    syncedAt: z.number().int().positive().optional(),
    artworkSchemaVersion: z.number().int().positive().max(100).optional(),
  })
  .transform((val): IgdbGame => {
    const coverImageId = val.coverImageId || extractImageIdFromIgdbUrl(val.cover_url);
    const mergedScreenshots =
      val.screenshotImageIds?.length
        ? val.screenshotImageIds
        : val.screenshots;
    const developers =
      val.developers?.length
        ? val.developers
        : val.developer
          ? [val.developer]
          : undefined;
    return {
      ...val,
      coverImageId: coverImageId ?? null,
      screenshots: mergedScreenshots,
      screenshotImageIds: mergedScreenshots.length ? mergedScreenshots : val.screenshotImageIds,
      developer: val.developer ?? developers?.[0] ?? null,
      developers,
    };
  });

export const playthroughSchema: z.ZodType<Playthrough> = z
  .object({
    id: z.string().trim().min(1).max(100),
    platform: z.string().trim().max(80).optional().default(""),
    status: z.enum(GAME_STATUSES).optional().default("playing"),
    hours: z.number().min(0).max(100000).optional().default(0),
    dateStart: optionalDateSchema,
    dateEnd: optionalDateSchema,
    notes: z
      .string()
      .max(10000)
      .optional()
      .transform((v) => {
        const clean = v?.trim();
        return clean ? clean : undefined;
      }),
    createdAt: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .default(() => new Date().toISOString()),
  })
  .refine(
    (data) => !(data.dateStart && data.dateEnd && data.dateEnd < data.dateStart),
    {
      message: "Data de fim da jogada não pode ser anterior à data de início.",
      path: ["dateEnd"],
    },
  );

export const noteImageSchema: z.ZodType<NoteImage> = z.object({
  id: z.string().trim().min(1).max(100),
  url: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine((v) => isAllowedNoteImageUrl(v), {
      message: "URL do print deve ser /api/media?... ou https://",
    }),
  caption: z
    .string()
    .max(200)
    .optional()
    .transform((v) => {
      const clean = v?.trim();
      return clean ? clean : undefined;
    }),
  width: z.number().int().positive().max(16000).optional(),
  height: z.number().int().positive().max(16000).optional(),
  sizeBytes: z.number().int().positive().max(2 * 1024 * 1024).optional(),
  createdAt: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .default(() => new Date().toISOString()),
});

export const bannerUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((v) => v === "" || isAllowedNoteImageUrl(v), {
    message: "URL do banner deve ser /api/media?... ou https://",
});

export const gameCreateSchema = z
  .object({
    id: z.string().trim().min(1).max(100).optional(),
    title: z.string().trim().min(1, "Título é obrigatório").max(200),
    platform: z.string().trim().max(80).optional().default(""),
    status: z.enum(GAME_STATUSES).optional().default("playing"),
    rating: z.number().int().min(0).max(5).optional().default(0),
    hours: z.number().min(0).max(100000).optional().default(0),
    colorIdx: z.number().int().min(0).max(7).optional(),
    notes: z.string().max(10000).optional().default(""),
    tags: z.array(z.string().max(40)).max(30).optional().transform(dedupeTags),
    dateStart: optionalDateSchema,
    dateEnd: optionalDateSchema,
    coverUrl: safeHttpsUrlSchema.optional().transform((v) => (v ? v : undefined)),
    igdb: igdbGameSchema.nullable().optional().transform((v) => v ?? undefined),
    playthroughs: z.array(playthroughSchema).max(100).optional(),
    noteImages: z.array(noteImageSchema).max(12).optional(),
    bannerUrl: bannerUrlSchema.optional().transform((v) => (v ? v : undefined)),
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
    notes: z.string().max(10000).nullable().optional(),
    tags: z
      .array(z.string().max(40))
      .max(30)
      .nullable()
      .optional()
      .transform((v) => (v === undefined ? undefined : v === null ? null : dedupeTags(v))),
    dateStart: nullableDateSchema,
    dateEnd: nullableDateSchema,
    coverUrl: safeHttpsUrlSchema
      .nullable()
      .optional()
      .transform((v) => (v === undefined ? undefined : v ? v : null)),
    igdb: igdbGameSchema.nullable().optional(),
    playthroughs: z.array(playthroughSchema).max(100).nullable().optional(),
    noteImages: z.array(noteImageSchema).max(12).nullable().optional(),
    bannerUrl: bannerUrlSchema
      .nullable()
      .optional()
      .transform((v) => (v === undefined ? undefined : v ? v : null)),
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
  name: z.string().trim().min(1, "Nome da lista é obrigatório").max(80),
  description: z.string().trim().max(240).optional().default(""),
  color: z
    .string()
    .trim()
    .regex(HEX_COLOR_RE, "Cor inválida")
    .optional()
    .default("#10B981"),
  entries: z.array(listEntryInputSchema).max(500).optional().default([]),
  createdAt: z.number().int().positive().optional(),
});

export const listUpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(240).optional(),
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
    limit: z.number().int().min(1).max(20).optional().default(12),
  }),
  z.object({
    action: z.literal("details"),
    igdbId: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("batchRefresh"),
    igdbIds: z
      .array(z.number().int().positive())
      .min(1)
      .max(500)
      .transform((ids) => Array.from(new Set(ids))),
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

function sanitizeImportedPlaythroughs(raw: unknown): Playthrough[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: Playthrough[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    const id =
      typeof p.id === "string" && p.id.trim()
        ? p.id.trim().slice(0, 100)
        : crypto.randomUUID();
    if (seen.has(id)) continue;
    seen.add(id);

    const statusRaw = typeof p.status === "string" ? p.status : "playing";
    const status = (GAME_STATUSES as readonly string[]).includes(statusRaw)
      ? (statusRaw as Game["status"])
      : "playing";

    const hoursNum = Number(p.hours);
    const hours = Number.isFinite(hoursNum)
      ? Math.max(0, Math.min(100000, hoursNum))
      : 0;

    const dateStart =
      typeof p.dateStart === "string" && isValidIsoDate(p.dateStart.trim())
        ? p.dateStart.trim()
        : undefined;
    let dateEnd =
      typeof p.dateEnd === "string" && isValidIsoDate(p.dateEnd.trim())
        ? p.dateEnd.trim()
        : undefined;
    if (dateStart && dateEnd && dateEnd < dateStart) {
      dateEnd = undefined;
    }

    const notes =
      typeof p.notes === "string" && p.notes.trim()
        ? p.notes.trim().slice(0, 10000)
        : undefined;

    const createdAt =
      typeof p.createdAt === "string" && p.createdAt.trim()
        ? p.createdAt.trim().slice(0, 64)
        : new Date().toISOString();

    out.push({
      id,
      platform: typeof p.platform === "string" ? p.platform.trim().slice(0, 80) : "",
      status,
      hours,
      dateStart,
      dateEnd,
      notes,
      createdAt,
    });
    if (out.length >= 100) break;
  }
  return out.length ? out : undefined;
}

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
    : undefined;

  const dateStart =
    typeof g.dateStart === "string" && isValidIsoDate(g.dateStart.trim())
      ? g.dateStart.trim()
      : undefined;
  let dateEnd =
    typeof g.dateEnd === "string" && isValidIsoDate(g.dateEnd.trim())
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
        const cover_url = sanitizeOptionalUrl(
          typeof rawIg.cover_url === "string" ? rawIg.cover_url : null,
        );
        const coverImageId =
          typeof rawIg.coverImageId === "string" && rawIg.coverImageId.trim()
            ? rawIg.coverImageId.trim().slice(0, 120)
            : extractImageIdFromIgdbUrl(cover_url);
        const screenshots = Array.isArray(rawIg.screenshots)
          ? rawIg.screenshots
              .filter((x): x is string => typeof x === "string" && !!x.trim())
              .map((x) => x.trim().slice(0, 120))
              .slice(0, 20)
          : [];
        igdb = {
          id: igId,
          name:
            typeof rawIg.name === "string" && rawIg.name.trim()
              ? rawIg.name.trim().slice(0, 300)
              : title,
          coverImageId: coverImageId ?? null,
          cover_url,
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
                .slice(0, 50)
            : [],
          screenshots,
          screenshotImageIds: screenshots.length ? screenshots : undefined,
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

  // Require https:// for coverUrl
  const coverUrl =
    typeof g.coverUrl === "string"
      ? sanitizeOptionalUrl(g.coverUrl, true) ?? undefined
      : undefined;

  const tags = Array.isArray(g.tags)
    ? dedupeTags(g.tags.filter((t): t is string => typeof t === "string"))
    : [];

  const playthroughs = sanitizeImportedPlaythroughs(g.playthroughs);

  let noteImages: NoteImage[] | undefined;
  if (Array.isArray(g.noteImages) && g.noteImages.length > 0) {
    const validImgs: NoteImage[] = [];
    const seenImgIds = new Set<string>();
    for (const rawImg of g.noteImages) {
      const parsedImg = noteImageSchema.safeParse(rawImg);
      if (parsedImg.success && !seenImgIds.has(parsedImg.data.id)) {
        seenImgIds.add(parsedImg.data.id);
        validImgs.push(parsedImg.data);
        if (validImgs.length >= 12) break;
      }
    }
    if (validImgs.length) noteImages = validImgs;
  }

  const bannerUrl =
    typeof g.bannerUrl === "string" && isAllowedNoteImageUrl(g.bannerUrl.trim())
      ? g.bannerUrl.trim()
      : undefined;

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
    playthroughs,
    noteImages,
    bannerUrl,
    createdAt,
    updatedAt: now,
    version: 1,
  };
}

/** Lenient sanitizer for legacy v1/v2 backup list items. */
export function sanitizeImportedList(raw: unknown): GameList | null {
  if (!raw || typeof raw !== "object") return null;
  const l = raw as Record<string, unknown>;
  const name = typeof l.name === "string" ? l.name.trim().slice(0, 80) : "";
  if (!name) return null;

  const now = Date.now();
  const id =
    typeof l.id === "string" && l.id.trim()
      ? l.id.trim().slice(0, 100)
      : crypto.randomUUID();
  const description =
    typeof l.description === "string" ? l.description.trim().slice(0, 240) : "";
  const color =
    typeof l.color === "string" && HEX_COLOR_RE.test(l.color.trim())
      ? l.color.trim()
      : "#10B981";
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
            coverImageId: extractImageIdFromIgdbUrl(cover_url),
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
              ? rawD.platforms.filter((x): x is string => typeof x === "string").slice(0, 50)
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
