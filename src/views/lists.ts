import { openAuthModal } from "../components/authModal";
import { openConfirm } from "../components/confirmModal";
import { closeDialog, ensureDialogMount, openDialog } from "../components/dialog";
import { openDetailModal } from "../components/detailModal";
import { openAddGameModal } from "../components/gameModal";
import {
  getDeterministicCoverGradient,
  LIST_COLORS,
  STATUS,
} from "../config/constants";
import {
  createAbortableController,
  igdbImageUrl,
  searchGamesResult,
} from "../services/igdb";
import { store } from "../state/store";
import type {
  Game,
  GameList,
  IgdbErrorKind,
  IgdbGame,
  ListEntry,
} from "../types/models";
import { debounce } from "../utils/dom";
import { icon } from "../utils/icons";
import { esc, safeHexColor, safeInitial, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";

let initialized = false;

// List Editor dialog state
let editorDialog: HTMLDialogElement | null = null;
let editingListId: string | null = null;
let editorSubmitting = false;

// Game Picker dialog state
let pickerDialog: HTMLDialogElement | null = null;
let pickerListId: string | null = null;
let pickerTab: "library" | "igdb" = "library";
let pickerQuery = "";
let pickerIgdbResults = new Map<number, IgdbGame>();
let pickerIgdbLoading = false;
let pickerIgdbError: string | null = null;
let pickerIgdbErrorKind: IgdbErrorKind | null = null;
const pickerSearchController = createAbortableController();

// IGDB-only Entry Preview dialog state
let previewDialog: HTMLDialogElement | null = null;
let previewListId: string | null = null;
let previewEntryKey: string | null = null;

function resolveLibraryGameForEntry(entry: ListEntry, games: Game[]): Game | undefined {
  if (entry.gameId) {
    const byId = games.find((g) => g.id === entry.gameId);
    if (byId) return byId;
  }
  if (entry.igdbId !== undefined) {
    return games.find((g) => g.igdb?.id === entry.igdbId);
  }
  return undefined;
}

function resolveCover(
  libGame: Game | undefined,
  entry: ListEntry,
  igdb: IgdbGame | undefined,
  size: "cover_small" | "cover_big_2x" = "cover_big_2x",
): string | null {
  const manual = safeUrl(libGame?.coverUrl);
  if (manual) return manual;
  const imgId = libGame?.igdb?.coverImageId ?? igdb?.coverImageId;
  if (imgId) return igdbImageUrl(imgId, size);
  return safeUrl(
    libGame?.igdb?.cover_url || entry.coverUrl || igdb?.cover_url,
  );
}

function getEntryDisplay(entry: ListEntry, games: Game[]) {
  const libGame = resolveLibraryGameForEntry(entry, games);
  const igdb = entry.igdbData ?? libGame?.igdb;
  const title = libGame?.title || entry.title || igdb?.name || "Jogo desconhecido";
  const cover = resolveCover(libGame, entry, igdb, "cover_big_2x");
  return { libGame, igdb, title, cover };
}

function gameTypeBadgeClass(gameType?: string | null): string {
  const t = (gameType ?? "").toLowerCase();
  if (!t || t === "jogo base") return "game-type-badge game-type-badge--base";
  if (t.includes("dlc") || t.includes("expans")) return "game-type-badge game-type-badge--dlc";
  if (t.includes("remake") || t.includes("remaster")) return "game-type-badge game-type-badge--remake";
  if (t.includes("edi") || t.includes("bundle") || t.includes("pack")) return "game-type-badge game-type-badge--edition";
  if (t.includes("mod")) return "game-type-badge game-type-badge--mod";
  return "game-type-badge";
}

function renderStatusBadge(game: Game): string {
  const s = STATUS[game.status];
  return `<span class="status-badge ${s.className}" data-status="${game.status}"><span class="badge-dot" aria-hidden="true"></span>${esc(s.label)}</span>`;
}

function renderListsGrid(lists: GameList[], games: Game[]): string {
  const state = store.getState();
  const searchVal = store.getRouteSearch("lists").trim();
  const hasSearch = searchVal.length > 0;

  let bodyHtml = "";
  if (state.lists.length === 0) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon" aria-hidden="true">${icon("folder", "", 28)}</div>
        <h2>Nenhuma lista ainda</h2>
        <p>Crie sua primeira lista para organizar jogos em coleções temáticas, rankings ou metas.</p>
        <button type="button" class="btn-primary" data-list-action="new">
          ${icon("plus", "", 16)} Criar Lista
        </button>
      </div>
    `;
  } else if (lists.length === 0 && hasSearch) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon" aria-hidden="true">${icon("search", "", 26)}</div>
        <h2>Nenhuma lista encontrada</h2>
        <p>Nenhuma lista corresponde à busca "${esc(searchVal)}".</p>
        <button type="button" class="btn-primary" data-list-action="clear-search">
          ${icon("close", "", 15)} Limpar busca
        </button>
      </div>
    `;
  } else {
    bodyHtml = `
      <div id="lists-grid">
        ${lists
          .map((list) => {
            const entries = list.entries ?? [];
            const color = safeHexColor(list.color, LIST_COLORS[0]);
            const covers = entries
              .slice(0, 4)
              .map((entry) => {
                const { title, cover } = getEntryDisplay(entry, games);
                if (cover) {
                  return `<div class="list-card-cover"><img src="${esc(cover)}" alt="" loading="lazy" decoding="async" /></div>`;
                }
                const grad = getDeterministicCoverGradient(title);
                return `<div class="list-card-cover" style="background:${grad.bg};color:#fff" aria-hidden="true">${esc(safeInitial(title))}</div>`;
              })
              .join("");
            const extra =
              entries.length > 4
                ? `<div class="list-card-cover-more" aria-hidden="true">+${entries.length - 4}</div>`
                : "";

            return `
              <article class="list-card" data-list-id="${esc(list.id)}">
                <div class="list-card-accent" style="background:${color}" aria-hidden="true"></div>
                <div class="list-card-top">
                  <button
                    type="button"
                    class="card-trigger"
                    data-list-action="open"
                    data-list-id="${esc(list.id)}"
                    aria-label="Abrir lista ${esc(list.name)}"
                  >${esc(list.name)}</button>
                  <span class="list-card-count">${entries.length} jogo${entries.length !== 1 ? "s" : ""}</span>
                </div>
                ${list.description ? `<p class="list-card-desc">${esc(list.description)}</p>` : ""}
                ${
                  entries.length
                    ? `<div class="list-card-covers">${covers}${extra}</div>`
                    : `<p class="field-hint">Lista vazia — adicione jogos da sua biblioteca ou IGDB.</p>`
                }
              </article>
            `;
          })
          .join("")}
      </div>
    `;
  }

  return `
    <div id="lists-grid-view">
      <div class="lists-page-header">
        <div>
          <h1 class="page-heading">${icon("list", "", 22)} Minhas Listas</h1>
          <p class="page-subtitle">Organize seus jogos em coleções personalizadas</p>
        </div>
        <button type="button" class="btn-primary" data-list-action="new">
          ${icon("plus", "", 16)} Nova Lista
        </button>
      </div>
      ${bodyHtml}
    </div>
  `;
}

function renderListDetail(list: GameList, games: Game[]): string {
  const color = safeHexColor(list.color, LIST_COLORS[0]);
  const entries = list.entries ?? [];
  const search = store.getRouteSearch("lists").trim().toLowerCase();

  const filteredEntries = search
    ? entries.filter((entry) => {
        const { title, libGame, igdb } = getEntryDisplay(entry, games);
        const hay = [
          title,
          libGame?.platform ?? "",
          ...(igdb?.platforms ?? []),
          ...(igdb?.genres ?? []),
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(search);
      })
    : entries;

  let bodyHtml = "";
  if (entries.length === 0) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon" aria-hidden="true">${icon("gamepad", "", 28)}</div>
        <h2>Lista vazia</h2>
        <p>Adicione jogos da sua biblioteca ou busque novos títulos no IGDB.</p>
        <button type="button" class="btn-primary" data-list-action="add-game" data-list-id="${esc(list.id)}">
          ${icon("plus", "", 16)} Adicionar Jogo
        </button>
      </div>
    `;
  } else if (filteredEntries.length === 0) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon" aria-hidden="true">${icon("search", "", 26)}</div>
        <h2>Nenhum jogo encontrado nesta lista</h2>
        <p>Nenhum item corresponde à busca "${esc(store.getRouteSearch("lists").trim())}".</p>
        <button type="button" class="btn-primary" data-list-action="clear-search">
          ${icon("close", "", 15)} Limpar busca
        </button>
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="list-detail-grid">
        ${filteredEntries
          .map((entry) => {
            const { libGame, igdb, title, cover } = getEntryDisplay(entry, games);
            const grad = getDeterministicCoverGradient(title);
            const year = igdb?.year ? `<span>${igdb.year}</span>` : "";
            const platformText = libGame?.platform
              ? esc(libGame.platform)
              : (igdb?.platforms ?? []).slice(0, 2).map((p) => esc(p)).join(", ");
            const igdbScoreNum = igdb?.totalRating ?? igdb?.rating ?? igdb?.aggregatedRating ?? null;
            const score =
              libGame && libGame.rating > 0
                ? `<span style="color:var(--yellow)">${"★".repeat(libGame.rating)}</span>`
                : igdbScoreNum
                  ? `<span style="color:var(--accent-bright);font-weight:700" class="tabular">IGDB ${Math.round(igdbScoreNum)}/100</span>`
                  : "";
            const statusPill = libGame ? renderStatusBadge(libGame) : "";

            return `
              <article class="list-game-card" style="position:relative">
                <div class="list-game-card-cover" style="${cover ? "" : `background:${grad.bg}`}">
                  ${
                    cover
                      ? `<img src="${esc(cover)}" alt="Capa de ${esc(title)}" loading="lazy" decoding="async" />`
                      : `<span aria-hidden="true">${esc(safeInitial(title))}</span>`
                  }
                </div>
                <div class="list-game-card-body">
                  <button
                    type="button"
                    class="card-trigger list-game-card-title"
                    ${
                      libGame
                        ? `data-list-action="open-lib-game" data-game-id="${esc(libGame.id)}"`
                        : `data-list-action="preview-entry" data-list-id="${esc(list.id)}" data-entry-key="${esc(entry.entryKey)}"`
                    }
                    title="${esc(title)}"
                    aria-label="Ver detalhes de ${esc(title)}"
                  >${esc(title)}</button>
                  <div class="lp-result-meta">
                    ${year}
                    ${platformText ? `<span>${platformText}</span>` : ""}
                    ${score}
                  </div>
                  ${statusPill ? `<div style="margin-top:auto;padding-top:4px">${statusPill}</div>` : ""}
                </div>
                <div class="list-game-card-foot">
                  ${
                    libGame
                      ? `<button
                          type="button"
                          class="btn-ghost btn-sm"
                          data-list-action="open-lib-game"
                          data-game-id="${esc(libGame.id)}"
                          aria-label="Abrir detalhes de ${esc(title)}"
                        >${icon("check", "", 13)} Na biblioteca</button>`
                      : `<button
                          type="button"
                          class="btn-add-to-lib"
                          data-list-action="bridge-to-lib"
                          data-list-id="${esc(list.id)}"
                          data-entry-key="${esc(entry.entryKey)}"
                          aria-label="Adicionar ${esc(title)} à biblioteca"
                        >${icon("plus", "", 13)} Biblioteca</button>`
                  }
                  <button
                    type="button"
                    class="icon-btn del"
                    data-list-action="remove-entry"
                    data-list-id="${esc(list.id)}"
                    data-entry-key="${esc(entry.entryKey)}"
                    title="Remover da lista"
                    aria-label="Remover ${esc(title)} da lista"
                  >${icon("close", "", 14)}</button>
                </div>
              </article>
            `;
          })
          .join("")}
      </div>
    `;
  }

  return `
    <div id="lists-detail-view">
      <div class="list-detail-header">
        <button type="button" class="btn-ghost btn-sm" data-list-action="back">
          ${icon("arrow-left", "", 15)} Listas
        </button>
        <div class="list-detail-meta">
          <h1 class="list-detail-name" style="border-inline-start-color:${color}">${esc(list.name)}</h1>
          ${
            list.description
              ? `<p class="list-detail-desc-text">${esc(list.description)}</p>`
              : `<p class="list-detail-desc-text">${entries.length} jogo${entries.length !== 1 ? "s" : ""}</p>`
          }
        </div>
        <div class="list-detail-actions">
          <button type="button" class="btn-ghost btn-sm" data-list-action="edit" data-list-id="${esc(list.id)}">
            ${icon("edit", "", 14)} Editar
          </button>
          <button type="button" class="btn-danger-outline btn-sm" data-list-action="delete" data-list-id="${esc(list.id)}">
            ${icon("trash", "", 14)} Excluir
          </button>
          <button type="button" class="btn-primary btn-sm" data-list-action="add-game" data-list-id="${esc(list.id)}">
            ${icon("plus", "", 15)} Adicionar Jogo
          </button>
        </div>
      </div>
      ${bodyHtml}
    </div>
  `;
}

export function renderListsView(): void {
  const container = document.getElementById("lists-page");
  if (!container) return;

  const state = store.getState();
  if (state.route !== "lists") return;

  if (state.currentListId) {
    const activeList = state.lists.find((l) => l.id === state.currentListId);
    if (activeList) {
      container.innerHTML = renderListDetail(activeList, state.games);
      return;
    }
  }

  const filteredLists = store.getFilteredLists();
  container.innerHTML = renderListsGrid(filteredLists, state.games);
}

// ── IGDB-only Entry Preview Dialog ──────────────────────────────

function getPreviewDialog(): HTMLDialogElement {
  if (previewDialog) return previewDialog;
  previewDialog = ensureDialogMount(
    "list-entry-preview-dialog",
    "gv-dialog gv-dialog--md",
    "list-entry-preview-title",
    "any",
  );

  previewDialog.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("#lep-close")) {
      if (previewDialog) closeDialog(previewDialog);
      return;
    }
    if (target.closest("#lep-add-lib") && previewListId && previewEntryKey) {
      const state = store.getState();
      const list = state.lists.find((l) => l.id === previewListId);
      const entry = list?.entries.find((en) => en.entryKey === previewEntryKey);
      if (previewDialog) closeDialog(previewDialog);
      if (entry) {
        const { igdb, title } = getEntryDisplay(entry, state.games);
        openAddGameModal({
          title,
          platform: igdb?.platforms?.[0] ?? "",
          status: "wishlist",
          igdb: igdb ?? null,
        });
      }
    }
  });

  previewDialog.addEventListener("close", () => {
    previewListId = null;
    previewEntryKey = null;
  });

  return previewDialog;
}

function openEntryPreviewDialog(listId: string, entryKey: string): void {
  const state = store.getState();
  const list = state.lists.find((l) => l.id === listId);
  const entry = list?.entries.find((en) => en.entryKey === entryKey);
  if (!list || !entry) return;

  const { libGame, igdb, title, cover } = getEntryDisplay(entry, state.games);
  if (libGame) {
    openDetailModal(libGame.id);
    return;
  }

  previewListId = listId;
  previewEntryKey = entryKey;
  const dlg = getPreviewDialog();
  const grad = getDeterministicCoverGradient(title);
  const score = igdb?.totalRating ?? igdb?.rating ?? igdb?.aggregatedRating ?? null;
  const sub = [igdb?.developer, igdb?.year].filter(Boolean).join(" · ");

  dlg.innerHTML = `
    <div class="detail-hero">
      <div class="hero-bg" style="${cover ? `background-image:url('${esc(cover)}')` : `background:${grad.bg}`}"></div>
      <div class="hero-content">
        ${
          cover
            ? `<img class="detail-cover-img" src="${esc(cover)}" alt="Capa de ${esc(title)}" />`
            : `<div class="detail-cover-ph" style="background:${grad.bg}" aria-hidden="true">${esc(safeInitial(title))}</div>`
        }
        <div class="hero-text">
          <h2 class="detail-game-title" id="list-entry-preview-title">${esc(title)}</h2>
          ${sub ? `<div class="detail-game-sub">${esc(sub)}</div>` : ""}
          ${
            igdb?.genres?.length
              ? `<div class="detail-genres">${igdb.genres.map((g) => `<span class="d-genre">${esc(g)}</span>`).join("")}</div>`
              : ""
          }
        </div>
      </div>
      <button type="button" class="modal-close detail-close-abs" id="lep-close" aria-label="Fechar prévia">
        ${icon("close", "", 17)}
      </button>
    </div>

    <div class="modal-body">
      <button type="button" class="btn-primary" id="lep-add-lib">
        ${icon("plus", "", 16)} Adicionar à Biblioteca
      </button>

      ${
        score
          ? `<div class="igdb-rating-bar">
              <div>
                <div class="igdb-score-num">${Math.round(score)}</div>
                <div class="igdb-score-label">IGDB Score</div>
              </div>
              <div class="igdb-bar-track" aria-hidden="true">
                <div class="igdb-bar-fill" style="width:${Math.max(0, Math.min(100, Math.round(score)))}%"></div>
              </div>
            </div>`
          : ""
      }

      ${
        igdb?.summary
          ? `<div>
              <div class="d-section-label">Sobre o Jogo</div>
              <p class="detail-summary">${esc(igdb.summary)}</p>
            </div>`
          : ""
      }

      ${
        igdb?.platforms?.length
          ? `<div class="d-info-card">
              <div class="d-info-lbl">Plataformas</div>
              <div class="d-info-val">${esc(igdb.platforms.join(", "))}</div>
            </div>`
          : ""
      }
    </div>
  `;

  openDialog(dlg, "#lep-close");
}

// ── List Editor Dialog ──────────────────────────────────────────

function getEditorDialog(): HTMLDialogElement {
  if (editorDialog) return editorDialog;
  editorDialog = ensureDialogMount(
    "list-editor-dialog",
    "gv-dialog gv-dialog--md",
    "list-editor-title",
    "any",
  );

  editorDialog.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (editorSubmitting || !editorDialog) return;

    const nameInput = editorDialog.querySelector<HTMLInputElement>("#list-name-input");
    const descInput = editorDialog.querySelector<HTMLTextAreaElement>("#list-desc-input");
    const nameErr = editorDialog.querySelector<HTMLElement>("#list-name-error");
    const checkedColor = editorDialog.querySelector<HTMLInputElement>(
      'input[name="list-color"]:checked',
    );
    const saveBtn = editorDialog.querySelector<HTMLButtonElement>("#list-editor-save");

    const name = nameInput?.value.trim() ?? "";
    const description = descInput?.value.trim() ?? "";
    const color = safeHexColor(checkedColor?.value, LIST_COLORS[0]);

    if (!name) {
      if (nameErr) nameErr.textContent = "Informe um nome para a lista.";
      nameInput?.setAttribute("aria-invalid", "true");
      nameInput?.focus();
      return;
    }
    if (nameErr) nameErr.textContent = "";
    nameInput?.removeAttribute("aria-invalid");

    editorSubmitting = true;
    if (saveBtn) saveBtn.disabled = true;

    try {
      if (editingListId) {
        await store.updateList(editingListId, { name, description, color });
        showToast("Lista atualizada!", { tone: "success" });
      } else {
        await store.createList({ name, description, color });
        showToast("Lista criada!", { tone: "success" });
      }
      closeDialog(editorDialog);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Erro ao salvar lista.",
        { tone: "error" },
      );
    } finally {
      editorSubmitting = false;
      if (saveBtn) saveBtn.disabled = false;
    }
  });

  editorDialog.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (
      target.closest("#list-editor-close") ||
      target.closest("#list-editor-cancel")
    ) {
      if (editorDialog) closeDialog(editorDialog);
    }
  });

  return editorDialog;
}

function openListEditor(listId: string | null = null): void {
  editingListId = listId;
  const existing = listId
    ? store.getState().lists.find((l) => l.id === listId) ?? null
    : null;
  const dlg = getEditorDialog();
  const currentColor = existing
    ? safeHexColor(existing.color, LIST_COLORS[0])
    : LIST_COLORS[0];

  dlg.innerHTML = `
    <div class="modal-header">
      <h2 class="modal-title" id="list-editor-title">
        ${icon("list", "", 19)}
        <span>${existing ? "Editar Lista" : "Nova Lista"}</span>
      </h2>
      <button type="button" class="modal-close" id="list-editor-close" aria-label="Fechar">
        ${icon("close", "", 17)}
      </button>
    </div>
    <form id="list-editor-form" novalidate style="display:flex;flex-direction:column;min-block-size:0;flex:1">
      <div class="modal-body">
        <div class="form-field">
          <label for="list-name-input">Nome da Lista <span class="req-mark">*</span></label>
          <input
            type="text"
            id="list-name-input"
            class="form-input"
            maxlength="80"
            required
            placeholder="Ex: Top 10 RPGs, Para jogar em 2026..."
            value="${esc(existing?.name ?? "")}"
            aria-describedby="list-name-error"
          />
          <div class="field-error" id="list-name-error" role="alert"></div>
        </div>

        <div class="form-field">
          <label for="list-desc-input">Descrição</label>
          <textarea
            id="list-desc-input"
            class="form-textarea"
            maxlength="240"
            placeholder="Sobre o que é esta coleção? (opcional)"
          >${esc(existing?.description ?? "")}</textarea>
        </div>

        <fieldset class="form-fieldset">
          <legend class="form-legend">Cor de Destaque</legend>
          <div class="list-color-swatches">
            ${LIST_COLORS.map(
              (hex, idx) => `
              <label class="color-swatch-label" style="background:${hex}" title="Cor ${idx + 1}">
                <input
                  type="radio"
                  name="list-color"
                  value="${hex}"
                  class="sr-only"
                  ${hex.toLowerCase() === currentColor.toLowerCase() ? "checked" : ""}
                />
                <span class="sr-only">Cor ${idx + 1}</span>
              </label>`,
            ).join("")}
          </div>
        </fieldset>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn-ghost" id="list-editor-cancel">Cancelar</button>
        <button type="submit" class="btn-primary" id="list-editor-save">
          ${existing ? "Salvar alterações" : "Criar Lista"}
        </button>
      </div>
    </form>
  `;

  openDialog(dlg, "#list-name-input");
}

// ── Game Picker Dialog (Library + IGDB Dual Source) ─────────────

function renderPickerResults(): void {
  if (!pickerDialog || !pickerListId) return;
  const resultsHost = pickerDialog.querySelector<HTMLElement>("#lp-results-list");
  if (!resultsHost) return;

  resultsHost.id = "lp-results-list";
  resultsHost.setAttribute(
    "aria-labelledby",
    pickerTab === "library" ? "lp-tab-library" : "lp-tab-igdb",
  );

  const state = store.getState();
  const list = state.lists.find((l) => l.id === pickerListId);
  if (!list) return;

  if (pickerTab === "library") {
    const q = pickerQuery.trim().toLowerCase();
    const matches = state.games.filter((g) => {
      if (!q) return true;
      return (
        g.title.toLowerCase().includes(q) ||
        g.platform.toLowerCase().includes(q) ||
        (g.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
        (g.igdb?.genres ?? []).some((gn) => gn.toLowerCase().includes(q))
      );
    });

    if (!state.games.length) {
      resultsHost.innerHTML = `<p class="field-hint" style="text-align:center;padding:28px 0">Sua biblioteca ainda está vazia. Adicione jogos primeiro ou use a aba "Buscar no IGDB".</p>`;
      return;
    }

    if (!matches.length) {
      resultsHost.innerHTML = `<p class="field-hint" style="text-align:center;padding:28px 0">Nenhum jogo da biblioteca corresponde à busca.</p>`;
      return;
    }

    resultsHost.innerHTML = matches
      .map((g) => {
        const cover =
          safeUrl(g.coverUrl) ||
          (g.igdb?.coverImageId
            ? igdbImageUrl(g.igdb.coverImageId, "cover_small")
            : safeUrl(g.igdb?.cover_url));
        const grad = getDeterministicCoverGradient(g.id || g.title);
        const inList = store.isGameInList(list.id, g.id, g.igdb?.id);
        return `
          <div class="lp-result-card">
            <div class="lp-result-cover" style="${cover ? "" : `background:${grad.bg};color:#fff`}">
              ${
                cover
                  ? `<img src="${esc(cover)}" alt="" loading="lazy" />`
                  : `<span aria-hidden="true">${esc(safeInitial(g.title))}</span>`
              }
            </div>
            <div class="lp-result-body">
              <div class="lp-result-title">${esc(g.title)}</div>
              <div class="lp-result-meta">
                ${g.platform ? `<span>${esc(g.platform)}</span>` : ""}
                ${renderStatusBadge(g)}
                ${g.rating > 0 ? `<span style="color:var(--yellow)">${"★".repeat(g.rating)}</span>` : ""}
              </div>
              <div class="lp-result-actions">
                <button
                  type="button"
                  class="btn-add-to-lib${inList ? " is-in-list" : ""}"
                  data-picker-toggle-lib="${esc(g.id)}"
                  aria-pressed="${inList}"
                >
                  ${inList ? icon("check", "", 13) : icon("plus", "", 13)}
                  ${inList ? "Na lista" : "Adicionar à lista"}
                </button>
              </div>
            </div>
          </div>
        `;
      })
      .join("");
    return;
  }

  // IGDB tab
  if (!state.igdbConfigured) {
    resultsHost.innerHTML = `
      <div class="inline-banner inline-banner--warn" style="flex-direction:column;gap:10px">
        <div style="display:flex;align-items:center;gap:8px">
          ${icon("alert", "", 16)}
          <strong>IGDB não configurado no servidor</strong>
        </div>
        <p style="margin:0;font-weight:500">
          Configure <code>TWITCH_CLIENT_ID</code> e <code>TWITCH_CLIENT_SECRET</code> no Netlify para buscar no catálogo IGDB, ou adicione jogos diretamente da aba <strong>Minha Biblioteca</strong>.
        </p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn-primary btn-sm" data-picker-switch="library">Ir para Minha Biblioteca</button>
        </div>
      </div>
    `;
    return;
  }

  if (pickerIgdbLoading) {
    resultsHost.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:center;gap:10px;padding:32px 0;color:var(--text-secondary)" aria-busy="true">
        <progress class="gv-spinner" aria-label="Buscando"></progress>
        <span>Buscando jogos no IGDB…</span>
      </div>
    `;
    return;
  }

  if (pickerIgdbErrorKind === "auth_required") {
    resultsHost.innerHTML = `
      <div class="inline-banner inline-banner--info" style="flex-direction:column;gap:10px">
        <div style="display:flex;align-items:center;gap:8px">
          ${icon("user", "", 16)}
          <strong>Faça login para buscar no catálogo IGDB</strong>
        </div>
        <p style="margin:0;font-weight:400">${esc(pickerIgdbError || "Entre na sua conta para pesquisar jogos no IGDB.")}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn-primary btn-sm" data-picker-auth="true">Entrar na conta</button>
          <button type="button" class="btn-ghost btn-sm" data-picker-switch="library">Usar Minha Biblioteca</button>
        </div>
      </div>
    `;
    return;
  }

  if (pickerIgdbError) {
    resultsHost.innerHTML = `<div class="inline-banner inline-banner--error">${icon("alert", "", 16)}<span>${esc(pickerIgdbError)}</span></div>`;
    return;
  }

  if (pickerQuery.trim().length < 2) {
    resultsHost.innerHTML = `<p class="field-hint" style="text-align:center;padding:28px 0">Digite ao menos 2 caracteres para buscar no catálogo IGDB.</p>`;
    return;
  }

  const results = Array.from(pickerIgdbResults.values());
  if (!results.length) {
    resultsHost.innerHTML = `<p class="field-hint" style="text-align:center;padding:28px 0">Nenhum resultado encontrado no IGDB.</p>`;
    return;
  }

  resultsHost.innerHTML = results
    .map((r) => {
      const cover = r.coverImageId
        ? igdbImageUrl(r.coverImageId, "cover_small")
        : safeUrl(r.cover_url);
      const grad = getDeterministicCoverGradient(r.name);
      const libMatch = store.findGameByIgdbId(r.id);
      const inList = store.isGameInList(list.id, libMatch?.id, r.id);
      const platforms = (r.platforms ?? []).slice(0, 3).join(", ");
      const genres = (r.genres ?? []).slice(0, 2).join(", ");
      const scoreVal = r.totalRating ?? r.rating ?? r.aggregatedRating ?? null;
      const score = scoreVal ? `IGDB ${Math.round(scoreVal)}/100` : "";

      return `
        <div class="lp-result-card">
          <div class="lp-result-cover" style="${cover ? "" : `background:${grad.bg};color:#fff`}">
            ${
              cover
                ? `<img src="${esc(cover)}" alt="" loading="lazy" />`
                : `<span aria-hidden="true">${esc(safeInitial(r.name))}</span>`
            }
          </div>
          <div class="lp-result-body">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <span class="lp-result-title">${esc(r.name)}</span>
              ${r.gameType ? `<span class="${gameTypeBadgeClass(r.gameType)}">${esc(r.gameType)}</span>` : ""}
            </div>
            <div class="lp-result-meta">
              ${r.year ? `<span>${r.year}</span>` : ""}
              ${platforms ? `<span>${esc(platforms)}</span>` : ""}
              ${genres ? `<span>${esc(genres)}</span>` : ""}
              ${score ? `<span style="color:var(--accent-bright);font-weight:700" class="tabular">${esc(score)}</span>` : ""}
            </div>
            <div class="lp-result-actions">
              <button
                type="button"
                class="btn-add-to-lib${inList ? " is-in-list" : ""}"
                data-picker-toggle-igdb="${r.id}"
                aria-pressed="${inList}"
              >
                ${inList ? icon("check", "", 13) : icon("plus", "", 13)}
                ${inList ? "Na lista" : "Adicionar à lista"}
              </button>
              ${
                libMatch
                  ? `<span class="lp-in-list-badge">${icon("check", "", 12)} Na biblioteca</span>`
                  : ""
              }
            </div>
          </div>
        </div>
      `;
    })
    .join("");
}

const runDebouncedIgdbSearch = debounce(async (query: string) => {
  if (pickerTab !== "igdb") return;
  const trimmed = query.trim();
  if (trimmed.length < 2) {
    pickerIgdbLoading = false;
    pickerIgdbError = null;
    pickerIgdbErrorKind = null;
    pickerIgdbResults.clear();
    renderPickerResults();
    return;
  }

  const signal = pickerSearchController.next();
  pickerIgdbLoading = true;
  pickerIgdbError = null;
  pickerIgdbErrorKind = null;
  renderPickerResults();

  const res = await searchGamesResult(trimmed, signal, 12);
  if (signal.aborted) return;

  pickerIgdbLoading = false;
  if (!res.ok) {
    pickerIgdbErrorKind = res.errorKind;
    pickerIgdbError = res.message;
    pickerIgdbResults.clear();
    renderPickerResults();
    return;
  }

  pickerIgdbResults = new Map(res.data.map((g) => [g.id, g]));
  renderPickerResults();
}, 350);

function updatePickerTabUi(): void {
  if (!pickerDialog) return;
  pickerDialog.querySelectorAll<HTMLButtonElement>(".picker-tab").forEach((btn) => {
    const active = btn.dataset.pickerTab === pickerTab;
    btn.setAttribute("aria-selected", String(active));
    btn.tabIndex = active ? 0 : -1;
  });

  const input = pickerDialog.querySelector<HTMLInputElement>("#game-picker-search");
  if (input) {
    input.placeholder =
      pickerTab === "library"
        ? "Filtrar jogos da sua biblioteca..."
        : "Buscar jogos no catálogo IGDB...";
  }
  renderPickerResults();
}

function getPickerDialog(): HTMLDialogElement {
  if (pickerDialog) return pickerDialog;
  pickerDialog = ensureDialogMount(
    "game-picker-dialog",
    "gv-dialog gv-dialog--md",
    "game-picker-title",
    "any",
  );

  pickerDialog.addEventListener("input", (e) => {
    const target = e.target as HTMLElement;
    if (target instanceof HTMLInputElement && target.id === "game-picker-search") {
      pickerQuery = target.value;
      if (pickerTab === "library") {
        renderPickerResults();
      } else {
        runDebouncedIgdbSearch(pickerQuery);
      }
    }
  });

  pickerDialog.addEventListener("keydown", (e) => {
    const target = e.target as HTMLElement;
    if (!target.classList.contains("picker-tab")) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      pickerTab = pickerTab === "library" ? "igdb" : "library";
      pickerSearchController.abort();
      updatePickerTabUi();
      const activeBtn = pickerDialog?.querySelector<HTMLButtonElement>(
        `.picker-tab[data-picker-tab="${pickerTab}"]`,
      );
      activeBtn?.focus();
      if (pickerTab === "igdb" && pickerQuery.trim().length >= 2) {
        runDebouncedIgdbSearch(pickerQuery);
      }
    }
  });

  pickerDialog.addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;

    if (
      target.closest("#game-picker-close") ||
      target.closest("#game-picker-done")
    ) {
      if (pickerDialog) closeDialog(pickerDialog);
      return;
    }

    if (target.closest("[data-picker-auth]")) {
      if (pickerDialog) closeDialog(pickerDialog);
      openAuthModal("login");
      return;
    }

    const tabBtn = target.closest<HTMLButtonElement>(".picker-tab");
    if (tabBtn?.dataset.pickerTab) {
      const nextTab = tabBtn.dataset.pickerTab as "library" | "igdb";
      if (nextTab !== pickerTab) {
        pickerTab = nextTab;
        pickerSearchController.abort();
        updatePickerTabUi();
        if (pickerTab === "igdb" && pickerQuery.trim().length >= 2) {
          runDebouncedIgdbSearch(pickerQuery);
        }
      }
      return;
    }

    const switchBtn = target.closest<HTMLButtonElement>("[data-picker-switch]");
    if (switchBtn) {
      pickerTab = "library";
      pickerSearchController.abort();
      updatePickerTabUi();
      return;
    }

    const libToggleBtn = target.closest<HTMLButtonElement>("[data-picker-toggle-lib]");
    if (libToggleBtn && pickerListId) {
      const gameId = libToggleBtn.dataset.pickerToggleLib;
      if (!gameId) return;
      libToggleBtn.disabled = true;
      try {
        await store.toggleLibraryGameInList(pickerListId, gameId);
        renderPickerResults();
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Erro ao atualizar lista.",
          { tone: "error" },
        );
      } finally {
        libToggleBtn.disabled = false;
      }
      return;
    }

    const igdbToggleBtn = target.closest<HTMLButtonElement>("[data-picker-toggle-igdb]");
    if (igdbToggleBtn && pickerListId) {
      const igdbId = Number(igdbToggleBtn.dataset.pickerToggleIgdb);
      const igdbGame = pickerIgdbResults.get(igdbId);
      if (!igdbGame) return;
      igdbToggleBtn.disabled = true;
      try {
        await store.toggleIgdbGameInList(pickerListId, igdbGame);
        renderPickerResults();
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Erro ao atualizar lista.",
          { tone: "error" },
        );
      } finally {
        igdbToggleBtn.disabled = false;
      }
    }
  });

  pickerDialog.addEventListener("close", () => {
    pickerSearchController.abort();
    runDebouncedIgdbSearch.cancel();
    pickerListId = null;
    pickerQuery = "";
    pickerIgdbResults.clear();
    pickerIgdbLoading = false;
    pickerIgdbError = null;
    pickerIgdbErrorKind = null;
  });

  return pickerDialog;
}

function openGamePicker(listId: string): void {
  const list = store.getState().lists.find((l) => l.id === listId);
  if (!list) return;

  pickerListId = listId;
  pickerTab = "library";
  pickerQuery = "";
  pickerIgdbResults.clear();
  pickerIgdbLoading = false;
  pickerIgdbError = null;
  pickerIgdbErrorKind = null;

  const dlg = getPickerDialog();
  dlg.innerHTML = `
    <div class="modal-header">
      <h2 class="modal-title" id="game-picker-title">
        ${icon("plus", "", 19)}
        <span>Adicionar jogos em "${esc(list.name)}"</span>
      </h2>
      <button type="button" class="modal-close" id="game-picker-close" aria-label="Fechar">
        ${icon("close", "", 17)}
      </button>
    </div>
    <div class="modal-body">
      <div class="picker-tabs" role="tablist" aria-label="Origem dos jogos">
        <button
          type="button"
          role="tab"
          id="lp-tab-library"
          class="picker-tab"
          data-picker-tab="library"
          aria-selected="true"
          aria-controls="lp-results-list"
          tabindex="0"
        >Minha Biblioteca</button>
        <button
          type="button"
          role="tab"
          id="lp-tab-igdb"
          class="picker-tab"
          data-picker-tab="igdb"
          aria-selected="false"
          aria-controls="lp-results-list"
          tabindex="-1"
        >Buscar no IGDB</button>
      </div>

      <div class="form-field">
        <label for="game-picker-search" class="sr-only">Buscar jogos</label>
        <input
          type="search"
          id="game-picker-search"
          class="form-input"
          placeholder="Filtrar jogos da sua biblioteca..."
          autocomplete="off"
        />
      </div>

      <div
        class="lp-results-list"
        id="lp-results-list"
        role="tabpanel"
        aria-labelledby="lp-tab-library"
      ></div>
    </div>
    <div class="modal-footer">
      <button type="button" class="btn-primary" id="game-picker-done">Concluir</button>
    </div>
  `;

  updatePickerTabUi();
  openDialog(dlg, "#game-picker-search");
}

// ── Public Lifecycle ────────────────────────────────────────────

export function initListsView(): void {
  if (initialized) return;
  initialized = true;

  const container = document.getElementById("lists-page");
  if (!container) return;

  container.addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;
    const actionEl = target.closest<HTMLElement>("[data-list-action]");
    if (!actionEl) return;

    const action = actionEl.dataset.listAction;
    const listId = actionEl.dataset.listId ?? "";
    const entryKey = actionEl.dataset.entryKey ?? "";
    const gameId = actionEl.dataset.gameId ?? "";

    if (action === "new") {
      openListEditor(null);
    } else if (action === "edit" && listId) {
      openListEditor(listId);
    } else if (action === "open" && listId) {
      store.navigate("lists", listId);
    } else if (action === "back") {
      store.navigate("lists", null);
    } else if (action === "clear-search") {
      store.setSearch("", "lists");
    } else if (action === "add-game" && listId) {
      openGamePicker(listId);
    } else if (action === "open-lib-game" && gameId) {
      openDetailModal(gameId);
    } else if (action === "preview-entry" && listId && entryKey) {
      openEntryPreviewDialog(listId, entryKey);
    } else if (action === "bridge-to-lib" && listId && entryKey) {
      const state = store.getState();
      const list = state.lists.find((l) => l.id === listId);
      const entry = list?.entries.find((en) => en.entryKey === entryKey);
      if (entry) {
        const { igdb, title } = getEntryDisplay(entry, state.games);
        openAddGameModal({
          title,
          platform: igdb?.platforms?.[0] ?? "",
          status: "wishlist",
          igdb: igdb ?? null,
        });
      }
    } else if (action === "remove-entry" && listId && entryKey) {
      try {
        await store.removeEntryFromList(listId, entryKey);
        showToast("Jogo removido da lista.", { tone: "info" });
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Erro ao remover da lista.",
          { tone: "error" },
        );
      }
    } else if (action === "delete" && listId) {
      const list = store.getState().lists.find((l) => l.id === listId);
      if (!list) return;
      const confirmed = await openConfirm({
        title: "Excluir lista?",
        message: `Tem certeza que deseja excluir a lista "${list.name}"? Os jogos da sua biblioteca não serão removidos.`,
        confirmLabel: "Excluir",
        cancelLabel: "Cancelar",
        tone: "danger",
      });
      if (!confirmed) return;
      try {
        await store.deleteList(listId);
        showToast(`Lista "${list.name}" excluída.`, { tone: "info" });
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Erro ao excluir lista.",
          { tone: "error" },
        );
      }
    }
  });

  store.subscribe(() => {
    renderListsView();
    if (pickerDialog?.open) {
      renderPickerResults();
    }
  });
}
