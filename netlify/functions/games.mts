import type { Config, Context } from "@netlify/functions";
import type { Game } from "../../src/types/models.ts";
import { requireUser } from "../lib/auth.mts";
import {
  conflictResponse,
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
import { gameCreateSchema, gameUpdateSchema } from "../lib/validation.mts";

export default async (req: Request, context: Context): Promise<Response> => {
  const auth = await requireUser(context);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const gameId = context.params?.id?.trim();

  try {
    // Collection routes: /api/games
    if (!gameId) {
      if (req.method === "GET") {
        const { doc } = await readUserDoc(user.id);
        const games = [...doc.games].sort((a, b) => b.createdAt - a.createdAt);
        return jsonResponse({ games });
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

        const saved = await updateUserDoc(user.id, (doc) => {
          const existingIdx = doc.games.findIndex((x) => x.id === id);
          const prev = existingIdx >= 0 ? doc.games[existingIdx] : undefined;
          const record: Game = {
            id,
            title: g.title,
            platform: g.platform,
            status: g.status,
            rating: g.rating,
            hours: g.hours,
            colorIdx: g.colorIdx,
            notes: g.notes,
            tags: g.tags && g.tags.length ? g.tags : undefined,
            dateStart: g.dateStart,
            dateEnd: g.dateEnd,
            coverUrl: g.coverUrl,
            igdb: g.igdb,
            createdAt: prev?.createdAt ?? g.createdAt ?? now,
            updatedAt: now,
            version: prev ? (prev.version ?? 1) + 1 : 1,
          };

          if (existingIdx >= 0) {
            doc.games[existingIdx] = record;
          } else {
            doc.games.unshift(record);
          }
          return { doc, result: record };
        });

        return jsonResponse({ game: saved }, 201);
      }

      return methodNotAllowed(["GET", "POST"]);
    }

    // Item routes: /api/games/:id
    if (req.method === "GET") {
      const { doc } = await readUserDoc(user.id);
      const found = doc.games.find((x) => x.id === gameId);
      if (!found) return errorResponse("Jogo não encontrado.", 404, "NOT_FOUND");
      return jsonResponse({ game: found });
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

      const patch = parsed.data;
      type UpdateOutcome =
        | { kind: "ok"; game: Game }
        | { kind: "not_found" }
        | { kind: "conflict"; current: Game }
        | { kind: "invalid_dates" };

      const outcome = await updateUserDoc<UpdateOutcome>(user.id, (doc) => {
        const idx = doc.games.findIndex((x) => x.id === gameId);
        if (idx < 0) {
          return { doc, result: { kind: "not_found" }, write: false };
        }

        const existing = doc.games[idx];
        const currentVersion = existing.version ?? 1;
        if (patch.version !== undefined && patch.version !== currentVersion) {
          return {
            doc,
            result: { kind: "conflict", current: existing },
            write: false,
          };
        }

        const nextDateStart =
          patch.dateStart !== undefined
            ? patch.dateStart || undefined
            : existing.dateStart;
        const nextDateEnd =
          patch.dateEnd !== undefined
            ? patch.dateEnd || undefined
            : existing.dateEnd;
        if (nextDateStart && nextDateEnd && nextDateEnd < nextDateStart) {
          return { doc, result: { kind: "invalid_dates" }, write: false };
        }

        const nextTags =
          patch.tags !== undefined ? patch.tags : existing.tags ?? [];
        const updated: Game = {
          ...existing,
          title: patch.title ?? existing.title,
          platform: patch.platform ?? existing.platform,
          status: patch.status ?? existing.status,
          rating: patch.rating ?? existing.rating,
          hours: patch.hours ?? existing.hours,
          colorIdx: patch.colorIdx ?? existing.colorIdx,
          notes: patch.notes ?? existing.notes,
          tags: nextTags.length ? nextTags : undefined,
          dateStart: nextDateStart,
          dateEnd: nextDateEnd,
          coverUrl:
            patch.coverUrl !== undefined
              ? patch.coverUrl || undefined
              : existing.coverUrl,
          igdb:
            patch.igdb !== undefined
              ? patch.igdb ?? undefined
              : existing.igdb,
          updatedAt: Date.now(),
          version: currentVersion + 1,
        };

        doc.games[idx] = updated;
        return { doc, result: { kind: "ok", game: updated } };
      });

      if (outcome.kind === "not_found") {
        return errorResponse("Jogo não encontrado.", 404, "NOT_FOUND");
      }
      if (outcome.kind === "conflict") {
        return conflictResponse(outcome.current);
      }
      if (outcome.kind === "invalid_dates") {
        return errorResponse(
          "Data de fim não pode ser anterior à data de início.",
          400,
          "VALIDATION_ERROR",
        );
      }

      return jsonResponse({ game: outcome.game });
    }

    if (req.method === "DELETE") {
      const deleted = await updateUserDoc(user.id, (doc) => {
        const before = doc.games.length;
        doc.games = doc.games.filter((g) => g.id !== gameId);
        const removed = doc.games.length < before;
        return { doc, result: removed, write: removed };
      });

      if (!deleted) {
        return errorResponse("Jogo não encontrado.", 404, "NOT_FOUND");
      }
      return jsonResponse({ ok: true, id: gameId });
    }

    return methodNotAllowed(["GET", "PUT", "PATCH", "DELETE"]);
  } catch (err) {
    if (err instanceof StoreConcurrencyError) {
      return errorResponse(err.message, 409, "CONCURRENCY_RETRY_EXHAUSTED");
    }
    console.error("[api/games] Error:", err);
    return errorResponse(
      "Erro ao salvar jogo no armazenamento.",
      500,
      "STORAGE_ERROR",
      extractErrorMessage(err),
    );
  }
};

export const config: Config = {
  path: ["/api/games", "/api/games/:id"],
};
