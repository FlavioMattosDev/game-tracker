import { openConfirm } from "../components/confirmModal";
import { openDetailModal } from "../components/detailModal";
import { openAddGameModal, openEditGameModal } from "../components/gameModal";
import {
  getColorByIdx,
  STATUS,
  STATUS_ORDER,
} from "../config/constants";
import { store } from "../state/store";
import type { Game, GameStatus, SortOption, ViewMode } from "../types/models";
import { formatHours } from "../utils/dates";
import { icon } from "../utils/icons";
import { esc, safeInitial, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";

let initialized = false;
let filtersDrawerOpen = false;
let playNextGameId: string | null = null;

function renderStars(rating: number): string {
  return `<span class="stars" aria-label="${rating} de 5 estrelas">${[1, 2, 3, 4, 5]
    .map(
      (i) =>
        `<span class="star ${i <= rating ? "on" : "off"}" aria-hidden="true">★</span>`,
    )
    .join("")}</span>`;
}

function renderStatusBadge(game: Game): string {
  const s = STATUS[game.status];
  return `<button
    type="button"
    class="badge"
    data-action="cycle-status"
    data-id="${esc(game.id)}"
    style="background:${s.bg};color:${s.color};border:1px solid ${s.border}"
    title="Clique para alternar status"
    aria-label="Status de ${esc(game.title)}: ${esc(s.label)}. Clique para alternar"
  ><span class="badge-dot" style="background:${s.color}" aria-hidden="true"></span>${esc(s.label)}</button>`;
}

function renderCover(game: Game, listMode: boolean): string {
  const color = getColorByIdx(game.colorIdx);
  const cover = safeUrl(game.coverUrl || game.igdb?.cover_url);
  const initial = esc(safeInitial(game.title));
  const fallback = `<div class="cover-inner" style="background:${color.bg}${cover ? ";display:none" : ""}" aria-hidden="true"><span class="cover-letter">${initial}</span></div>`;

  if (cover) {
    return `<img class="cover-img" src="${esc(cover)}" alt="" loading="lazy" decoding="async" data-cover-fallback="true" />${fallback}${listMode ? "" : '<div class="cover-overlay" aria-hidden="true"></div>'}`;
  }
  return `${fallback}${listMode ? "" : '<div class="cover-overlay" aria-hidden="true"></div>'}`;
}

function renderGameCard(game: Game, viewMode: ViewMode): string {
  const isList = viewMode === "list";
  const personalTags = (game.tags ?? []).map((t) => ({ label: t, igdb: false }));
  const igdbGenres = (game.igdb?.genres ?? []).map((t) => ({ label: t, igdb: true }));
  const shownTags = [...personalTags, ...igdbGenres].slice(0, 2);

  return `
    <article class="game-card" data-game-id="${esc(game.id)}">
      <div class="game-cover">${renderCover(game, isList)}</div>
      <div class="game-body">
        <button
          type="button"
          class="card-trigger"
          data-action="detail"
          data-id="${esc(game.id)}"
          title="${esc(game.title)}"
          aria-label="Ver detalhes de ${esc(game.title)}"
        >${esc(game.title)}</button>
        <div class="game-meta">
          ${game.platform ? `<span class="game-platform">${esc(game.platform)}</span>` : ""}
          ${game.rating > 0 ? renderStars(game.rating) : ""}
          ${game.hours > 0 ? `<span class="game-hours">${esc(formatHours(game.hours))}</span>` : ""}
          ${shownTags
            .map(
              (t) =>
                `<span class="card-tag${t.igdb ? " card-tag--igdb" : ""}">${esc(t.label)}</span>`,
            )
            .join("")}
        </div>
      </div>
      <div class="game-foot">
        ${renderStatusBadge(game)}
        <div class="game-actions">
          <button
            type="button"
            class="quick-hour-btn"
            data-action="add-hour"
            data-id="${esc(game.id)}"
            title="Adicionar 1 hora jogada"
            aria-label="Adicionar 1 hora a ${esc(game.title)}"
          >+1h</button>
          <button
            type="button"
            class="icon-btn"
            data-action="edit"
            data-id="${esc(game.id)}"
            title="Editar"
            aria-label="Editar ${esc(game.title)}"
          >${icon("edit", "", 15)}</button>
          <button
            type="button"
            class="icon-btn del"
            data-action="delete"
            data-id="${esc(game.id)}"
            title="Remover"
            aria-label="Remover ${esc(game.title)}"
          >${icon("trash", "", 15)}</button>
        </div>
      </div>
    </article>
  `;
}

function renderSkeletonGrid(): string {
  const cards = Array.from({ length: 8 }, () => `
    <div class="skeleton-card" aria-hidden="true">
      <div class="skeleton-block skeleton-cover"></div>
      <div class="skeleton-body">
        <div class="skeleton-block skeleton-line"></div>
        <div class="skeleton-block skeleton-line skeleton-line--sm"></div>
      </div>
    </div>
  `).join("");
  return `<div class="skeleton-grid" aria-busy="true" aria-label="Carregando jogos da biblioteca">${cards}</div>`;
}

function renderPlayNextBanner(games: Game[]): string {
  if (!playNextGameId) return "";
  const game = games.find((g) => g.id === playNextGameId);
  if (!game) {
    playNextGameId = null;
    return "";
  }
  const cover = safeUrl(game.coverUrl || game.igdb?.cover_url);
  const color = getColorByIdx(game.colorIdx);
  const statusLabel = STATUS[game.status].label;

  return `
    <aside class="play-next-banner" aria-label="Sugestão do sorteador O que jogar">
      <div class="play-next-cover" style="${cover ? "" : `background:${color.bg}`}">
        ${
          cover
            ? `<img src="${esc(cover)}" alt="" loading="lazy" />`
            : `<span aria-hidden="true">${esc(safeInitial(game.title))}</span>`
        }
      </div>
      <div class="play-next-info">
        <div class="play-next-kicker">Próximo da fila (${esc(statusLabel)})</div>
        <div class="play-next-title">${esc(game.title)}</div>
        ${
          game.platform
            ? `<div style="font-size:0.76rem;color:var(--text-secondary);margin-top:2px">${esc(game.platform)}</div>`
            : ""
        }
      </div>
      <div class="play-next-actions">
        <button type="button" class="btn-primary btn-sm" data-action="play-next-start" data-id="${esc(game.id)}">
          ${icon("play", "", 13)} Começar a jogar
        </button>
        <button type="button" class="btn-subtle btn-sm" data-action="detail" data-id="${esc(game.id)}">
          Ver detalhes
        </button>
        <button type="button" class="btn-ghost btn-sm" data-action="play-next">
          ${icon("dice", "", 14)} Sortear outro
        </button>
        <button type="button" class="icon-btn" data-action="play-next-dismiss" aria-label="Fechar sugestão">
          ${icon("close", "", 15)}
        </button>
      </div>
    </aside>
  `;
}

function renderActiveFilterChips(): string {
  const f = store.getState().filters;
  const chips: Array<{ key: string; label: string }> = [];

  if (f.status !== "all") {
    chips.push({ key: "status", label: `Status: ${STATUS[f.status].label}` });
  }
  if (f.search.trim()) {
    chips.push({ key: "search", label: `Busca: "${f.search.trim()}"` });
  }
  if (f.platform) {
    chips.push({ key: "platform", label: `Plataforma: ${f.platform}` });
  }
  if (f.minRating > 0) {
    chips.push({ key: "minRating", label: `Nota: ${f.minRating}★+` });
  }
  if (f.tag) {
    chips.push({ key: "tag", label: `Tag: ${f.tag}` });
  }
  if (f.year !== null) {
    chips.push({ key: "year", label: `Zerado em: ${f.year}` });
  }

  if (!chips.length) {
    return `<div class="active-filters-bar" hidden></div>`;
  }

  return `
    <div class="active-filters-bar" role="region" aria-label="Filtros ativos">
      ${chips
        .map(
          (c) => `
          <button
            type="button"
            class="active-filter-chip"
            data-clear-filter="${esc(c.key)}"
            aria-label="Remover filtro ${esc(c.label)}"
          >
            <span>${esc(c.label)}</span>
            ${icon("close", "", 12)}
          </button>`,
        )
        .join("")}
      <button type="button" class="btn-ghost btn-sm" data-action="clear-filters">
        Limpar filtros
      </button>
    </div>
  `;
}

function announceCount(count: number, total: number): void {
  const live = document.getElementById("view-status-live");
  if (!live) return;
  if (total === 0) {
    live.textContent = "Biblioteca vazia.";
    return;
  }
  live.textContent =
    count === total
      ? `Exibindo ${count} jogo${count !== 1 ? "s" : ""}.`
      : `Exibindo ${count} de ${total} jogos após filtros.`;
}

export function renderLibraryView(): void {
  const container = document.getElementById("library-page");
  if (!container) return;

  const state = store.getState();
  if (state.route !== "library") return;

  // Preserve keyboard focus for interactive toolbar controls across re-renders
  let restoreFocusSelector: string | null = null;
  const activeEl = document.activeElement;
  if (activeEl instanceof HTMLElement && container.contains(activeEl)) {
    if (activeEl.id) {
      restoreFocusSelector = `#${CSS.escape(activeEl.id)}`;
    } else if (activeEl.dataset.statusFilter) {
      restoreFocusSelector = `[data-status-filter="${CSS.escape(activeEl.dataset.statusFilter)}"]`;
    } else if (activeEl.dataset.viewMode) {
      restoreFocusSelector = `[data-view-mode="${CSS.escape(activeEl.dataset.viewMode)}"]`;
    } else if (activeEl.dataset.tagFilter) {
      restoreFocusSelector = `[data-tag-filter="${CSS.escape(activeEl.dataset.tagFilter)}"]`;
    } else if (activeEl.dataset.yearFilter) {
      restoreFocusSelector = `[data-year-filter="${CSS.escape(activeEl.dataset.yearFilter)}"]`;
    } else if (activeEl.dataset.action === "toggle-filters-drawer") {
      restoreFocusSelector = `[data-action="toggle-filters-drawer"]`;
    }
  }

  const counts = store.getLibraryCounts();
  const options = store.getAvailableFilterOptions();
  const filtered = store.getFilteredGames();
  const f = state.filters;

  const hasSecondaryFilters =
    options.personalTags.length > 0 ||
    options.igdbGenres.length > 0 ||
    options.years.length > 0;
  const secondaryActiveCount = (f.tag ? 1 : 0) + (f.year !== null ? 1 : 0);

  // Preserve current platform option even if temporarily absent
  const platformList =
    f.platform && !options.platforms.includes(f.platform)
      ? [f.platform, ...options.platforms]
      : options.platforms;

  const statusTabs: Array<{ key: GameStatus | "all"; label: string; count: number }> = [
    { key: "all", label: "Todos", count: counts.all },
    { key: "playing", label: "Jogando", count: counts.playing },
    { key: "completed", label: "Zerado", count: counts.completed },
    { key: "wishlist", label: "Wishlist", count: counts.wishlist },
    { key: "paused", label: "Pausado", count: counts.paused },
    { key: "dropped", label: "Dropado", count: counts.dropped },
  ];

  let bodyHtml = "";
  if (state.loading && !state.initialized) {
    bodyHtml = renderSkeletonGrid();
  } else if (state.games.length === 0) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon" aria-hidden="true">${icon("gamepad", "", 28)}</div>
        <h2>Sua biblioteca está vazia</h2>
        <p>Adicione seus jogos para acompanhar progresso, notas, horas jogadas e criar listas personalizadas.</p>
        <button type="button" class="btn-primary" data-action="add-game">
          ${icon("plus", "", 16)} Adicionar Primeiro Jogo
        </button>
      </div>
    `;
  } else if (filtered.length === 0) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon" aria-hidden="true">${icon("search", "", 26)}</div>
        <h2>Nenhum jogo encontrado</h2>
        <p>Nenhum jogo da sua biblioteca corresponde aos filtros ou termo de busca atuais.</p>
        <button type="button" class="btn-primary" data-action="clear-filters">
          ${icon("close", "", 15)} Limpar filtros
        </button>
      </div>
    `;
  } else {
    bodyHtml = `
      <div id="game-grid" class="${f.viewMode === "list" ? "list-view" : ""}">
        ${filtered.map((g) => renderGameCard(g, f.viewMode)).join("")}
      </div>
    `;
  }

  container.innerHTML = `
    <h1 class="sr-only">Biblioteca de Jogos</h1>

    <!-- Compact Library-only Header Stats Strip -->
    <section class="lib-stats-strip" aria-label="Resumo da biblioteca">
      <div class="stat-card">
        <span class="stat-icon" style="color:var(--text)" aria-hidden="true">${icon("gamepad", "", 17)}</span>
        <div>
          <div class="stat-val" style="color:var(--text)">${counts.all}</div>
          <div class="stat-lbl">Total</div>
        </div>
      </div>
      <div class="stat-card">
        <span class="stat-icon" style="color:var(--green)" aria-hidden="true">${icon("play", "", 16)}</span>
        <div>
          <div class="stat-val" style="color:var(--green)">${counts.playing}</div>
          <div class="stat-lbl">Jogando</div>
        </div>
      </div>
      <div class="stat-card">
        <span class="stat-icon" style="color:var(--blue)" aria-hidden="true">${icon("check-circle", "", 17)}</span>
        <div>
          <div class="stat-val" style="color:var(--blue)">${counts.completed}</div>
          <div class="stat-lbl">Zerados</div>
        </div>
      </div>
      <div class="stat-card">
        <span class="stat-icon" style="color:var(--yellow)" aria-hidden="true">${icon("star-fill", "", 16)}</span>
        <div>
          <div class="stat-val" style="color:var(--yellow)">${counts.wishlist}</div>
          <div class="stat-lbl">Wishlist</div>
        </div>
      </div>
      <div class="stat-card">
        <span class="stat-icon" style="color:var(--purple)" aria-hidden="true">${icon("clock", "", 17)}</span>
        <div>
          <div class="stat-val" style="color:var(--purple)">${esc(formatHours(counts.totalHours))}</div>
          <div class="stat-lbl">Horas</div>
        </div>
      </div>
    </section>

    <!-- Toolbar -->
    <div class="lib-toolbar">
      <div class="filter-bar">
        <div class="filter-tabs" role="group" aria-label="Filtrar por status">
          ${statusTabs
            .map(
              (tab) => `
              <button
                type="button"
                class="filter-tab${f.status === tab.key ? " active" : ""}"
                data-status-filter="${tab.key}"
                aria-pressed="${f.status === tab.key}"
              >
                <span>${esc(tab.label)}</span>
                <span class="tab-count">${tab.count}</span>
              </button>`,
            )
            .join("")}
        </div>
      </div>

      <div class="lib-controls">
        <label for="lib-sort" class="sr-only">Ordenar por</label>
        <select id="lib-sort" class="control-select" aria-label="Ordenar por">
          <option value="recent"${f.sort === "recent" ? " selected" : ""}>Recentes</option>
          <option value="title"${f.sort === "title" ? " selected" : ""}>Título A–Z</option>
          <option value="rating"${f.sort === "rating" ? " selected" : ""}>Maior Nota</option>
          <option value="hours"${f.sort === "hours" ? " selected" : ""}>Mais Horas</option>
        </select>

        <label for="lib-platform" class="sr-only">Filtrar por plataforma</label>
        <select id="lib-platform" class="control-select" aria-label="Filtrar por plataforma">
          <option value="">Todas plataformas</option>
          ${platformList
            .map(
              (p) =>
                `<option value="${esc(p)}"${f.platform === p ? " selected" : ""}>${esc(p)}</option>`,
            )
            .join("")}
        </select>

        <label for="lib-rating" class="sr-only">Filtrar por nota mínima</label>
        <select id="lib-rating" class="control-select" aria-label="Filtrar por nota mínima">
          <option value="0"${f.minRating === 0 ? " selected" : ""}>Todas notas</option>
          <option value="5"${f.minRating === 5 ? " selected" : ""}>5★</option>
          <option value="4"${f.minRating === 4 ? " selected" : ""}>4★ ou mais</option>
          <option value="3"${f.minRating === 3 ? " selected" : ""}>3★ ou mais</option>
          <option value="2"${f.minRating === 2 ? " selected" : ""}>2★ ou mais</option>
          <option value="1"${f.minRating === 1 ? " selected" : ""}>1★ ou mais</option>
        </select>

        ${
          hasSecondaryFilters
            ? `<button
                type="button"
                class="filter-toggle-btn${secondaryActiveCount > 0 ? " has-active" : ""}"
                data-action="toggle-filters-drawer"
                aria-expanded="${filtersDrawerOpen}"
                aria-controls="lib-filters-drawer"
              >
                ${icon("filter", "", 14)}
                <span>Tags &amp; Anos${secondaryActiveCount > 0 ? ` (${secondaryActiveCount})` : ""}</span>
              </button>`
            : ""
        }

        <button
          type="button"
          class="play-next-btn"
          data-action="play-next"
          title="Sortear um jogo da Wishlist ou Pausado para jogar agora"
        >
          ${icon("dice", "", 15)}
          <span>O que jogar?</span>
        </button>

        <div class="view-toggle" role="group" aria-label="Modo de visualização">
          <button
            type="button"
            class="view-btn${f.viewMode === "grid" ? " active" : ""}"
            data-view-mode="grid"
            aria-pressed="${f.viewMode === "grid"}"
            aria-label="Visualização em grade"
            title="Grade"
          >${icon("grid", "", 16)}</button>
          <button
            type="button"
            class="view-btn${f.viewMode === "list" ? " active" : ""}"
            data-view-mode="list"
            aria-pressed="${f.viewMode === "list"}"
            aria-label="Visualização em lista"
            title="Lista"
          >${icon("rows", "", 16)}</button>
        </div>
      </div>

      ${
        hasSecondaryFilters
          ? `<div id="lib-filters-drawer" class="lib-filters-drawer"${filtersDrawerOpen ? "" : " hidden"}>
              ${
                options.personalTags.length
                  ? `<div class="filter-chip-row" role="group" aria-label="Filtrar por minhas tags">
                      <span class="filter-chip-lbl">${icon("tag", "", 12)} Minhas tags:</span>
                      ${options.personalTags
                        .map(
                          (t) => `<button
                            type="button"
                            class="filter-chip"
                            data-tag-filter="${esc(t)}"
                            aria-pressed="${f.tag === t}"
                          >${esc(t)}</button>`,
                        )
                        .join("")}
                    </div>`
                  : ""
              }
              ${
                options.igdbGenres.length
                  ? `<div class="filter-chip-row" role="group" aria-label="Filtrar por gêneros IGDB">
                      <span class="filter-chip-lbl">IGDB:</span>
                      ${options.igdbGenres
                        .map(
                          (g) => `<button
                            type="button"
                            class="filter-chip filter-chip--igdb"
                            data-tag-filter="${esc(g)}"
                            aria-pressed="${f.tag === g}"
                          >${esc(g)}</button>`,
                        )
                        .join("")}
                    </div>`
                  : ""
              }
              ${
                options.years.length
                  ? `<div class="filter-chip-row" role="group" aria-label="Filtrar por ano de conclusão">
                      <span class="filter-chip-lbl">${icon("calendar", "", 12)} Zerado em:</span>
                      ${options.years
                        .map(
                          (y) => `<button
                            type="button"
                            class="filter-chip filter-chip--year"
                            data-year-filter="${y.year}"
                            aria-pressed="${f.year === y.year}"
                          >${y.year} (${y.count})</button>`,
                        )
                        .join("")}
                    </div>`
                  : ""
              }
            </div>`
          : ""
      }

      ${renderActiveFilterChips()}
    </div>

    ${renderPlayNextBanner(state.games)}

    ${bodyHtml}
  `;

  if (restoreFocusSelector) {
    const nextFocus = container.querySelector<HTMLElement>(restoreFocusSelector);
    nextFocus?.focus({ preventScroll: true });
  }

  if (state.initialized) {
    announceCount(filtered.length, state.games.length);
  }
}

async function handleDeleteGame(gameId: string): Promise<void> {
  const game = store.getState().games.find((g) => g.id === gameId);
  if (!game) return;

  const confirmed = await openConfirm({
    title: "Remover jogo?",
    message: `Tem certeza que deseja remover "${game.title}" da sua biblioteca?`,
    confirmLabel: "Remover",
    cancelLabel: "Cancelar",
    tone: "danger",
  });
  if (!confirmed) return;

  const removed = store.deleteGame(game.id, 5000);
  if (!removed) return;

  if (playNextGameId === removed.id) {
    playNextGameId = null;
  }

  showToast(`"${removed.title}" removido.`, {
    tone: "info",
    duration: 5200,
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

async function handleQuickHour(gameId: string, btn: HTMLButtonElement): Promise<void> {
  btn.disabled = true;
  try {
    const updated = await store.quickAddHours(gameId, 1);
    showToast(`+1h em "${updated.title}" (${formatHours(updated.hours)}).`, {
      tone: "success",
    });
  } catch (err) {
    showToast(
      err instanceof Error ? err.message : "Erro ao atualizar horas.",
      { tone: "error" },
    );
  } finally {
    btn.disabled = false;
  }
}

async function handleCycleStatus(gameId: string, btn: HTMLButtonElement): Promise<void> {
  const game = store.getState().games.find((g) => g.id === gameId);
  if (!game) return;
  const idx = STATUS_ORDER.indexOf(game.status);
  const nextStatus = STATUS_ORDER[(idx + 1) % STATUS_ORDER.length];
  btn.disabled = true;
  try {
    const updated = await store.quickSetStatus(gameId, nextStatus);
    showToast(
      `"${updated.title}" → ${STATUS[nextStatus].label}`,
      { tone: "success" },
    );
  } catch (err) {
    showToast(
      err instanceof Error ? err.message : "Erro ao alterar status.",
      { tone: "error" },
    );
  } finally {
    btn.disabled = false;
  }
}

function handlePlayNext(): void {
  const f = store.getState().filters;
  let picked = store.pickPlayNext({
    platform: f.platform || undefined,
    tag: f.tag || undefined,
  });

  if (!picked && (f.platform || f.tag)) {
    picked = store.pickPlayNext();
  }

  if (!picked) {
    playNextGameId = null;
    renderLibraryView();
    showToast(
      "Nenhum jogo na Wishlist ou Pausado para sortear. Adicione jogos ao backlog!",
      { tone: "info" },
    );
    return;
  }

  playNextGameId = picked.id;
  renderLibraryView();
  showToast(`Sugestão: "${picked.title}"!`, { tone: "success" });
}

export function initLibraryView(): void {
  if (initialized) return;
  initialized = true;

  const container = document.getElementById("library-page");
  if (!container) return;

  // Image error fallback via capture (zero inline onerror)
  container.addEventListener(
    "error",
    (e) => {
      const target = e.target;
      if (target instanceof HTMLImageElement && target.dataset.coverFallback === "true") {
        target.style.display = "none";
        const fallback = target.nextElementSibling;
        if (fallback instanceof HTMLElement && fallback.classList.contains("cover-inner")) {
          fallback.style.display = "flex";
        }
      }
    },
    true,
  );

  container.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;

    const statusBtn = target.closest<HTMLButtonElement>("[data-status-filter]");
    if (statusBtn) {
      store.setStatusFilter(statusBtn.dataset.statusFilter as GameStatus | "all");
      return;
    }

    const viewBtn = target.closest<HTMLButtonElement>("[data-view-mode]");
    if (viewBtn) {
      store.setViewMode(viewBtn.dataset.viewMode as ViewMode);
      return;
    }

    const tagBtn = target.closest<HTMLButtonElement>("[data-tag-filter]");
    if (tagBtn) {
      store.toggleTagFilter(tagBtn.dataset.tagFilter ?? null);
      return;
    }

    const yearBtn = target.closest<HTMLButtonElement>("[data-year-filter]");
    if (yearBtn) {
      const yr = Number(yearBtn.dataset.yearFilter);
      if (Number.isFinite(yr)) store.toggleYearFilter(yr);
      return;
    }

    const clearChip = target.closest<HTMLButtonElement>("[data-clear-filter]");
    if (clearChip) {
      const key = clearChip.dataset.clearFilter;
      if (key === "status") store.setStatusFilter("all");
      else if (key === "search") store.setSearch("");
      else if (key === "platform") store.setPlatformFilter("");
      else if (key === "minRating") store.setMinRatingFilter(0);
      else if (key === "tag") store.toggleTagFilter(null);
      else if (key === "year") store.toggleYearFilter(null);
      return;
    }

    const actionBtn = target.closest<HTMLButtonElement>("[data-action]");
    if (!actionBtn) return;

    const action = actionBtn.dataset.action;
    const id = actionBtn.dataset.id ?? "";

    if (action === "detail" && id) {
      openDetailModal(id);
    } else if (action === "edit" && id) {
      openEditGameModal(id);
    } else if (action === "delete" && id) {
      void handleDeleteGame(id);
    } else if (action === "add-hour" && id) {
      void handleQuickHour(id, actionBtn);
    } else if (action === "cycle-status" && id) {
      void handleCycleStatus(id, actionBtn);
    } else if (action === "add-game") {
      openAddGameModal();
    } else if (action === "clear-filters") {
      store.clearFilters();
    } else if (action === "toggle-filters-drawer") {
      filtersDrawerOpen = !filtersDrawerOpen;
      renderLibraryView();
    } else if (action === "play-next") {
      handlePlayNext();
    } else if (action === "play-next-dismiss") {
      playNextGameId = null;
      renderLibraryView();
    } else if (action === "play-next-start" && id) {
      playNextGameId = null;
      void store
        .quickSetStatus(id, "playing")
        .then((updated) => {
          showToast(`Bom jogo! "${updated.title}" agora está em Jogando.`, {
            tone: "success",
          });
        })
        .catch((err) => {
          showToast(
            err instanceof Error ? err.message : "Erro ao iniciar jogo.",
            { tone: "error" },
          );
        });
    }
  });

  container.addEventListener("change", (e) => {
    const target = e.target as HTMLElement;
    if (target instanceof HTMLSelectElement) {
      if (target.id === "lib-sort") {
        store.setSort(target.value as SortOption);
      } else if (target.id === "lib-platform") {
        store.setPlatformFilter(target.value);
      } else if (target.id === "lib-rating") {
        store.setMinRatingFilter(Number(target.value) || 0);
      }
    }
  });

  store.subscribe(() => {
    renderLibraryView();
  });
}
