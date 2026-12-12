import type { ApiErrorResponse, NoteImage } from "../types/models";

const MEDIA_ENDPOINT = "/api/media";
export const MAX_NOTE_IMAGES_PER_GAME = 12;
export const MAX_MEDIA_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_IMAGE_DIMENSION = 1600;
const ALLOWED_MIME_TYPES = new Set(["image/webp", "image/jpeg", "image/png"]);

const objectUrlCache = new Map<string, string>();
const inFlightResolves = new Map<string, Promise<string>>();

export interface CompressedImageResult {
  blob: Blob;
  width: number;
  height: number;
  contentType: string;
}

function loadImageDimensionsAndDrawable(
  blob: Blob,
): Promise<{
  drawable: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(blob).then((bitmap) => ({
      drawable: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => bitmap.close(),
    }));
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      resolve({
        drawable: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Não foi possível ler a imagem selecionada."));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((b) => resolve(b), mimeType, quality);
  });
}

/**
 * Resizes an image to at most 1600px on the longest side and compresses to
 * WebP (quality 0.82), with automatic fallback to JPEG if WebP is unsupported.
 */
export async function compressImageForUpload(
  file: File | Blob,
): Promise<CompressedImageResult> {
  if (!file || file.size <= 0) {
    throw new Error("Arquivo de imagem vazio.");
  }

  const inputType = (file.type || "").toLowerCase();
  if (inputType && !ALLOWED_MIME_TYPES.has(inputType)) {
    throw new Error("Formato não suportado. Envie imagens PNG, JPG ou WebP.");
  }

  // Fallback for non-browser / jsdom environments without 2D canvas
  if (typeof document === "undefined") {
    if (file.size > MAX_MEDIA_UPLOAD_BYTES) {
      throw new Error("A imagem excede o limite máximo de 2 MB.");
    }
    return {
      blob: file,
      width: 0,
      height: 0,
      contentType: inputType || "image/png",
    };
  }

  const loaded = await loadImageDimensionsAndDrawable(file);
  try {
    const origW = loaded.width;
    const origH = loaded.height;
    if (origW <= 0 || origH <= 0) {
      throw new Error("Dimensões de imagem inválidas.");
    }

    const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(origW, origH));
    const width = Math.max(1, Math.round(origW * scale));
    const height = Math.max(1, Math.round(origH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      if (file.size > MAX_MEDIA_UPLOAD_BYTES) {
        throw new Error("A imagem excede o limite máximo de 2 MB.");
      }
      return {
        blob: file,
        width: origW,
        height: origH,
        contentType: inputType || "image/png",
      };
    }

    ctx.drawImage(loaded.drawable, 0, 0, width, height);

    // Prefer WebP (quality 0.82); fall back to JPEG if WebP encoding isn't supported
    let encoded = await canvasToBlob(canvas, "image/webp", 0.82);
    let contentType = "image/webp";

    if (!encoded || encoded.type !== "image/webp") {
      encoded = await canvasToBlob(canvas, "image/jpeg", 0.84);
      contentType = "image/jpeg";
    }

    // Second pass at slightly lower quality if still > 2 MB
    if (encoded && encoded.size > MAX_MEDIA_UPLOAD_BYTES) {
      encoded = await canvasToBlob(canvas, contentType, 0.65);
    }

    if (!encoded) {
      throw new Error("Não foi possível comprimir a imagem para envio.");
    }
    if (encoded.size > MAX_MEDIA_UPLOAD_BYTES) {
      throw new Error("Mesmo após compressão, a imagem excede o limite de 2 MB.");
    }

    return {
      blob: encoded,
      width,
      height,
      contentType: encoded.type || contentType,
    };
  } finally {
    loaded.cleanup();
  }
}

/**
 * Compresses and uploads a personal screenshot to Netlify Blobs (`/api/media`).
 */
export async function uploadNoteImage(
  gameId: string,
  file: File | Blob,
  caption?: string,
): Promise<NoteImage> {
  const cleanGameId = gameId.trim();
  if (!cleanGameId) {
    throw new Error("ID do jogo inválido para anexo.");
  }

  const compressed = await compressImageForUpload(file);
  const ext =
    compressed.contentType === "image/webp"
      ? "webp"
      : compressed.contentType === "image/jpeg"
        ? "jpg"
        : "png";

  const form = new FormData();
  form.append("file", compressed.blob, `screenshot.${ext}`);
  form.append("gameId", cleanGameId);
  if (caption?.trim()) {
    form.append("caption", caption.trim().slice(0, 200));
  }
  if (compressed.width > 0) {
    form.append("width", String(compressed.width));
  }
  if (compressed.height > 0) {
    form.append("height", String(compressed.height));
  }

  const res = await fetch(MEDIA_ENDPOINT, {
    method: "POST",
    credentials: "include",
    body: form,
  });

  const contentType = res.headers.get("content-type") || "";
  const isJson = contentType.includes("application/json");
  const body = isJson ? await res.json().catch(() => null) : null;

  if (!res.ok) {
    const errBody = body as ApiErrorResponse | null;
    if (res.status === 401) {
      throw new Error("Entre na sua conta para anexar prints na nuvem.");
    }
    if (res.status === 413) {
      throw new Error("A imagem excede o limite máximo de 2 MB.");
    }
    throw new Error(
      errBody?.error || `Não foi possível enviar o print (${res.status}).`,
    );
  }

  const uploaded = body as NoteImage;
  if (!uploaded?.id || !uploaded?.url) {
    throw new Error("Resposta inválida ao salvar o print.");
  }

  // Prime memory ObjectURL cache so the newly uploaded screenshot renders immediately
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const prev = objectUrlCache.get(uploaded.url);
    if (prev) URL.revokeObjectURL(prev);
    objectUrlCache.set(uploaded.url, URL.createObjectURL(compressed.blob));
  }

  return uploaded;
}

/**
 * Deletes an attached screenshot blob from `/api/media` and evicts its cached ObjectURL.
 */
export async function deleteNoteImage(
  gameId: string,
  imageId: string,
): Promise<void> {
  const params = new URLSearchParams({
    gameId: gameId.trim(),
    id: imageId.trim(),
  });
  const url = `${MEDIA_ENDPOINT}?${params.toString()}`;

  const cached = objectUrlCache.get(url);
  if (cached) {
    URL.revokeObjectURL(cached);
    objectUrlCache.delete(url);
  }
  inFlightResolves.delete(url);

  const res = await fetch(url, {
    method: "DELETE",
    credentials: "include",
  });

  if (!res.ok && res.status !== 404) {
    const contentType = res.headers.get("content-type") || "";
    const errBody = contentType.includes("application/json")
      ? ((await res.json().catch(() => null)) as ApiErrorResponse | null)
      : null;
    throw new Error(
      errBody?.error || `Erro ao remover print (${res.status}).`,
    );
  }
}

/**
 * Resolves a private `/api/media?...` NoteImage into a cached Blob ObjectURL
 * using authenticated session credentials (without exposing tokens in URLs).
 */
export async function resolveNoteImageUrl(image: NoteImage): Promise<string> {
  const rawUrl = image.url?.trim();
  if (!rawUrl) {
    throw new Error("URL do print ausente.");
  }

  // External https:// URLs can be rendered directly without proxying
  if (/^https:\/\//i.test(rawUrl)) {
    return rawUrl;
  }

  const cached = objectUrlCache.get(rawUrl);
  if (cached) return cached;

  const existingPromise = inFlightResolves.get(rawUrl);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    const res = await fetch(rawUrl, {
      method: "GET",
      credentials: "include",
    });
    if (!res.ok) {
      throw new Error(`Não foi possível carregar o print (${res.status}).`);
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    objectUrlCache.set(rawUrl, objectUrl);
    return objectUrl;
  })();

  inFlightResolves.set(rawUrl, task);
  try {
    return await task;
  } finally {
    if (inFlightResolves.get(rawUrl) === task) {
      inFlightResolves.delete(rawUrl);
    }
  }
}

/**
 * Revokes all cached ObjectURLs and clears in-memory media caches (called on logout).
 */
export function clearMediaCache(): void {
  if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    for (const objectUrl of objectUrlCache.values()) {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // ignore
      }
    }
  }
  objectUrlCache.clear();
  inFlightResolves.clear();
}
