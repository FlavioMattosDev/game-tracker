import {
  FALLBACK_PLATFORMS,
  getDeterministicCoverGradient,
  normalizePlatformName,
  STATUS,
  STATUS_ORDER,
} from "../config/constants";
import * as igdbService from "../services/igdb";
import * as mediaService from "../services/media";
import { getGameTotalHours, store } from "../state/store";
import type {
  Game,
  GameStatus,
  IgdbSimilarGame,
  NoteImage,
  Playthrough,
} from "../types/models";
import {
  diffDays,
  formatDateBR,
  formatHours,
  todayIso,
  validateDateRange,
} from "../utils/dates";
import { icon } from "../utils/icons";
import { clampHours, esc, safeInitial, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";
import { openConfirm } from "./confirmModal";
import { closeDialog, ensureDialogMount, openDialog } from "./dialog";
import { openEditGameModal } from "./gameModal";
import { openLightbox } from "./lightbox";

export interface OpenDetailOptions {
  openReplayForm?: boolean;
}

let dialogEl: HTMLDialogElement | null = null;
let currentGameId: string | null = null;
let screenshotHugeUrls: string[] = [];
let replayFormOpen = false;
let editingPlaythroughId: string | null = null;
let refreshingIgdb = false;
let addingSimilarId: number | null = null;
let activeTrailerIdx = 0;
let uploadingNoteImagesCount = 0;
let noteImageHydrateToken = 0;
let heroResolveToken = 0;
let bannerPickerOpen = false;
let savingBanner = false;
const resolvedNoteImageUrls = new Map<string, string>();
let pasteListenerBound = false;

interface HeroCandidate {
  url: string;
  source: "custom" | "artwork" | "screenshot" | "cover";
  isCover?: boolean;
  isMedia?: boolean;
}

const YOUTUBE_ID_RE = /^[a-zA-Z0-9_-]{6,20}$/;

const enrichAbort = igdbService.createAbortableController();

function renderStars(n: number): string {
  return `<span class="stars" aria-label="${n} de 5 estrelas">${[1, 2, 3, 4, 5]
    .map(
      (i) =>
        `<span class="star ${i <= n ? "on" : "off"}" aria-hidden="true">★</span>`,
    )
    .join("")}</span>`;
}

function getGameCoverUrl(game: Game): string | null {
  if (game.coverUrl) return safeUrl(game.coverUrl);
  if (game.igdb?.coverImageId) {
    return igdbService.igdbImageUrl(game.igdb.coverImageId, "cover_big_2x");
  }
  return safeUrl(game.igdb?.cover_url);
}

function getScreenshotIds(game: Game): string[] {
  const ids = game.igdb?.screenshotImageIds?.length
    ? game.igdb.screenshotImageIds
    : game.igdb?.screenshots ?? [];
  return ids.slice(0, 10);
}

function isMediaPathUrl(url: string): boolean {
  return url.startsWith("/api/media");
}

function buildHeroCandidates(
  game: Game,
  coverUrl: string | null,
): HeroCandidate[] {
  const seen = new Set<string>();
  const list: HeroCandidate[] = [];
  const push = (
    url: string | null | undefined,
    source: HeroCandidate["source"],
    isCover = false,
    isMedia = false,
  ): void => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    list.push({ url, source, isCover, isMedia });
  };

  // 1. User-selected custom banner (supports https:// and private /api/media?...)
  const customBanner = game.bannerUrl?.trim();
  if (customBanner) {
    if (isMediaPathUrl(customBanner)) {
      push(customBanner, "custom", false, true);
    } else {
      const cleanCustom = safeUrl(customBanner);
      if (cleanCustom) {
        const matchesCover = Boolean(coverUrl && cleanCustom === coverUrl);
        push(cleanCustom, "custom", matchesCover, false);
      }
    }
  }

  // 2. Filtered IGDB scenic artworks (720p)
  for (const artId of game.igdb?.artworkImageIds ?? []) {
    if (artId) push(igdbService.igdbImageUrl(artId, "720p"), "artwork", false);
  }
  // 3. IGDB gameplay screenshots (16:9, never logos)
  for (const ssId of getScreenshotIds(game)) {
    if (ssId) {
      push(igdbService.igdbImageUrl(ssId, "screenshot_big"), "screenshot", false);
    }
  }
  // 4. Cover with soft blur fallback
  if (coverUrl) {
    push(coverUrl, "cover", true);
  }
  return list;
}

function resolveHeroMediaImg(img: HTMLImageElement, rawUrl: string): void {
  const token = ++heroResolveToken;
  const cached = resolvedNoteImageUrls.get(rawUrl);
  if (cached) {
    img.src = cached;
    return;
  }
  void mediaService
    .resolveNoteImageUrl({ id: rawUrl, url: rawUrl, createdAt: "" })
    .then((objectUrl) => {
      resolvedNoteImageUrls.set(rawUrl, objectUrl);
      if (token !== heroResolveToken || !img.isConnected) return;
      img.src = objectUrl;
    })
    .catch(() => {
      if (token !== heroResolveToken || !img.isConnected) return;
      advanceHeroFallback(img);
    });
}

function advanceHeroFallback(img: HTMLImageElement): void {
  let remaining: HeroCandidate[] = [];
  try {
    const raw = img.dataset.heroFallbacks;
    if (raw) remaining = JSON.parse(raw) as HeroCandidate[];
  } catch {
    remaining = [];
  }

  const next = remaining.shift();
  if (!next || !next.url) {
    img.remove();
    return;
  }

  img.dataset.heroFallbacks = JSON.stringify(remaining);
  img.dataset.heroSource = next.source;
  img.classList.toggle("hero-bg-img--cover", Boolean(next.isCover));
  if (next.isMedia) {
    img.dataset.heroMediaUrl = next.url;
    resolveHeroMediaImg(img, next.url);
  } else {
    delete img.dataset.heroMediaUrl;
    img.src = next.url;
  }
}

function renderBannerPickerPanel(
  game: Game,
  coverUrl: string | null,
  ssIds: string[],
): string {
  if (!bannerPickerOpen) return "";
  const currentBanner = game.bannerUrl?.trim() || "";
  const artworks = (game.igdb?.artworkImageIds ?? []).filter(Boolean).slice(0, 8);
  const noteImages = game.noteImages ?? [];

  return `
    <section
      class="banner-picker-panel"
      id="detail-banner-picker"
      aria-label="Escolher imagem de banner"
    >
      <div class="banner-picker-header">
        <div>
          <h3 class="banner-picker-title">${icon("image", "", 15)} Escolher banner do jogo</h3>
          <p class="banner-picker-sub">Clique em qualquer imagem para definir o banner imediatamente.</p>
        </div>
        <button type="button" class="btn-ghost btn-sm" id="detail-banner-close">
          ${icon("close", "", 13)} Fechar
        </button>
      </div>

      <div class="banner-picker-groups">
        <div class="banner-picker-grid">
          <button
            type="button"
            class="banner-pick-card banner-pick-card--auto${!currentBanner ? " is-selected" : ""}"
            data-banner-pick=""
            aria-pressed="${!currentBanner}"
            ${savingBanner ? "disabled" : ""}
          >
            <span class="banner-pick-auto-icon" aria-hidden="true">${icon("sparkles", "", 18)}</span>
            <span class="banner-pick-label">Automático</span>
            ${!currentBanner ? `<span class="banner-pick-check" aria-hidden="true">${icon("check", "", 11)}</span>` : ""}
          </button>

          ${
            coverUrl
              ? (() => {
                  const isSel = currentBanner === coverUrl;
                  return `<button
                    type="button"
                    class="banner-pick-card${isSel ? " is-selected" : ""}"
                    data-banner-pick="${esc(coverUrl)}"
                    aria-pressed="${isSel}"
                    ${savingBanner ? "disabled" : ""}
                  >
                    <img class="banner-pick-thumb banner-pick-thumb--blur" src="${esc(coverUrl)}" alt="" loading="lazy" decoding="async" />
                    <span class="banner-pick-label">Capa desfocada</span>
                    ${isSel ? `<span class="banner-pick-check" aria-hidden="true">${icon("check", "", 11)}</span>` : ""}
                  </button>`;
                })()
              : ""
          }
        </div>

        ${
          ssIds.length > 0
            ? `<div class="banner-picker-group">
                <div class="banner-picker-group-lbl">Screenshots IGDB (16:9)</div>
                <div class="banner-picker-grid">
                  ${ssIds
                    .map((sid, idx) => {
                      const fullUrl = igdbService.igdbImageUrl(sid, "screenshot_big");
                      const thumbUrl = igdbService.igdbImageUrl(sid, "screenshot_med");
                      const isSel = currentBanner === fullUrl;
                      return `<button
                        type="button"
                        class="banner-pick-card${isSel ? " is-selected" : ""}"
                        data-banner-pick="${esc(fullUrl)}"
                        aria-pressed="${isSel}"
                        aria-label="Usar screenshot ${idx + 1} como banner"
                        ${savingBanner ? "disabled" : ""}
                      >
                        <img class="banner-pick-thumb" src="${esc(thumbUrl)}" alt="" loading="lazy" decoding="async" />
                        <span class="banner-pick-label">Screenshot ${idx + 1}</span>
                        ${isSel ? `<span class="banner-pick-check" aria-hidden="true">${icon("check", "", 11)}</span>` : ""}
                      </button>`;
                    })
                    .join("")}
                </div>
              </div>`
            : ""
        }

        ${
          artworks.length > 0
            ? `<div class="banner-picker-group">
                <div class="banner-picker-group-lbl">Artworks IGDB</div>
                <div class="banner-picker-grid">
                  ${artworks
                    .map((aid, idx) => {
                      const fullUrl = igdbService.igdbImageUrl(aid, "720p");
                      const isSel = currentBanner === fullUrl;
                      return `<button
                        type="button"
                        class="banner-pick-card${isSel ? " is-selected" : ""}"
                        data-banner-pick="${esc(fullUrl)}"
                        aria-pressed="${isSel}"
                        aria-label="Usar artwork ${idx + 1} como banner"
                        ${savingBanner ? "disabled" : ""}
                      >
                        <img class="banner-pick-thumb" src="${esc(fullUrl)}" alt="" loading="lazy" decoding="async" />
                        <span class="banner-pick-label">Artwork ${idx + 1}</span>
                        ${isSel ? `<span class="banner-pick-check" aria-hidden="true">${icon("check", "", 11)}</span>` : ""}
                      </button>`;
                    })
                    .join("")}
                </div>
              </div>`
            : ""
        }

        ${
          noteImages.length > 0
            ? `<div class="banner-picker-group">
                <div class="banner-picker-group-lbl">Meus Prints</div>
                <div class="banner-picker-grid">
                  ${noteImages
                    .map((img, idx) => {
                      const isSel = currentBanner === img.url;
                      const cachedUrl = resolvedNoteImageUrls.get(img.id) ?? "";
                      return `<button
                        type="button"
                        class="banner-pick-card${isSel ? " is-selected" : ""}"
                        data-banner-pick="${esc(img.url)}"
                        aria-pressed="${isSel}"
                        aria-label="Usar meu print ${idx + 1} como banner"
                        ${savingBanner ? "disabled" : ""}
                      >
                        <img
                          class="banner-pick-thumb"
                          data-banner-media-id="${esc(img.id)}"
                          ${cachedUrl ? `src="${esc(cachedUrl)}"` : ""}
                          alt=""
                          loading="lazy"
                          decoding="async"
                        />
                        <span class="banner-pick-label">Print ${idx + 1}</span>
                        ${isSel ? `<span class="banner-pick-check" aria-hidden="true">${icon("check", "", 11)}</span>` : ""}
                      </button>`;
                    })
                    .join("")}
                </div>
              </div>`
            : ""
        }
      </div>
    </section>
  `;
}

function getSanitizedTrailerIds(game: Game): string[] {
  const raw = game.igdb?.youtubeVideoIds ?? [];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const id of raw) {
    const clean = typeof id === "string" ? id.trim() : "";
    if (clean && YOUTUBE_ID_RE.test(clean) && !seen.has(clean)) {
      seen.add(clean);
      valid.push(clean);
      if (valid.length >= 5) break;
    }
  }
  return valid;
}

function renderTrailerPreviewInner(videoId: string, gameTitle: string): string {
  return `
    <img
      class="detail-trailer-thumb"
      src="https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg"
      alt="Miniatura do trailer de ${esc(gameTitle)}"
      loading="lazy"
      decoding="async"
    />
    <div class="detail-trailer-scrim" aria-hidden="true"></div>
    <a
      class="detail-trailer-ext"
      href="https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}"
      target="_blank"
      rel="noopener noreferrer"
    >
      <span>Abrir no YouTube</span>
      ${icon("external-link", "", 12)}
    </a>
    <button
      type="button"
      class="detail-trailer-play"
      data-trailer-play="${esc(videoId)}"
      aria-label="Assistir trailer oficial de ${esc(gameTitle)}"
    >
      <span class="detail-trailer-play-circle" aria-hidden="true">${icon("play", "", 22)}</span>
      <span class="detail-trailer-play-label">Assistir trailer</span>
    </button>
  `;
}

function renderTrailerSection(game: Game): string {
  const trailerIds = getSanitizedTrailerIds(game);
  if (!trailerIds.length) return "";
  const safeIdx = Math.max(0, Math.min(activeTrailerIdx, trailerIds.length - 1));
  activeTrailerIdx = safeIdx;
  const activeVideoId = trailerIds[safeIdx];

  return `
    <div class="detail-trailer-section">
      <div class="detail-trailer-header">
        <div class="d-section-label" style="margin-block-end:0">Trailer oficial</div>
        ${
          trailerIds.length > 1
            ? `<div class="detail-trailer-tabs" role="tablist" aria-label="Trailers disponíveis">
                ${trailerIds
                  .map(
                    (vid, idx) => `<button
                      type="button"
                      class="detail-trailer-tab${idx === safeIdx ? " is-active" : ""}"
                      role="tab"
                      aria-selected="${idx === safeIdx}"
                      data-trailer-tab="${idx}"
                      data-trailer-vid="${esc(vid)}"
                    >Trailer ${idx + 1}</button>`,
                  )
                  .join("")}
              </div>`
            : ""
        }
      </div>
      <div
        class="detail-trailer-embed"
        id="detail-trailer-embed"
        data-video-id="${esc(activeVideoId)}"
        data-game-title="${esc(game.title)}"
      >
        ${renderTrailerPreviewInner(activeVideoId, game.title)}
      </div>
    </div>
  `;
}

function cleanupTrailerIframes(): void {
  if (!dialogEl) return;
  dialogEl.querySelectorAll(".detail-trailer-iframe").forEach((el) => el.remove());
}

function renderNoteImagesBlock(game: Game): string {
  const images = game.noteImages ?? [];
  const maxImages = mediaService.MAX_NOTE_IMAGES_PER_GAME;
  const state = store.getState();
  const isCloudAuth = Boolean(state.user && state.syncMode === "cloud");
  const atLimit = images.length >= maxImages;
  const uploading = uploadingNoteImagesCount > 0;

  return `
    <div class="note-images-block">
      <div class="note-images-header">
        <span class="note-images-title">
          ${icon("image", "", 14)}
          <span>Prints pessoais</span>
          <span class="note-images-count tabular">${images.length}/${maxImages}</span>
        </span>
        ${
          isCloudAuth
            ? `<div>
                <input
                  type="file"
                  id="detail-note-img-input"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  hidden
                />
                <button
                  type="button"
                  class="btn-subtle btn-sm"
                  id="detail-note-img-add"
                  ${uploading || atLimit ? "disabled" : ""}
                >
                  ${icon("plus", "", 13)}
                  <span>${atLimit ? "Limite atingido" : "Adicionar print"}</span>
                </button>
              </div>`
            : ""
        }
      </div>

      ${
        uploading
          ? `<div class="note-images-progress" role="status" aria-live="polite">
              <progress class="gv-spinner" aria-hidden="true"></progress>
              <span>Enviando print…${uploadingNoteImagesCount > 1 ? ` (${uploadingNoteImagesCount} restantes)` : ""}</span>
            </div>`
          : ""
      }

      ${
        images.length > 0
          ? `<div class="note-images-grid">
              ${images
                .map((img, idx) => {
                  const cachedUrl = resolvedNoteImageUrls.get(img.id) ?? "";
                  return `<div class="note-image-card${cachedUrl ? "" : " is-loading"}" data-note-img-card="${esc(img.id)}">
                    <button
                      type="button"
                      class="note-image-open"
                      data-note-img-open="${idx}"
                      aria-label="Ampliar print ${idx + 1} de ${images.length}"
                    >
                      <span class="note-image-skeleton" aria-hidden="true"></span>
                      <span class="note-image-error-msg" aria-hidden="true">Erro ao carregar</span>
                      <img
                        class="note-image-thumb"
                        data-note-img-id="${esc(img.id)}"
                        ${cachedUrl ? `src="${esc(cachedUrl)}"` : ""}
                        alt="${esc(img.caption || `Print pessoal ${idx + 1} de ${game.title}`)}"
                        loading="lazy"
                        decoding="async"
                      />
                    </button>
                    <button
                      type="button"
                      class="note-image-del"
                      data-note-img-del="${esc(img.id)}"
                      aria-label="Remover print ${idx + 1}"
                      title="Remover print"
                    >
                      ${icon("close", "", 12)}
                    </button>
                  </div>`;
                })
                .join("")}
            </div>`
          : ""
      }

      ${
        !isCloudAuth
          ? `<p class="note-images-auth-hint">
              ${icon("cloud-off", "", 13)}
              <span>Entre na sua conta para anexar prints na nuvem.</span>
            </p>`
          : !atLimit
            ? `<p class="note-images-hint">
                ${
                  images.length === 0
                    ? `Arraste imagens aqui, clique em <strong>Adicionar print</strong> ou cole com <kbd>Ctrl</kbd>+<kbd>V</kbd>.`
                    : `Arraste mais imagens aqui ou cole com <kbd>Ctrl</kbd>+<kbd>V</kbd>.`
                }
              </p>`
            : ""
      }
    </div>
  `;
}

function hydrateNoteImages(images: NoteImage[]): void {
  if (!dialogEl || !images.length) return;
  const token = ++noteImageHydrateToken;
  const root = dialogEl;

  for (const img of images) {
    if (resolvedNoteImageUrls.has(img.id)) continue;
    void mediaService
      .resolveNoteImageUrl(img)
      .then((objectUrl) => {
        resolvedNoteImageUrls.set(img.id, objectUrl);
        if (token !== noteImageHydrateToken || !root.open) return;
        const imgEl = root.querySelector<HTMLImageElement>(
          `img[data-note-img-id="${CSS.escape(img.id)}"]`,
        );
        const cardEl = root.querySelector<HTMLElement>(
          `[data-note-img-card="${CSS.escape(img.id)}"]`,
        );
        if (imgEl) imgEl.src = objectUrl;
        if (cardEl) {
          cardEl.classList.remove("is-loading", "is-error");
        }
        const pickerImgEl = root.querySelector<HTMLImageElement>(
          `img[data-banner-media-id="${CSS.escape(img.id)}"]`,
        );
        if (pickerImgEl) pickerImgEl.src = objectUrl;
      })
      .catch(() => {
        if (token !== noteImageHydrateToken || !root.open) return;
        const cardEl = root.querySelector<HTMLElement>(
          `[data-note-img-card="${CSS.escape(img.id)}"]`,
        );
        if (cardEl) {
          cardEl.classList.remove("is-loading");
          cardEl.classList.add("is-error");
        }
      });
  }
}

async function handleNoteImageFiles(files: File[]): Promise<void> {
  if (!currentGameId || !files.length) return;
  const gameId = currentGameId;
  const state = store.getState();

  if (state.syncMode !== "cloud" || !state.user) {
    showToast("Entre na sua conta para anexar prints na nuvem.", {
      tone: "warning",
    });
    return;
  }

  const imageFiles = files.filter(
    (f) => f && f.size > 0 && (!f.type || f.type.startsWith("image/")),
  );
  if (!imageFiles.length) {
    showToast("Selecione ou cole arquivos de imagem (PNG, JPG ou WebP).", {
      tone: "warning",
    });
    return;
  }

  const currentGame = state.games.find((g) => g.id === gameId);
  if (!currentGame) return;

  const currentCount = currentGame.noteImages?.length ?? 0;
  const remaining = Math.max(
    0,
    mediaService.MAX_NOTE_IMAGES_PER_GAME - currentCount,
  );
  if (remaining <= 0) {
    showToast(
      `Limite máximo de ${mediaService.MAX_NOTE_IMAGES_PER_GAME} prints por jogo atingido.`,
      { tone: "warning" },
    );
    return;
  }

  const queue = imageFiles.slice(0, remaining);
  if (imageFiles.length > remaining) {
    showToast(
      `Apenas ${remaining} ${remaining === 1 ? "print pode ser anexado" : "prints podem ser anexados"} (limite de ${mediaService.MAX_NOTE_IMAGES_PER_GAME}).`,
      { tone: "info" },
    );
  }

  uploadingNoteImagesCount += queue.length;
  const beforeGame = store.getState().games.find((g) => g.id === gameId);
  if (beforeGame && currentGameId === gameId && dialogEl?.open) {
    renderDetailContent(beforeGame, true);
  }

  let uploadedCount = 0;
  let lastError: string | null = null;

  for (const file of queue) {
    try {
      const uploaded = await store.addNoteImage(gameId, file);
      uploadedCount += 1;
      // Prime local map from mediaService cache so thumbnail displays immediately
      try {
        const resolved = await mediaService.resolveNoteImageUrl(uploaded);
        resolvedNoteImageUrls.set(uploaded.id, resolved);
      } catch {
        // Will resolve asynchronously during hydrateNoteImages
      }
    } catch (err) {
      lastError =
        err instanceof Error ? err.message : "Erro ao enviar print.";
    } finally {
      uploadingNoteImagesCount = Math.max(0, uploadingNoteImagesCount - 1);
      const latest = store.getState().games.find((g) => g.id === gameId);
      if (latest && currentGameId === gameId && dialogEl?.open) {
        renderDetailContent(latest, true);
      }
    }
  }

  if (uploadedCount > 0) {
    showToast(
      uploadedCount === 1
        ? "Print anexado às notas!"
        : `${uploadedCount} prints anexados às notas!`,
      { tone: "success" },
    );
  }
  if (lastError) {
    showToast(lastError, { tone: "error" });
  }
}

function getDynamicPlatformsForGame(game: Game, currentPlatform = ""): string[] {
  const igdbPlats = (game.igdb?.platforms ?? [])
    .map((p) => normalizePlatformName(p))
    .filter(Boolean);
  const unique = Array.from(new Set(igdbPlats));
  if (unique.length > 0) {
    return currentPlatform && !unique.includes(currentPlatform)
      ? [currentPlatform, ...unique]
      : unique;
  }
  const base: string[] = [...FALLBACK_PLATFORMS];
  return currentPlatform && !base.includes(currentPlatform)
    ? [currentPlatform, ...base]
    : base;
}

function renderStatusBadge(status: GameStatus): string {
  const s = STATUS[status];
  return `<span class="status-badge ${s.className}" data-status="${status}">${esc(s.label)}</span>`;
}

function renderReplayFormHtml(game: Game): string {
  if (!replayFormOpen) return "";
  const editingPt = editingPlaythroughId
    ? (game.playthroughs ?? []).find((p) => p.id === editingPlaythroughId) ?? null
    : null;

  const initStatus: GameStatus = editingPt?.status ?? "playing";
  const initPlatform = editingPt?.platform || game.platform || "";
  const initHours = editingPt && editingPt.hours > 0 ? String(editingPt.hours) : "";
  const initStart = editingPt?.dateStart ?? (initStatus === "playing" ? todayIso() : "");
  const initEnd = editingPt?.dateEnd ?? "";
  const initNotes = editingPt?.notes ?? "";
  const platforms = getDynamicPlatformsForGame(game, initPlatform);

  return `
    <form class="playthrough-form" id="detail-replay-form" novalidate>
      <div class="d-section-label">${editingPt ? "Editar Replay" : "Registrar novo Replay"}</div>
      <div class="form-grid">
        <div class="form-field">
          <label for="pt-platform">Plataforma</label>
          <select id="pt-platform" name="platform" class="form-select">
            <option value="">Selecionar…</option>
            ${platforms
              .map(
                (p) =>
                  `<option value="${esc(p)}"${p === initPlatform ? " selected" : ""}>${esc(p)}</option>`,
              )
              .join("")}
          </select>
        </div>

        <div class="form-field">
          <label for="pt-status">Status</label>
          <select id="pt-status" name="status" class="form-select">
            ${STATUS_ORDER.map(
              (s) =>
                `<option value="${s}"${s === initStatus ? " selected" : ""}>${esc(STATUS[s].label)}</option>`,
            ).join("")}
          </select>
        </div>

        <div class="form-field">
          <label for="pt-hours">Horas desta jogada</label>
          <input
            type="number"
            id="pt-hours"
            name="hours"
            class="form-input"
            min="0"
            max="100000"
            step="0.5"
            inputmode="decimal"
            placeholder="0"
            value="${esc(initHours)}"
          />
        </div>

        <div class="form-field">
          <label for="pt-start">Início</label>
          <input type="date" id="pt-start" name="dateStart" class="form-input" value="${esc(initStart)}" />
        </div>

        <div class="form-field">
          <label for="pt-end">Fim / Zerado em</label>
          <input type="date" id="pt-end" name="dateEnd" class="form-input" value="${esc(initEnd)}" />
        </div>

        <div class="form-field full">
          <label for="pt-notes">Notas da jogada <span class="muted">(opcional)</span></label>
          <input
            type="text"
            id="pt-notes"
            name="notes"
            class="form-input"
            maxlength="2000"
            placeholder="Ex: New Game+, build de mago, modo difícil…"
            value="${esc(initNotes)}"
          />
        </div>
      </div>

      <span class="field-error" id="pt-err" role="alert"></span>

      <div style="display:flex;justify-content:flex-end;gap:8px">
        <button type="button" class="btn-ghost btn-sm" id="pt-cancel-btn">Cancelar</button>
        <button type="submit" class="btn-primary btn-sm" id="pt-save-btn">
          ${editingPt ? "Salvar replay" : "Adicionar replay"}
        </button>
      </div>
    </form>
  `;
}

function renderPlaythroughsSection(game: Game): string {
  const pts = game.playthroughs ?? [];
  const primaryDates = [
    game.dateStart ? `Início: ${formatDateBR(game.dateStart)}` : null,
    game.dateEnd ? `Fim: ${formatDateBR(game.dateEnd)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const itemsHtml: string[] = [];

  if (pts.length > 0) {
    itemsHtml.push(`
      <div class="playthrough-item">
        <div class="playthrough-main">
          <div class="playthrough-header">
            <strong>Jogada #1 (Principal)</strong>
            ${renderStatusBadge(game.status)}
          </div>
          <div class="playthrough-meta tabular">
            ${[
              game.platform || null,
              game.hours > 0 ? formatHours(game.hours) : null,
              primaryDates || null,
            ]
              .filter(Boolean)
              .join(" · ") || "Sem detalhes adicionais"}
          </div>
        </div>
      </div>
    `);

    pts.forEach((pt: Playthrough, idx: number) => {
      const ptDates = [
        pt.dateStart ? `Início: ${formatDateBR(pt.dateStart)}` : null,
        pt.dateEnd ? `Fim: ${formatDateBR(pt.dateEnd)}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      itemsHtml.push(`
        <div class="playthrough-item">
          <div class="playthrough-main">
            <div class="playthrough-header">
              <strong>Replay #${idx + 2}</strong>
              ${renderStatusBadge(pt.status)}
            </div>
            <div class="playthrough-meta tabular">
              ${[
                pt.platform || null,
                pt.hours > 0 ? formatHours(pt.hours) : null,
                ptDates || null,
              ]
                .filter(Boolean)
                .join(" · ") || "Sem detalhes adicionais"}
            </div>
            ${pt.notes ? `<div class="playthrough-note">${esc(pt.notes)}</div>` : ""}
          </div>
          <div class="playthrough-actions">
            <button type="button" class="icon-btn" data-pt-edit="${esc(pt.id)}" aria-label="Editar Replay #${idx + 2}" title="Editar replay">
              ${icon("edit", "", 14)}
            </button>
            <button type="button" class="icon-btn del" data-pt-del="${esc(pt.id)}" aria-label="Remover Replay #${idx + 2}" title="Remover replay">
              ${icon("trash", "", 14)}
            </button>
          </div>
        </div>
      `);
    });
  }

  return `
    <div>
      <div class="detail-zone-header" style="margin-block-end:8px">
        <div class="d-section-label" style="margin:0">
          ${icon("repeat", "", 13)} Jogadas &amp; Replays ${pts.length > 0 ? `(${pts.length + 1})` : ""}
        </div>
        <button type="button" class="btn-subtle btn-sm" id="detail-toggle-replay-btn" aria-expanded="${replayFormOpen}">
          ${icon(replayFormOpen ? "close" : "plus", "", 13)}
          <span>${replayFormOpen ? "Fechar formulário" : "Registrar Replay"}</span>
        </button>
      </div>
      ${
        itemsHtml.length
          ? `<div class="playthrough-list">${itemsHtml.join("")}</div>`
          : `<p class="field-hint" style="margin:0">Rejogou este título em outro ano ou plataforma? Registre um replay sem duplicar o jogo.</p>`
      }
      ${renderReplayFormHtml(game)}
    </div>
  `;
}

function renderTimeToBeatSection(game: Game): string {
  const ttb = game.igdb?.timeToBeat;
  if (!ttb || (!ttb.hastily && !ttb.normally && !ttb.completely)) return "";

  const totalHours = getGameTotalHours(game);
  const benchmark = ttb.normally ?? ttb.hastily ?? ttb.completely ?? 0;
  const pct =
    benchmark > 0 ? Math.min(100, Math.round((totalHours / benchmark) * 100)) : 0;

  return `
    <div class="ttb-section">
      <div class="d-section-label">${icon("clock", "", 13)} Tempo estimado (IGDB)</div>
      <div class="ttb-grid">
        ${
          ttb.hastily
            ? `<div class="ttb-card"><div class="ttb-lbl">História</div><div class="ttb-val tabular">${esc(formatHours(ttb.hastily))}</div></div>`
            : ""
        }
        ${
          ttb.normally
            ? `<div class="ttb-card"><div class="ttb-lbl">Principal + Extra</div><div class="ttb-val tabular">${esc(formatHours(ttb.normally))}</div></div>`
            : ""
        }
        ${
          ttb.completely
            ? `<div class="ttb-card"><div class="ttb-lbl">100% Completo</div><div class="ttb-val tabular">${esc(formatHours(ttb.completely))}</div></div>`
            : ""
        }
      </div>
      ${
        benchmark > 0
          ? `<div style="margin-block-start:10px">
              <div style="display:flex;justify-content:space-between;font-size:0.78rem;color:var(--text-secondary);margin-block-end:5px">
                <span>Seu progresso (${esc(formatHours(totalHours))} jogadas)</span>
                <span class="tabular">${pct}% de ~${esc(formatHours(benchmark))}</span>
              </div>
              <div class="ttb-progress-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Progresso em relação ao tempo estimado">
                <div class="ttb-progress-fill" style="width:${pct}%"></div>
              </div>
            </div>`
          : ""
      }
    </div>
  `;
}

function renderSimilarGamesSection(game: Game): string {
  const similars = game.igdb?.similarGames ?? [];
  if (!similars.length) return "";

  return `
    <div>
      <div class="d-section-label">${icon("sparkles", "", 13)} Jogos similares</div>
      <div class="similar-games-grid">
        ${similars
          .slice(0, 6)
          .map((sim: IgdbSimilarGame) => {
            const existing = store.findGameByIgdbId(sim.id);
            const cover = sim.coverImageId
              ? igdbService.igdbImageUrl(sim.coverImageId, "cover_big")
              : safeUrl(sim.cover_url);
            const grad = getDeterministicCoverGradient(sim.name);
            const isAdding = addingSimilarId === sim.id;

            return `
              <div class="similar-game-card">
                <div class="similar-game-cover" style="${cover ? "" : `background:${grad.bg}`}">
                  ${
                    cover
                      ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async" />`
                      : `<span aria-hidden="true">${esc(safeInitial(sim.name))}</span>`
                  }
                </div>
                <div class="similar-game-title" title="${esc(sim.name)}">${esc(sim.name)}</div>
                ${
                  existing
                    ? `<button type="button" class="btn-ghost btn-sm" data-sim-open="${esc(existing.id)}" style="inline-size:100%">
                        ${icon("check", "", 12)} Na biblioteca
                      </button>`
                    : `<button type="button" class="btn-subtle btn-sm" data-sim-wishlist="${sim.id}" style="inline-size:100%" ${isAdding ? "disabled" : ""}>
                        ${icon("plus", "", 12)} Wishlist
                      </button>`
                }
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

function captureFocusAndScroll(): { scrollTop: number; focusSelector: string | null } {
  if (!dialogEl) return { scrollTop: 0, focusSelector: null };
  const body = dialogEl.querySelector<HTMLElement>(".modal-body");
  const scrollTop = body ? body.scrollTop : 0;

  let focusSelector: string | null = null;
  const active = document.activeElement;
  if (active instanceof HTMLElement && dialogEl.contains(active)) {
    if (active.id) {
      focusSelector = `#${CSS.escape(active.id)}`;
    } else if (active.dataset.quickHours) {
      focusSelector = `[data-quick-hours="${CSS.escape(active.dataset.quickHours)}"]`;
    } else if (active.dataset.toggleList) {
      focusSelector = `[data-toggle-list="${CSS.escape(active.dataset.toggleList)}"]`;
    } else if (active.dataset.ptEdit) {
      focusSelector = `[data-pt-edit="${CSS.escape(active.dataset.ptEdit)}"]`;
    } else if (active.dataset.simWishlist) {
      focusSelector = `[data-sim-wishlist="${CSS.escape(active.dataset.simWishlist)}"]`;
    } else if (active.dataset.bannerPick !== undefined) {
      focusSelector = `[data-banner-pick="${CSS.escape(active.dataset.bannerPick)}"]`;
    }
  }
  return { scrollTop, focusSelector };
}

function restoreFocusAndScroll(snap: { scrollTop: number; focusSelector: string | null }): void {
  if (!dialogEl) return;
  const body = dialogEl.querySelector<HTMLElement>(".modal-body");
  if (body && snap.scrollTop > 0) {
    body.scrollTop = snap.scrollTop;
  }
  if (snap.focusSelector) {
    const el = dialogEl.querySelector<HTMLElement>(snap.focusSelector);
    el?.focus({ preventScroll: true });
  }
}

function renderDetailContent(game: Game, preserveViewport = false): void {
  if (!dialogEl) return;
  const saved = preserveViewport ? captureFocusAndScroll() : null;

  const ig = game.igdb;
  const grad = getDeterministicCoverGradient(game.id || game.title);
  const cover = getGameCoverUrl(game);
  const heroCandidates = buildHeroCandidates(game, cover);
  const firstHero = heroCandidates[0] ?? null;
  const statusInfo = STATUS[game.status];
  const lists = store.getState().lists;
  const totalHours = getGameTotalHours(game);
  const ssIds = getScreenshotIds(game);

  screenshotHugeUrls = ssIds.map((sid) =>
    igdbService.igdbImageUrl(sid, "screenshot_huge"),
  );

  const devText = ig?.developers?.length
    ? ig.developers.join(", ")
    : ig?.developer || null;
  const pubText = ig?.publishers?.length ? ig.publishers.join(", ") : null;
  const releaseLabel =
    ig?.releaseDateHuman ||
    (ig?.releaseDate ? formatDateBR(ig.releaseDate) : null) ||
    (ig?.year ? String(ig.year) : null);

  const heroSub = [devText, releaseLabel].filter(Boolean).join(" · ");

  const infoItems: Array<[string, string]> = [];
  if (devText) infoItems.push(["Desenvolvedor", devText]);
  if (pubText) infoItems.push(["Publicadora", pubText]);
  if (releaseLabel) infoItems.push(["Lançamento", releaseLabel]);
  if (ig?.platforms?.length) infoItems.push(["Plataformas IGDB", ig.platforms.join(", ")]);
  if (ig?.franchises?.length) infoItems.push(["Franquia", ig.franchises.join(", ")]);
  if (ig?.collections?.length) infoItems.push(["Série / Coleção", ig.collections.join(", ")]);

  const startFormatted = formatDateBR(game.dateStart);
  const endFormatted = formatDateBR(game.dateEnd);
  const daysBetween = diffDays(game.dateStart, game.dateEnd);

  const displayScore = ig?.totalRating ?? ig?.rating ?? null;
  const websites = (ig?.websites ?? []).filter((w) => Boolean(safeUrl(w.url)));

  const hasIgdbZone = Boolean(ig);

  dialogEl.innerHTML = `
    <div class="detail-hero" style="background:${grad.bg}">
      ${
        firstHero
          ? `<img
              class="hero-bg-img${firstHero.isCover ? " hero-bg-img--cover" : ""}"
              ${firstHero.isMedia ? `data-hero-media-url="${esc(firstHero.url)}"` : `src="${esc(firstHero.url)}"`}
              data-hero-source="${esc(firstHero.source)}"
              alt=""
              aria-hidden="true"
              decoding="async"
              data-hero-fallbacks="${esc(JSON.stringify(heroCandidates.slice(1)))}"
            />`
          : ""
      }
      <div class="hero-content">
        ${
          cover
            ? `<img class="detail-cover-img" src="${esc(cover)}" alt="Capa de ${esc(game.title)}" />`
            : `<div class="detail-cover-ph" style="background:${grad.bg}" aria-hidden="true">${esc(safeInitial(game.title))}</div>`
        }
        <div class="hero-text">
          <h2 class="detail-game-title" id="detail-dialog-title">${esc(game.title)}</h2>
          ${heroSub ? `<div class="detail-game-sub">${esc(heroSub)}</div>` : ""}
          <div class="detail-genres">
            ${
              ig?.gameType && ig.gameType !== "Jogo Base"
                ? `<span class="game-type-badge game-type-badge--edition">${esc(ig.gameType)}</span>`
                : ""
            }
            ${(ig?.genres ?? [])
              .map((g) => `<span class="d-genre">${esc(g)}</span>`)
              .join("")}
          </div>
        </div>
      </div>
      <div class="detail-hero-actions">
        <button
          type="button"
          class="detail-banner-btn${bannerPickerOpen ? " is-active" : ""}"
          id="detail-banner-toggle"
          aria-expanded="${bannerPickerOpen}"
          aria-controls="detail-banner-picker"
          title="Trocar banner do jogo"
        >
          ${icon("image", "", 14)}
          <span>Trocar banner</span>
        </button>
        <button type="button" class="modal-close detail-close-abs" id="detail-close-btn" aria-label="Fechar detalhes">
          ${icon("close", "", 17)}
        </button>
      </div>
    </div>

    <div class="modal-body">
      ${renderBannerPickerPanel(game, cover, ssIds)}
      <!-- ZONA 1: MEUS DADOS -->
      <section class="detail-zone" aria-label="Meus dados pessoais">
        <div class="detail-zone-header">
          <h3 class="detail-zone-title">${icon("user", "", 15)} Meus Dados</h3>
          <div class="d-actions" style="margin:0">
            <button type="button" class="btn-subtle btn-sm" id="detail-edit-btn">
              ${icon("edit", "", 14)} Editar
            </button>
            <button type="button" class="btn-danger-outline btn-sm" id="detail-del-btn">
              ${icon("trash", "", 14)} Remover
            </button>
          </div>
        </div>

        <div class="d-user-stats">
          <div class="d-stat-card">
            <div class="d-stat-lbl">Status</div>
            <div class="d-stat-val status-text--${game.status}">${esc(statusInfo.label)}</div>
          </div>
          <div class="d-stat-card">
            <div class="d-stat-lbl">Minha nota</div>
            <div class="d-stat-val">${game.rating > 0 ? renderStars(game.rating) : '<span class="muted">—</span>'}</div>
          </div>
          <div class="d-stat-card">
            <div class="d-stat-lbl">Horas totais</div>
            <div class="d-stat-val tabular">${totalHours > 0 ? esc(formatHours(totalHours)) : "—"}</div>
          </div>
          <div class="d-stat-card">
            <div class="d-stat-lbl">Plataforma</div>
            <div class="d-stat-val">${game.platform ? esc(game.platform) : "—"}</div>
          </div>
        </div>

        <div class="d-quick-bar">
          <span class="d-quick-label">Ações rápidas:</span>
          <button type="button" class="btn-subtle btn-sm" data-quick-hours="1">
            ${icon("clock", "", 13)} +1h
          </button>
          <button type="button" class="btn-subtle btn-sm" data-quick-hours="5">
            ${icon("clock", "", 13)} +5h
          </button>
          <label for="detail-quick-status" class="sr-only">Alterar status rapidamente</label>
          <select id="detail-quick-status" class="control-select" style="margin-inline-start:auto">
            ${STATUS_ORDER.map(
              (s) =>
                `<option value="${s}"${s === game.status ? " selected" : ""}>${esc(STATUS[s].label)}</option>`,
            ).join("")}
          </select>
        </div>

        ${
          startFormatted || endFormatted
            ? `<div class="d-dates-row">
                ${
                  startFormatted
                    ? `<div class="d-date-chip"><span class="d-date-chip-lbl">Início</span><span class="d-date-chip-val tabular">${esc(startFormatted)}</span></div>`
                    : ""
                }
                ${
                  endFormatted
                    ? `<div class="d-date-chip"><span class="d-date-chip-lbl">Fim / Zerado</span><span class="d-date-chip-val tabular">${esc(endFormatted)}</span></div>`
                    : ""
                }
                ${
                  daysBetween !== null && daysBetween >= 0
                    ? `<span class="d-days-badge tabular">${icon("clock", "", 13)} ${daysBetween === 0 ? "Mesmo dia" : `${daysBetween} dias`}</span>`
                    : ""
                }
              </div>`
            : ""
        }

        ${renderPlaythroughsSection(game)}

        ${
          lists.length
            ? `<div>
                <div class="d-section-label">Listas</div>
                <div class="tag-selector">
                  ${lists
                    .map((l) => {
                      const inList = store.isGameInList(l.id, game.id, game.igdb?.id);
                      return `<button
                        type="button"
                        class="tag-sel-option${inList ? " selected" : ""}"
                        data-toggle-list="${esc(l.id)}"
                        aria-pressed="${inList}"
                      >
                        ${inList ? icon("check", "", 12) : icon("plus", "", 12)}
                        <span>${esc(l.name)}</span>
                      </button>`;
                    })
                    .join("")}
                </div>
              </div>`
            : ""
        }

        <div>
          <div class="d-section-label">Notas pessoais</div>
          <div class="d-notes-box note-images-dropzone" id="detail-notes-dropzone">
            ${
              game.notes?.trim()
                ? `<div class="detail-notes-val">${esc(game.notes)}</div>`
                : `<div class="detail-notes-empty">Sem notas pessoais ainda.</div>`
            }
            ${renderNoteImagesBlock(game)}
          </div>
        </div>

        ${
          game.tags?.length
            ? `<div>
                <div class="d-section-label">Tags pessoais</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px">
                  ${game.tags.map((t) => `<span class="tag-pill">${esc(t)}</span>`).join("")}
                </div>
              </div>`
            : ""
        }
      </section>

      <!-- ZONA 2: FICHA IGDB -->
      ${
        hasIgdbZone && ig
          ? `<section class="detail-zone" aria-label="Ficha do catálogo IGDB">
              <div class="detail-zone-header">
                <h3 class="detail-zone-title">${icon("globe", "", 15)} Ficha IGDB</h3>
                <button type="button" class="btn-ghost btn-sm" id="detail-refresh-igdb" ${refreshingIgdb ? "disabled" : ""}>
                  ${
                    refreshingIgdb
                      ? '<progress class="gv-spinner" aria-label="Atualizando"></progress><span>Atualizando…</span>'
                      : `${icon("refresh", "", 13)}<span>Atualizar IGDB</span>`
                  }
                </button>
              </div>

              ${renderTimeToBeatSection(game)}

              ${
                displayScore
                  ? `<div class="igdb-rating-bar">
                      <div>
                        <div class="igdb-score-num tabular">${Math.round(displayScore)}</div>
                        <div class="igdb-score-label">IGDB Score${ig.aggregatedRating ? ` · Crítica ${Math.round(ig.aggregatedRating)}` : ""}</div>
                      </div>
                      <div class="igdb-bar-track" aria-hidden="true">
                        <div class="igdb-bar-fill" style="width:${Math.max(0, Math.min(100, displayScore))}%"></div>
                      </div>
                    </div>`
                  : ""
              }

              ${
                ig.summary
                  ? `<div>
                      <div class="d-section-label">Sobre o jogo</div>
                      <p class="detail-summary" style="max-inline-size:65ch">${esc(ig.summary)}</p>
                    </div>`
                  : ""
              }

              ${
                infoItems.length
                  ? `<div class="d-info-grid">
                      ${infoItems
                        .map(
                          ([lbl, val]) =>
                            `<div class="d-info-card"><div class="d-info-lbl">${esc(lbl)}</div><div class="d-info-val">${esc(val)}</div></div>`,
                        )
                        .join("")}
                    </div>`
                  : ""
              }

              ${
                websites.length
                  ? `<div>
                      <div class="d-section-label">Lojas &amp; Links oficiais</div>
                      <div class="detail-links-row">
                        ${websites
                          .map(
                            (w) => `<a
                              class="store-chip"
                              href="${esc(safeUrl(w.url) || "#")}"
                              target="_blank"
                              rel="noopener noreferrer"
                            >${icon("external-link", "", 13)}<span>${esc(w.label)}</span></a>`,
                          )
                          .join("")}
                      </div>
                    </div>`
                  : ""
              }

              ${renderTrailerSection(game)}

              ${
                ssIds.length
                  ? `<div>
                      <div class="d-section-label">Screenshots</div>
                      <div class="screenshots-strip">
                        ${ssIds
                          .map(
                            (sid, idx) =>
                              `<button type="button" class="ss-thumb-btn" data-ss-idx="${idx}" aria-label="Ampliar captura de tela ${idx + 1}">
                                <img class="ss-thumb" src="${esc(igdbService.igdbImageUrl(sid, "screenshot_med"))}" alt="" loading="lazy" decoding="async" />
                              </button>`,
                          )
                          .join("")}
                      </div>
                    </div>`
                  : ""
              }

              ${renderSimilarGamesSection(game)}
            </section>`
          : ""
      }
    </div>
  `;

  if (saved) {
    restoreFocusAndScroll(saved);
  }

  // Hydrate private /api/media hero banner when chosen by user
  const heroMediaImg = dialogEl.querySelector<HTMLImageElement>(
    "img.hero-bg-img[data-hero-media-url]",
  );
  if (heroMediaImg?.dataset.heroMediaUrl) {
    resolveHeroMediaImg(heroMediaImg, heroMediaImg.dataset.heroMediaUrl);
  }

  hydrateNoteImages(game.noteImages ?? []);
}

async function autoEnrichGameIfNeeded(game: Game, force = false): Promise<void> {
  const igdbId = game.igdb?.id;
  if (!igdbId) return;
  const needsEnrich =
    force ||
    !game.igdb?.syncedAt ||
    game.igdb?.timeToBeat === undefined ||
    game.igdb?.artworkSchemaVersion !== 3;
  if (!needsEnrich) return;
  if (!force && !store.getState().user) return;

  const signal = enrichAbort.next();
  if (force) {
    refreshingIgdb = true;
    renderDetailContent(game, true);
  }

  try {
    const res = await igdbService.fetchGameDetails(igdbId, signal, force);
    if (signal.aborted || currentGameId !== game.id) return;

    if (!res.ok) {
      if (force) {
        showToast(res.message || "Não foi possível atualizar dados do IGDB.", {
          tone: res.errorKind === "auth_required" ? "warning" : "error",
        });
      }
      return;
    }

    if (res.data) {
      const latest = store.getState().games.find((g) => g.id === game.id);
      if (!latest) return;
      const mergedIgdb = {
        ...latest.igdb,
        ...res.data,
        syncedAt: res.data.syncedAt ?? Date.now(),
      };
      const updated = await store.updateGame(game.id, { igdb: mergedIgdb });
      if (currentGameId === game.id && dialogEl?.open) {
        const hasActiveTrailer = Boolean(
          dialogEl.querySelector(".detail-trailer-iframe"),
        );
        if (force || !hasActiveTrailer) {
          renderDetailContent(updated, true);
        }
      }
      if (force) {
        showToast("Ficha IGDB atualizada!", { tone: "success" });
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    if (force) {
      showToast("Erro ao atualizar ficha IGDB.", { tone: "error" });
    }
  } finally {
    if (force) {
      refreshingIgdb = false;
      const latest = currentGameId
        ? store.getState().games.find((g) => g.id === currentGameId)
        : undefined;
      if (latest && dialogEl?.open) {
        renderDetailContent(latest, true);
      }
    }
  }
}

async function handleAddSimilarToWishlist(
  game: Game,
  similarId: number,
): Promise<void> {
  const sim = game.igdb?.similarGames?.find((s) => s.id === similarId);
  if (!sim || addingSimilarId !== null) return;
  if (store.findGameByIgdbId(sim.id)) {
    showToast("Este jogo já está na sua biblioteca.", { tone: "info" });
    return;
  }

  addingSimilarId = sim.id;
  renderDetailContent(game, true);
  try {
    await store.addGame({
      title: sim.name,
      platform: "",
      status: "wishlist",
      rating: 0,
      hours: 0,
      notes: "",
      igdb: {
        id: sim.id,
        name: sim.name,
        coverImageId: sim.coverImageId,
        cover_url: sim.coverImageId
          ? igdbService.igdbImageUrl(sim.coverImageId, "cover_big")
          : sim.cover_url ?? null,
        summary: null,
        genres: [],
        rating: sim.rating ?? null,
        year: sim.year ?? null,
        developer: null,
        platforms: [],
        screenshots: [],
      },
    });
    showToast(`"${sim.name}" adicionado à Wishlist!`, { tone: "success" });
  } catch (err) {
    showToast(
      err instanceof Error ? err.message : "Erro ao adicionar à Wishlist.",
      { tone: "error" },
    );
  } finally {
    addingSimilarId = null;
    const latest = currentGameId
      ? store.getState().games.find((g) => g.id === currentGameId)
      : undefined;
    if (latest && dialogEl?.open) {
      renderDetailContent(latest, true);
    }
  }
}

function getDetailDialog(): HTMLDialogElement {
  if (dialogEl) return dialogEl;
  dialogEl = ensureDialogMount(
    "detail-dialog",
    "gv-dialog gv-dialog--lg",
    "detail-dialog-title",
    "any",
  );

  // Hero banner fallback cascade (capture phase; no inline onerror)
  dialogEl.addEventListener(
    "error",
    (e) => {
      const target = e.target;
      if (
        target instanceof HTMLImageElement &&
        target.classList.contains("hero-bg-img")
      ) {
        advanceHeroFallback(target);
      }
    },
    true,
  );

  dialogEl.addEventListener(
    "load",
    (e) => {
      const target = e.target;
      if (
        !(target instanceof HTMLImageElement) ||
        !target.classList.contains("hero-bg-img")
      ) {
        return;
      }
      if (target.naturalWidth < 120 || target.naturalHeight < 60) {
        advanceHeroFallback(target);
        return;
      }
      // Client-side double safety net: reject ultra-wide logos (>2.30) or vertical art (<1.25)
      // when using automatic IGDB artwork (never overrides user-chosen banner or cover fallback).
      if (target.dataset.heroSource === "artwork") {
        const ratio = target.naturalWidth / target.naturalHeight;
        if (ratio > 2.3 || ratio < 1.25) {
          advanceHeroFallback(target);
        }
      }
    },
    true,
  );

  dialogEl.addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;
    if (!currentGameId || !dialogEl) return;

    if (target.closest("#detail-close-btn")) {
      closeDialog(dialogEl);
      return;
    }

    if (target.closest("#detail-banner-toggle")) {
      bannerPickerOpen = !bannerPickerOpen;
      const game = store.getState().games.find((g) => g.id === currentGameId);
      if (game) {
        renderDetailContent(game, true);
        if (bannerPickerOpen) {
          dialogEl
            .querySelector<HTMLElement>("#detail-banner-picker")
            ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      }
      return;
    }

    if (target.closest("#detail-banner-close")) {
      bannerPickerOpen = false;
      const game = store.getState().games.find((g) => g.id === currentGameId);
      if (game) renderDetailContent(game, true);
      return;
    }

    const bannerPickBtn = target.closest<HTMLButtonElement>("[data-banner-pick]");
    if (bannerPickBtn && bannerPickBtn.dataset.bannerPick !== undefined) {
      if (savingBanner) return;
      const nextUrl = bannerPickBtn.dataset.bannerPick.trim() || null;
      const targetGameId = currentGameId;
      savingBanner = true;
      try {
        const updated = await store.updateGame(targetGameId, {
          bannerUrl: nextUrl,
        });
        if (currentGameId === targetGameId && dialogEl?.open) {
          renderDetailContent(updated, true);
        }
        showToast(
          nextUrl ? "Banner atualizado!" : "Banner restaurado para automático.",
          { tone: "success" },
        );
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Erro ao atualizar banner.",
          { tone: "error" },
        );
      } finally {
        savingBanner = false;
        const latest = currentGameId
          ? store.getState().games.find((g) => g.id === currentGameId)
          : undefined;
        if (latest && dialogEl?.open) {
          renderDetailContent(latest, true);
        }
      }
      return;
    }

    if (target.closest("#detail-edit-btn")) {
      const id = currentGameId;
      closeDialog(dialogEl);
      openEditGameModal(id);
      return;
    }

    if (target.closest("#detail-refresh-igdb")) {
      const game = store.getState().games.find((g) => g.id === currentGameId);
      if (game) void autoEnrichGameIfNeeded(game, true);
      return;
    }

    if (target.closest("#detail-toggle-replay-btn")) {
      replayFormOpen = !replayFormOpen;
      editingPlaythroughId = null;
      const game = store.getState().games.find((g) => g.id === currentGameId);
      if (game) {
        renderDetailContent(game, true);
        if (replayFormOpen) {
          dialogEl.querySelector<HTMLElement>("#pt-platform")?.focus();
        }
      }
      return;
    }

    if (target.closest("#pt-cancel-btn")) {
      replayFormOpen = false;
      editingPlaythroughId = null;
      const game = store.getState().games.find((g) => g.id === currentGameId);
      if (game) renderDetailContent(game, true);
      return;
    }

    const ptEditBtn = target.closest<HTMLButtonElement>("[data-pt-edit]");
    if (ptEditBtn?.dataset.ptEdit) {
      editingPlaythroughId = ptEditBtn.dataset.ptEdit;
      replayFormOpen = true;
      const game = store.getState().games.find((g) => g.id === currentGameId);
      if (game) {
        renderDetailContent(game, true);
        dialogEl.querySelector<HTMLElement>("#pt-platform")?.focus();
      }
      return;
    }

    const ptDelBtn = target.closest<HTMLButtonElement>("[data-pt-del]");
    if (ptDelBtn?.dataset.ptDel) {
      const ptId = ptDelBtn.dataset.ptDel;
      const confirmed = await openConfirm({
        title: "Remover replay?",
        message: "Deseja remover este registro de replay do histórico?",
        confirmLabel: "Remover",
        cancelLabel: "Cancelar",
        tone: "danger",
      });
      if (!confirmed || !currentGameId) return;
      try {
        const updated = await store.deletePlaythrough(currentGameId, ptId);
        if (editingPlaythroughId === ptId) {
          editingPlaythroughId = null;
          replayFormOpen = false;
        }
        renderDetailContent(updated, true);
        showToast("Replay removido.", { tone: "info" });
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Erro ao remover replay.",
          { tone: "error" },
        );
      }
      return;
    }

    if (target.closest("#detail-del-btn")) {
      const game = store.getState().games.find((g) => g.id === currentGameId);
      if (!game) return;
      const confirmed = await openConfirm({
        title: "Remover jogo?",
        message: `Tem certeza que deseja remover "${game.title}" da sua biblioteca?`,
        confirmLabel: "Remover",
        cancelLabel: "Cancelar",
        tone: "danger",
      });
      if (!confirmed) return;
      closeDialog(dialogEl);
      const removed = store.deleteGame(game.id, 5200);
      if (removed) {
        showToast(`"${removed.title}" removido.`, {
          tone: "info",
          duration: 5000,
          onPause: () => store.pausePendingDelete(),
          onResume: (rem) => store.resumePendingDelete(rem),
          onDismiss: (reason) => {
            if (reason !== "action") store.flushPendingDelete();
          },
          action: {
            label: "Desfazer",
            onClick: () => {
              const restored = store.undoDeleteGame();
              if (restored) {
                showToast(`"${restored.title}" restaurado!`, { tone: "success" });
              }
            },
          },
        });
      }
      return;
    }

    const hourBtn = target.closest<HTMLButtonElement>("[data-quick-hours]");
    if (hourBtn) {
      const delta = Number(hourBtn.dataset.quickHours || 0);
      if (delta > 0) {
        hourBtn.disabled = true;
        try {
          const updated = await store.quickAddHours(currentGameId, delta);
          renderDetailContent(updated, true);
          showToast(
            `+${delta}h registradas (${formatHours(getGameTotalHours(updated))}).`,
            { tone: "success" },
          );
        } catch (err) {
          showToast(
            err instanceof Error ? err.message : "Erro ao atualizar horas.",
            { tone: "error" },
          );
          hourBtn.disabled = false;
        }
      }
      return;
    }

    const listBtn = target.closest<HTMLButtonElement>("[data-toggle-list]");
    if (listBtn) {
      const listId = listBtn.dataset.toggleList;
      if (!listId) return;
      listBtn.disabled = true;
      try {
        const res = await store.toggleLibraryGameInList(listId, currentGameId);
        const refreshed = store.getState().games.find((g) => g.id === currentGameId);
        if (refreshed) renderDetailContent(refreshed, true);
        showToast(
          res.added
            ? `Adicionado à lista "${res.list.name}".`
            : `Removido da lista "${res.list.name}".`,
          { tone: "success" },
        );
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Erro ao atualizar lista.",
          { tone: "error" },
        );
        listBtn.disabled = false;
      }
      return;
    }

    const simOpenBtn = target.closest<HTMLButtonElement>("[data-sim-open]");
    if (simOpenBtn?.dataset.simOpen) {
      const targetId = simOpenBtn.dataset.simOpen;
      const targetGame = store.getState().games.find((g) => g.id === targetId);
      if (targetGame) {
        cleanupTrailerIframes();
        currentGameId = targetGame.id;
        replayFormOpen = false;
        editingPlaythroughId = null;
        activeTrailerIdx = 0;
        bannerPickerOpen = false;
        savingBanner = false;
        renderDetailContent(targetGame, false);
        void autoEnrichGameIfNeeded(targetGame, false);
      }
      return;
    }

    const simWishlistBtn = target.closest<HTMLButtonElement>("[data-sim-wishlist]");
    if (simWishlistBtn?.dataset.simWishlist) {
      const game = store.getState().games.find((g) => g.id === currentGameId);
      const simId = Number(simWishlistBtn.dataset.simWishlist);
      if (game && Number.isFinite(simId)) {
        void handleAddSimilarToWishlist(game, simId);
      }
      return;
    }

    const trailerPlayBtn = target.closest<HTMLButtonElement>("[data-trailer-play]");
    if (trailerPlayBtn?.dataset.trailerPlay) {
      const videoId = trailerPlayBtn.dataset.trailerPlay;
      const embedBox = dialogEl.querySelector<HTMLElement>("#detail-trailer-embed");
      if (embedBox && YOUTUBE_ID_RE.test(videoId)) {
        const gameTitle = embedBox.dataset.gameTitle || "Jogo";
        embedBox.innerHTML = `<iframe
          class="detail-trailer-iframe"
          src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?autoplay=1&rel=0"
          title="Trailer oficial de ${esc(gameTitle)}"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowfullscreen
          referrerpolicy="strict-origin-when-cross-origin"
        ></iframe>`;
      }
      return;
    }

    const trailerTabBtn = target.closest<HTMLButtonElement>("[data-trailer-tab]");
    if (trailerTabBtn?.dataset.trailerVid) {
      const nextIdx = Number(trailerTabBtn.dataset.trailerTab || 0);
      const nextVid = trailerTabBtn.dataset.trailerVid;
      if (YOUTUBE_ID_RE.test(nextVid)) {
        activeTrailerIdx = Number.isFinite(nextIdx) ? nextIdx : 0;
        cleanupTrailerIframes();
        dialogEl
          .querySelectorAll<HTMLButtonElement>("[data-trailer-tab]")
          .forEach((tab) => {
            const isSel = tab === trailerTabBtn;
            tab.classList.toggle("is-active", isSel);
            tab.setAttribute("aria-selected", String(isSel));
          });
        const embedBox = dialogEl.querySelector<HTMLElement>("#detail-trailer-embed");
        if (embedBox) {
          const gameTitle = embedBox.dataset.gameTitle || "Jogo";
          embedBox.dataset.videoId = nextVid;
          embedBox.innerHTML = renderTrailerPreviewInner(nextVid, gameTitle);
        }
      }
      return;
    }

    if (target.closest("#detail-note-img-add")) {
      dialogEl.querySelector<HTMLInputElement>("#detail-note-img-input")?.click();
      return;
    }

    const noteImgDelBtn = target.closest<HTMLButtonElement>("[data-note-img-del]");
    if (noteImgDelBtn?.dataset.noteImgDel) {
      const imageId = noteImgDelBtn.dataset.noteImgDel;
      const confirmed = await openConfirm({
        title: "Remover print?",
        message: "Deseja remover este print anexado às notas pessoais?",
        confirmLabel: "Remover",
        cancelLabel: "Cancelar",
        tone: "danger",
      });
      if (!confirmed || !currentGameId) return;
      try {
        await store.removeNoteImage(currentGameId, imageId);
        resolvedNoteImageUrls.delete(imageId);
        const latest = store.getState().games.find((g) => g.id === currentGameId);
        if (latest && dialogEl?.open) {
          renderDetailContent(latest, true);
        }
        showToast("Print removido.", { tone: "info" });
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Erro ao remover print.",
          { tone: "error" },
        );
      }
      return;
    }

    const noteImgOpenBtn = target.closest<HTMLButtonElement>("[data-note-img-open]");
    if (noteImgOpenBtn) {
      const clickedIdx = Number(noteImgOpenBtn.dataset.noteImgOpen || 0);
      const game = store.getState().games.find((g) => g.id === currentGameId);
      const imgs = game?.noteImages ?? [];
      if (!imgs.length) return;
      const resolvedList: string[] = [];
      let mappedIdx = 0;
      for (let i = 0; i < imgs.length; i += 1) {
        const img = imgs[i];
        let url = resolvedNoteImageUrls.get(img.id);
        if (!url) {
          try {
            url = await mediaService.resolveNoteImageUrl(img);
            resolvedNoteImageUrls.set(img.id, url);
          } catch {
            continue;
          }
        }
        if (i === clickedIdx) {
          mappedIdx = resolvedList.length;
        }
        resolvedList.push(url);
      }
      if (resolvedList.length) {
        openLightbox(resolvedList, mappedIdx);
      } else {
        showToast("Não foi possível abrir o print.", { tone: "error" });
      }
      return;
    }

    const ssBtn = target.closest<HTMLButtonElement>("[data-ss-idx]");
    if (ssBtn) {
      openLightbox(screenshotHugeUrls, Number(ssBtn.dataset.ssIdx || 0));
    }
  });

  dialogEl.addEventListener("change", async (e) => {
    const targetEl = e.target as HTMLInputElement | HTMLSelectElement;
    if (!currentGameId) return;

    if (targetEl.id === "detail-note-img-input" && targetEl instanceof HTMLInputElement) {
      const files = Array.from(targetEl.files ?? []);
      targetEl.value = "";
      if (files.length) {
        void handleNoteImageFiles(files);
      }
      return;
    }

    const select = targetEl as HTMLSelectElement;

    if (select.id === "pt-status" && dialogEl) {
      const nextSt = select.value as GameStatus;
      const startInput = dialogEl.querySelector<HTMLInputElement>("#pt-start");
      const endInput = dialogEl.querySelector<HTMLInputElement>("#pt-end");
      const today = todayIso();
      if (nextSt === "playing" && startInput && !startInput.value) {
        startInput.value = today;
      }
      if (nextSt === "completed" && endInput && !endInput.value) {
        if (!startInput?.value || today >= startInput.value) {
          endInput.value = today;
        }
      }
      return;
    }

    if (select.id !== "detail-quick-status") return;
    const nextStatus = select.value as GameStatus;
    try {
      const updated = await store.quickSetStatus(currentGameId, nextStatus);
      renderDetailContent(updated, true);
      showToast(`Status alterado para ${STATUS[nextStatus].label}.`, {
        tone: "success",
      });
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Erro ao alterar status.",
        { tone: "error" },
      );
    }
  });

  dialogEl.addEventListener("submit", async (e) => {
    const form = e.target as HTMLFormElement;
    if (form.id !== "detail-replay-form" || !currentGameId) return;
    e.preventDefault();

    const platEl = form.querySelector<HTMLSelectElement>("#pt-platform")!;
    const statusEl = form.querySelector<HTMLSelectElement>("#pt-status")!;
    const hoursEl = form.querySelector<HTMLInputElement>("#pt-hours")!;
    const startEl = form.querySelector<HTMLInputElement>("#pt-start")!;
    const endEl = form.querySelector<HTMLInputElement>("#pt-end")!;
    const notesEl = form.querySelector<HTMLInputElement>("#pt-notes")!;
    const errEl = form.querySelector<HTMLElement>("#pt-err")!;
    const saveBtn = form.querySelector<HTMLButtonElement>("#pt-save-btn")!;

    errEl.textContent = "";
    const range = validateDateRange(startEl.value, endEl.value);
    if (!range.valid) {
      errEl.textContent = range.error ?? "Intervalo de datas inválido.";
      endEl.focus();
      return;
    }

    saveBtn.disabled = true;
    try {
      let updated: Game;
      if (editingPlaythroughId) {
        updated = await store.updatePlaythrough(
          currentGameId,
          editingPlaythroughId,
          {
            platform: platEl.value.trim(),
            status: statusEl.value as GameStatus,
            hours: clampHours(hoursEl.value || 0),
            dateStart: startEl.value || null,
            dateEnd: endEl.value || null,
            notes: notesEl.value.trim() || null,
          },
        );
        showToast("Replay atualizado!", { tone: "success" });
      } else {
        updated = await store.addPlaythrough(currentGameId, {
          platform: platEl.value.trim(),
          status: statusEl.value as GameStatus,
          hours: clampHours(hoursEl.value || 0),
          dateStart: startEl.value || undefined,
          dateEnd: endEl.value || undefined,
          notes: notesEl.value.trim() || undefined,
        });
        showToast("Replay registrado!", { tone: "success" });
      }
      replayFormOpen = false;
      editingPlaythroughId = null;
      renderDetailContent(updated, true);
    } catch (err) {
      errEl.textContent =
        err instanceof Error ? err.message : "Erro ao salvar replay.";
    } finally {
      saveBtn.disabled = false;
    }
  });

  // Drag & Drop over notes dropzone
  dialogEl.addEventListener("dragover", (e) => {
    const dz = (e.target as HTMLElement | null)?.closest<HTMLElement>(
      "#detail-notes-dropzone",
    );
    if (!dz) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    dz.classList.add("is-dragover");
  });

  dialogEl.addEventListener("dragleave", (e) => {
    const dz = (e.target as HTMLElement | null)?.closest<HTMLElement>(
      "#detail-notes-dropzone",
    );
    if (!dz) return;
    if (!dz.contains(e.relatedTarget as Node | null)) {
      dz.classList.remove("is-dragover");
    }
  });

  dialogEl.addEventListener("drop", (e) => {
    const dz = (e.target as HTMLElement | null)?.closest<HTMLElement>(
      "#detail-notes-dropzone",
    );
    if (!dz) return;
    e.preventDefault();
    dz.classList.remove("is-dragover");
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length) {
      void handleNoteImageFiles(files);
    }
  });

  // Clipboard paste (Ctrl+V) for screenshots while detail dialog is open
  if (!pasteListenerBound) {
    pasteListenerBound = true;
    document.addEventListener("paste", (e: ClipboardEvent) => {
      if (!dialogEl?.open || !currentGameId) return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const imageFiles: File[] = [];
      for (const item of items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (!imageFiles.length) return;
      e.preventDefault();
      void handleNoteImageFiles(imageFiles);
    });
  }

  dialogEl.addEventListener("close", () => {
    cleanupTrailerIframes();
    enrichAbort.abort();
    noteImageHydrateToken += 1;
    heroResolveToken += 1;
    currentGameId = null;
    replayFormOpen = false;
    editingPlaythroughId = null;
    refreshingIgdb = false;
    addingSimilarId = null;
    activeTrailerIdx = 0;
    uploadingNoteImagesCount = 0;
    bannerPickerOpen = false;
    savingBanner = false;
    resolvedNoteImageUrls.clear();
    if (dialogEl) {
      dialogEl.innerHTML = "";
    }
  });

  return dialogEl;
}

export function openDetailModal(
  gameId: string,
  opts?: OpenDetailOptions,
): void {
  const game = store.getState().games.find((g) => g.id === gameId);
  if (!game) return;
  currentGameId = gameId;
  replayFormOpen = Boolean(opts?.openReplayForm);
  editingPlaythroughId = null;
  activeTrailerIdx = 0;
  bannerPickerOpen = false;
  savingBanner = false;
  const dlg = getDetailDialog();
  renderDetailContent(game, false);
  openDialog(dlg, replayFormOpen ? "#pt-platform" : "#detail-close-btn");

  void autoEnrichGameIfNeeded(game, false);
}
