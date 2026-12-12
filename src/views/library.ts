import { openConfirm } from "../components/confirmModal";
import { openDetailModal } from "../components/detailModal";
import { openAddGameModal, openEditGameModal } from "../components/gameModal";
import {
  getDeterministicCoverGradient,
  STATUS,
  STATUS_ORDER,
} from "../config/constants";
import { igdbImageUrl } from "../services/igdb";
import { getGameTotalHours, store } from "../state/store";
import type { Game, GameStatus, SortOption, ViewMode } from "../types/models";
import { formatHours } from "../utils/dates";
import { icon } from "../utils/icons";
import { esc, normalizeTag, safeInitial, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";

let initialized = false;
let filtersDrawerOpen = false;
let playNextGameId: string | null = null;
let playNextShortOnly = false;
let openCardMenuId: string | null = null;

function resolveCardCover(game: Game): string | null {
  const manual = safeUrl(game.coverUrl);
  if (manual) return manual;
  if (game.igdb?.coverImageId) {
    return igdbImageUrl(game.igdb.coverImageId, "cover_big_2x");
  }
  return safeUrl(game.igdb?.cover_url);
}

function getShortEstimateHours(game: Game): number | null {
  const ttb = game.igdb?.timeToBeat;
  if (!ttb) return null;
  if (typeof ttb.normally === "number" && ttb.normally > 0) return ttb.normally;
  if (typeof ttb.hastily === "number" && ttb.hastily > 0) return ttb.hastily;
  return null;
}

function renderStatusBadge(status: GameStatus): string {
  const s = STATUS[status];
  return `<span class="status-badge ${s.className}" data-status="${status}"><span class="badge-dot" aria-hidden="true"></span>${esc(s.label)}</span>`;
}

function renderCover(game: Game, listMode: boolean): string {
  const grad = getDeterministicCoverGradient(game.id || game.title);
  const cover = resolveCardCover(game);
  const initial = esc(safeInitial(game.title));
  const fallback = `
    <div class="cover-inner" style="background:${grad.bg}${cover ? ";display:none" : ""}" aria-hidden="true">
      <span class="cover-letter">${initial}</span>
      ${listMode ? "" : `<span class="cover-placeholder-title">${esc(game.title)}</span>`}
    </div>
  `;

  const statusInfo = STATUS[game.status];
  const posterTop = listMode
    ? ""
    : `
      <div class="poster-top">
        <span class="poster-status-pill poster-status-pill--${game.status}">
          <span class="badge-dot" aria-hidden="true"></span>
          <span>${esc(statusInfo.label)}</span>
        </span>
        ${
          game.rating > 0
            ? `<span class="poster-rating-pill" aria-label="${game.rating} de 5 estrelas">★ ${game.rating}</span>`
            : ""
        }
      </div>
    `;

  if (cover) {
    return `
      <img class="cover-img" src="${esc(cover)}" alt="" loading="lazy" decoding="async" data-cover-fallback="true" />
      ${fallback}
      ${listMode ? "" : '<div class="cover-overlay" aria-hidden="true"></div>'}
      ${posterTop}
    `;
  }
  return `${fallback}${listMode ? "" : '<div class="cover-overlay" aria-hidden="true"></div>'}${posterTop}`;
}

function renderGameCard(game: Game, viewMode: ViewMode): string {
  const isList = viewMode === "list";
  const totalHours = getGameTotalHours(game);
  const replayCount = game.playthroughs?.length ?? 0;
  const totalRuns = replayCount > 0 ? replayCount + 1 : 0;

  const metaParts: string[] = [];
  if (game.platform) metaParts.push(game.platform);
  if (totalHours > 0) {
    metaParts.push(formatHours(totalHours));
  } else if (game.igdb?.year) {
    metaParts.push(String(game.igdb.year));
  }
  if (totalRuns > 1) {
    metaParts.push(`${totalRuns}x`);
  }
  const metaLine = metaParts.join(" · ") || "Sem plataforma";
  const menuOpen = openCardMenuId === game.id;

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
        ${
          isList && game.rating > 0
            ? `<div class="game-meta"><span class="stars" aria-label="${game.rating} de 5 estrelas">${[1, 2, 3, 4, 5]
                .map(
                  (i) =>
                    `<span class="star ${i <= game.rating ? "on" : "off"}" aria-hidden="true">★</span>`,
                )
                .join("")}</span></div>`
            : ""
        }
      </div>

      <div class="game-foot">
        ${isList ? renderStatusBadge(game.status) : ""}
        <span class="game-meta-line" title="${esc(metaLine)}">${esc(metaLine)}</span>

        <div class="card-menu-wrap">
          <button
            type="button"
            class="card-menu-btn"
            data-action="toggle-card-menu"
            data-id="${esc(game.id)}"
            aria-label="Mais ações para ${esc(game.title)}"
            aria-haspopup="menu"
            aria-expanded="${menuOpen}"
            aria-controls="card-menu-${esc(game.id)}"
          >${icon("more-horizontal", "", 16)}</button>

          <div
            id="card-menu-${esc(game.id)}"
            class="card-menu-popover"
            role="menu"
            aria-label="Ações de ${esc(game.title)}"
            ${menuOpen ? "" : "hidden"}
          >
            <button type="button" class="card-menu-item" role="menuitem" data-action="detail" data-id="${esc(game.id)}">
              ${icon("eye", "", 14)}
              <span>Ver detalhes</span>
            </button>
            ${
              game.status === "playing"
                ? `<button type="button" class="card-menu-item" role="menuitem" data-action="add-hour" data-id="${esc(game.id)}">
                    ${icon("clock", "", 14)}
                    <span>Registrar +1h</span>
                  </button>`
                : ""
            }
            <button type="button" class="card-menu-item" role="menuitem" data-action="replay" data-id="${esc(game.id)}">
              ${icon("repeat", "", 14)}
              <span>Registrar Replay</span>
            </button>
            <button type="button" class="card-menu-item" role="menuitem" data-action="edit" data-id="${esc(game.id)}">
              ${icon("edit", "", 14)}
              <span>Editar</span>
            </button>
            <div class="card-menu-divider" role="separator"></div>
            <button type="button" class="card-menu-item card-menu-item--danger" role="menuitem" data-action="delete" data-id="${esc(game.id)}">
              ${icon("trash", "", 14)}
              <span>Remover</span>
            </button>
          </div>
        </div>
      </div>
    </article>
  `;
}

function renderSkeletonGrid(): string {
  const cards = Array.from({ length: 10 }, () => `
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
  const cover = resolveCardCover(game);
  const grad = getDeterministicCoverGradient(game.id || game.title);
  const statusLabel = STATUS[game.status].label;
  const estHours = getShortEstimateHours(game);
  const subParts = [
    game.platform || "",
    estHours ? `~${formatHours(estHours)} para zerar` : "",
  ].filter(Boolean);

  return `
    <aside class="play-next-banner" aria-label="Sugestão do sorteador O que jogar">
      <div class="play-next-cover" style="${cover ? "" : `background:${grad.bg}`}">
        ${
          cover
            ? `<img src="${esc(cover)}" alt="" loading="lazy" />`
            : `<span aria-hidden="true">${esc(safeInitial(game.title))}</span>`
        }
      </div>
      <div class="play-next-info">
        <div class="play-next-kicker">Próximo da fila · ${esc(statusLabel)}</div>
        <div class="play-next-title">${esc(game.title)}</div>
        ${subParts.length ? `<div class="play-next-sub">${esc(subParts.join(" · "))}</div>` : ""}
      </div>
      <div class="play-next-actions">
        <button
          type="button"
          class="filter-chip${playNextShortOnly ? " is-active" : ""}"
          data-action="toggle-play-next-short"
          aria-pressed="${playNextShortOnly}"
          title="Priorizar jogos com estimativa IGDB menor que 15 horas"
        >
          ${icon("clock", "", 13)} Jogo curto (&lt; 15h)
        </button>
        <button type="button" class="btn-primary btn-sm" data-action="play-next-start" data-id="${esc(game.id)}">
          ${icon("play", "", 13)} Começar a jogar
        </button>
        <button type="button" class="btn-secondary btn-sm" data-action="detail" data-id="${esc(game.id)}">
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
  const state = store.getState();
  const f = state.filters;
  const search = store.getRouteSearch("library").trim();
  const chips: Array<{ key: string; label: string }> = [];

  if (f.status !== "all") {
    chips.push({ key: "status", label: `Status: ${STATUS[f.status].label}` });
  }
  if (search) {
    chips.push({ key: "search", label: `Busca: "${search}"` });
  }
  if (f.platform) {
    chips.push({ key: "platform", label: `Plataforma: ${f.platform}` });
  }
  if (f.minRating > 0) {
    chips.push({ key: "minRating", label: `Nota: ${f.minRating}★+` });
  }
  if (f.genre) {
    chips.push({ key: "genre", label: `Gênero: ${f.genre}` });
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

  // Preserve keyboard focus across re-renders
  let restoreFocusSelector: string | null = null;
  const activeEl = document.activeElement;
  if (activeEl instanceof HTMLElement && container.contains(activeEl)) {
    if (activeEl.id) {
      restoreFocusSelector = `#${CSS.escape(activeEl.id)}`;
    } else if (activeEl.dataset.statFilter) {
      restoreFocusSelector = `[data-stat-filter="${CSS.escape(activeEl.dataset.statFilter)}"]`;
    } else if (activeEl.dataset.statusFilter) {
      restoreFocusSelector = `[data-status-filter="${CSS.escape(activeEl.dataset.statusFilter)}"]`;
    } else if (activeEl.dataset.viewMode) {
      restoreFocusSelector = `[data-view-mode="${CSS.escape(activeEl.dataset.viewMode)}"]`;
    } else if (activeEl.dataset.genreFilter) {
      restoreFocusSelector = `[data-genre-filter="${CSS.escape(activeEl.dataset.genreFilter)}"]`;
    } else if (activeEl.dataset.tagFilter) {
      restoreFocusSelector = `[data-tag-filter="${CSS.escape(activeEl.dataset.tagFilter)}"]`;
    } else if (activeEl.dataset.yearFilter) {
      restoreFocusSelector = `[data-year-filter="${CSS.escape(activeEl.dataset.yearFilter)}"]`;
    } else if (activeEl.dataset.action === "toggle-filters-drawer") {
      restoreFocusSelector = `[data-action="toggle-filters-drawer"]`;
    } else if (activeEl.dataset.action === "toggle-card-menu" && activeEl.dataset.id) {
      restoreFocusSelector = `[data-action="toggle-card-menu"][data-id="${CSS.escape(activeEl.dataset.id)}"]`;
    }
  }

  const isBootLoading = state.loading && !state.initialized;
  const counts = store.getLibraryCounts();
  const options = store.getAvailableFilterOptions();
  const dynamicPlatforms = store.getAvailablePlatforms();
  const filtered = store.getFilteredGames();
  const f = state.filters;

  const hasSecondaryFilters =
    options.igdbGenres.length > 0 ||
    options.personalTags.length > 0 ||
    options.years.length > 0;
  const secondaryActiveCount =
    (f.genre ? 1 : 0) + (f.tag ? 1 : 0) + (f.year !== null ? 1 : 0);

  // Preserve current platform selection even if temporarily absent
  const platformList =
    f.platform && !dynamicPlatforms.includes(f.platform)
      ? [f.platform, ...dynamicPlatforms]
      : dynamicPlatforms;

  const statusTabs: Array<{ key: GameStatus | "all"; label: string; count: number }> = [
    { key: "all", label: "Todos", count: counts.all },
    { key: "playing", label: "Jogando", count: counts.playing },
    { key: "completed", label: "Zerado", count: counts.completed },
    { key: "wishlist", label: "Wishlist", count: counts.wishlist },
    { key: "paused", label: "Pausado", count: counts.paused },
    { key: "dropped", label: "Dropado", count: counts.dropped },
  ];

  const statVal = (val: string | number) =>
    isBootLoading
      ? `<span class="skeleton-block skeleton-stat-val" aria-hidden="true"></span>`
      : esc(String(val));

  let bodyHtml = "";
  if (isBootLoading) {
    bodyHtml = renderSkeletonGrid();
  } else if (state.games.length === 0) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon" aria-hidden="true">${icon("gamepad", "", 28)}</div>
        <h2>Sua biblioteca está vazia</h2>
        <p>Adicione seus jogos via busca no IGDB para acompanhar progresso, replays, notas e horas jogadas.</p>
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

    <!-- Compact 5-Stat Strip (Estilo B, symmetrical 3+2 bento on mobile) -->
    <section class="lib-stats-strip" aria-label="Resumo da biblioteca"${isBootLoading ? ' aria-busy="true"' : ""}>
      <button
        type="button"
        class="stat-card${f.status === "all" ? " is-active" : ""}"
        data-stat-filter="all"
        aria-pressed="${f.status === "all"}"
      >
        <span class="stat-icon" aria-hidden="true">${icon("gamepad", "", 17)}</span>
        <span class="stat-body">
          <span class="stat-val">${statVal(counts.all)}</span>
          <span class="stat-lbl">Total</span>
        </span>
      </button>

      <button
        type="button"
        class="stat-card${f.status === "playing" ? " is-active" : ""}"
        data-stat-filter="playing"
        aria-pressed="${f.status === "playing"}"
      >
        <span class="stat-icon stat-icon--playing" aria-hidden="true">${icon("play", "", 16)}</span>
        <span class="stat-body">
          <span class="stat-val">${statVal(counts.playing)}</span>
          <span class="stat-lbl">Jogando</span>
        </span>
      </button>

      <button
        type="button"
        class="stat-card${f.status === "completed" ? " is-active" : ""}"
        data-stat-filter="completed"
        aria-pressed="${f.status === "completed"}"
      >
        <span class="stat-icon stat-icon--completed" aria-hidden="true">${icon("check-circle", "", 17)}</span>
        <span class="stat-body">
          <span class="stat-val">${statVal(counts.completed)}</span>
          <span class="stat-lbl">Zerados</span>
        </span>
      </button>

      <button
        type="button"
        class="stat-card${f.status === "wishlist" ? " is-active" : ""}"
        data-stat-filter="wishlist"
        aria-pressed="${f.status === "wishlist"}"
      >
        <span class="stat-icon stat-icon--wishlist" aria-hidden="true">${icon("star-fill", "", 16)}</span>
        <span class="stat-body">
          <span class="stat-val">${statVal(counts.wishlist)}</span>
          <span class="stat-lbl">Wishlist</span>
        </span>
      </button>

      <div class="stat-card" aria-label="Total de horas jogadas">
        <span class="stat-icon stat-icon--hours" aria-hidden="true">${icon("clock", "", 17)}</span>
        <span class="stat-body">
          <span class="stat-val">${statVal(formatHours(counts.totalHours))}</span>
          <span class="stat-lbl">Horas</span>
        </span>
      </div>
    </section>

    <!-- Library Toolbar -->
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
                <span class="tab-count">${isBootLoading ? "–" : tab.count}</span>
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
          <option value="">Todas plataformas${platformList.length ? ` (${platformList.length})` : ""}</option>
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
                <span>Gêneros, Tags &amp; Anos${secondaryActiveCount > 0 ? ` (${secondaryActiveCount})` : ""}</span>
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
                options.igdbGenres.length
                  ? `<div class="filter-chip-row" role="group" aria-label="Filtrar por gêneros IGDB">
                      <span class="filter-chip-lbl">${icon("layers", "", 13)} Gêneros IGDB:</span>
                      ${options.igdbGenres
                        .map(
                          (g) => `<button
                            type="button"
                            class="filter-chip filter-chip--genre"
                            data-genre-filter="${esc(g)}"
                            aria-pressed="${f.genre === g}"
                          >${esc(g)}</button>`,
                        )
                        .join("")}
                    </div>`
                  : ""
              }
              ${
                options.personalTags.length
                  ? `<div class="filter-chip-row" role="group" aria-label="Filtrar por minhas tags">
                      <span class="filter-chip-lbl">${icon("tag", "", 13)} Minhas tags:</span>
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
                options.years.length
                  ? `<div class="filter-chip-row" role="group" aria-label="Filtrar por ano de conclusão">
                      <span class="filter-chip-lbl">${icon("calendar", "", 13)} Zerado em:</span>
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

  const removed = store.deleteGame(game.id, 5200);
  if (!removed) return;

  if (playNextGameId === removed.id) {
    playNextGameId = null;
  }

  showToast(`"${removed.title}" removido.`, {
    tone: "info",
    duration: 5200,
    onPause: () => store.pausePendingDelete(),
    onResume: (remainingMs) => store.resumePendingDelete(remainingMs),
    onDismiss: (reason) => {
      if (reason !== "action") {
        store.flushPendingDelete();
      }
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

async function handleQuickHour(gameId: string): Promise<void> {
  try {
    const updated = await store.quickAddHours(gameId, 1);
    showToast(
      `+1h em "${updated.title}" (${formatHours(getGameTotalHours(updated))}).`,
      { tone: "success" },
    );
  } catch (err) {
    showToast(
      err instanceof Error ? err.message : "Erro ao atualizar horas.",
      { tone: "error" },
    );
  }
}

function handlePlayNext(): void {
  const state = store.getState();
  const f = state.filters;
  const backlog = state.games.filter(
    (g) => g.status === "wishlist" || g.status === "paused",
  );

  if (!backlog.length) {
    playNextGameId = null;
    renderLibraryView();
    showToast(
      "Nenhum jogo na Wishlist ou Pausado para sortear. Adicione jogos ao backlog!",
      { tone: "info" },
    );
    return;
  }

  const tagKey = f.tag ? normalizeTag(f.tag)?.key : null;
  const genreKey = f.genre ? normalizeTag(f.genre)?.key : null;

  const matchesFilters = (g: Game, opts: { useShort: boolean; useFilters: boolean }) => {
    if (opts.useShort) {
      const est = getShortEstimateHours(g);
      if (est === null || est >= 15) return false;
    }
    if (opts.useFilters) {
      if (f.platform && g.platform !== f.platform) return false;
      if (tagKey && !(g.tags ?? []).some((t) => normalizeTag(t)?.key === tagKey)) {
        return false;
      }
      if (
        genreKey &&
        !(g.igdb?.genres ?? []).some((gn) => normalizeTag(gn)?.key === genreKey)
      ) {
        return false;
      }
    }
    return true;
  };

  const hasActiveFilters = Boolean(f.platform || f.tag || f.genre);
  let relaxedReason: string | null = null;
  let pool = backlog.filter((g) =>
    matchesFilters(g, { useShort: playNextShortOnly, useFilters: hasActiveFilters }),
  );

  if (!pool.length && playNextShortOnly && hasActiveFilters) {
    pool = backlog.filter((g) =>
      matchesFilters(g, { useShort: true, useFilters: false }),
    );
    if (pool.length) {
      relaxedReason = "filtros de plataforma/gênero/tag foram ignorados para manter jogos curtos (< 15h)";
    }
  }

  if (!pool.length && playNextShortOnly) {
    pool = backlog.filter((g) =>
      matchesFilters(g, { useShort: false, useFilters: hasActiveFilters }),
    );
    if (pool.length) {
      relaxedReason = "nenhum jogo curto (< 15h) encontrado no backlog — sorteando sem limite de duração";
    }
  }

  if (!pool.length) {
    pool = backlog;
    if (hasActiveFilters || playNextShortOnly) {
      relaxedReason = "filtros ativos foram ignorados para sortear do backlog completo";
    }
  }

  const nonRepeating =
    pool.length > 1 && playNextGameId
      ? pool.filter((g) => g.id !== playNextGameId)
      : pool;
  const picked = nonRepeating[Math.floor(Math.random() * nonRepeating.length)];

  playNextGameId = picked.id;
  renderLibraryView();

  if (relaxedReason) {
    showToast(`Sugestão: "${picked.title}" (${relaxedReason}).`, {
      tone: "info",
      duration: 4500,
    });
  } else {
    showToast(`Sugestão: "${picked.title}"!`, { tone: "success" });
  }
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

  // Close open card popover on outside click or Escape
  document.addEventListener("pointerdown", (e) => {
    if (!openCardMenuId) return;
    const target = e.target as HTMLElement | null;
    if (!target?.closest(".card-menu-wrap")) {
      openCardMenuId = null;
      renderLibraryView();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && openCardMenuId) {
      const prevId = openCardMenuId;
      openCardMenuId = null;
      renderLibraryView();
      container
        .querySelector<HTMLButtonElement>(
          `[data-action="toggle-card-menu"][data-id="${CSS.escape(prevId)}"]`,
        )
        ?.focus();
    }
  });

  container.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;

    const statBtn = target.closest<HTMLButtonElement>("[data-stat-filter]");
    if (statBtn) {
      openCardMenuId = null;
      store.setStatusFilter(statBtn.dataset.statFilter as GameStatus | "all");
      return;
    }

    const statusBtn = target.closest<HTMLButtonElement>("[data-status-filter]");
    if (statusBtn) {
      openCardMenuId = null;
      store.setStatusFilter(statusBtn.dataset.statusFilter as GameStatus | "all");
      return;
    }

    const viewBtn = target.closest<HTMLButtonElement>("[data-view-mode]");
    if (viewBtn) {
      openCardMenuId = null;
      store.setViewMode(viewBtn.dataset.viewMode as ViewMode);
      return;
    }

    const genreBtn = target.closest<HTMLButtonElement>("[data-genre-filter]");
    if (genreBtn) {
      store.toggleGenreFilter(genreBtn.dataset.genreFilter ?? null);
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
      else if (key === "search") store.setSearch("", "library");
      else if (key === "platform") store.setPlatformFilter("");
      else if (key === "minRating") store.setMinRatingFilter(0);
      else if (key === "genre") store.toggleGenreFilter(null);
      else if (key === "tag") store.toggleTagFilter(null);
      else if (key === "year") store.toggleYearFilter(null);
      return;
    }

    const actionBtn = target.closest<HTMLButtonElement>("[data-action]");
    if (!actionBtn) return;

    const action = actionBtn.dataset.action;
    const id = actionBtn.dataset.id ?? "";

    if (action === "toggle-card-menu" && id) {
      e.stopPropagation();
      openCardMenuId = openCardMenuId === id ? null : id;
      renderLibraryView();
      return;
    }

    // Close menu before executing any menu item action
    if (openCardMenuId) {
      openCardMenuId = null;
    }

    if (action === "detail" && id) {
      openDetailModal(id);
    } else if (action === "replay" && id) {
      openDetailModal(id, { openReplayForm: true });
    } else if (action === "edit" && id) {
      openEditGameModal(id);
    } else if (action === "delete" && id) {
      void handleDeleteGame(id);
    } else if (action === "add-hour" && id) {
      void handleQuickHour(id);
    } else if (action === "add-game") {
      openAddGameModal();
    } else if (action === "clear-filters") {
      store.clearFilters();
    } else if (action === "toggle-filters-drawer") {
      filtersDrawerOpen = !filtersDrawerOpen;
      renderLibraryView();
    } else if (action === "play-next") {
      handlePlayNext();
    } else if (action === "toggle-play-next-short") {
      playNextShortOnly = !playNextShortOnly;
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
      openCardMenuId = null;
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
