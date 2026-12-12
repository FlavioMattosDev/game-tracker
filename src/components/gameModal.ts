import {
  FALLBACK_PLATFORMS,
  normalizePlatformName,
  STATUS,
  STATUS_ORDER,
} from "../config/constants";
import * as igdbService from "../services/igdb";
import * as mediaService from "../services/media";
import { store } from "../state/store";
import type {
  Game,
  GameCreateInput,
  GameStatus,
  GameUpdateInput,
  IgdbGame,
  NoteImage,
} from "../types/models";
import { diffDays, todayIso, validateDateRange } from "../utils/dates";
import { debounce } from "../utils/dom";
import { icon } from "../utils/icons";
import { clampHours, esc, safeHttpsUrl, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";
import { openAuthModal } from "./authModal";
import { openConfirm } from "./confirmModal";
import { openDetailModal } from "./detailModal";
import { openLightbox } from "./lightbox";
import {
  closeDialog,
  ensureDialogMount,
  openDialog,
  requestCloseDialog,
  setDialogCloseGuard,
} from "./dialog";

export interface OpenAddGamePrefill {
  title?: string;
  platform?: string;
  status?: GameStatus;
  igdb?: IgdbGame | null;
}

let dialogEl: HTMLDialogElement | null = null;
let editId: string | null = null;
let selectedStatus: GameStatus = "playing";
let selectedRating = 0;
let selectedTags: string[] = [];
let selectedIgdb: IgdbGame | null = null;
let acResults: IgdbGame[] = [];
let acFocusIdx = -1;
let acOpen = false;
let saving = false;
let bypassCloseGuard = false;
let initialSnapshot = "";
let gmUploadingNoteImages = 0;
let gmNoteImageHydrateToken = 0;
let gmPasteListenerBound = false;

interface PendingNoteFile {
  tempId: string;
  file: File;
  previewUrl: string;
}
let pendingNoteFiles: PendingNoteFile[] = [];
const gmResolvedNoteImageUrls = new Map<string, string>();

const acAbort = igdbService.createAbortableController();
const detailsAbort = igdbService.createAbortableController();

function gameTypeBadgeClass(gameType?: string | null): string {
  const lower = (gameType || "").toLowerCase();
  if (!lower || lower.includes("base")) return "game-type-badge--base";
  if (lower.includes("dlc")) return "game-type-badge--dlc";
  if (lower.includes("expans")) return "game-type-badge--expansion";
  if (lower.includes("remake")) return "game-type-badge--remake";
  if (lower.includes("remaster")) return "game-type-badge--remaster";
  if (lower.includes("edi")) return "game-type-badge--edition";
  if (lower.includes("bundle") || lower.includes("pack")) return "game-type-badge--bundle";
  if (lower.includes("mod")) return "game-type-badge--mod";
  return "game-type-badge--base";
}

function getPreviewCoverUrl(igdb: IgdbGame | null): string | null {
  if (!igdb) return null;
  if (igdb.coverImageId) {
    return igdbService.igdbImageUrl(igdb.coverImageId, "cover_big_2x");
  }
  return safeUrl(igdb.cover_url);
}

function getPlatformOptionsForCurrentState(currentPlatform: string): {
  options: string[];
  fromIgdb: boolean;
} {
  const igdbPlatforms = (selectedIgdb?.platforms ?? [])
    .map((p) => normalizePlatformName(p))
    .filter(Boolean);

  const uniqueIgdb = Array.from(new Set(igdbPlatforms));
  if (uniqueIgdb.length > 0) {
    const list =
      currentPlatform && !uniqueIgdb.includes(currentPlatform)
        ? [currentPlatform, ...uniqueIgdb]
        : uniqueIgdb;
    return { options: list, fromIgdb: true };
  }

  const fallback: string[] = [...FALLBACK_PLATFORMS];
  const list =
    currentPlatform && !fallback.includes(currentPlatform)
      ? [currentPlatform, ...fallback]
      : fallback;
  return { options: list, fromIgdb: false };
}

function renderPlatformSelect(preferredPlatform?: string): void {
  if (!dialogEl) return;
  const platSelect = dialogEl.querySelector<HTMLSelectElement>("#gm-platform");
  const hintEl = dialogEl.querySelector<HTMLElement>("#gm-platform-hint");
  if (!platSelect) return;

  const current = preferredPlatform !== undefined ? preferredPlatform : platSelect.value;
  const { options, fromIgdb } = getPlatformOptionsForCurrentState(current);

  platSelect.innerHTML = [
    `<option value="">Selecionar…</option>`,
    ...options.map(
      (p) =>
        `<option value="${esc(p)}"${p === current ? " selected" : ""}>${esc(p)}</option>`,
    ),
  ].join("");
  platSelect.value = options.includes(current) ? current : "";

  if (hintEl) {
    hintEl.textContent = fromIgdb
      ? `Plataformas oficiais deste título no IGDB (${options.length})`
      : "Lista padrão para cadastro manual";
  }
}

function renderStatusSegmentedMarkup(): string {
  return STATUS_ORDER.map(
    (s) => `
      <button
        type="button"
        class="status-seg-btn"
        data-gm-status="${s}"
        aria-pressed="${s === selectedStatus}"
      >${esc(STATUS[s].label)}</button>`,
  ).join("");
}

function updateStatusSegmentedUi(): void {
  if (!dialogEl) return;
  dialogEl.querySelectorAll<HTMLButtonElement>("[data-gm-status]").forEach((btn) => {
    const active = btn.dataset.gmStatus === selectedStatus;
    btn.setAttribute("aria-pressed", String(active));
    btn.classList.toggle("is-active", active);
  });

  // Contextual progressive disclosure: hide Rating, Hours & Dates when status is wishlist
  const isWishlist = selectedStatus === "wishlist";
  const ratingField = dialogEl.querySelector<HTMLElement>("#gm-rating-field");
  const hoursField = dialogEl.querySelector<HTMLElement>("#gm-hours-field");
  const datesField = dialogEl.querySelector<HTMLElement>("#gm-dates-field");

  if (ratingField) ratingField.hidden = isWishlist;
  if (hoursField) hoursField.hidden = isWishlist;
  if (datesField) datesField.hidden = isWishlist;
}

function renderStarsMarkup(): string {
  return [1, 2, 3, 4, 5]
    .map(
      (n) => `
      <label class="star-radio-label${n <= selectedRating ? " is-on" : ""}" data-star="${n}">
        <input
          type="radio"
          name="game-rating"
          value="${n}"
          class="visually-hidden"
          ${selectedRating === n ? "checked" : ""}
        />
        <span class="sr-only">${n} estrela${n > 1 ? "s" : ""}</span>
        ${icon("star-fill", "", 20)}
      </label>`,
    )
    .join("");
}

function renderTagSelectorMarkup(): string {
  const allTags = store.getState().tags;
  const merged = Array.from(new Set([...allTags, ...selectedTags]));
  if (!merged.length) {
    return `<span class="tag-sel-empty">Nenhuma tag criada ainda. Crie uma abaixo para organizar sua biblioteca.</span>`;
  }
  return merged
    .map((tag) => {
      const active = selectedTags.includes(tag);
      return `<button
        type="button"
        class="tag-sel-option${active ? " selected" : ""}"
        data-tag-toggle="${esc(tag)}"
        aria-pressed="${active}"
      >
        ${active ? icon("check", "", 12) : ""}
        <span>${esc(tag)}</span>
      </button>`;
    })
    .join("");
}

function updateStarVisuals(hoverValue = 0): void {
  if (!dialogEl) return;
  const activeVal = hoverValue > 0 ? hoverValue : selectedRating;
  dialogEl.querySelectorAll<HTMLElement>(".star-radio-label").forEach((lbl) => {
    const n = Number(lbl.dataset.star || 0);
    lbl.classList.toggle("is-on", n <= activeVal);
  });
  const clearBtn = dialogEl.querySelector<HTMLButtonElement>("#gm-star-clear");
  if (clearBtn) clearBtn.hidden = selectedRating === 0;
}

function updateDateDuration(): void {
  if (!dialogEl) return;
  const startVal =
    dialogEl.querySelector<HTMLInputElement>("#gm-date-start")?.value || "";
  const endVal =
    dialogEl.querySelector<HTMLInputElement>("#gm-date-end")?.value || "";
  const infoEl = dialogEl.querySelector<HTMLElement>("#gm-date-duration");
  const errEl = dialogEl.querySelector<HTMLElement>("#gm-date-err");
  const endInput = dialogEl.querySelector<HTMLInputElement>("#gm-date-end");

  const validation = validateDateRange(startVal, endVal);
  if (!validation.valid) {
    if (errEl) errEl.textContent = validation.error ?? "Intervalo inválido.";
    endInput?.setAttribute("aria-invalid", "true");
    if (infoEl) infoEl.hidden = true;
    return;
  }

  if (errEl) errEl.textContent = "";
  endInput?.removeAttribute("aria-invalid");

  const days = diffDays(startVal, endVal);
  if (infoEl && days !== null && days >= 0) {
    infoEl.innerHTML = `${icon("clock", "", 13)}<span>${days === 0 ? "Zerado no mesmo dia" : `${days} dia${days !== 1 ? "s" : ""} entre início e fim`}</span>`;
    infoEl.hidden = false;
  } else if (infoEl) {
    infoEl.hidden = true;
  }
}

function renderDuplicateBanner(): void {
  if (!dialogEl) return;
  const box = dialogEl.querySelector<HTMLElement>("#gm-duplicate-banner");
  if (!box) return;

  if (editId || !selectedIgdb?.id) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }

  const existing = store.findGameByIgdbId(selectedIgdb.id);
  if (!existing) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }

  box.hidden = false;
  box.className = "inline-banner inline-banner--info";
  box.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:8px;inline-size:100%">
      <div style="display:flex;align-items:center;gap:8px">
        ${icon("info", "", 16)}
        <span><strong>"${esc(existing.title)}"</strong> já está na sua biblioteca (${esc(STATUS[existing.status].label)}). Em vez de duplicar, você pode registrar um Replay no mesmo jogo:</span>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        <button type="button" class="btn-primary btn-sm" data-gm-open-replay="${esc(existing.id)}">
          ${icon("repeat", "", 14)} Registrar Replay (nova jogada)
        </button>
        <button type="button" class="btn-subtle btn-sm" data-gm-open-existing="${esc(existing.id)}">
          Abrir registro existente
        </button>
      </div>
    </div>
  `;
}

function updateIgdbPreview(): void {
  if (!dialogEl) return;
  const preview = dialogEl.querySelector<HTMLElement>("#gm-igdb-preview");
  const unlinkBtn = dialogEl.querySelector<HTMLButtonElement>("#gm-adv-unlink-igdb");
  if (!preview) return;

  renderDuplicateBanner();

  if (!selectedIgdb) {
    preview.hidden = true;
    if (unlinkBtn) unlinkBtn.hidden = true;
    return;
  }

  preview.hidden = false;
  if (unlinkBtn) unlinkBtn.hidden = false;

  const img = preview.querySelector<HTMLImageElement>("#gm-igdb-img");
  const title = preview.querySelector<HTMLElement>("#gm-igdb-title");
  const meta = preview.querySelector<HTMLElement>("#gm-igdb-meta");
  const genres = preview.querySelector<HTMLElement>("#gm-igdb-genres");

  const safeCover = getPreviewCoverUrl(selectedIgdb);
  if (img) {
    if (safeCover) {
      img.src = safeCover;
      img.alt = `Capa de ${selectedIgdb.name}`;
      img.hidden = false;
    } else {
      img.hidden = true;
      img.removeAttribute("src");
    }
  }
  if (title) {
    const typeBadge = selectedIgdb.gameType
      ? ` <span class="game-type-badge ${gameTypeBadgeClass(selectedIgdb.gameType)}">${esc(selectedIgdb.gameType)}</span>`
      : "";
    title.innerHTML = `${esc(selectedIgdb.name)}${typeBadge}`;
  }
  if (meta) {
    const parts = [
      selectedIgdb.developer,
      selectedIgdb.releaseDateHuman || selectedIgdb.year,
      selectedIgdb.timeToBeat?.normally
        ? `~${selectedIgdb.timeToBeat.normally}h`
        : null,
    ].filter(Boolean);
    meta.textContent = parts.join(" · ");
  }
  if (genres) {
    genres.innerHTML = (selectedIgdb.genres ?? [])
      .slice(0, 4)
      .map((g) => `<span class="preview-genre">${esc(g)}</span>`)
      .join("");
  }
}

function closeAutocomplete(): void {
  if (!dialogEl) return;
  acAbort.abort();
  acResults = [];
  acFocusIdx = -1;
  acOpen = false;
  const dd = dialogEl.querySelector<HTMLElement>("#gm-igdb-dropdown");
  const titleInput = dialogEl.querySelector<HTMLInputElement>("#gm-title");
  if (dd) {
    dd.hidden = true;
    dd.innerHTML = "";
  }
  if (titleInput) {
    titleInput.setAttribute("aria-expanded", "false");
    titleInput.removeAttribute("aria-activedescendant");
  }
}

function renderAutocompleteMessage(html: string): void {
  if (!dialogEl) return;
  const dd = dialogEl.querySelector<HTMLElement>("#gm-igdb-dropdown");
  const titleInput = dialogEl.querySelector<HTMLInputElement>("#gm-title");
  if (!dd || !titleInput) return;

  acResults = [];
  acFocusIdx = -1;
  acOpen = true;
  dd.innerHTML = html;
  dd.hidden = false;
  titleInput.setAttribute("aria-expanded", "true");
  titleInput.removeAttribute("aria-activedescendant");
}

function renderAutocomplete(results: IgdbGame[], loading = false): void {
  if (!dialogEl) return;
  const dd = dialogEl.querySelector<HTMLElement>("#gm-igdb-dropdown");
  const titleInput = dialogEl.querySelector<HTMLInputElement>("#gm-title");
  if (!dd || !titleInput) return;

  if (loading) {
    renderAutocompleteMessage(
      `<div class="ac-loading"><progress class="gv-spinner" aria-label="Buscando"></progress><span>Buscando no catálogo IGDB…</span></div>`,
    );
    return;
  }

  acResults = results;
  acFocusIdx = -1;
  acOpen = true;

  if (!results.length) {
    renderAutocompleteMessage(
      `<div class="ac-loading">Nenhum título encontrado no IGDB. Você ainda pode salvar este jogo manualmente.</div>`,
    );
    return;
  }

  dd.innerHTML = results
    .map((item, idx) => {
      const inLib = Boolean(store.findGameByIgdbId(item.id));
      const plats = item.platforms.slice(0, 3).join(", ");
      const sub = [item.year, item.developer, plats].filter(Boolean).join(" · ");
      const cover = item.coverImageId
        ? igdbService.igdbImageUrl(item.coverImageId, "cover_small")
        : safeUrl(item.cover_url);
      const displayScore = item.totalRating ?? item.rating;
      const score = displayScore
        ? `<span class="ac-score tabular" title="Score IGDB">${Math.round(displayScore)}</span>`
        : "";
      const typeLabel = item.gameType || "Jogo Base";
      const typeBadge = `<span class="game-type-badge ${gameTypeBadgeClass(typeLabel)}">${esc(typeLabel)}</span>`;
      const inLibBadge = inLib
        ? `<span class="game-type-badge game-type-badge--in-library">Na biblioteca</span>`
        : "";

      return `<button
        type="button"
        role="option"
        id="gm-ac-opt-${idx}"
        class="ac-item"
        data-ac-idx="${idx}"
        aria-selected="false"
      >
        ${
          cover
            ? `<img class="ac-cover" src="${esc(cover)}" alt="" loading="lazy" />`
            : `<span class="ac-placeholder" aria-hidden="true">${icon("gamepad", "", 18)}</span>`
        }
        <span class="ac-info" style="flex:1;min-inline-size:0">
          <span class="ac-name-row">
            <span class="ac-name">${esc(item.name)}</span>
            ${typeBadge}
            ${inLibBadge}
          </span>
          ${sub ? `<span class="ac-sub" style="display:block">${esc(sub)}</span>` : ""}
        </span>
        ${score}
      </button>`;
    })
    .join("");

  dd.hidden = false;
  titleInput.setAttribute("aria-expanded", "true");
}

function updateAcFocus(): void {
  if (!dialogEl) return;
  const titleInput = dialogEl.querySelector<HTMLInputElement>("#gm-title");
  const opts = dialogEl.querySelectorAll<HTMLButtonElement>(".ac-item");
  opts.forEach((opt, i) => {
    const active = i === acFocusIdx;
    opt.setAttribute("aria-selected", String(active));
    opt.classList.toggle("focused", active);
    if (active) {
      opt.scrollIntoView({ block: "nearest" });
      titleInput?.setAttribute("aria-activedescendant", opt.id);
    }
  });
  if (acFocusIdx < 0) {
    titleInput?.removeAttribute("aria-activedescendant");
  }
}

async function enrichSelectedIgdbDetails(igdbId: number): Promise<void> {
  const signal = detailsAbort.next();
  try {
    const res = await igdbService.fetchGameDetails(igdbId, signal);
    if (signal.aborted || !res.ok || !res.data) return;
    if (selectedIgdb?.id !== igdbId) return;

    selectedIgdb = { ...selectedIgdb, ...res.data };
    const platSelect = dialogEl?.querySelector<HTMLSelectElement>("#gm-platform");
    const prevPlat = platSelect?.value ?? "";
    const nextPlat =
      prevPlat && selectedIgdb.platforms.includes(prevPlat)
        ? prevPlat
        : selectedIgdb.platforms[0] ?? prevPlat;
    renderPlatformSelect(nextPlat);

    // If unreleased game on new add, auto-suggest wishlist
    if (
      !editId &&
      selectedIgdb.releaseDate &&
      selectedIgdb.releaseDate > todayIso() &&
      selectedStatus === "playing"
    ) {
      applyStatusSelection("wishlist", false);
    }

    updateIgdbPreview();
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
  }
}

function pickAutocomplete(index: number): void {
  const picked = acResults[index];
  if (!picked || !dialogEl) return;

  selectedIgdb = picked;
  const titleInput = dialogEl.querySelector<HTMLInputElement>("#gm-title");
  const coverInput = dialogEl.querySelector<HTMLInputElement>("#gm-cover-url");

  if (titleInput) titleInput.value = picked.name;

  // Clear stale manual coverUrl so it never silently overrides the new official IGDB cover
  if (coverInput && coverInput.value.trim()) {
    coverInput.value = "";
    showToast("URL de capa manual limpa para exibir a capa oficial do IGDB.", {
      tone: "info",
    });
  }

  // Dynamically populate platform select exclusively with this IGDB game's platforms
  const firstPlat = picked.platforms[0] ?? "";
  renderPlatformSelect(firstPlat);

  // Smart status default: future release -> wishlist
  if (!editId && picked.releaseDate && picked.releaseDate > todayIso()) {
    applyStatusSelection("wishlist", false);
  }

  updateIgdbPreview();
  closeAutocomplete();

  // Enrich full IGDB details (timeToBeat, artworks, similarGames, stores, trailer, etc.)
  void enrichSelectedIgdbDetails(picked.id);
}

function applyStatusSelection(nextStatus: GameStatus, userInitiated = true): void {
  selectedStatus = nextStatus;
  updateStatusSegmentedUi();
  if (!dialogEl) return;

  const startEl = dialogEl.querySelector<HTMLInputElement>("#gm-date-start");
  const endEl = dialogEl.querySelector<HTMLInputElement>("#gm-date-end");
  const detailsSection = dialogEl.querySelector<HTMLDetailsElement>("#gm-details-section");
  const today = todayIso();

  if (nextStatus === "playing" && startEl && !startEl.value) {
    startEl.value = today;
  }
  if (nextStatus === "completed" && endEl && !endEl.value) {
    if (!startEl?.value || today >= startEl.value) {
      endEl.value = today;
    }
    if (userInitiated && detailsSection) {
      detailsSection.open = true;
    }
  }
  updateDateDuration();
}

const runIgdbSearch = debounce(async (query: string) => {
  if (query.length < 2) {
    closeAutocomplete();
    return;
  }
  const signal = acAbort.next();
  renderAutocomplete([], true);
  try {
    const res = await igdbService.searchGamesResult(query, signal, 10);
    const currentVal =
      dialogEl?.querySelector<HTMLInputElement>("#gm-title")?.value.trim() ?? "";
    if (currentVal !== query) return;

    if (!res.ok) {
      if (res.errorKind === "auth_required") {
        renderAutocompleteMessage(`
          <div class="ac-loading" style="flex-direction:column;align-items:flex-start;gap:8px">
            <span>${icon("user", "", 15)} Faça login para buscar jogos no catálogo IGDB.</span>
            <button type="button" class="btn-primary btn-sm" data-ac-login="true">
              Entrar na conta
            </button>
          </div>
        `);
      } else if (res.errorKind === "rate_limited") {
        renderAutocompleteMessage(
          `<div class="ac-loading">${icon("alert", "", 15)}<span>Muitas buscas seguidas no IGDB. Aguarde alguns segundos e tente novamente.</span></div>`,
        );
      } else if (res.errorKind === "not_configured") {
        renderAutocompleteMessage(
          `<div class="ac-loading">${icon("info", "", 15)}<span>IGDB não configurado no servidor. Você pode cadastrar este jogo manualmente.</span></div>`,
        );
      } else {
        renderAutocompleteMessage(
          `<div class="ac-loading">${icon("alert", "", 15)}<span>${esc(res.message || "Erro ao consultar o IGDB.")}</span></div>`,
        );
      }
      return;
    }

    renderAutocomplete(res.data, false);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    renderAutocompleteMessage(
      `<div class="ac-loading">${icon("alert", "", 15)}<span>Erro de conexão ao buscar no IGDB.</span></div>`,
    );
  }
}, 320);

function setFormBanner(msg: string): void {
  const el = dialogEl?.querySelector<HTMLElement>("#gm-form-banner");
  if (!el) return;
  if (!msg) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.hidden = false;
  el.className = "inline-banner inline-banner--error";
  el.innerHTML = `${icon("alert", "", 16)}<span>${esc(msg)}</span>`;
}

function refreshTagSelectorDom(): void {
  const wrap = dialogEl?.querySelector<HTMLElement>("#gm-tag-selector");
  if (wrap) wrap.innerHTML = renderTagSelectorMarkup();
}

function computeFormSnapshot(): string {
  if (!dialogEl) return "";
  return JSON.stringify({
    title: dialogEl.querySelector<HTMLInputElement>("#gm-title")?.value.trim() ?? "",
    platform: dialogEl.querySelector<HTMLSelectElement>("#gm-platform")?.value ?? "",
    status: selectedStatus,
    rating: selectedRating,
    hours: dialogEl.querySelector<HTMLInputElement>("#gm-hours")?.value.trim() ?? "",
    coverUrl: dialogEl.querySelector<HTMLInputElement>("#gm-cover-url")?.value.trim() ?? "",
    dateStart: dialogEl.querySelector<HTMLInputElement>("#gm-date-start")?.value ?? "",
    dateEnd: dialogEl.querySelector<HTMLInputElement>("#gm-date-end")?.value ?? "",
    notes: dialogEl.querySelector<HTMLTextAreaElement>("#gm-notes")?.value.trim() ?? "",
    tags: [...selectedTags].sort(),
    igdbId: selectedIgdb?.id ?? null,
    pendingPrints: pendingNoteFiles.length,
  });
}

function isFormDirty(): boolean {
  return computeFormSnapshot() !== initialSnapshot;
}

function closeWithoutConfirm(): void {
  if (!dialogEl) return;
  bypassCloseGuard = true;
  closeDialog(dialogEl);
  bypassCloseGuard = false;
}

function getGameDialog(): HTMLDialogElement {
  if (dialogEl) return dialogEl;
  dialogEl = ensureDialogMount(
    "game-dialog",
    "gv-dialog gv-dialog--md",
    "gm-dialog-title",
    "any",
  );

  dialogEl.innerHTML = `
    <div class="modal-header">
      <h2 class="modal-title" id="gm-dialog-title">Adicionar Jogo</h2>
      <button type="button" class="modal-close" id="gm-close-btn" aria-label="Fechar formulário">
        ${icon("close", "", 17)}
      </button>
    </div>

    <form id="gm-form" novalidate style="display:flex;flex-direction:column;min-block-size:0;flex:1 1 auto">
      <div class="modal-body">
        <div id="gm-form-banner" role="alert" hidden></div>

        <div class="form-grid">
          <div class="form-field full">
            <label for="gm-title">
              Buscar no IGDB ou Título <span class="req-mark" aria-hidden="true">*</span>
              <span class="igdb-badge" id="gm-igdb-badge" hidden>IGDB</span>
            </label>
            <div class="igdb-field-wrap" id="gm-igdb-wrap">
              <input
                type="text"
                id="gm-title"
                name="title"
                class="form-input"
                placeholder="Digite para buscar no IGDB (ex: Elden Ring, Hollow Knight…)"
                maxlength="200"
                required
                autocomplete="off"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded="false"
                aria-controls="gm-igdb-dropdown"
                aria-describedby="gm-title-err"
              />
              <div
                id="gm-igdb-dropdown"
                class="ac-dropdown"
                role="listbox"
                aria-label="Resultados do IGDB"
                hidden
              ></div>
            </div>
            <span class="field-error" id="gm-title-err"></span>
          </div>

          <div class="form-field full" id="gm-duplicate-banner" role="status" hidden></div>

          <div class="form-field full">
            <div class="igdb-preview" id="gm-igdb-preview" hidden>
              <img id="gm-igdb-img" src="" alt="" />
              <div class="igdb-preview-info">
                <div class="igdb-preview-title" id="gm-igdb-title"></div>
                <div class="igdb-preview-meta" id="gm-igdb-meta"></div>
                <div class="igdb-preview-genres" id="gm-igdb-genres"></div>
              </div>
              <button type="button" class="icon-btn del" id="gm-igdb-clear" aria-label="Remover vínculo com IGDB" title="Remover vínculo IGDB">
                ${icon("close", "", 15)}
              </button>
            </div>
          </div>

          <fieldset class="form-fieldset full">
            <legend class="form-legend">Status</legend>
            <div class="status-seg" id="gm-status-seg" role="group" aria-label="Status do jogo"></div>
          </fieldset>

          <div class="form-field full">
            <label for="gm-platform">Plataforma</label>
            <select id="gm-platform" name="platform" class="form-select"></select>
            <span class="field-hint" id="gm-platform-hint"></span>
          </div>

          <fieldset class="form-fieldset" id="gm-rating-field">
            <legend class="form-legend">Minha nota (0–5)</legend>
            <div class="star-radio-group" id="gm-star-group">
              <div id="gm-stars-host" style="display:inline-flex;align-items:center"></div>
              <button type="button" class="star-clear-btn" id="gm-star-clear" hidden>Limpar</button>
            </div>
          </fieldset>

          <div class="form-field" id="gm-hours-field">
            <label for="gm-hours">Horas jogadas</label>
            <input
              type="number"
              id="gm-hours"
              name="hours"
              class="form-input"
              placeholder="0"
              min="0"
              max="100000"
              step="0.5"
              inputmode="decimal"
              aria-describedby="gm-hours-err"
            />
            <span class="field-error" id="gm-hours-err"></span>
          </div>

          <div class="form-field full">
            <div class="gm-notes-section">
              <label for="gm-notes">Notas pessoais &amp; Prints</label>
              <textarea
                id="gm-notes"
                name="notes"
                class="form-textarea"
                maxlength="10000"
                placeholder="Impressões, builds, progresso…"
              ></textarea>
              <div id="gm-note-images-field" hidden></div>
            </div>
          </div>

          <div class="form-field full">
            <details class="form-collapsible" id="gm-details-section">
              <summary>Datas e tags pessoais</summary>
              <div class="form-collapsible-body">
                <fieldset class="form-fieldset full" id="gm-dates-field">
                  <legend class="form-legend">Período de jogo</legend>
                  <div class="date-pair">
                    <div>
                      <label class="date-sub-label" for="gm-date-start">Início</label>
                      <input type="date" id="gm-date-start" name="dateStart" class="form-input" />
                    </div>
                    <div>
                      <label class="date-sub-label" for="gm-date-end">Fim / Zerado em</label>
                      <input type="date" id="gm-date-end" name="dateEnd" class="form-input" aria-describedby="gm-date-err" />
                    </div>
                  </div>
                  <span class="field-error" id="gm-date-err"></span>
                  <div class="date-info" id="gm-date-duration" hidden></div>
                </fieldset>

                <div class="form-field full">
                  <label for="gm-tag-new-input">Tags pessoais</label>
                  <div class="tag-selector" id="gm-tag-selector" role="group" aria-label="Selecionar tags"></div>
                  <div class="tag-sel-actions">
                    <input
                      type="text"
                      id="gm-tag-new-input"
                      class="form-input"
                      placeholder="Nova tag (ex: favorito, platinado, coop…)"
                      maxlength="28"
                    />
                    <button type="button" class="btn-subtle btn-sm" id="gm-tag-new-btn">
                      ${icon("plus", "", 14)} Criar tag
                    </button>
                  </div>
                </div>
              </div>
            </details>
          </div>

          <div class="form-field full">
            <details class="form-collapsible" id="gm-advanced-section">
              <summary>Opções avançadas (URL da capa / cadastro manual)</summary>
              <div class="form-collapsible-body">
                <div class="form-field full">
                  <label for="gm-cover-url">URL da capa personalizada <span class="muted">(somente https://)</span></label>
                  <input
                    type="url"
                    id="gm-cover-url"
                    name="coverUrl"
                    class="form-input"
                    placeholder="https://exemplo.com/capa.jpg"
                    inputmode="url"
                    aria-describedby="gm-cover-err"
                  />
                  <span class="field-error" id="gm-cover-err"></span>
                  <span class="field-hint">Opcional. Substitui a capa do IGDB ou define imagem para jogos sem cadastro no IGDB.</span>
                </div>
                <div class="form-field full">
                  <button type="button" class="btn-ghost btn-sm" id="gm-adv-unlink-igdb" hidden>
                    ${icon("close", "", 14)} Desvincular do IGDB (modo manual)
                  </button>
                </div>
              </div>
            </details>
          </div>
        </div>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn-ghost" id="gm-cancel-btn">Cancelar</button>
        <button type="submit" class="btn-primary" id="gm-save-btn">Salvar</button>
      </div>
    </form>
  `;

  setDialogCloseGuard(dialogEl, async () => {
    if (bypassCloseGuard || saving) return true;
    if (acOpen) {
      closeAutocomplete();
      return false;
    }
    if (!isFormDirty()) return true;
    return openConfirm({
      title: "Descartar alterações?",
      message: "Você tem alterações não salvas neste formulário. Deseja sair sem salvar?",
      confirmLabel: "Descartar",
      cancelLabel: "Continuar editando",
      tone: "danger",
    });
  });

  bindGameDialogEvents();
  return dialogEl;
}

function unlinkIgdb(): void {
  detailsAbort.abort();
  selectedIgdb = null;
  const platSelect = dialogEl?.querySelector<HTMLSelectElement>("#gm-platform");
  renderPlatformSelect(platSelect?.value ?? "");
  updateIgdbPreview();
}

function hydrateGameModalNoteImages(images: NoteImage[]): void {
  if (!dialogEl || !images.length) return;
  const token = ++gmNoteImageHydrateToken;
  const root = dialogEl;

  for (const img of images) {
    if (gmResolvedNoteImageUrls.has(img.id)) continue;
    void mediaService
      .resolveNoteImageUrl(img)
      .then((objectUrl) => {
        gmResolvedNoteImageUrls.set(img.id, objectUrl);
        if (token !== gmNoteImageHydrateToken || !root.open) return;
        const imgEl = root.querySelector<HTMLImageElement>(
          `img[data-gm-note-img-id="${CSS.escape(img.id)}"]`,
        );
        const cardEl = root.querySelector<HTMLElement>(
          `[data-gm-note-img-card="${CSS.escape(img.id)}"]`,
        );
        if (imgEl) imgEl.src = objectUrl;
        if (cardEl) cardEl.classList.remove("is-loading", "is-error");
      })
      .catch(() => {
        if (token !== gmNoteImageHydrateToken || !root.open) return;
        const cardEl = root.querySelector<HTMLElement>(
          `[data-gm-note-img-card="${CSS.escape(img.id)}"]`,
        );
        if (cardEl) {
          cardEl.classList.remove("is-loading");
          cardEl.classList.add("is-error");
        }
      });
  }
}

function revokePendingNoteFiles(): void {
  for (const item of pendingNoteFiles) {
    try {
      URL.revokeObjectURL(item.previewUrl);
    } catch {
      // ignore
    }
  }
  pendingNoteFiles = [];
}

function renderGameModalNoteImages(): void {
  const host = dialogEl?.querySelector<HTMLElement>("#gm-note-images-field");
  if (!host) return;

  const state = store.getState();
  const game = editId ? state.games.find((g) => g.id === editId) : undefined;
  if (editId && !game) {
    host.hidden = true;
    host.innerHTML = "";
    return;
  }

  host.hidden = false;
  const images = game?.noteImages ?? [];
  const pending = editId ? [] : pendingNoteFiles;
  const totalCount = images.length + pending.length;
  const gameTitle = game?.title ?? "novo jogo";
  const maxImages = mediaService.MAX_NOTE_IMAGES_PER_GAME;
  const isCloudAuth = Boolean(state.user && state.syncMode === "cloud");
  const atLimit = totalCount >= maxImages;
  const uploading = gmUploadingNoteImages > 0;

  host.innerHTML = `
    <div class="note-images-block note-images-block--form note-images-dropzone" id="gm-notes-dropzone">
      <div class="note-images-header">
        <span class="note-images-title">
          ${icon("image", "", 14)}
          <span>Prints pessoais</span>
          <span class="note-images-count tabular">${totalCount}/${maxImages}</span>
        </span>
        ${
          isCloudAuth
            ? `<div>
                <input
                  type="file"
                  id="gm-note-img-input"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  hidden
                />
                <button
                  type="button"
                  class="btn-subtle btn-sm"
                  id="gm-note-img-add"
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
              <span>Enviando print…${gmUploadingNoteImages > 1 ? ` (${gmUploadingNoteImages} restantes)` : ""}</span>
            </div>`
          : ""
      }

      ${
        totalCount > 0
          ? `<div class="note-images-grid">
              ${pending
                .map(
                  (item, idx) => `<div class="note-image-card" data-gm-pending-card="${esc(item.tempId)}">
                    <button
                      type="button"
                      class="note-image-open"
                      data-gm-pending-open="${idx}"
                      aria-label="Ampliar print pendente ${idx + 1}"
                    >
                      <img class="note-image-thumb" src="${esc(item.previewUrl)}" alt="Print pendente ${idx + 1} (será enviado ao salvar)" decoding="async" />
                    </button>
                    <button
                      type="button"
                      class="note-image-del"
                      data-gm-pending-del="${esc(item.tempId)}"
                      aria-label="Remover print pendente ${idx + 1}"
                      title="Remover print"
                    >
                      ${icon("close", "", 12)}
                    </button>
                  </div>`,
                )
                .join("")}
              ${images
                .map((img, idx) => {
                  const cachedUrl = gmResolvedNoteImageUrls.get(img.id) ?? "";
                  return `<div class="note-image-card${cachedUrl ? "" : " is-loading"}" data-gm-note-img-card="${esc(img.id)}">
                    <button
                      type="button"
                      class="note-image-open"
                      data-gm-note-img-open="${idx}"
                      aria-label="Ampliar print ${idx + 1} de ${images.length}"
                    >
                      <span class="note-image-skeleton" aria-hidden="true"></span>
                      <span class="note-image-error-msg" aria-hidden="true">Erro ao carregar</span>
                      <img
                        class="note-image-thumb"
                        data-gm-note-img-id="${esc(img.id)}"
                        ${cachedUrl ? `src="${esc(cachedUrl)}"` : ""}
                        alt="${esc(img.caption || `Print pessoal ${idx + 1} de ${gameTitle}`)}"
                        loading="lazy"
                        decoding="async"
                      />
                    </button>
                    <button
                      type="button"
                      class="note-image-del"
                      data-gm-note-img-del="${esc(img.id)}"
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
                  totalCount === 0
                    ? `Arraste imagens aqui, clique em <strong>Adicionar print</strong> ou cole com <kbd>Ctrl</kbd>+<kbd>V</kbd>${editId ? " (salvo automaticamente na nuvem)" : " (enviado ao salvar o jogo)"}.`
                    : `Arraste mais imagens aqui ou cole com <kbd>Ctrl</kbd>+<kbd>V</kbd>.${editId ? "" : " Os prints são enviados ao salvar o jogo."}`
                }
              </p>`
            : ""
      }
    </div>
  `;

  hydrateGameModalNoteImages(images);
}

async function handleGameModalNoteImageFiles(files: File[]): Promise<void> {
  if (!files.length) return;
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
    showToast("Selecione arquivos de imagem (PNG, JPG ou WebP).", {
      tone: "warning",
    });
    return;
  }

  // Creation mode: queue locally; files are uploaded after the game is saved
  if (!editId) {
    const room = Math.max(
      0,
      mediaService.MAX_NOTE_IMAGES_PER_GAME - pendingNoteFiles.length,
    );
    if (room <= 0) {
      showToast(
        `Limite máximo de ${mediaService.MAX_NOTE_IMAGES_PER_GAME} prints por jogo atingido.`,
        { tone: "warning" },
      );
      return;
    }
    for (const file of imageFiles.slice(0, room)) {
      pendingNoteFiles.push({
        tempId: `pending-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        previewUrl: URL.createObjectURL(file),
      });
    }
    if (imageFiles.length > room) {
      showToast(
        `Apenas ${room} ${room === 1 ? "print pôde ser adicionado" : "prints puderam ser adicionados"} (limite de ${mediaService.MAX_NOTE_IMAGES_PER_GAME}).`,
        { tone: "info" },
      );
    }
    renderGameModalNoteImages();
    return;
  }

  const gameId = editId;
  const currentGame = state.games.find((g) => g.id === gameId);
  if (!currentGame) return;

  const remaining = Math.max(
    0,
    mediaService.MAX_NOTE_IMAGES_PER_GAME - (currentGame.noteImages?.length ?? 0),
  );
  if (remaining <= 0) {
    showToast(
      `Limite máximo de ${mediaService.MAX_NOTE_IMAGES_PER_GAME} prints por jogo atingido.`,
      { tone: "warning" },
    );
    return;
  }

  const queue = imageFiles.slice(0, remaining);
  gmUploadingNoteImages += queue.length;
  renderGameModalNoteImages();

  let uploadedCount = 0;
  let lastError: string | null = null;

  for (const file of queue) {
    try {
      const uploaded = await store.addNoteImage(gameId, file);
      uploadedCount += 1;
      try {
        const resolved = await mediaService.resolveNoteImageUrl(uploaded);
        gmResolvedNoteImageUrls.set(uploaded.id, resolved);
      } catch {
        // Will hydrate asynchronously
      }
    } catch (err) {
      lastError =
        err instanceof Error ? err.message : "Erro ao enviar print.";
    } finally {
      gmUploadingNoteImages = Math.max(0, gmUploadingNoteImages - 1);
      if (editId === gameId && dialogEl?.open) {
        renderGameModalNoteImages();
      }
    }
  }

  if (uploadedCount > 0) {
    showToast(
      uploadedCount === 1
        ? "Print anexado!"
        : `${uploadedCount} prints anexados!`,
      { tone: "success" },
    );
  }
  if (lastError) {
    showToast(lastError, { tone: "error" });
  }
}

function bindGameDialogEvents(): void {
  if (!dialogEl) return;

  dialogEl.querySelector("#gm-close-btn")?.addEventListener("click", () => {
    if (dialogEl) void requestCloseDialog(dialogEl);
  });
  dialogEl.querySelector("#gm-cancel-btn")?.addEventListener("click", () => {
    if (dialogEl) void requestCloseDialog(dialogEl);
  });
  dialogEl.addEventListener("close", () => {
    closeAutocomplete();
    detailsAbort.abort();
    gmNoteImageHydrateToken += 1;
    gmUploadingNoteImages = 0;
    gmResolvedNoteImageUrls.clear();
    revokePendingNoteFiles();
  });

  // Title + IGDB Search-First autocomplete
  const titleInput = dialogEl.querySelector<HTMLInputElement>("#gm-title");
  titleInput?.addEventListener("input", () => {
    const errEl = dialogEl?.querySelector<HTMLElement>("#gm-title-err");
    if (errEl) errEl.textContent = "";
    titleInput.removeAttribute("aria-invalid");
    const q = titleInput.value.trim();
    if (q.length < 2) {
      closeAutocomplete();
      return;
    }
    runIgdbSearch(q);
  });

  titleInput?.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (!acOpen) return;

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeAutocomplete();
      return;
    }

    if (!acResults.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      acFocusIdx = Math.min(acFocusIdx + 1, acResults.length - 1);
      updateAcFocus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      acFocusIdx = Math.max(acFocusIdx - 1, 0);
      updateAcFocus();
    } else if (e.key === "Enter" && acFocusIdx >= 0) {
      e.preventDefault();
      pickAutocomplete(acFocusIdx);
    }
  });

  dialogEl.querySelector("#gm-igdb-dropdown")?.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-ac-login]")) {
      closeAutocomplete();
      closeWithoutConfirm();
      openAuthModal("login");
      return;
    }
    const btn = target.closest<HTMLButtonElement>("[data-ac-idx]");
    if (!btn) return;
    pickAutocomplete(Number(btn.dataset.acIdx));
  });

  dialogEl.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (acOpen && !target.closest("#gm-igdb-wrap")) {
      closeAutocomplete();
    }

    const replayBtn = target.closest<HTMLButtonElement>("[data-gm-open-replay]");
    if (replayBtn?.dataset.gmOpenReplay) {
      const id = replayBtn.dataset.gmOpenReplay;
      closeWithoutConfirm();
      openDetailModal(id, { openReplayForm: true });
      return;
    }

    const existingBtn = target.closest<HTMLButtonElement>("[data-gm-open-existing]");
    if (existingBtn?.dataset.gmOpenExisting) {
      const id = existingBtn.dataset.gmOpenExisting;
      closeWithoutConfirm();
      openDetailModal(id);
      return;
    }

    const gmPendingDelBtn = target.closest<HTMLButtonElement>("[data-gm-pending-del]");
    if (gmPendingDelBtn?.dataset.gmPendingDel) {
      const tempId = gmPendingDelBtn.dataset.gmPendingDel;
      const item = pendingNoteFiles.find((p) => p.tempId === tempId);
      if (item) {
        try {
          URL.revokeObjectURL(item.previewUrl);
        } catch {
          // ignore
        }
        pendingNoteFiles = pendingNoteFiles.filter((p) => p.tempId !== tempId);
        renderGameModalNoteImages();
      }
      return;
    }

    const gmPendingOpenBtn = target.closest<HTMLButtonElement>("[data-gm-pending-open]");
    if (gmPendingOpenBtn) {
      openLightbox(
        pendingNoteFiles.map((p) => p.previewUrl),
        Number(gmPendingOpenBtn.dataset.gmPendingOpen || 0),
      );
      return;
    }

    if (target.closest("#gm-note-img-add")) {
      dialogEl?.querySelector<HTMLInputElement>("#gm-note-img-input")?.click();
      return;
    }

    const gmDelImgBtn = target.closest<HTMLButtonElement>("[data-gm-note-img-del]");
    if (gmDelImgBtn?.dataset.gmNoteImgDel && editId) {
      const imageId = gmDelImgBtn.dataset.gmNoteImgDel;
      const targetGameId = editId;
      void (async () => {
        const confirmed = await openConfirm({
          title: "Remover print?",
          message: "Deseja remover este print anexado às notas pessoais?",
          confirmLabel: "Remover",
          cancelLabel: "Cancelar",
          tone: "danger",
        });
        if (!confirmed || editId !== targetGameId) return;
        try {
          await store.removeNoteImage(targetGameId, imageId);
          gmResolvedNoteImageUrls.delete(imageId);
          renderGameModalNoteImages();
          showToast("Print removido.", { tone: "info" });
        } catch (err) {
          showToast(
            err instanceof Error ? err.message : "Erro ao remover print.",
            { tone: "error" },
          );
        }
      })();
      return;
    }

    const gmOpenImgBtn = target.closest<HTMLButtonElement>("[data-gm-note-img-open]");
    if (gmOpenImgBtn && editId) {
      const clickedIdx = Number(gmOpenImgBtn.dataset.gmNoteImgOpen || 0);
      const game = store.getState().games.find((g) => g.id === editId);
      const imgs = game?.noteImages ?? [];
      if (!imgs.length) return;
      void (async () => {
        const resolvedList: string[] = [];
        let mappedIdx = 0;
        for (let i = 0; i < imgs.length; i += 1) {
          const img = imgs[i];
          let url = gmResolvedNoteImageUrls.get(img.id);
          if (!url) {
            try {
              url = await mediaService.resolveNoteImageUrl(img);
              gmResolvedNoteImageUrls.set(img.id, url);
            } catch {
              continue;
            }
          }
          if (i === clickedIdx) mappedIdx = resolvedList.length;
          resolvedList.push(url);
        }
        if (resolvedList.length) {
          openLightbox(resolvedList, mappedIdx);
        } else {
          showToast("Não foi possível abrir o print.", { tone: "error" });
        }
      })();
    }
  });

  dialogEl.addEventListener("change", (e) => {
    const input = e.target;
    if (input instanceof HTMLInputElement && input.id === "gm-note-img-input") {
      const files = Array.from(input.files ?? []);
      input.value = "";
      if (files.length) {
        void handleGameModalNoteImageFiles(files);
      }
    }
  });

  dialogEl.addEventListener("dragover", (e) => {
    const dz = (e.target as HTMLElement | null)?.closest<HTMLElement>(
      "#gm-notes-dropzone",
    );
    if (!dz) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    dz.classList.add("is-dragover");
  });

  // Clipboard paste (Ctrl+V) while the game form is open
  if (!gmPasteListenerBound) {
    gmPasteListenerBound = true;
    document.addEventListener("paste", (e: ClipboardEvent) => {
      if (!dialogEl?.open) return;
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
      void handleGameModalNoteImageFiles(imageFiles);
    });
  }

  dialogEl.addEventListener("dragleave", (e) => {
    const dz = (e.target as HTMLElement | null)?.closest<HTMLElement>(
      "#gm-notes-dropzone",
    );
    if (!dz) return;
    if (!dz.contains(e.relatedTarget as Node | null)) {
      dz.classList.remove("is-dragover");
    }
  });

  dialogEl.addEventListener("drop", (e) => {
    const dz = (e.target as HTMLElement | null)?.closest<HTMLElement>(
      "#gm-notes-dropzone",
    );
    if (!dz) return;
    e.preventDefault();
    dz.classList.remove("is-dragover");
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length) {
      void handleGameModalNoteImageFiles(files);
    }
  });

  dialogEl.querySelector("#gm-igdb-clear")?.addEventListener("click", unlinkIgdb);
  dialogEl.querySelector("#gm-adv-unlink-igdb")?.addEventListener("click", unlinkIgdb);

  // Status segmented control
  dialogEl.querySelector("#gm-status-seg")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-gm-status]");
    const next = btn?.dataset.gmStatus as GameStatus | undefined;
    if (next) {
      applyStatusSelection(next, true);
    }
  });

  // Stars radio group (pointer hover only for mouse to avoid sticky touch highlight)
  const starsHost = dialogEl.querySelector("#gm-stars-host");
  starsHost?.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.name === "game-rating") {
      selectedRating = Number(input.value) || 0;
      updateStarVisuals();
    }
  });
  starsHost?.addEventListener("pointerover", (e) => {
    if ((e as PointerEvent).pointerType === "touch") return;
    const lbl = (e.target as HTMLElement).closest<HTMLElement>(".star-radio-label");
    if (lbl) updateStarVisuals(Number(lbl.dataset.star || 0));
  });
  starsHost?.addEventListener("pointerleave", () => updateStarVisuals(0));

  dialogEl.querySelector("#gm-star-clear")?.addEventListener("click", () => {
    selectedRating = 0;
    dialogEl
      ?.querySelectorAll<HTMLInputElement>('input[name="game-rating"]')
      .forEach((r) => (r.checked = false));
    updateStarVisuals();
  });

  // Dates
  dialogEl
    .querySelector("#gm-date-start")
    ?.addEventListener("change", updateDateDuration);
  dialogEl
    .querySelector("#gm-date-end")
    ?.addEventListener("change", updateDateDuration);

  // Tags selection & inline creation
  dialogEl.querySelector("#gm-tag-selector")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-tag-toggle]",
    );
    if (!btn) return;
    const tag = btn.dataset.tagToggle ?? "";
    if (!tag) return;
    const idx = selectedTags.indexOf(tag);
    if (idx >= 0) selectedTags.splice(idx, 1);
    else selectedTags.push(tag);
    refreshTagSelectorDom();
  });

  const addInlineTag = async () => {
    const input = dialogEl?.querySelector<HTMLInputElement>("#gm-tag-new-input");
    if (!input) return;
    const raw = input.value.trim();
    if (!raw) return;
    try {
      const res = await store.addTag(raw);
      if (!selectedTags.includes(res.tag)) {
        selectedTags.push(res.tag);
      }
      input.value = "";
      refreshTagSelectorDom();
      showToast(
        res.created
          ? `Tag "${res.tag}" criada e selecionada.`
          : `Tag "${res.tag}" selecionada.`,
        { tone: "success" },
      );
    } catch (err) {
      setFormBanner(
        err instanceof Error
          ? err.message
          : "Não foi possível criar a tag. Tente novamente.",
      );
    }
  };

  dialogEl
    .querySelector("#gm-tag-new-btn")
    ?.addEventListener("click", () => void addInlineTag());

  dialogEl
    .querySelector<HTMLInputElement>("#gm-tag-new-input")
    ?.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter") {
        e.preventDefault();
        void addInlineTag();
      }
    });

  // Cover URL & hours validation clear on input
  dialogEl
    .querySelector<HTMLInputElement>("#gm-cover-url")
    ?.addEventListener("input", (e) => {
      const input = e.currentTarget as HTMLInputElement;
      input.removeAttribute("aria-invalid");
      const errEl = dialogEl?.querySelector<HTMLElement>("#gm-cover-err");
      if (errEl) errEl.textContent = "";
    });

  dialogEl
    .querySelector<HTMLInputElement>("#gm-hours")
    ?.addEventListener("input", (e) => {
      const input = e.currentTarget as HTMLInputElement;
      input.removeAttribute("aria-invalid");
      const errEl = dialogEl?.querySelector<HTMLElement>("#gm-hours-err");
      if (errEl) errEl.textContent = "";
    });

  // Submit form
  dialogEl
    .querySelector<HTMLFormElement>("#gm-form")
    ?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (saving || !dialogEl) return;

      const titleEl = dialogEl.querySelector<HTMLInputElement>("#gm-title")!;
      const platEl = dialogEl.querySelector<HTMLSelectElement>("#gm-platform")!;
      const hoursEl = dialogEl.querySelector<HTMLInputElement>("#gm-hours")!;
      const coverEl = dialogEl.querySelector<HTMLInputElement>("#gm-cover-url")!;
      const startEl = dialogEl.querySelector<HTMLInputElement>("#gm-date-start")!;
      const endEl = dialogEl.querySelector<HTMLInputElement>("#gm-date-end")!;
      const notesEl = dialogEl.querySelector<HTMLTextAreaElement>("#gm-notes")!;
      const saveBtn = dialogEl.querySelector<HTMLButtonElement>("#gm-save-btn")!;

      const titleErr = dialogEl.querySelector<HTMLElement>("#gm-title-err")!;
      const hoursErr = dialogEl.querySelector<HTMLElement>("#gm-hours-err")!;
      const coverErr = dialogEl.querySelector<HTMLElement>("#gm-cover-err")!;
      const dateErr = dialogEl.querySelector<HTMLElement>("#gm-date-err")!;

      setFormBanner("");
      titleErr.textContent = "";
      hoursErr.textContent = "";
      coverErr.textContent = "";
      dateErr.textContent = "";

      let firstInvalid: HTMLElement | null = null;
      const title = titleEl.value.trim();
      if (!title) {
        titleEl.setAttribute("aria-invalid", "true");
        titleErr.textContent = "Informe o título do jogo.";
        firstInvalid ??= titleEl;
      }

      const rawHours = hoursEl.value.trim();
      if (rawHours) {
        const parsedHrs = Number(rawHours);
        if (Number.isNaN(parsedHrs) || parsedHrs < 0 || parsedHrs > 100000) {
          hoursEl.setAttribute("aria-invalid", "true");
          hoursErr.textContent = "Informe um valor de horas entre 0 e 100.000.";
          firstInvalid ??= hoursEl;
        }
      }

      const rawCover = coverEl.value.trim();
      let cleanCover: string | null = null;
      if (rawCover) {
        const validated = safeHttpsUrl(rawCover);
        if (!validated) {
          const adv = dialogEl.querySelector<HTMLDetailsElement>("#gm-advanced-section");
          if (adv) adv.open = true;
          coverEl.setAttribute("aria-invalid", "true");
          coverErr.textContent = "Use uma URL segura começando com https://.";
          firstInvalid ??= coverEl;
        } else {
          cleanCover = validated;
        }
      }

      const isWishlist = selectedStatus === "wishlist";
      const startVal = isWishlist ? "" : startEl.value.trim();
      const endVal = isWishlist ? "" : endEl.value.trim();

      const rangeCheck = validateDateRange(startVal, endVal);
      if (!rangeCheck.valid) {
        const details = dialogEl.querySelector<HTMLDetailsElement>("#gm-details-section");
        if (details) details.open = true;
        endEl.setAttribute("aria-invalid", "true");
        dateErr.textContent = rangeCheck.error ?? "Datas inválidas.";
        firstInvalid ??= endEl;
      }

      if (firstInvalid) {
        firstInvalid.focus();
        return;
      }

      const notesVal = notesEl.value.trim();
      const hoursVal = isWishlist ? 0 : clampHours(rawHours || 0);
      const ratingVal = isWishlist ? 0 : selectedRating;

      saving = true;
      saveBtn.disabled = true;
      saveBtn.innerHTML = `<progress class="gv-spinner" aria-label="Salvando"></progress><span>Salvando…</span>`;

      try {
        if (editId) {
          // Send explicit null / [] so backend PATCH clears removed optional fields
          const patch: GameUpdateInput = {
            title,
            platform: platEl.value.trim(),
            status: selectedStatus,
            rating: ratingVal,
            hours: hoursVal,
            notes: notesVal || null,
            tags: selectedTags.length ? [...selectedTags] : [],
            dateStart: startVal || null,
            dateEnd: endVal || null,
            coverUrl: cleanCover,
            igdb: selectedIgdb ?? null,
          };
          await store.updateGame(editId, patch);
          closeWithoutConfirm();
          showToast(`"${title}" atualizado!`, { tone: "success" });
        } else {
          const payload: GameCreateInput = {
            title,
            platform: platEl.value.trim(),
            status: selectedStatus,
            rating: ratingVal,
            hours: hoursVal,
            notes: notesVal,
            ...(selectedTags.length ? { tags: [...selectedTags] } : {}),
            ...(startVal ? { dateStart: startVal } : {}),
            ...(endVal ? { dateEnd: endVal } : {}),
            ...(cleanCover ? { coverUrl: cleanCover } : {}),
            ...(selectedIgdb ? { igdb: selectedIgdb } : {}),
          };
          const created = await store.addGame(payload);
          const queued = [...pendingNoteFiles];
          let failedUploads = 0;
          if (queued.length) {
            for (let i = 0; i < queued.length; i += 1) {
              saveBtn.innerHTML = `<progress class="gv-spinner" aria-label="Enviando prints"></progress><span>Enviando prints (${i + 1}/${queued.length})…</span>`;
              try {
                await store.addNoteImage(created.id, queued[i].file);
              } catch {
                failedUploads += 1;
              }
            }
          }
          closeWithoutConfirm();
          showToast(`"${title}" adicionado à biblioteca!`, { tone: "success" });
          if (failedUploads > 0) {
            showToast(
              `${failedUploads} ${failedUploads === 1 ? "print não pôde ser enviado" : "prints não puderam ser enviados"}. O jogo foi salvo — adicione-os novamente em Editar.`,
              { tone: "warning" },
            );
          }
        }
      } catch (err) {
        setFormBanner(
          err instanceof Error
            ? err.message
            : "Não foi possível salvar o jogo. Tente novamente.",
        );
      } finally {
        saving = false;
        saveBtn.disabled = false;
        saveBtn.textContent = editId ? "Salvar alterações" : "Salvar";
      }
    });
}

function populateDialog(game: Game | null, prefill?: OpenAddGamePrefill): void {
  const dlg = getGameDialog();
  revokePendingNoteFiles();
  gmUploadingNoteImages = 0;
  editId = game ? game.id : null;
  selectedRating = game ? game.rating || 0 : 0;
  selectedTags = game ? [...(game.tags ?? [])] : [];
  selectedIgdb = game ? game.igdb ?? null : prefill?.igdb ?? null;
  selectedStatus =
    game?.status ??
    prefill?.status ??
    (prefill?.igdb?.releaseDate && prefill.igdb.releaseDate > todayIso()
      ? "wishlist"
      : "playing");

  const titleHeading = dlg.querySelector<HTMLElement>("#gm-dialog-title");
  if (titleHeading) {
    titleHeading.textContent = game ? "Editar Jogo" : "Adicionar Jogo";
  }

  const igdbBadge = dlg.querySelector<HTMLElement>("#gm-igdb-badge");
  if (igdbBadge) igdbBadge.hidden = !store.getState().igdbConfigured;

  const titleEl = dlg.querySelector<HTMLInputElement>("#gm-title")!;
  const hoursEl = dlg.querySelector<HTMLInputElement>("#gm-hours")!;
  const coverEl = dlg.querySelector<HTMLInputElement>("#gm-cover-url")!;
  const startEl = dlg.querySelector<HTMLInputElement>("#gm-date-start")!;
  const endEl = dlg.querySelector<HTMLInputElement>("#gm-date-end")!;
  const notesEl = dlg.querySelector<HTMLTextAreaElement>("#gm-notes")!;
  const saveBtn = dlg.querySelector<HTMLButtonElement>("#gm-save-btn")!;
  const statusSeg = dlg.querySelector<HTMLElement>("#gm-status-seg")!;
  const detailsSection = dlg.querySelector<HTMLDetailsElement>("#gm-details-section")!;
  const advSection = dlg.querySelector<HTMLDetailsElement>("#gm-advanced-section")!;

  const currentPlatform =
    game?.platform ??
    prefill?.platform ??
    prefill?.igdb?.platforms?.[0] ??
    "";

  titleEl.value = game?.title ?? prefill?.title ?? prefill?.igdb?.name ?? "";
  hoursEl.value = game && game.hours > 0 ? String(game.hours) : "";
  coverEl.value = game?.coverUrl ?? "";
  startEl.value = game?.dateStart ?? "";
  endEl.value = game?.dateEnd ?? "";
  notesEl.value = game?.notes ?? "";
  saveBtn.textContent = game ? "Salvar alterações" : "Salvar";

  statusSeg.innerHTML = renderStatusSegmentedMarkup();
  renderPlatformSelect(currentPlatform);
  updateStatusSegmentedUi();

  // Progressive disclosure defaults
  const hasSecondaryContent = Boolean(
    game &&
      (game.dateStart ||
        game.dateEnd ||
        (game.tags && game.tags.length > 0)),
  );
  detailsSection.open = hasSecondaryContent;
  advSection.open = Boolean(game?.coverUrl);

  // Clear stale errors
  setFormBanner("");
  dlg.querySelectorAll(".field-error").forEach((el) => (el.textContent = ""));
  dlg
    .querySelectorAll("[aria-invalid]")
    .forEach((el) => el.removeAttribute("aria-invalid"));

  const starsHost = dlg.querySelector("#gm-stars-host");
  if (starsHost) starsHost.innerHTML = renderStarsMarkup();
  updateStarVisuals();

  refreshTagSelectorDom();
  updateIgdbPreview();
  updateDateDuration();
  renderGameModalNoteImages();
  closeAutocomplete();

  // Capture clean baseline for dirty-form confirmation guard
  initialSnapshot = computeFormSnapshot();

  // If prefilled with partial IGDB game, enrich silently
  if (selectedIgdb?.id && !selectedIgdb.syncedAt) {
    void enrichSelectedIgdbDetails(selectedIgdb.id);
  }

  openDialog(dlg, "#gm-title");
}

export function openAddGameModal(prefill?: OpenAddGamePrefill): void {
  populateDialog(null, prefill);
}

export function openEditGameModal(gameId: string): void {
  const game = store.getState().games.find((g) => g.id === gameId);
  if (!game) return;
  populateDialog(game);
}
