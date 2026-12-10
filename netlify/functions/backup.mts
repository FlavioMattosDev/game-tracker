import type { Config, Context } from "@netlify/functions";
import type { BackupImportResponse, BackupPayloadV2 } from "../../src/types/models.ts";
import { requireUser } from "../lib/auth.mts";
import {
  fetchUserLists,
  fetchUserMeta,
  fetchUserTags,
  getDb,
  rowToGame,
  type GameRow,
} from "../lib/db.mts";
import {
  errorResponse,
  extractErrorMessage,
  jsonResponse,
  methodNotAllowed,
  readJsonBody,
} from "../lib/http.mts";
import {
  backupImportSchema,
  dedupeTags,
  normalizeTagKey,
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
    const db = getDb();

    if (!isImportPath) {
      if (req.method !== "GET") return methodNotAllowed(["GET"]);

      const [gameRows, tags, lists, meta] = await Promise.all([
        db.sql<GameRow>`
          SELECT user_id, id, title, platform, status, rating, hours, color_idx, notes,
                 tags, date_start, date_end, cover_url, igdb, version, created_at, updated_at
          FROM games
          WHERE user_id = ${user.id}
          ORDER BY created_at DESC
        `,
        fetchUserTags(db, user.id),
        fetchUserLists(db, user.id),
        fetchUserMeta(db, user.id),
      ]);

      const payload: BackupPayloadV2 = {
        version: 2,
        exportedAt: new Date().toISOString(),
        games: gameRows.map(rowToGame),
        tags,
        lists,
        meta,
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

    // Deduplicate games by id (latest entry wins)
    const gameMap = new Map(cleanGames.map((g) => [g.id, g]));
    const uniqueGames = [...gameMap.values()];

    const allTagCandidates = [
      ...parsed.data.tags,
      ...uniqueGames.flatMap((g) => g.tags ?? []),
    ];
    const cleanTags = dedupeTags(allTagCandidates);

    const cleanLists = parsed.data.lists
      .map(sanitizeImportedList)
      .filter((l): l is NonNullable<typeof l> => l !== null);
    const listMap = new Map(cleanLists.map((l) => [l.id, l]));
    const uniqueLists = [...listMap.values()];

    const now = Date.now();
    const client = await db.pool.connect();

    try {
      await client.query("BEGIN");

      if (mode === "replace") {
        await client.query("DELETE FROM list_entries WHERE user_id = $1", [user.id]);
        await client.query("DELETE FROM lists WHERE user_id = $1", [user.id]);
        await client.query("DELETE FROM games WHERE user_id = $1", [user.id]);
        await client.query("DELETE FROM user_tags WHERE user_id = $1", [user.id]);
      }

      for (const g of uniqueGames) {
        await client.query(
          `INSERT INTO games (
            user_id, id, title, platform, status, rating, hours, color_idx, notes,
            tags, date_start, date_end, cover_url, igdb, version, created_at, updated_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14::jsonb, 1, $15, $16)
          ON CONFLICT (user_id, id) DO UPDATE SET
            title = EXCLUDED.title,
            platform = EXCLUDED.platform,
            status = EXCLUDED.status,
            rating = EXCLUDED.rating,
            hours = EXCLUDED.hours,
            color_idx = EXCLUDED.color_idx,
            notes = EXCLUDED.notes,
            tags = EXCLUDED.tags,
            date_start = EXCLUDED.date_start,
            date_end = EXCLUDED.date_end,
            cover_url = EXCLUDED.cover_url,
            igdb = EXCLUDED.igdb,
            version = games.version + 1,
            updated_at = EXCLUDED.updated_at`,
          [
            user.id,
            g.id,
            g.title,
            g.platform,
            g.status,
            g.rating,
            g.hours,
            g.colorIdx,
            g.notes,
            JSON.stringify(g.tags ?? []),
            g.dateStart ?? null,
            g.dateEnd ?? null,
            g.coverUrl ?? null,
            g.igdb ? JSON.stringify(g.igdb) : null,
            g.createdAt,
            now,
          ],
        );
      }

      for (let i = 0; i < cleanTags.length; i++) {
        const tag = cleanTags[i];
        const key = normalizeTagKey(tag);
        if (!key) continue;
        await client.query(
          `INSERT INTO user_tags (user_id, name, name_lower, created_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id, name_lower) DO NOTHING`,
          [user.id, tag, key, now + i],
        );
      }

      for (const l of uniqueLists) {
        await client.query(
          `INSERT INTO lists (user_id, id, name, description, color, version, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, 1, $6, $7)
           ON CONFLICT (user_id, id) DO UPDATE SET
             name = EXCLUDED.name,
             description = EXCLUDED.description,
             color = EXCLUDED.color,
             version = lists.version + 1,
             updated_at = EXCLUDED.updated_at`,
          [user.id, l.id, l.name, l.description, l.color, l.createdAt, now],
        );

        for (let i = 0; i < l.entries.length; i++) {
          const e = l.entries[i];
          await client.query(
            `INSERT INTO list_entries (
              user_id, list_id, entry_key, source, game_id, igdb_id, igdb_data, title, cover_url, position, added_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
            ON CONFLICT (user_id, list_id, entry_key) DO UPDATE SET
              igdb_data = COALESCE(EXCLUDED.igdb_data, list_entries.igdb_data),
              title = COALESCE(EXCLUDED.title, list_entries.title),
              cover_url = COALESCE(EXCLUDED.cover_url, list_entries.cover_url)`,
            [
              user.id,
              l.id,
              e.entryKey,
              e.source,
              e.gameId ?? null,
              e.igdbId ?? null,
              e.igdbData ? JSON.stringify(e.igdbData) : null,
              e.title ?? null,
              e.coverUrl ?? null,
              i,
              e.addedAt ?? now,
            ],
          );
        }
      }

      // Mark user as seeded (and record migration timestamp if provided)
      await client.query(
        `INSERT INTO user_meta (
          user_id, seeded, annual_goal, annual_goal_year, theme, migrated_from_local_at, passport_name, updated_at
        )
        VALUES ($1, TRUE, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (user_id) DO UPDATE SET
          seeded = TRUE,
          annual_goal = COALESCE($8, user_meta.annual_goal),
          annual_goal_year = COALESCE($9, user_meta.annual_goal_year),
          theme = COALESCE($10, user_meta.theme),
          migrated_from_local_at = COALESCE($11, user_meta.migrated_from_local_at),
          passport_name = COALESCE($12, user_meta.passport_name),
          updated_at = EXCLUDED.updated_at`,
        [
          user.id,
          meta?.annualGoal ?? 0,
          meta?.annualGoalYear ?? new Date().getFullYear(),
          meta?.theme ?? "dark",
          meta?.migratedFromLocalAt ?? null,
          meta?.passportName ?? null,
          now,
          meta?.annualGoal ?? null,
          meta?.annualGoalYear ?? null,
          meta?.theme ?? null,
          meta?.migratedFromLocalAt ?? null,
          meta?.passportName ?? null,
        ],
      );

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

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
    console.error("[api/backup] Error:", err);
    return errorResponse(
      "Erro ao processar backup.",
      500,
      "DB_ERROR",
      extractErrorMessage(err),
    );
  }
};

export const config: Config = {
  path: ["/api/backup", "/api/backup/import"],
};
