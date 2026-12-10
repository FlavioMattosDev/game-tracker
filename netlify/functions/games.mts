import type { Config, Context } from "@netlify/functions";
import { requireUser } from "../lib/auth.mts";
import { getDb, rowToGame, type GameRow } from "../lib/db.mts";
import {
  conflictResponse,
  errorResponse,
  extractErrorMessage,
  jsonResponse,
  methodNotAllowed,
  readJsonBody,
} from "../lib/http.mts";
import { gameCreateSchema, gameUpdateSchema } from "../lib/validation.mts";

export default async (req: Request, context: Context): Promise<Response> => {
  const auth = await requireUser(context);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const gameId = context.params?.id?.trim();

  try {
    const db = getDb();

    // Collection routes: /api/games
    if (!gameId) {
      if (req.method === "GET") {
        const rows = await db.sql<GameRow>`
          SELECT user_id, id, title, platform, status, rating, hours, color_idx, notes,
                 tags, date_start, date_end, cover_url, igdb, version, created_at, updated_at
          FROM games
          WHERE user_id = ${user.id}
          ORDER BY created_at DESC
        `;
        return jsonResponse({ games: rows.map(rowToGame) });
      }

      if (req.method === "POST") {
        const body = await readJsonBody(req, 256 * 1024);
        if (!body.ok) return body.response;

        const parsed = gameCreateSchema.safeParse(body.data);
        if (!parsed.success) {
          return errorResponse(
            "Dados do jogo inválidos.",
            400,
            "VALIDATION_ERROR",
            parsed.error.flatten(),
          );
        }

        const g = parsed.data;
        const id = g.id || crypto.randomUUID();
        const now = Date.now();
        const createdAt = g.createdAt ?? now;
        const tagsJson = JSON.stringify(g.tags ?? []);
        const igdbJson = g.igdb ? JSON.stringify(g.igdb) : null;

        const [inserted] = await db.sql<GameRow>`
          INSERT INTO games (
            user_id, id, title, platform, status, rating, hours, color_idx, notes,
            tags, date_start, date_end, cover_url, igdb, version, created_at, updated_at
          )
          VALUES (
            ${user.id},
            ${id},
            ${g.title},
            ${g.platform},
            ${g.status},
            ${g.rating},
            ${g.hours},
            ${g.colorIdx},
            ${g.notes},
            ${tagsJson}::jsonb,
            ${g.dateStart ?? null},
            ${g.dateEnd ?? null},
            ${g.coverUrl ?? null},
            ${igdbJson}::jsonb,
            1,
            ${createdAt},
            ${now}
          )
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
            updated_at = EXCLUDED.updated_at
          RETURNING user_id, id, title, platform, status, rating, hours, color_idx, notes,
                    tags, date_start, date_end, cover_url, igdb, version, created_at, updated_at
        `;

        return jsonResponse({ game: rowToGame(inserted) }, 201);
      }

      return methodNotAllowed(["GET", "POST"]);
    }

    // Item routes: /api/games/:id
    if (req.method === "GET") {
      const [row] = await db.sql<GameRow>`
        SELECT user_id, id, title, platform, status, rating, hours, color_idx, notes,
               tags, date_start, date_end, cover_url, igdb, version, created_at, updated_at
        FROM games
        WHERE user_id = ${user.id} AND id = ${gameId}
      `;
      if (!row) return errorResponse("Jogo não encontrado.", 404, "NOT_FOUND");
      return jsonResponse({ game: rowToGame(row) });
    }

    if (req.method === "PUT" || req.method === "PATCH") {
      const body = await readJsonBody(req, 256 * 1024);
      if (!body.ok) return body.response;

      const parsed = gameUpdateSchema.safeParse(body.data);
      if (!parsed.success) {
        return errorResponse(
          "Dados de atualização inválidos.",
          400,
          "VALIDATION_ERROR",
          parsed.error.flatten(),
        );
      }

      const [existingRow] = await db.sql<GameRow>`
        SELECT user_id, id, title, platform, status, rating, hours, color_idx, notes,
               tags, date_start, date_end, cover_url, igdb, version, created_at, updated_at
        FROM games
        WHERE user_id = ${user.id} AND id = ${gameId}
      `;
      if (!existingRow) {
        return errorResponse("Jogo não encontrado.", 404, "NOT_FOUND");
      }

      const existing = rowToGame(existingRow);
      const patch = parsed.data;
      const expectedVersion = patch.version;

      if (expectedVersion !== undefined && expectedVersion !== existing.version) {
        return conflictResponse(existing);
      }

      const nextDateStart =
        patch.dateStart !== undefined ? patch.dateStart || null : existing.dateStart ?? null;
      const nextDateEnd =
        patch.dateEnd !== undefined ? patch.dateEnd || null : existing.dateEnd ?? null;
      if (nextDateStart && nextDateEnd && nextDateEnd < nextDateStart) {
        return errorResponse(
          "Data de fim não pode ser anterior à data de início.",
          400,
          "VALIDATION_ERROR",
        );
      }

      const nextTitle = patch.title ?? existing.title;
      const nextPlatform = patch.platform ?? existing.platform;
      const nextStatus = patch.status ?? existing.status;
      const nextRating = patch.rating ?? existing.rating;
      const nextHours = patch.hours ?? existing.hours;
      const nextColorIdx = patch.colorIdx ?? existing.colorIdx;
      const nextNotes = patch.notes ?? existing.notes;
      const nextTagsJson = JSON.stringify(
        patch.tags !== undefined ? patch.tags : existing.tags ?? [],
      );
      const nextCoverUrl =
        patch.coverUrl !== undefined ? patch.coverUrl || null : existing.coverUrl ?? null;
      const nextIgdbJson =
        patch.igdb !== undefined
          ? patch.igdb
            ? JSON.stringify(patch.igdb)
            : null
          : existing.igdb
            ? JSON.stringify(existing.igdb)
            : null;
      const now = Date.now();

      const updatedRows =
        expectedVersion !== undefined
          ? await db.sql<GameRow>`
              UPDATE games
              SET title = ${nextTitle},
                  platform = ${nextPlatform},
                  status = ${nextStatus},
                  rating = ${nextRating},
                  hours = ${nextHours},
                  color_idx = ${nextColorIdx},
                  notes = ${nextNotes},
                  tags = ${nextTagsJson}::jsonb,
                  date_start = ${nextDateStart},
                  date_end = ${nextDateEnd},
                  cover_url = ${nextCoverUrl},
                  igdb = ${nextIgdbJson}::jsonb,
                  version = version + 1,
                  updated_at = ${now}
              WHERE user_id = ${user.id} AND id = ${gameId} AND version = ${expectedVersion}
              RETURNING user_id, id, title, platform, status, rating, hours, color_idx, notes,
                        tags, date_start, date_end, cover_url, igdb, version, created_at, updated_at
            `
          : await db.sql<GameRow>`
              UPDATE games
              SET title = ${nextTitle},
                  platform = ${nextPlatform},
                  status = ${nextStatus},
                  rating = ${nextRating},
                  hours = ${nextHours},
                  color_idx = ${nextColorIdx},
                  notes = ${nextNotes},
                  tags = ${nextTagsJson}::jsonb,
                  date_start = ${nextDateStart},
                  date_end = ${nextDateEnd},
                  cover_url = ${nextCoverUrl},
                  igdb = ${nextIgdbJson}::jsonb,
                  version = version + 1,
                  updated_at = ${now}
              WHERE user_id = ${user.id} AND id = ${gameId}
              RETURNING user_id, id, title, platform, status, rating, hours, color_idx, notes,
                        tags, date_start, date_end, cover_url, igdb, version, created_at, updated_at
            `;

      if (!updatedRows.length) {
        const [latest] = await db.sql<GameRow>`
          SELECT user_id, id, title, platform, status, rating, hours, color_idx, notes,
                 tags, date_start, date_end, cover_url, igdb, version, created_at, updated_at
          FROM games
          WHERE user_id = ${user.id} AND id = ${gameId}
        `;
        if (!latest) return errorResponse("Jogo não encontrado.", 404, "NOT_FOUND");
        return conflictResponse(rowToGame(latest));
      }

      return jsonResponse({ game: rowToGame(updatedRows[0]) });
    }

    if (req.method === "DELETE") {
      const deleted = await db.sql<{ id: string }>`
        DELETE FROM games
        WHERE user_id = ${user.id} AND id = ${gameId}
        RETURNING id
      `;
      if (!deleted.length) {
        return errorResponse("Jogo não encontrado.", 404, "NOT_FOUND");
      }
      return jsonResponse({ ok: true, id: gameId });
    }

    return methodNotAllowed(["GET", "PUT", "PATCH", "DELETE"]);
  } catch (err) {
    console.error("[api/games] Error:", err);
    return errorResponse(
      "Erro ao salvar jogo no banco de dados.",
      500,
      "DB_ERROR",
      extractErrorMessage(err),
    );
  }
};

export const config: Config = {
  path: ["/api/games", "/api/games/:id"],
};
