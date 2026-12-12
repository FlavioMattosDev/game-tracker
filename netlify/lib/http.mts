import type { ApiErrorResponse, ConflictResponse } from "../../src/types/models.ts";

const BASE_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

export function jsonResponse<T>(
  data: T,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const headers: Record<string, string> = { ...BASE_HEADERS };
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers[k.toLowerCase()] = v;
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

export function cachedJsonResponse<T>(
  data: T,
  options: {
    browserCacheControl: string;
    cdnCacheControl: string;
    vary?: string;
    status?: number;
  },
): Response {
  const extra: Record<string, string> = {
    "cache-control": options.browserCacheControl,
    "netlify-cdn-cache-control": options.cdnCacheControl,
  };
  if (options.vary) {
    extra.vary = options.vary;
  }
  return jsonResponse(data, options.status ?? 200, extra);
}

export function errorResponse(
  error: string,
  status = 400,
  code?: string,
  details?: unknown,
  extraHeaders?: Record<string, string>,
): Response {
  const body: ApiErrorResponse = { error };
  if (code) body.code = code;
  if (details !== undefined) body.details = details;
  return jsonResponse(body, status, extraHeaders);
}

export function conflictResponse<T>(
  current: T,
  message = "Conflito de versão: o registro foi alterado em outro dispositivo.",
): Response {
  const body: ConflictResponse<T> = {
    error: message,
    code: "CONFLICT",
    current,
  };
  return jsonResponse(body, 409);
}

export function methodNotAllowed(allowed: string[]): Response {
  return errorResponse("Método não permitido.", 405, "METHOD_NOT_ALLOWED", {
    allowed,
  });
}

export async function readJsonBody<T = unknown>(
  req: Request,
  maxBytes = 512 * 1024,
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  const contentLength = req.headers.get("content-length");
  if (contentLength) {
    const len = Number(contentLength);
    if (Number.isFinite(len) && len > maxBytes) {
      return {
        ok: false,
        response: errorResponse(
          `Payload muito grande (máximo ${Math.round(maxBytes / 1024)} KB).`,
          413,
          "PAYLOAD_TOO_LARGE",
        ),
      };
    }
  }

  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return {
      ok: false,
      response: errorResponse("Não foi possível ler o corpo da requisição.", 400, "INVALID_BODY"),
    };
  }

  if (new TextEncoder().encode(raw).byteLength > maxBytes) {
    return {
      ok: false,
      response: errorResponse(
        `Payload muito grande (máximo ${Math.round(maxBytes / 1024)} KB).`,
        413,
        "PAYLOAD_TOO_LARGE",
      ),
    };
  }

  if (!raw.trim()) {
    return {
      ok: false,
      response: errorResponse("Corpo JSON vazio.", 400, "EMPTY_BODY"),
    };
  }

  try {
    return { ok: true, data: JSON.parse(raw) as T };
  } catch {
    return {
      ok: false,
      response: errorResponse("JSON inválido.", 400, "INVALID_JSON"),
    };
  }
}

export function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
