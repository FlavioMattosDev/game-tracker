import type { Config, Context } from "@netlify/functions";
import type { BootstrapResponse, UserMeta } from "../../src/types/models.ts";
import { requireUser } from "../lib/auth.mts";
import {
  fetchUserLists,
  fetchUserMeta,
  fetchUserTags,
  getDb,
  rowToGame,
  rowToUserMeta,
  type GameRow,
  type UserMetaRow,
} from "../lib/db.mts";
import {
  errorResponse,
  extractErrorMessage,
  jsonResponse,
  methodNotAllowed,
  readJsonBody,
} from "../lib/http.mts";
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
    const db = getDb();

    if (isMetaPath) {
      if (req.method === "GET") {
        const meta = await fetchUserMeta(db, user.id);
        return jsonResponse({ meta });
      }
      if (req.method !== "PATCH" && req.method !== "PUT") {
        return methodNotAllowed(["GET", "PATCH", "PUT"]);
      }

      const body = await readJsonBody(req, 32 * 1024);
      if (!body.ok) return body.response;

      const parsed = userMetaPatchSchema.safeParse(body.data);
      if (!parsed.success) {
        return errorResponse("Dados de preferências inválidos.", 400, "VALIDATION_ERROR", parsed.error.flatten());
      }

      const current = await fetchUserMeta(db, user.id);
      const next: UserMeta = {
        seeded: parsed.data.seeded ?? current.seeded,
        annualGoal: parsed.data.annualGoal ?? current.annualGoal,
        annualGoalYear: parsed.data.annualGoalYear ?? current.annualGoalYear ?? new Date().getFullYear(),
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
      const now = Date.now();

      const [saved] = await db.sql<UserMetaRow>`
        INSERT INTO user_meta (
          user_id, seeded, annual_goal, annual_goal_year, theme, migrated_from_local_at, passport_name, updated_at
        )
        VALUES (
          ${user.id},
          ${next.seeded},
          ${next.annualGoal},
          ${next.annualGoalYear ?? null},
          ${next.theme},
          ${next.migratedFromLocalAt},
          ${next.passportName ?? null},
          ${now}
        )
        ON CONFLICT (user_id) DO UPDATE SET
          seeded = EXCLUDED.seeded,
          annual_goal = EXCLUDED.annual_goal,
          annual_goal_year = EXCLUDED.annual_goal_year,
          theme = EXCLUDED.theme,
          migrated_from_local_at = EXCLUDED.migrated_from_local_at,
          passport_name = EXCLUDED.passport_name,
          updated_at = EXCLUDED.updated_at
        RETURNING user_id, seeded, annual_goal, annual_goal_year, theme, migrated_from_local_at, passport_name, updated_at
      `;

      return jsonResponse({ meta: rowToUserMeta(saved) });
    }

    // GET /api/bootstrap
    if (req.method !== "GET") {
      return methodNotAllowed(["GET"]);
    }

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

    const payload: BootstrapResponse = {
      user,
      games: gameRows.map(rowToGame),
      tags,
      lists,
      meta,
      igdbConfigured: isIgdbConfigured(),
    };

    return jsonResponse(payload);
  } catch (err) {
    console.error("[api/bootstrap] Error:", err);
    return errorResponse(
      "Erro interno ao acessar o banco de dados.",
      500,
      "DB_ERROR",
      extractErrorMessage(err),
    );
  }
};

export const config: Config = {
  path: ["/api/bootstrap", "/api/meta"],
};
