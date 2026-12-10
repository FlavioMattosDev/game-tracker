import type { Config, Context } from "@netlify/functions";
import type { GameList } from "../../src/types/models.ts";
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
    // /api/lists
    if (!listId) {
      if (req.method === "GET") {
        const { doc } = await readUserDoc(user.id);
        const lists = [...doc.lists].sort((a, b) => b.createdAt - a.createdAt);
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

        const created = await updateUserDoc(user.id, (doc) => {
          const existingIdx = doc.lists.findIndex((l) => l.id === id);
          const prev = existingIdx >= 0 ? doc.lists[existingIdx] : undefined;

          // Merge unique entries by entryKey
          const entryMap = new Map(
            (prev?.entries ?? []).map((e) => [e.entryKey, e]),
          );
          for (const e of data.entries) {
            entryMap.set(e.entryKey, e);
          }

          const record: GameList = {
            id,
            name: data.name,
            description: data.description,
            color: data.color,
            entries: [...entryMap.values()],
            createdAt: prev?.createdAt ?? data.createdAt ?? now,
            updatedAt: now,
            version: prev ? (prev.version ?? 1) + 1 : 1,
          };

          if (existingIdx >= 0) {
            doc.lists[existingIdx] = record;
          } else {
            doc.lists.unshift(record);
          }
          return { doc, result: record };
        });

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

      const updated = await updateUserDoc<GameList | null>(user.id, (doc) => {
        const list = doc.lists.find((l) => l.id === listId);
        if (!list) return { doc, result: null, write: false };
        list.entries = list.entries.filter((e) => e.entryKey !== entryKey);
        list.updatedAt = Date.now();
        list.version = (list.version ?? 1) + 1;
        return { doc, result: list };
      });

      if (!updated) {
        return errorResponse("Lista não encontrada.", 404, "NOT_FOUND");
      }
      return jsonResponse({ list: updated });
    }

    // /api/lists/:id/entries
    if (isEntriesCollection) {
      if (req.method !== "POST") {
        return methodNotAllowed(["POST"]);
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

      const entry = parsed.data;
      const updated = await updateUserDoc<GameList | null>(user.id, (doc) => {
        const list = doc.lists.find((l) => l.id === listId);
        if (!list) return { doc, result: null, write: false };

        const existingIdx = list.entries.findIndex(
          (e) => e.entryKey === entry.entryKey,
        );
        if (existingIdx >= 0) {
          const prev = list.entries[existingIdx];
          list.entries[existingIdx] = {
            ...prev,
            igdbData: entry.igdbData ?? prev.igdbData,
            title: entry.title ?? prev.title,
            coverUrl: entry.coverUrl ?? prev.coverUrl,
          };
        } else {
          list.entries.push(entry);
        }
        list.updatedAt = Date.now();
        list.version = (list.version ?? 1) + 1;
        return { doc, result: list };
      });

      if (!updated) {
        return errorResponse("Lista não encontrada.", 404, "NOT_FOUND");
      }
      return jsonResponse({ list: updated });
    }

    // /api/lists/:id
    if (req.method === "GET") {
      const { doc } = await readUserDoc(user.id);
      const list = doc.lists.find((l) => l.id === listId);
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

      const patch = parsed.data;
      type UpdateOutcome =
        | { kind: "ok"; list: GameList }
        | { kind: "not_found" }
        | { kind: "conflict"; current: GameList };

      const outcome = await updateUserDoc<UpdateOutcome>(user.id, (doc) => {
        const idx = doc.lists.findIndex((l) => l.id === listId);
        if (idx < 0) return { doc, result: { kind: "not_found" }, write: false };

        const existing = doc.lists[idx];
        const currentVersion = existing.version ?? 1;
        if (patch.version !== undefined && patch.version !== currentVersion) {
          return {
            doc,
            result: { kind: "conflict", current: existing },
            write: false,
          };
        }

        const updated: GameList = {
          ...existing,
          name: patch.name ?? existing.name,
          description: patch.description ?? existing.description,
          color: patch.color ?? existing.color,
          updatedAt: Date.now(),
          version: currentVersion + 1,
        };
        doc.lists[idx] = updated;
        return { doc, result: { kind: "ok", list: updated } };
      });

      if (outcome.kind === "not_found") {
        return errorResponse("Lista não encontrada.", 404, "NOT_FOUND");
      }
      if (outcome.kind === "conflict") {
        return conflictResponse(outcome.current);
      }
      return jsonResponse({ list: outcome.list });
    }

    if (req.method === "DELETE") {
      const deleted = await updateUserDoc(user.id, (doc) => {
        const before = doc.lists.length;
        doc.lists = doc.lists.filter((l) => l.id !== listId);
        const removed = doc.lists.length < before;
        return { doc, result: removed, write: removed };
      });

      if (!deleted) {
        return errorResponse("Lista não encontrada.", 404, "NOT_FOUND");
      }
      return jsonResponse({ ok: true, id: listId });
    }

    return methodNotAllowed(["GET", "PUT", "PATCH", "DELETE"]);
  } catch (err) {
    if (err instanceof StoreConcurrencyError) {
      return errorResponse(err.message, 409, "CONCURRENCY_RETRY_EXHAUSTED");
    }
    console.error("[api/lists] Error:", err);
    return errorResponse(
      "Erro ao gerenciar listas.",
      500,
      "STORAGE_ERROR",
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
