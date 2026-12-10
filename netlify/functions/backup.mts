import type { Config, Context } from "@netlify/functions";
import type { BackupImportResponse, BackupPayloadV2 } from "../../src/types/models.ts";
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

    // Deduplicate imported games by id
    const importedGameMap = new Map(cleanGames.map((g) => [g.id, g]));
    const uniqueGames = [...importedGameMap.values()];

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
        // Merge games by id
        const gameMap = new Map(doc.games.map((g) => [g.id, g]));
        for (const g of uniqueGames) {
          const prev = gameMap.get(g.id);
          gameMap.set(g.id, {
            ...g,
            updatedAt: now,
            version: prev ? (prev.version ?? 1) + 1 : 1,
          });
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
