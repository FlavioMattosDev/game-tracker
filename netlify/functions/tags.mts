import type { Config, Context } from "@netlify/functions";
import { requireUser } from "../lib/auth.mts";
import { fetchUserTags, getDb } from "../lib/db.mts";
import {
  errorResponse,
  extractErrorMessage,
  jsonResponse,
  methodNotAllowed,
  readJsonBody,
} from "../lib/http.mts";
import { normalizeTagKey, tagCreateSchema } from "../lib/validation.mts";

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

  const rawParam = context.params?.name;

  try {
    const db = getDb();

    if (!rawParam) {
      if (req.method === "GET") {
        const tags = await fetchUserTags(db, user.id);
        return jsonResponse({ tags });
      }

      if (req.method === "POST") {
        const body = await readJsonBody(req, 16 * 1024);
        if (!body.ok) return body.response;

        const parsed = tagCreateSchema.safeParse(body.data);
        if (!parsed.success) {
          return errorResponse(
            "Nome de tag inválido.",
            400,
            "VALIDATION_ERROR",
            parsed.error.flatten(),
          );
        }

        const name = parsed.data.name;
        const nameLower = normalizeTagKey(name);
        const now = Date.now();

        const inserted = await db.sql<{ name: string }>`
          INSERT INTO user_tags (user_id, name, name_lower, created_at)
          VALUES (${user.id}, ${name}, ${nameLower}, ${now})
          ON CONFLICT (user_id, name_lower) DO NOTHING
          RETURNING name
        `;

        const tags = await fetchUserTags(db, user.id);
        return jsonResponse(
          {
            tag: inserted[0]?.name ?? name,
            created: inserted.length > 0,
            tags,
          },
          inserted.length > 0 ? 201 : 200,
        );
      }

      return methodNotAllowed(["GET", "POST"]);
    }

    if (req.method === "DELETE") {
      const name = safeDecode(rawParam).trim();
      const nameLower = normalizeTagKey(name);
      if (!nameLower) {
        return errorResponse("Nome de tag inválido.", 400, "VALIDATION_ERROR");
      }

      await db.sql`
        DELETE FROM user_tags
        WHERE user_id = ${user.id} AND name_lower = ${nameLower}
      `;

      const tags = await fetchUserTags(db, user.id);
      return jsonResponse({ ok: true, name, tags });
    }

    return methodNotAllowed(["DELETE"]);
  } catch (err) {
    console.error("[api/tags] Error:", err);
    return errorResponse(
      "Erro ao gerenciar tags.",
      500,
      "DB_ERROR",
      extractErrorMessage(err),
    );
  }
};

export const config: Config = {
  path: ["/api/tags", "/api/tags/:name"],
};
