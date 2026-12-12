import { getStore } from "@netlify/blobs";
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
            playthroughs:
              g.playthroughs && g.playthroughs.length ? g.playthroughs : undefined,
            noteImages:
              g.noteImages && g.noteImages.length ? g.noteImages : undefined,
            bannerUrl: g.bannerUrl,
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
          patch.dateStart === undefined
            ? existing.dateStart
            : patch.dateStart || undefined;
        const nextDateEnd =
          patch.dateEnd === undefined
            ? existing.dateEnd
            : patch.dateEnd || undefined;
        if (nextDateStart && nextDateEnd && nextDateEnd < nextDateStart) {
          return { doc, result: { kind: "invalid_dates" }, write: false };
        }

        const nextTags =
          patch.tags === undefined
            ? existing.tags
            : patch.tags === null || patch.tags.length === 0
              ? undefined
              : patch.tags;

        const nextPlaythroughs =
          patch.playthroughs === undefined
            ? existing.playthroughs
            : patch.playthroughs === null || patch.playthroughs.length === 0
              ? undefined
              : patch.playthroughs;

        const nextNoteImages =
          patch.noteImages === undefined
            ? existing.noteImages
            : patch.noteImages === null || patch.noteImages.length === 0
              ? undefined
              : patch.noteImages;

        const updated: Game = {
          ...existing,
          title: patch.title ?? existing.title,
          platform: patch.platform ?? existing.platform,
          status: patch.status ?? existing.status,
          rating: patch.rating ?? existing.rating,
          hours: patch.hours ?? existing.hours,
          colorIdx:
            patch.colorIdx !== undefined ? patch.colorIdx : existing.colorIdx,
          notes:
            patch.notes === undefined ? existing.notes : patch.notes ?? "",
          tags: nextTags,
          dateStart: nextDateStart,
          dateEnd: nextDateEnd,
          coverUrl:
            patch.coverUrl === undefined
              ? existing.coverUrl
              : patch.coverUrl || undefined,
          igdb:
            patch.igdb === undefined
              ? existing.igdb
              : patch.igdb ?? undefined,
          playthroughs: nextPlaythroughs,
          noteImages: nextNoteImages,
          bannerUrl:
            patch.bannerUrl === undefined
              ? existing.bannerUrl
              : patch.bannerUrl || undefined,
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

        if (removed) {
          const orphanKey = `game:${gameId}`;
          const now = Date.now();
          for (const list of doc.lists) {
            const prevLen = list.entries.length;
            list.entries = list.entries.filter(
              (e) => e.gameId !== gameId && e.entryKey !== orphanKey,
            );
            if (list.entries.length !== prevLen) {
              list.updatedAt = now;
              list.version = (list.version ?? 1) + 1;
            }
          }
        }

        return { doc, result: removed, write: removed };
      });

      if (!deleted) {
        return errorResponse("Jogo não encontrado.", 404, "NOT_FOUND");
      }

      // Clean up any note screenshot blobs stored under `${user.id}/${gameId}/`
      try {
        const mediaStore = getStore("gamevault-media");
        const prefix = `${user.id}/${gameId}/`;
        const { blobs } = await mediaStore.list({ prefix });
        if (blobs.length > 0) {
          await Promise.allSettled(blobs.map((b) => mediaStore.delete(b.key)));
        }
      } catch {
        // Non-fatal in local environments where Blobs is unavailable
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
