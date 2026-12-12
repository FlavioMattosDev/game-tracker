import type { Config, Context } from "@netlify/functions";
import type {
  BackupImportResponse,
  BackupPayloadV2,
  Game,
  Playthrough,
} from "../../src/types/models.ts";
import { requireUser } from "../lib/auth.mts";
import {
  errorResponse,
  extractErrorMessage,
  jsonResponse,
  methodNotAllowed,
  readJsonBody,
} from "../lib/http.mts";
import {
  readUserDoc,
  StoreConcurrencyError,
  updateUserDoc,
} from "../lib/store.mts";
import {
  backupImportSchema,
  dedupeTags,
  sanitizeImportedGame,
  sanitizeImportedList,
} from "../lib/validation.mts";

// Keep below Netlify's 6 MB buffered function payload limit
const MAX_BACKUP_BYTES = 4.5 * 1024 * 1024;

function mergePlaythroughs(
  existing?: Playthrough[],
  incoming?: Playthrough[],
): Playthrough[] | undefined {
  if (!existing?.length && !incoming?.length) return undefined;
  const map = new Map<string, Playthrough>();
  for (const p of existing ?? []) map.set(p.id, p);
  for (const p of incoming ?? []) map.set(p.id, p);
  const merged = [...map.values()].slice(0, 100);
  return merged.length ? merged : undefined;
}

function deduplicateGames(games: Game[]): Game[] {
  const byId = new Map<string, Game>();
  const igdbToId = new Map<number, string>();

  for (const g of games) {
    const existingId =
      byId.has(g.id)
        ? g.id
        : g.igdb?.id !== undefined
          ? igdbToId.get(g.igdb.id)
          : undefined;

    if (existingId) {
      const prev = byId.get(existingId)!;
      const merged: Game = {
        ...prev,
        ...g,
        id: prev.id,
        igdb: g.igdb ?? prev.igdb,
        tags: dedupeTags([...(prev.tags ?? []), ...(g.tags ?? [])]),
        playthroughs: mergePlaythroughs(prev.playthroughs, g.playthroughs),
        createdAt: Math.min(prev.createdAt, g.createdAt),
      };
      if (!merged.tags?.length) merged.tags = undefined;
      byId.set(prev.id, merged);
      if (merged.igdb?.id !== undefined) {
        igdbToId.set(merged.igdb.id, merged.id);
      }
    } else {
      byId.set(g.id, g);
      if (g.igdb?.id !== undefined) {
        igdbToId.set(g.igdb.id, g.id);
      }
    }
  }

  return [...byId.values()];
}

export default async (req: Request, context: Context): Promise<Response> => {
  const auth = await requireUser(context);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const isImportPath = new URL(req.url).pathname === "/api/backup/import";

  try {
    if (!isImportPath) {
      if (req.method !== "GET") return methodNotAllowed(["GET"]);

      const { doc } = await readUserDoc(user.id);
      const payload: BackupPayloadV2 = {
        version: 2,
        exportedAt: new Date().toISOString(),
        games: [...doc.games].sort((a, b) => b.createdAt - a.createdAt),
        tags: doc.tags,
        lists: [...doc.lists].sort((a, b) => b.createdAt - a.createdAt),
        meta: doc.meta,
      };
      return jsonResponse(payload);
    }

    // POST /api/backup/import
    if (req.method !== "POST") return methodNotAllowed(["POST"]);

    const body = await readJsonBody(req, MAX_BACKUP_BYTES);
    if (!body.ok) return body.response;

    const parsed = backupImportSchema.safeParse(body.data);
    if (!parsed.success) {
      return errorResponse(
        "Formato de backup inválido.",
        400,
        "VALIDATION_ERROR",
        parsed.error.flatten(),
      );
    }

    const { mode, meta } = parsed.data;
    const cleanGames = parsed.data.games
      .map(sanitizeImportedGame)
      .filter((g): g is NonNullable<typeof g> => g !== null);

    // Deduplicate imported games by id AND igdb.id
    const uniqueGames = deduplicateGames(cleanGames);

    const allTagCandidates = [
      ...parsed.data.tags,
      ...uniqueGames.flatMap((g) => g.tags ?? []),
    ];
    const cleanTags = dedupeTags(allTagCandidates);

    const cleanLists = parsed.data.lists
      .map(sanitizeImportedList)
      .filter((l): l is NonNullable<typeof l> => l !== null);
    const importedListMap = new Map(cleanLists.map((l) => [l.id, l]));
    const uniqueLists = [...importedListMap.values()];

    const now = Date.now();

    await updateUserDoc(user.id, (doc) => {
      if (mode === "replace") {
        doc.games = uniqueGames.map((g) => ({ ...g, updatedAt: now, version: 1 }));
        doc.tags = cleanTags;
        doc.lists = uniqueLists.map((l) => ({ ...l, updatedAt: now, version: 1 }));
      } else {
        // Merge games by id AND igdb.id (preserving existing id & playthroughs)
        const gameMap = new Map<string, Game>();
        const igdbToId = new Map<number, string>();
        for (const existing of doc.games) {
          gameMap.set(existing.id, existing);
          if (existing.igdb?.id !== undefined) {
            igdbToId.set(existing.igdb.id, existing.id);
          }
        }

        for (const g of uniqueGames) {
          const matchedId =
            gameMap.has(g.id)
              ? g.id
              : g.igdb?.id !== undefined
                ? igdbToId.get(g.igdb.id)
                : undefined;

          if (matchedId) {
            const prev = gameMap.get(matchedId)!;
            const mergedTags = dedupeTags([...(prev.tags ?? []), ...(g.tags ?? [])]);
            const merged: Game = {
              ...prev,
              ...g,
              id: prev.id,
              igdb: g.igdb ?? prev.igdb,
              tags: mergedTags.length ? mergedTags : undefined,
              playthroughs: mergePlaythroughs(prev.playthroughs, g.playthroughs),
              createdAt: Math.min(prev.createdAt, g.createdAt),
              updatedAt: now,
              version: (prev.version ?? 1) + 1,
            };
            gameMap.set(prev.id, merged);
            if (merged.igdb?.id !== undefined) {
              igdbToId.set(merged.igdb.id, merged.id);
            }
          } else {
            const created: Game = {
              ...g,
              updatedAt: now,
              version: 1,
            };
            gameMap.set(created.id, created);
            if (created.igdb?.id !== undefined) {
              igdbToId.set(created.igdb.id, created.id);
            }
          }
        }
        doc.games = [...gameMap.values()].sort((a, b) => b.createdAt - a.createdAt);

        // Merge tags case/accent-insensitively
        doc.tags = dedupeTags([...doc.tags, ...cleanTags]);

        // Merge lists by id and list entries by entryKey
        const listMap = new Map(doc.lists.map((l) => [l.id, l]));
        for (const l of uniqueLists) {
          const prev = listMap.get(l.id);
          if (!prev) {
            listMap.set(l.id, { ...l, updatedAt: now, version: 1 });
          } else {
            const entryMap = new Map(prev.entries.map((e) => [e.entryKey, e]));
            for (const e of l.entries) {
              const prevEntry = entryMap.get(e.entryKey);
              entryMap.set(e.entryKey, {
                ...prevEntry,
                ...e,
                igdbData: e.igdbData ?? prevEntry?.igdbData,
                title: e.title ?? prevEntry?.title,
                coverUrl: e.coverUrl ?? prevEntry?.coverUrl,
              });
            }
            listMap.set(l.id, {
              ...prev,
              name: l.name,
              description: l.description,
              color: l.color,
              entries: [...entryMap.values()],
              updatedAt: now,
              version: (prev.version ?? 1) + 1,
            });
          }
        }
        doc.lists = [...listMap.values()].sort((a, b) => b.createdAt - a.createdAt);
      }

      // Mark user as seeded and apply optional meta fields
      doc.meta = {
        ...doc.meta,
        seeded: true,
        annualGoal: meta?.annualGoal ?? doc.meta.annualGoal,
        annualGoalYear: meta?.annualGoalYear ?? doc.meta.annualGoalYear,
        theme: meta?.theme ?? doc.meta.theme,
        migratedFromLocalAt:
          meta?.migratedFromLocalAt !== undefined
            ? meta.migratedFromLocalAt
            : doc.meta.migratedFromLocalAt,
        passportName:
          meta?.passportName !== undefined
            ? meta.passportName || undefined
            : doc.meta.passportName,
      };

      return { doc, result: true };
    });

    const res: BackupImportResponse = {
      ok: true,
      mode,
      counts: {
        games: uniqueGames.length,
        tags: cleanTags.length,
        lists: uniqueLists.length,
      },
    };
    return jsonResponse(res);
  } catch (err) {
    if (err instanceof StoreConcurrencyError) {
      return errorResponse(err.message, 409, "CONCURRENCY_RETRY_EXHAUSTED");
    }
    console.error("[api/backup] Error:", err);
    return errorResponse(
      "Erro ao processar backup.",
      500,
      "STORAGE_ERROR",
      extractErrorMessage(err),
    );
  }
};

export const config: Config = {
  path: ["/api/backup", "/api/backup/import"],
};
