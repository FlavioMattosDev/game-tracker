import type { Config, Context } from "@netlify/functions";
import type { BootstrapResponse, UserMeta } from "../../src/types/models.ts";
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
import { userMetaPatchSchema } from "../lib/validation.mts";

function isIgdbConfigured(): boolean {
  const id =
    typeof Netlify !== "undefined" && Netlify?.env
      ? Netlify.env.get("TWITCH_CLIENT_ID")
      : process.env.TWITCH_CLIENT_ID;
  const secret =
    typeof Netlify !== "undefined" && Netlify?.env
      ? Netlify.env.get("TWITCH_CLIENT_SECRET")
      : process.env.TWITCH_CLIENT_SECRET;
  return Boolean(id?.trim() && secret?.trim());
}

export default async (req: Request, context: Context): Promise<Response> => {
  const url = new URL(req.url);
  const isMetaPath = url.pathname === "/api/meta";

  const auth = await requireUser(context);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  try {
    if (isMetaPath) {
      if (req.method === "GET") {
        const { doc } = await readUserDoc(user.id);
        return jsonResponse({ meta: doc.meta });
      }
      if (req.method !== "PATCH" && req.method !== "PUT") {
        return methodNotAllowed(["GET", "PATCH", "PUT"]);
      }

      const body = await readJsonBody(req, 32 * 1024);
      if (!body.ok) return body.response;

      const parsed = userMetaPatchSchema.safeParse(body.data);
      if (!parsed.success) {
        return errorResponse(
          "Dados de preferências inválidos.",
          400,
          "VALIDATION_ERROR",
          parsed.error.flatten(),
        );
      }

      const savedMeta = await updateUserDoc(user.id, (doc) => {
        const current = doc.meta;
        const next: UserMeta = {
          seeded: parsed.data.seeded ?? current.seeded,
          annualGoal: parsed.data.annualGoal ?? current.annualGoal,
          annualGoalYear:
            parsed.data.annualGoalYear ??
            current.annualGoalYear ??
            new Date().getFullYear(),
          theme: parsed.data.theme ?? current.theme,
          migratedFromLocalAt:
            parsed.data.migratedFromLocalAt !== undefined
              ? parsed.data.migratedFromLocalAt
              : current.migratedFromLocalAt,
          passportName:
            parsed.data.passportName !== undefined
              ? parsed.data.passportName || undefined
              : current.passportName,
        };
        doc.meta = next;
        return { doc, result: next };
      });

      return jsonResponse({ meta: savedMeta });
    }

    // GET /api/bootstrap
    if (req.method !== "GET") {
      return methodNotAllowed(["GET"]);
    }

    const { doc } = await readUserDoc(user.id);
    const sortedGames = [...doc.games].sort((a, b) => b.createdAt - a.createdAt);
    const sortedLists = [...doc.lists].sort((a, b) => b.createdAt - a.createdAt);

    const payload: BootstrapResponse = {
      user,
      games: sortedGames,
      tags: doc.tags,
      lists: sortedLists,
      meta: doc.meta,
      igdbConfigured: isIgdbConfigured(),
    };

    return jsonResponse(payload);
  } catch (err) {
    if (err instanceof StoreConcurrencyError) {
      return errorResponse(err.message, 409, "CONCURRENCY_RETRY_EXHAUSTED");
    }
    console.error("[api/bootstrap] Error:", err);
    return errorResponse(
      "Erro interno ao acessar o armazenamento.",
      500,
      "STORAGE_ERROR",
      extractErrorMessage(err),
    );
  }
};

export const config: Config = {
  path: ["/api/bootstrap", "/api/meta"],
};
