import type { Config, Context } from "@netlify/functions";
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
    if (!rawParam) {
      if (req.method === "GET") {
        const { doc } = await readUserDoc(user.id);
        return jsonResponse({ tags: doc.tags });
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

        const outcome = await updateUserDoc(user.id, (doc) => {
          const existing = doc.tags.find((t) => normalizeTagKey(t) === nameLower);
          if (existing) {
            return {
              doc,
              result: { tag: existing, created: false, tags: doc.tags },
              write: false,
            };
          }
          doc.tags.push(name);
          return {
            doc,
            result: { tag: name, created: true, tags: [...doc.tags] },
          };
        });

        return jsonResponse(outcome, outcome.created ? 201 : 200);
      }

      return methodNotAllowed(["GET", "POST"]);
    }

    if (req.method === "DELETE") {
      const name = safeDecode(rawParam).trim();
      const nameLower = normalizeTagKey(name);
      if (!nameLower) {
        return errorResponse("Nome de tag inválido.", 400, "VALIDATION_ERROR");
      }

      const tags = await updateUserDoc(user.id, (doc) => {
        const before = doc.tags.length;
        doc.tags = doc.tags.filter((t) => normalizeTagKey(t) !== nameLower);
        let changed = doc.tags.length !== before;

        // Cascade removal of the deleted tag from all games
        const now = Date.now();
        for (const game of doc.games) {
          if (!game.tags?.length) continue;
          const remaining = game.tags.filter((t) => normalizeTagKey(t) !== nameLower);
          if (remaining.length !== game.tags.length) {
            game.tags = remaining.length ? remaining : undefined;
            game.updatedAt = now;
            game.version = (game.version ?? 1) + 1;
            changed = true;
          }
        }

        return { doc, result: [...doc.tags], write: changed };
      });

      return jsonResponse({ ok: true, name, tags });
    }

    return methodNotAllowed(["DELETE"]);
  } catch (err) {
    if (err instanceof StoreConcurrencyError) {
      return errorResponse(err.message, 409, "CONCURRENCY_RETRY_EXHAUSTED");
    }
    console.error("[api/tags] Error:", err);
    return errorResponse(
      "Erro ao gerenciar tags.",
      500,
      "STORAGE_ERROR",
      extractErrorMessage(err),
    );
  }
};

export const config: Config = {
  path: ["/api/tags", "/api/tags/:name"],
};
