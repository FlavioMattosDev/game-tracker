import { getStore } from "@netlify/blobs";
import type { Config, Context } from "@netlify/functions";
import type { NoteImage } from "../../src/types/models.ts";
import { requireUser } from "../lib/auth.mts";
import {
  errorResponse,
  extractErrorMessage,
  jsonResponse,
  methodNotAllowed,
} from "../lib/http.mts";

const MEDIA_STORE_NAME = "gamevault-media";
const MAX_MEDIA_BYTES = 2 * 1024 * 1024; // 2 MB
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9_-]{1,100}$/;
const ALLOWED_MIME_TYPES = new Set(["image/webp", "image/jpeg", "image/png"]);

/**
 * Inspects leading magic bytes to verify genuine PNG, JPEG, or WebP payloads.
 */
export function detectImageMimeFromMagicBytes(
  bytes: Uint8Array,
): "image/png" | "image/jpeg" | "image/webp" | null {
  if (bytes.byteLength < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // WebP: "RIFF" (0..3) + "WEBP" (8..11)
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

function validateSafeSegment(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return SAFE_SEGMENT_RE.test(trimmed) ? trimmed : null;
}

function parseOptionalPositiveInt(raw: FormDataEntryValue | null, max = 16000): number | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.min(max, Math.round(n));
}

function buildMediaKey(userId: string, gameId: string, mediaId: string): string {
  return `${userId}/${gameId}/${mediaId}`;
}

export default async (req: Request, context: Context): Promise<Response> => {
  const auth = await requireUser(context);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const url = new URL(req.url);

  try {
    // POST /api/media — upload compressed screenshot to user-scoped Netlify Blobs
    if (req.method === "POST") {
      const contentTypeHeader = (req.headers.get("content-type") || "").toLowerCase();
      if (!contentTypeHeader.includes("multipart/form-data")) {
        return errorResponse(
          "Envie o print usando multipart/form-data.",
          400,
          "INVALID_CONTENT_TYPE",
        );
      }

      const contentLength = Number(req.headers.get("content-length") || 0);
      // Allow small multipart boundary/metadata overhead above 2 MB file limit
      if (Number.isFinite(contentLength) && contentLength > MAX_MEDIA_BYTES + 128 * 1024) {
        return errorResponse(
          "A imagem excede o limite máximo de 2 MB.",
          413,
          "PAYLOAD_TOO_LARGE",
        );
      }

      let form: FormData;
      try {
        form = await req.formData();
      } catch {
        return errorResponse(
          "Não foi possível processar o formulário de upload.",
          400,
          "INVALID_FORM_DATA",
        );
      }

      const fileEntry = form.get("file");
      const rawGameId = form.get("gameId");
      const gameId = validateSafeSegment(typeof rawGameId === "string" ? rawGameId : null);
      if (!gameId) {
        return errorResponse("gameId inválido.", 400, "VALIDATION_ERROR");
      }

      if (!fileEntry || typeof fileEntry === "string") {
        return errorResponse("Arquivo de imagem obrigatório.", 400, "MISSING_FILE");
      }

      if (fileEntry.size <= 0) {
        return errorResponse("Arquivo de imagem vazio.", 400, "EMPTY_FILE");
      }
      if (fileEntry.size > MAX_MEDIA_BYTES) {
        return errorResponse(
          "A imagem excede o limite máximo de 2 MB.",
          413,
          "PAYLOAD_TOO_LARGE",
        );
      }

      const declaredType = (fileEntry.type || "").toLowerCase().trim();
      if (declaredType && !ALLOWED_MIME_TYPES.has(declaredType)) {
        return errorResponse(
          "Formato não suportado. Use PNG, JPEG ou WebP.",
          400,
          "INVALID_MEDIA_TYPE",
        );
      }

      const buffer = await fileEntry.arrayBuffer();
      if (buffer.byteLength <= 0 || buffer.byteLength > MAX_MEDIA_BYTES) {
        return errorResponse(
          "A imagem excede o limite máximo de 2 MB.",
          413,
          "PAYLOAD_TOO_LARGE",
        );
      }

      const bytes = new Uint8Array(buffer);
      const detectedMime = detectImageMimeFromMagicBytes(bytes);
      if (!detectedMime) {
        return errorResponse(
          "Arquivo inválido: apenas imagens reais PNG, JPEG ou WebP são aceitas.",
          400,
          "INVALID_MAGIC_BYTES",
        );
      }

      const rawCaption = form.get("caption");
      const caption =
        typeof rawCaption === "string" && rawCaption.trim()
          ? rawCaption.trim().slice(0, 200)
          : undefined;
      const width = parseOptionalPositiveInt(form.get("width"));
      const height = parseOptionalPositiveInt(form.get("height"));

      const mediaId = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      const blobKey = buildMediaKey(user.id, gameId, mediaId);

      const store = getStore(MEDIA_STORE_NAME);
      await store.set(blobKey, buffer, {
        metadata: {
          userId: user.id,
          gameId,
          contentType: detectedMime,
          sizeBytes: bytes.byteLength,
          createdAt,
        },
      });

      const payload: NoteImage = {
        id: mediaId,
        url: `/api/media?gameId=${encodeURIComponent(gameId)}&id=${encodeURIComponent(mediaId)}`,
        ...(caption ? { caption } : {}),
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        sizeBytes: bytes.byteLength,
        createdAt,
      };

      return jsonResponse(payload, 201);
    }

    // GET /api/media?gameId=...&id=... — serve user-scoped binary image with immutable private cache
    if (req.method === "GET") {
      const gameId = validateSafeSegment(url.searchParams.get("gameId"));
      const mediaId = validateSafeSegment(url.searchParams.get("id"));
      if (!gameId || !mediaId) {
        return errorResponse("Parâmetros gameId e id são obrigatórios.", 400, "VALIDATION_ERROR");
      }

      const store = getStore(MEDIA_STORE_NAME);
      const entry = await store.getWithMetadata(buildMediaKey(user.id, gameId, mediaId), {
        type: "arrayBuffer",
      });
      if (!entry || !entry.data) {
        return errorResponse("Imagem não encontrada.", 404, "NOT_FOUND");
      }

      const metaType =
        typeof entry.metadata?.contentType === "string" &&
        ALLOWED_MIME_TYPES.has(entry.metadata.contentType)
          ? entry.metadata.contentType
          : "image/webp";

      return new Response(entry.data, {
        status: 200,
        headers: {
          "content-type": metaType,
          "cache-control": "private, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
        },
      });
    }

    // DELETE /api/media?gameId=...&id=...
    if (req.method === "DELETE") {
      const gameId = validateSafeSegment(url.searchParams.get("gameId"));
      const mediaId = validateSafeSegment(url.searchParams.get("id"));
      if (!gameId || !mediaId) {
        return errorResponse("Parâmetros gameId e id são obrigatórios.", 400, "VALIDATION_ERROR");
      }

      const store = getStore(MEDIA_STORE_NAME);
      await store.delete(buildMediaKey(user.id, gameId, mediaId));
      return jsonResponse({ ok: true, id: mediaId, gameId });
    }

    return methodNotAllowed(["GET", "POST", "DELETE"]);
  } catch (err) {
    console.error("[api/media] Error:", err);
    return errorResponse(
      "Erro ao processar mídia no armazenamento.",
      500,
      "STORAGE_ERROR",
      extractErrorMessage(err),
    );
  }
};

export const config: Config = {
  path: "/api/media",
};
