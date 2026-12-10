import type { Config, Context } from "@netlify/functions";
import { requireUser } from "../lib/auth.mts";
import {
  fetchSingleList,
  fetchUserLists,
  getDb,
  type ListRow,
} from "../lib/db.mts";
import {
  conflictResponse,
  errorResponse,
  extractErrorMessage,
  jsonResponse,
  methodNotAllowed,
  readJsonBody,
} from "../lib/http.mts";
import {
  listCreateSchema,
  listEntryInputSchema,
  listUpdateSchema,
} from "../lib/validation.mts";

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export default async (req: Request, context: Context): Promise<Response> => {
  const auth = await requireUser(context);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const listId = context.params?.id?.trim();
  const rawEntryKey = context.params?.entryKey;
  const pathname = new URL(req.url).pathname;
  const isEntriesCollection = Boolean(listId && pathname.endsWith("/entries"));

  try {
    const db = getDb();

    // /api/lists
    if (!listId) {
      if (req.method === "GET") {
        const lists = await fetchUserLists(db, user.id);
        return jsonResponse({ lists });
      }

      if (req.method === "POST") {
        const body = await readJsonBody(req, 512 * 1024);
        if (!body.ok) return body.response;

        const parsed = listCreateSchema.safeParse(body.data);
        if (!parsed.success) {
          return errorResponse(
            "Dados da lista inválidos.",
            400,
            "VALIDATION_ERROR",
            parsed.error.flatten(),
          );
        }

        const data = parsed.data;
        const id = data.id || crypto.randomUUID();
        const now = Date.now();
        const createdAt = data.createdAt ?? now;

        const client = await db.pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(
            `INSERT INTO lists (user_id, id, name, description, color, version, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, 1, $6, $7)
             ON CONFLICT (user_id, id) DO UPDATE SET
               name = EXCLUDED.name,
               description = EXCLUDED.description,
               color = EXCLUDED.color,
               version = lists.version + 1,
               updated_at = EXCLUDED.updated_at`,
            [user.id, id, data.name, data.description, data.color, createdAt, now],
          );

          for (let i = 0; i < data.entries.length; i++) {
            const e = data.entries[i];
            await client.query(
              `INSERT INTO list_entries (
                user_id, list_id, entry_key, source, game_id, igdb_id, igdb_data, title, cover_url, position, added_at
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
               ON CONFLICT (user_id, list_id, entry_key) DO UPDATE SET
                 igdb_data = EXCLUDED.igdb_data,
                 title = EXCLUDED.title,
                 cover_url = EXCLUDED.cover_url`,
              [
                user.id,
                id,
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

          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        } finally {
          client.release();
        }

        const created = await fetchSingleList(db, user.id, id);
        return jsonResponse({ list: created }, 201);
      }

      return methodNotAllowed(["GET", "POST"]);
    }

    // /api/lists/:id/entries/:entryKey
    if (rawEntryKey !== undefined) {
      if (req.method !== "DELETE") {
        return methodNotAllowed(["DELETE"]);
      }

      const entryKey = safeDecode(rawEntryKey).trim();
      if (!entryKey) {
        return errorResponse("Chave de entrada inválida.", 400, "VALIDATION_ERROR");
      }

      const existing = await fetchSingleList(db, user.id, listId);
      if (!existing) {
        return errorResponse("Lista não encontrada.", 404, "NOT_FOUND");
      }

      await db.sql`
        DELETE FROM list_entries
        WHERE user_id = ${user.id} AND list_id = ${listId} AND entry_key = ${entryKey}
      `;
      await db.sql`
        UPDATE lists
        SET updated_at = ${Date.now()}, version = version + 1
        WHERE user_id = ${user.id} AND id = ${listId}
      `;

      const updated = await fetchSingleList(db, user.id, listId);
      return jsonResponse({ list: updated });
    }

    // /api/lists/:id/entries
    if (isEntriesCollection) {
      if (req.method !== "POST") {
        return methodNotAllowed(["POST"]);
      }

      const existing = await fetchSingleList(db, user.id, listId);
      if (!existing) {
        return errorResponse("Lista não encontrada.", 404, "NOT_FOUND");
      }

      const body = await readJsonBody(req, 128 * 1024);
      if (!body.ok) return body.response;

      const parsed = listEntryInputSchema.safeParse(body.data);
      if (!parsed.success) {
        return errorResponse(
          "Dados da entrada inválidos.",
          400,
          "VALIDATION_ERROR",
          parsed.error.flatten(),
        );
      }

      const e = parsed.data;
      const now = Date.now();
      const igdbJson = e.igdbData ? JSON.stringify(e.igdbData) : null;
      const nextPos = existing.entries.length;

      await db.sql`
        INSERT INTO list_entries (
          user_id, list_id, entry_key, source, game_id, igdb_id, igdb_data, title, cover_url, position, added_at
        )
        VALUES (
          ${user.id},
          ${listId},
          ${e.entryKey},
          ${e.source},
          ${e.gameId ?? null},
          ${e.igdbId ?? null},
          ${igdbJson}::jsonb,
          ${e.title ?? null},
          ${e.coverUrl ?? null},
          ${nextPos},
          ${e.addedAt ?? now}
        )
        ON CONFLICT (user_id, list_id, entry_key) DO UPDATE SET
          igdb_data = COALESCE(EXCLUDED.igdb_data, list_entries.igdb_data),
          title = COALESCE(EXCLUDED.title, list_entries.title),
          cover_url = COALESCE(EXCLUDED.cover_url, list_entries.cover_url)
      `;
      await db.sql`
        UPDATE lists
        SET updated_at = ${now}, version = version + 1
        WHERE user_id = ${user.id} AND id = ${listId}
      `;

      const updated = await fetchSingleList(db, user.id, listId);
      return jsonResponse({ list: updated });
    }

    // /api/lists/:id
    if (req.method === "GET") {
      const list = await fetchSingleList(db, user.id, listId);
      if (!list) return errorResponse("Lista não encontrada.", 404, "NOT_FOUND");
      return jsonResponse({ list });
    }

    if (req.method === "PUT" || req.method === "PATCH") {
      const body = await readJsonBody(req, 64 * 1024);
      if (!body.ok) return body.response;

      const parsed = listUpdateSchema.safeParse(body.data);
      if (!parsed.success) {
        return errorResponse(
          "Dados de atualização da lista inválidos.",
          400,
          "VALIDATION_ERROR",
          parsed.error.flatten(),
        );
      }

      const existing = await fetchSingleList(db, user.id, listId);
      if (!existing) return errorResponse("Lista não encontrada.", 404, "NOT_FOUND");

      const patch = parsed.data;
      if (patch.version !== undefined && patch.version !== existing.version) {
        return conflictResponse(existing);
      }

      const nextName = patch.name ?? existing.name;
      const nextDesc = patch.description ?? existing.description;
      const nextColor = patch.color ?? existing.color;
      const now = Date.now();

      const updatedRows =
        patch.version !== undefined
          ? await db.sql<ListRow>`
              UPDATE lists
              SET name = ${nextName},
                  description = ${nextDesc},
                  color = ${nextColor},
                  version = version + 1,
                  updated_at = ${now}
              WHERE user_id = ${user.id} AND id = ${listId} AND version = ${patch.version}
              RETURNING user_id, id, name, description, color, version, created_at, updated_at
            `
          : await db.sql<ListRow>`
              UPDATE lists
              SET name = ${nextName},
                  description = ${nextDesc},
                  color = ${nextColor},
                  version = version + 1,
                  updated_at = ${now}
              WHERE user_id = ${user.id} AND id = ${listId}
              RETURNING user_id, id, name, description, color, version, created_at, updated_at
            `;

      if (!updatedRows.length) {
        const latest = await fetchSingleList(db, user.id, listId);
        if (!latest) return errorResponse("Lista não encontrada.", 404, "NOT_FOUND");
        return conflictResponse(latest);
      }

      const updated = await fetchSingleList(db, user.id, listId);
      return jsonResponse({ list: updated });
    }

    if (req.method === "DELETE") {
      const deleted = await db.sql<{ id: string }>`
        DELETE FROM lists
        WHERE user_id = ${user.id} AND id = ${listId}
        RETURNING id
      `;
      if (!deleted.length) {
        return errorResponse("Lista não encontrada.", 404, "NOT_FOUND");
      }
      return jsonResponse({ ok: true, id: listId });
    }

    return methodNotAllowed(["GET", "PUT", "PATCH", "DELETE"]);
  } catch (err) {
    console.error("[api/lists] Error:", err);
    return errorResponse(
      "Erro ao gerenciar listas.",
      500,
      "DB_ERROR",
      extractErrorMessage(err),
    );
  }
};

export const config: Config = {
  path: [
    "/api/lists",
    "/api/lists/:id",
    "/api/lists/:id/entries",
    "/api/lists/:id/entries/:entryKey",
  ],
};
