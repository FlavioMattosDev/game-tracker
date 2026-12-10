import { COLORS, PLATFORMS, STATUS, STATUS_ORDER } from "../config/constants";
import * as igdbService from "../services/igdb";
import { store } from "../state/store";
import type { Game, GameStatus, IgdbGame } from "../types/models";
import { diffDays, validateDateRange } from "../utils/dates";
import { debounce } from "../utils/dom";
import { icon } from "../utils/icons";
import { clampHours, esc, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";
import { closeDialog, ensureDialogMount, openDialog } from "./dialog";

export interface OpenAddGamePrefill {
  title?: string;
  platform?: string;
  status?: GameStatus;
  igdb?: IgdbGame | null;
}

let dialogEl: HTMLDialogElement | null = null;
let editId: string | null = null;
let selectedRating = 0;
let selectedColorIdx = 0;
let selectedTags: string[] = [];
let selectedIgdb: IgdbGame | null = null;
let acResults: IgdbGame[] = [];
let acFocusIdx = -1;
let saving = false;

const acAbort = igdbService.createAbortableController();

function buildPlatformOptions(currentPlatform: string): string {
  const base: string[] = [...PLATFORMS];
  const extra =
    currentPlatform && !base.includes(currentPlatform) ? [currentPlatform] : [];
  const opts = [...base, ...extra];
  return [
    `<option value="">Selecionar…</option>`,
    ...opts.map(
      (p) =>
        `<option value="${esc(p)}"${p === currentPlatform ? " selected" : ""}>${esc(p)}</option>`,
    ),
  ].join("");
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

function renderColorSwatchesMarkup(): string {
  return COLORS.map(
    (c, idx) => `
    <label
      class="color-swatch-label"
      style="background:${c.bg};box-shadow:0 2px 8px ${c.accent}44"
      title="${esc(c.name)}"
    >
      <input
        type="radio"
        name="game-color"
        value="${idx}"
        class="visually-hidden"
        ${selectedColorIdx === idx ? "checked" : ""}
      />
      <span class="sr-only">Cor ${esc(c.name)}</span>
    </label>`,
  ).join("");
}

function renderTagSelectorMarkup(): string {
  const allTags = store.getState().tags;
  const merged = Array.from(new Set([...allTags, ...selectedTags]));
  if (!merged.length) {
    return `<span class="tag-sel-empty">Nenhuma tag criada ainda. Crie uma tag abaixo para começar.</span>`;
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

function updateIgdbPreview(): void {
  if (!dialogEl) return;
  const preview = dialogEl.querySelector<HTMLElement>("#gm-igdb-preview");
  const colorRow = dialogEl.querySelector<HTMLElement>("#gm-color-row");
  if (!preview) return;

  if (!selectedIgdb) {
    preview.hidden = true;
    if (colorRow) colorRow.hidden = false;
    return;
  }

  preview.hidden = false;
  if (colorRow) colorRow.hidden = Boolean(selectedIgdb.cover_url);

  const img = preview.querySelector<HTMLImageElement>("#gm-igdb-img");
  const title = preview.querySelector<HTMLElement>("#gm-igdb-title");
  const meta = preview.querySelector<HTMLElement>("#gm-igdb-meta");
  const genres = preview.querySelector<HTMLElement>("#gm-igdb-genres");

  const safeCover = safeUrl(selectedIgdb.cover_url);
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
  if (title) title.textContent = selectedIgdb.name;
  if (meta) {
    meta.textContent = [selectedIgdb.developer, selectedIgdb.year]
      .filter(Boolean)
      .join(" · ");
  }
  if (genres) {
    genres.innerHTML = (selectedIgdb.genres ?? [])
      .map((g) => `<span class="preview-genre">${esc(g)}</span>`)
      .join("");
  }
}

function closeAutocomplete(): void {
  if (!dialogEl) return;
  acAbort.abort();
  acResults = [];
  acFocusIdx = -1;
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

function renderAutocomplete(results: IgdbGame[], loading = false): void {
  if (!dialogEl) return;
  const dd = dialogEl.querySelector<HTMLElement>("#gm-igdb-dropdown");
  const titleInput = dialogEl.querySelector<HTMLInputElement>("#gm-title");
  if (!dd || !titleInput) return;

  if (loading) {
    dd.innerHTML = `<div class="ac-loading"><progress class="gv-spinner" aria-label="Buscando"></progress><span>Buscando no IGDB…</span></div>`;
    dd.hidden = false;
    titleInput.setAttribute("aria-expanded", "true");
    return;
  }

  acResults = results;
  acFocusIdx = -1;

  if (!results.length) {
    dd.innerHTML = `<div class="ac-loading">Nenhum jogo encontrado no IGDB.</div>`;
    dd.hidden = false;
    titleInput.setAttribute("aria-expanded", "true");
    return;
  }

  dd.innerHTML = results
    .map((item, idx) => {
      const sub = [item.developer, item.year].filter(Boolean).join(" · ");
      const cover = safeUrl(item.cover_url);
      const score = item.rating
        ? `<span class="ac-score">${Math.round(item.rating)}</span>`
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
        <span style="flex:1;min-inline-size:0">
          <span class="ac-name" style="display:block">${esc(item.name)}</span>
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

function pickAutocomplete(index: number): void {
  const picked = acResults[index];
  if (!picked || !dialogEl) return;

  selectedIgdb = picked;
  const titleInput = dialogEl.querySelector<HTMLInputElement>("#gm-title");
  const platSelect = dialogEl.querySelector<HTMLSelectElement>("#gm-platform");
  if (titleInput) titleInput.value = picked.name;
  if (platSelect && !platSelect.value && picked.platforms.length) {
    const firstMatch = picked.platforms[0];
    if (firstMatch) {
      if (!Array.from(platSelect.options).some((o) => o.value === firstMatch)) {
        const opt = document.createElement("option");
        opt.value = firstMatch;
        opt.textContent = firstMatch;
        platSelect.appendChild(opt);
      }
      platSelect.value = firstMatch;
    }
  }
  updateIgdbPreview();
  closeAutocomplete();
}

const runIgdbSearch = debounce(async (query: string) => {
  if (!store.getState().igdbConfigured || query.length < 2) {
    closeAutocomplete();
    return;
  }
  const signal = acAbort.next();
  renderAutocomplete([], true);
  try {
    const results = await igdbService.searchGames(query, signal);
    const currentVal =
      dialogEl?.querySelector<HTMLInputElement>("#gm-title")?.value.trim() ?? "";
    if (currentVal !== query) return;
    renderAutocomplete(results, false);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    closeAutocomplete();
  }
}, 380);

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
      <h1 class="modal-title" id="gm-dialog-title">Adicionar Jogo</h1>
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
              Título do Jogo <span class="req-mark" aria-hidden="true">*</span>
              <span class="igdb-badge" id="gm-igdb-badge" hidden>IGDB ativo</span>
            </label>
            <div class="igdb-field-wrap" id="gm-igdb-wrap">
              <input
                type="text"
                id="gm-title"
                name="title"
                class="form-input"
                placeholder="Ex: Elden Ring"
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

          <div class="form-field full">
            <div class="igdb-preview" id="gm-igdb-preview" hidden>
              <img id="gm-igdb-img" src="" alt="" />
              <div class="igdb-preview-info">
                <div class="igdb-preview-title" id="gm-igdb-title"></div>
                <div class="igdb-preview-meta" id="gm-igdb-meta"></div>
                <div class="igdb-preview-genres" id="gm-igdb-genres"></div>
              </div>
              <button type="button" class="icon-btn del" id="gm-igdb-clear" aria-label="Remover vínculo com IGDB">
                ${icon("close", "", 15)}
              </button>
            </div>
          </div>

          <div class="form-field">
            <label for="gm-platform">Plataforma</label>
            <select id="gm-platform" name="platform" class="form-select"></select>
          </div>

          <div class="form-field">
            <label for="gm-status">Status</label>
            <select id="gm-status" name="status" class="form-select">
              ${STATUS_ORDER.map(
                (s) => `<option value="${s}">${esc(STATUS[s].label)}</option>`,
              ).join("")}
            </select>
          </div>

          <fieldset class="form-fieldset">
            <legend class="form-legend">Nota (0–5)</legend>
            <div class="star-radio-group" id="gm-star-group">
              <div id="gm-stars-host" style="display:inline-flex;align-items:center"></div>
              <button type="button" class="star-clear-btn" id="gm-star-clear" hidden>Limpar</button>
            </div>
          </fieldset>

          <div class="form-field">
            <label for="gm-hours">Horas Jogadas</label>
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
            <label for="gm-cover-url">URL da Capa <span class="muted">(opcional, https://)</span></label>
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
          </div>

          <fieldset class="form-fieldset full">
            <legend class="form-legend">Período de Jogo</legend>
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
            <label for="gm-tag-new-input">Tags Personalizadas</label>
            <div class="tag-selector" id="gm-tag-selector" role="group" aria-label="Selecionar tags"></div>
            <div class="tag-sel-actions">
              <input
                type="text"
                id="gm-tag-new-input"
                class="form-input"
                placeholder="Nova tag (ex: favorito, soulslike…)"
                maxlength="28"
              />
              <button type="button" class="btn-subtle btn-sm" id="gm-tag-new-btn">
                ${icon("plus", "", 14)} Criar tag
              </button>
            </div>
          </div>

          <fieldset class="form-fieldset full" id="gm-color-row">
            <legend class="form-legend">Cor da Capa (quando sem imagem)</legend>
            <div class="color-swatches" id="gm-color-swatches"></div>
          </fieldset>

          <div class="form-field full">
            <label for="gm-notes">Notas Pessoais</label>
            <textarea
              id="gm-notes"
              name="notes"
              class="form-textarea"
              maxlength="5000"
              placeholder="Impressões, builds, progresso…"
            ></textarea>
          </div>
        </div>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn-ghost" id="gm-cancel-btn">Cancelar</button>
        <button type="submit" class="btn-primary" id="gm-save-btn">Salvar</button>
      </div>
    </form>
  `;

  bindGameDialogEvents();
  return dialogEl;
}

function bindGameDialogEvents(): void {
  if (!dialogEl) return;

  dialogEl.querySelector("#gm-close-btn")?.addEventListener("click", () => {
    if (dialogEl) closeDialog(dialogEl);
  });
  dialogEl.querySelector("#gm-cancel-btn")?.addEventListener("click", () => {
    if (dialogEl) closeDialog(dialogEl);
  });
  dialogEl.addEventListener("close", () => {
    closeAutocomplete();
  });

  // Title + IGDB autocomplete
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
    if (store.getState().igdbConfigured) {
      runIgdbSearch(q);
    }
  });

  titleInput?.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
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
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeAutocomplete();
    }
  });

  dialogEl.querySelector("#gm-igdb-dropdown")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-ac-idx]");
    if (!btn) return;
    pickAutocomplete(Number(btn.dataset.acIdx));
  });

  dialogEl.addEventListener("click", (e) => {
    if (!(e.target as HTMLElement).closest("#gm-igdb-wrap")) {
      closeAutocomplete();
    }
  });

  dialogEl.querySelector("#gm-igdb-clear")?.addEventListener("click", () => {
    selectedIgdb = null;
    updateIgdbPreview();
  });

  // Stars radio group
  const starsHost = dialogEl.querySelector("#gm-stars-host");
  starsHost?.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.name === "game-rating") {
      selectedRating = Number(input.value) || 0;
      updateStarVisuals();
    }
  });
  starsHost?.addEventListener("mouseover", (e) => {
    const lbl = (e.target as HTMLElement).closest<HTMLElement>(".star-radio-label");
    if (lbl) updateStarVisuals(Number(lbl.dataset.star || 0));
  });
  starsHost?.addEventListener("mouseleave", () => updateStarVisuals(0));

  dialogEl.querySelector("#gm-star-clear")?.addEventListener("click", () => {
    selectedRating = 0;
    dialogEl
      ?.querySelectorAll<HTMLInputElement>('input[name="game-rating"]')
      .forEach((r) => (r.checked = false));
    updateStarVisuals();
  });

  // Color swatches radio group
  dialogEl.querySelector("#gm-color-swatches")?.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.name === "game-color") {
      selectedColorIdx = Number(input.value) || 0;
    }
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
    } catch {
      setFormBanner("Tag inválida. Use até 28 caracteres.");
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

  // Cover URL validation clear on input
  dialogEl.querySelector<HTMLInputElement>("#gm-cover-url")?.addEventListener("input", (e) => {
    const input = e.currentTarget as HTMLInputElement;
    input.removeAttribute("aria-invalid");
    const errEl = dialogEl?.querySelector<HTMLElement>("#gm-cover-err");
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
      const statusEl = dialogEl.querySelector<HTMLSelectElement>("#gm-status")!;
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
      if (rawHours && (Number.isNaN(Number(rawHours)) || Number(rawHours) < 0)) {
        hoursEl.setAttribute("aria-invalid", "true");
        hoursErr.textContent = "Informe um valor de horas válido (0 ou maior).";
        firstInvalid ??= hoursEl;
      }

      const rawCover = coverEl.value.trim();
      let cleanCover: string | undefined;
      if (rawCover) {
        const validated = safeUrl(rawCover);
        if (!validated || !/^https?:\/\//i.test(validated)) {
          coverEl.setAttribute("aria-invalid", "true");
          coverErr.textContent = "Use uma URL válida começando com https:// ou http://.";
          firstInvalid ??= coverEl;
        } else {
          cleanCover = validated;
        }
      }

      const rangeCheck = validateDateRange(startEl.value, endEl.value);
      if (!rangeCheck.valid) {
        endEl.setAttribute("aria-invalid", "true");
        dateErr.textContent = rangeCheck.error ?? "Datas inválidas.";
        firstInvalid ??= endEl;
      }

      if (firstInvalid) {
        firstInvalid.focus();
        return;
      }

      const payload = {
        title,
        platform: platEl.value.trim(),
        status: statusEl.value as GameStatus,
        rating: selectedRating,
        hours: clampHours(rawHours || 0),
        colorIdx: selectedColorIdx,
        notes: notesEl.value.trim(),
        tags: selectedTags.length ? [...selectedTags] : undefined,
        dateStart: startEl.value || undefined,
        dateEnd: endEl.value || undefined,
        coverUrl: cleanCover,
        igdb: selectedIgdb ?? undefined,
      };

      saving = true;
      saveBtn.disabled = true;
      saveBtn.innerHTML = `<progress class="gv-spinner" aria-label="Salvando"></progress><span>Salvando…</span>`;

      try {
        if (editId) {
          await store.updateGame(editId, payload);
          closeDialog(dialogEl);
          showToast(`"${title}" atualizado!`, { tone: "success" });
        } else {
          await store.addGame(payload);
          closeDialog(dialogEl);
          showToast(`"${title}" adicionado à biblioteca!`, { tone: "success" });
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
  editId = game ? game.id : null;
  selectedRating = game ? game.rating || 0 : 0;
  selectedColorIdx = game
    ? game.colorIdx ?? 0
    : Math.floor(Math.random() * COLORS.length);
  selectedTags = game ? [...(game.tags ?? [])] : [];
  selectedIgdb = game ? game.igdb ?? null : prefill?.igdb ?? null;

  const titleHeading = dlg.querySelector<HTMLElement>("#gm-dialog-title");
  if (titleHeading) {
    titleHeading.textContent = game ? "Editar Jogo" : "Adicionar Jogo";
  }

  const igdbBadge = dlg.querySelector<HTMLElement>("#gm-igdb-badge");
  if (igdbBadge) igdbBadge.hidden = !store.getState().igdbConfigured;

  const titleEl = dlg.querySelector<HTMLInputElement>("#gm-title")!;
  const platEl = dlg.querySelector<HTMLSelectElement>("#gm-platform")!;
  const statusEl = dlg.querySelector<HTMLSelectElement>("#gm-status")!;
  const hoursEl = dlg.querySelector<HTMLInputElement>("#gm-hours")!;
  const coverEl = dlg.querySelector<HTMLInputElement>("#gm-cover-url")!;
  const startEl = dlg.querySelector<HTMLInputElement>("#gm-date-start")!;
  const endEl = dlg.querySelector<HTMLInputElement>("#gm-date-end")!;
  const notesEl = dlg.querySelector<HTMLTextAreaElement>("#gm-notes")!;
  const saveBtn = dlg.querySelector<HTMLButtonElement>("#gm-save-btn")!;

  const currentPlatform =
    game?.platform ??
    prefill?.platform ??
    prefill?.igdb?.platforms?.[0] ??
    "";

  titleEl.value = game?.title ?? prefill?.title ?? prefill?.igdb?.name ?? "";
  platEl.innerHTML = buildPlatformOptions(currentPlatform);
  platEl.value = currentPlatform;
  statusEl.value = game?.status ?? prefill?.status ?? "playing";
  hoursEl.value = game && game.hours > 0 ? String(game.hours) : "";
  coverEl.value = game?.coverUrl ?? "";
  startEl.value = game?.dateStart ?? "";
  endEl.value = game?.dateEnd ?? "";
  notesEl.value = game?.notes ?? "";
  saveBtn.textContent = game ? "Salvar alterações" : "Salvar";

  // Clear stale errors
  setFormBanner("");
  dlg.querySelectorAll(".field-error").forEach((el) => (el.textContent = ""));
  dlg
    .querySelectorAll("[aria-invalid]")
    .forEach((el) => el.removeAttribute("aria-invalid"));

  const starsHost = dlg.querySelector("#gm-stars-host");
  if (starsHost) starsHost.innerHTML = renderStarsMarkup();
  updateStarVisuals();

  const swatchesHost = dlg.querySelector("#gm-color-swatches");
  if (swatchesHost) swatchesHost.innerHTML = renderColorSwatchesMarkup();

  refreshTagSelectorDom();
  updateIgdbPreview();
  updateDateDuration();
  closeAutocomplete();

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
