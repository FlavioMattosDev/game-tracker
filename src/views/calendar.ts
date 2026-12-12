import { openAuthModal } from "../components/authModal";
import { closeDialog, ensureDialogMount, openDialog } from "../components/dialog";
import { openDetailModal } from "../components/detailModal";
import { openLightbox } from "../components/lightbox";
import {
  DAY_NAMES,
  getDeterministicCoverGradient,
  MONTH_NAMES,
  STATUS,
} from "../config/constants";
import {
  createAbortableController,
  fetchReleases,
  fetchScreenshotsResult,
  igdbImageUrl,
  igdbScreenshotUrl,
} from "../services/igdb";
import { store } from "../state/store";
import type { Game, IgdbReleaseItem } from "../types/models";
import { diffDays, formatDateBR, todayIso } from "../utils/dates";
import { icon } from "../utils/icons";
import { esc, safeInitial, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";

let initialized = false;
let calYear = new Date().getFullYear();
let calMonth = new Date().getMonth();
let calPlatFilter = "all";
let calReleases: IgdbReleaseItem[] = [];
let calConfigured = true;
let calRequiresAuth = false;
let calLoading = false;
let calError: string | null = null;
let loadedMonthKey: string | null = null;
let lastObservedUserId: string | null = null;
let lastObservedIgdbConfigured = false;
let mobileMediaQuery: MediaQueryList | null = null;

const monthFetchController = createAbortableController();
const screenshotsController = createAbortableController();

// Modals
let dayDialog: HTMLDialogElement | null = null;
let activeDayNumber: number | null = null;

let gameDialog: HTMLDialogElement | null = null;
let activeReleaseId: number | null = null;
let returnToDayNumber: number | null = null;
let activeReleaseScreenshotIds: string[] = [];
let activeReleaseScreenshotUrls: string[] = [];

function monthKey(year: number, month: number): string {
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

function isMobileViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return (mobileMediaQuery ?? window.matchMedia("(max-width: 640px)")).matches;
}

function findGameInLibrary(igdbId: number): Game | undefined {
  return store.findGameByIgdbId(igdbId);
}

function resolveReleaseCover(r: IgdbReleaseItem, small = false): string | null {
  if (r.coverImageId) {
    return igdbImageUrl(r.coverImageId, small ? "cover_small" : "cover_big_2x");
  }
  return safeUrl(small ? r.cover_small_url || r.cover_url : r.cover_url || r.cover_small_url);
}

function getFilteredReleases(): IgdbReleaseItem[] {
  const search = store.getRouteSearch("calendar").trim().toLowerCase();
  return calReleases.filter((r) => {
    const plats = r.releasePlatforms?.length ? r.releasePlatforms : r.platforms;
    if (calPlatFilter !== "all" && !plats.includes(calPlatFilter) && !r.platforms.includes(calPlatFilter)) {
      return false;
    }
    if (search) {
      const hay = [
        r.name,
        r.developer ?? "",
        ...(r.developers ?? []),
        ...(r.genres ?? []),
        ...(r.platforms ?? []),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

function getAvailablePlatforms(): string[] {
  const set = new Set<string>();
  for (const r of calReleases) {
    const plats = r.releasePlatforms?.length ? r.releasePlatforms : r.platforms;
    for (const p of plats) {
      if (p) set.add(p);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
}

function groupReleasesByDay(
  releases: IgdbReleaseItem[],
  year: number,
  month: number,
): Map<number, IgdbReleaseItem[]> {
  const map = new Map<number, IgdbReleaseItem[]>();
  const seenByDay = new Map<number, Set<string>>();
  for (const r of releases) {
    if (!r.first_release_date) continue;
    // IGDB release_dates timestamps are UTC midnight — always use UTC getters
    const d = new Date(r.first_release_date * 1000);
    if (d.getUTCFullYear() === year && d.getUTCMonth() === month) {
      const day = d.getUTCDate();
      const titleKey = `${r.name.trim().toLowerCase()}#${r.isPort ? "port" : "base"}`;
      let seen = seenByDay.get(day);
      if (!seen) {
        seen = new Set<string>();
        seenByDay.set(day, seen);
      }
      if (titleKey && seen.has(titleKey)) continue;
      if (titleKey) seen.add(titleKey);

      const arr = map.get(day) ?? [];
      arr.push(r);
      map.set(day, arr);
    }
  }
  return map;
}

function renderStatusBadge(game: Game): string {
  const s = STATUS[game.status];
  return `<span class="status-badge ${s.className}" data-status="${game.status}"><span class="badge-dot" aria-hidden="true"></span>${esc(s.label)}</span>`;
}

function resolveWishlistReleaseIso(game: Game): {
  iso: string | null;
  human: string | null;
} {
  const ig = game.igdb;
  if (!ig) return { iso: null, human: null };

  // Prefer platform-specific release date matching game.platform when available
  if (ig.platformReleases?.length) {
    const platMatch = game.platform
      ? ig.platformReleases.find(
          (pr) => pr.platform.toLowerCase() === game.platform.toLowerCase() && pr.date,
        )
      : undefined;
    if (platMatch?.date) {
      return { iso: platMatch.date, human: platMatch.human ?? formatDateBR(platMatch.date) };
    }
  }

  if (ig.releaseDate) {
    return {
      iso: ig.releaseDate,
      human: ig.releaseDateHuman || formatDateBR(ig.releaseDate),
    };
  }

  if (ig.platformReleases?.length) {
    const dated = ig.platformReleases
      .filter((pr) => Boolean(pr.date))
      .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))[0];
    if (dated?.date) {
      return { iso: dated.date, human: dated.human ?? formatDateBR(dated.date) };
    }
  }

  if (ig.releaseDateHuman) {
    return { iso: null, human: ig.releaseDateHuman };
  }
  return { iso: null, human: null };
}

function renderWishlistRadar(): string {
  const today = todayIso();
  const wishlistGames = store
    .getState()
    .games.filter((g) => g.status === "wishlist");

  const entries = wishlistGames
    .map((game) => {
      const { iso, human } = resolveWishlistReleaseIso(game);
      if (!iso && !human) return null;
      const days = iso ? diffDays(today, iso) : null;
      return { game, iso, human, days };
    })
    .filter(
      (x): x is { game: Game; iso: string | null; human: string | null; days: number | null } =>
        x !== null,
    )
    .sort((a, b) => {
      // Upcoming/today first, then recently released, then TBD
      const score = (d: number | null) => {
        if (d === null) return 999_999;
        if (d >= 0) return d;
        return 500_000 + Math.abs(d);
      };
      return score(a.days) - score(b.days);
    })
    .slice(0, 6);

  if (!entries.length) return "";

  return `
    <section class="cal-radar-card" aria-label="Radar Meus Lançamentos da Wishlist">
      <div class="cal-radar-header">
        <h2 class="cal-radar-title">
          <span style="color:var(--accent-bright)" aria-hidden="true">${icon("compass", "", 17)}</span>
          <span>Radar — Meus Lançamentos</span>
          <span class="tab-count">${entries.length}</span>
        </h2>
        <span class="field-hint">Jogos da sua Wishlist com data prevista no IGDB</span>
      </div>
      <div class="cal-radar-list">
        ${entries
          .map(({ game, iso, human, days }) => {
            const cover =
              safeUrl(game.coverUrl) ||
              (game.igdb?.coverImageId
                ? igdbImageUrl(game.igdb.coverImageId, "cover_small")
                : safeUrl(game.igdb?.cover_url));
            const grad = getDeterministicCoverGradient(game.id || game.title);

            let countdownText = human || "Em breve";
            let countdownClass = "game-type-badge";
            if (days !== null) {
              if (days > 0) {
                countdownText = `Lança em ${days} dia${days !== 1 ? "s" : ""}`;
                countdownClass = "game-type-badge game-type-badge--remake";
              } else if (days === 0) {
                countdownText = "Lança hoje!";
                countdownClass = "game-type-badge game-type-badge--base";
              } else {
                countdownText = "Já lançado!";
                countdownClass = "game-type-badge game-type-badge--edition";
              }
            }

            const dateMeta = iso ? formatDateBR(iso) : human ?? "";

            return `
              <div class="cal-radar-item">
                ${
                  cover
                    ? `<img class="cal-day-cover" src="${esc(cover)}" alt="" loading="lazy" decoding="async" />`
                    : `<div class="cal-day-cover-ph" style="background:${grad.bg};color:#fff" aria-hidden="true">${esc(safeInitial(game.title))}</div>`
                }
                <div class="cal-day-info">
                  <button
                    type="button"
                    class="cal-day-name"
                    data-radar-detail="${esc(game.id)}"
                    style="text-align:start;inline-size:100%"
                    title="${esc(game.title)}"
                  >${esc(game.title)}</button>
                  <div class="cal-day-meta">
                    ${esc([game.platform || "", dateMeta].filter(Boolean).join(" · "))}
                  </div>
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-block-start:6px">
                    <span class="${countdownClass}">${esc(countdownText)}</span>
                    ${
                      days === null || days <= 0
                        ? `<button
                            type="button"
                            class="btn-add-to-lib"
                            data-radar-start="${esc(game.id)}"
                          >${icon("play", "", 12)} Mover para Jogando</button>`
                        : ""
                    }
                  </div>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    </section>
  `;
}

function renderReleaseRow(r: IgdbReleaseItem): string {
  const libGame = findGameInLibrary(r.id);
  const cover = resolveReleaseCover(r, true);
  const plats = (r.releasePlatforms?.length ? r.releasePlatforms : r.platforms).slice(0, 4);
  const score = r.totalRating ?? r.rating ?? r.aggregatedRating ?? null;
  const roundedScore = score ? Math.round(score) : null;

  return `
    <button
      type="button"
      class="cal-day-row${libGame ? " in-lib" : ""}"
      data-cal-open-release="${r.id}"
      aria-label="Ver detalhes de ${esc(r.name)}${libGame ? ` (${STATUS[libGame.status].label})` : ""}"
    >
      ${
        cover
          ? `<img class="cal-day-cover" src="${esc(cover)}" alt="" loading="lazy" decoding="async" />`
          : `<div class="cal-day-cover-ph" aria-hidden="true">${icon("gamepad", "", 18)}</div>`
      }
      <div class="cal-day-info">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span class="cal-day-name">${esc(r.name)}</span>
          ${r.isPort ? `<span class="game-type-badge game-type-badge--remake">Port</span>` : ""}
          ${r.gameType && r.gameType !== "Jogo Base" ? `<span class="game-type-badge game-type-badge--dlc">${esc(r.gameType)}</span>` : ""}
        </div>
        <div class="cal-day-meta">
          ${esc([r.developer, r.releaseDateHuman].filter(Boolean).join(" · "))}
          ${r.hypes && r.hypes > 0 ? ` · ${r.hypes} hypes` : ""}
        </div>
        ${
          plats.length
            ? `<div class="cal-day-plats">${plats
                .map((p) => `<span class="cal-day-plat">${esc(p)}</span>`)
                .join("")}</div>`
            : ""
        }
      </div>
      ${roundedScore ? `<span class="cal-day-score" title="Nota IGDB (0–100)">${roundedScore}</span>` : ""}
      ${libGame ? renderStatusBadge(libGame) : ""}
    </button>
  `;
}

function renderCalendarGrid(byDay: Map<number, IgdbReleaseItem[]>): string {
  const firstDow = new Date(calYear, calMonth, 1).getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const today = new Date();

  const cells: string[] = [];

  for (const dayName of DAY_NAMES) {
    cells.push(`<div class="cal-day-hdr">${esc(dayName)}</div>`);
  }

  for (let i = 0; i < firstDow; i++) {
    cells.push(`<div class="cal-day other-month" aria-hidden="true"></div>`);
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const isToday =
      today.getFullYear() === calYear &&
      today.getMonth() === calMonth &&
      today.getDate() === d;
    const rels = byDay.get(d) ?? [];
    const shown = rels.slice(0, 3);
    const extra = rels.length - 3;

    const dayNumHtml =
      rels.length > 0
        ? `<button
            type="button"
            class="cal-day-num"
            data-cal-day="${d}"
            title="Ver todos os ${rels.length} lançamentos do dia ${d}"
            aria-label="Dia ${d} de ${esc(MONTH_NAMES[calMonth])}: ver ${rels.length} lançamento${rels.length !== 1 ? "s" : ""}"
          >${d}</button>`
        : `<div class="cal-day-num">${d}</div>`;

    const chipsHtml = shown
      .map((r) => {
        const libGame = findGameInLibrary(r.id);
        const smallCover = resolveReleaseCover(r, true);
        const statusTip = libGame ? ` (${STATUS[libGame.status].label})` : "";
        const portTip = r.isPort ? " [Port]" : "";
        return `
          <button
            type="button"
            class="cal-release${libGame ? " in-lib" : ""}"
            data-cal-open-release="${r.id}"
            title="${esc(r.name + portTip + statusTip)}"
            aria-label="Abrir detalhes de ${esc(r.name)}${portTip}${statusTip}"
          >
            ${smallCover ? `<img src="${esc(smallCover)}" alt="" loading="lazy" decoding="async" />` : ""}
            <span class="cal-release-name">${esc(r.name)}</span>
          </button>
        `;
      })
      .join("");

    const moreHtml =
      extra > 0
        ? `<button type="button" class="cal-more" data-cal-day="${d}">+${extra} mais</button>`
        : "";

    cells.push(`
      <div class="cal-day${isToday ? " today" : ""}${rels.length > 0 ? " has-releases" : ""}">
        ${dayNumHtml}
        ${chipsHtml}
        ${moreHtml}
      </div>
    `);
  }

  const total = firstDow + daysInMonth;
  const trailing = (7 - (total % 7)) % 7;
  for (let i = 0; i < trailing; i++) {
    cells.push(`<div class="cal-day other-month" aria-hidden="true"></div>`);
  }

  return `<div class="cal-grid" role="region" aria-label="Grade mensal de lançamentos">${cells.join("")}</div>`;
}

function renderMobileAgenda(byDay: Map<number, IgdbReleaseItem[]>): string {
  const days = Array.from(byDay.keys()).sort((a, b) => a - b);
  if (!days.length) {
    return `<div class="cal-agenda" style="display:flex"><p class="field-hint" style="text-align:center;padding:24px 0">Nenhum lançamento para o filtro selecionado.</p></div>`;
  }

  return `
    <div class="cal-agenda" style="display:flex" role="region" aria-label="Agenda de lançamentos do mês">
      ${days
        .map((day) => {
          const rels = byDay.get(day) ?? [];
          const label = new Date(Date.UTC(calYear, calMonth, day)).toLocaleDateString("pt-BR", {
            weekday: "short",
            day: "numeric",
            month: "long",
            timeZone: "UTC",
          });
          const formatted = label.charAt(0).toUpperCase() + label.slice(1);
          return `
            <section class="cal-agenda-day">
              <div class="cal-agenda-day-hdr">
                <span>${esc(formatted)}</span>
                <span class="tab-count">${rels.length}</span>
              </div>
              <div class="cal-day-list">
                ${rels.map(renderReleaseRow).join("")}
              </div>
            </section>
          `;
        })
        .join("")}
    </div>
  `;
}

function renderCalendarShell(): void {
  const container = document.getElementById("calendar-page");
  if (!container) return;

  const state = store.getState();
  if (state.route !== "calendar") return;

  const now = new Date();
  const isCurrentMonth =
    calYear === now.getFullYear() && calMonth === now.getMonth();
  const platforms = getAvailablePlatforms();

  if (calPlatFilter !== "all" && !platforms.includes(calPlatFilter)) {
    calPlatFilter = "all";
  }

  const radarHtml = renderWishlistRadar();
  const search = store.getRouteSearch("calendar").trim();

  let bodyHtml = "";
  if (calLoading) {
    bodyHtml = `
      <div class="empty-state" aria-busy="true">
        <progress class="gv-spinner gv-spinner--lg" aria-label="Carregando lançamentos"></progress>
        <p>Buscando lançamentos de ${esc(MONTH_NAMES[calMonth])} ${calYear}…</p>
      </div>
    `;
  } else if (calRequiresAuth) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon" aria-hidden="true">${icon("user", "", 28)}</div>
        <h2>Faça login para ver os lançamentos</h2>
        <p>${esc(calError || "Entre na sua conta para carregar o calendário mensal de lançamentos da IGDB.")}</p>
        <button type="button" class="btn-primary" data-cal-action="open-auth">
          ${icon("user", "", 15)} Entrar na conta
        </button>
      </div>
    `;
  } else if (!calConfigured) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon" aria-hidden="true">${icon("link", "", 28)}</div>
        <h2>IGDB não configurado no servidor</h2>
        <p>
          O calendário de lançamentos requer as variáveis de ambiente
          <code>TWITCH_CLIENT_ID</code> e <code>TWITCH_CLIENT_SECRET</code> configuradas no servidor Netlify.
        </p>
      </div>
    `;
  } else if (calError) {
    bodyHtml = `
      <div class="empty-state">
        <div class="empty-state-icon" style="color:var(--red)" aria-hidden="true">${icon("alert", "", 28)}</div>
        <h2>Erro ao buscar lançamentos</h2>
        <p>${esc(calError)}</p>
        <button type="button" class="btn-primary" data-cal-action="retry">
          ${icon("refresh", "", 15)} Tentar novamente
        </button>
      </div>
    `;
  } else {
    const filtered = getFilteredReleases();
    const byDay = groupReleasesByDay(filtered, calYear, calMonth);
    // Single-DOM responsive render (never duplicate desktop grid & mobile agenda simultaneously)
    const viewMarkup = isMobileViewport()
      ? renderMobileAgenda(byDay)
      : renderCalendarGrid(byDay);

    bodyHtml = `
      ${viewMarkup}
      ${
        calReleases.length === 0
          ? `<p class="field-hint" style="text-align:center;margin-top:14px">Nenhum lançamento encontrado na IGDB para ${esc(MONTH_NAMES[calMonth])} ${calYear}.</p>`
          : filtered.length === 0
            ? `<p class="field-hint" style="text-align:center;margin-top:14px">Nenhum lançamento encontrado${search ? ` para "${esc(search)}"` : calPlatFilter !== "all" ? ` na plataforma "${esc(calPlatFilter)}"` : ""}.</p>`
            : ""
      }
    `;
  }

  container.innerHTML = `
    <div class="cal-header">
      <h1 class="page-heading">${icon("calendar", "", 22)} Lançamentos</h1>

      <div class="cal-nav" role="group" aria-label="Navegar pelos meses">
        <button type="button" class="cal-nav-btn" data-cal-action="prev" aria-label="Mês anterior">
          ${icon("chevron-left", "", 17)}
        </button>
        <div class="cal-month-label" aria-live="polite">${esc(MONTH_NAMES[calMonth])} ${calYear}</div>
        <button type="button" class="cal-nav-btn" data-cal-action="next" aria-label="Próximo mês">
          ${icon("chevron-right", "", 17)}
        </button>
        ${
          !isCurrentMonth
            ? `<button type="button" class="btn-ghost btn-sm" data-cal-action="today">Hoje</button>`
            : ""
        }
      </div>

      ${
        platforms.length > 0 && !calLoading && calConfigured && !calRequiresAuth
          ? `<div class="cal-platform-filter" role="group" aria-label="Filtrar lançamentos por plataforma">
              ${["all", ...platforms]
                .map(
                  (p) => `<button
                    type="button"
                    class="cal-plat-btn${calPlatFilter === p ? " active" : ""}"
                    data-cal-plat="${esc(p)}"
                    aria-pressed="${calPlatFilter === p}"
                  >${p === "all" ? "Todas" : esc(p)}</button>`,
                )
                .join("")}
            </div>`
          : ""
      }
    </div>

    ${radarHtml}

    <div id="cal-body">${bodyHtml}</div>
  `;
}

async function loadMonthReleases(force = false): Promise<void> {
  const key = monthKey(calYear, calMonth);
  const state = store.getState();

  if (!state.initialized && state.loading) {
    calLoading = true;
    calError = null;
    calRequiresAuth = false;
    renderCalendarShell();
    return;
  }

  if (!state.igdbConfigured) {
    monthFetchController.abort();
    calConfigured = false;
    calRequiresAuth = false;
    calLoading = false;
    calReleases = [];
    calError = null;
    loadedMonthKey = null;
    renderCalendarShell();
    return;
  }

  if (!force && calConfigured && loadedMonthKey === key && !calError && !calLoading) {
    renderCalendarShell();
    return;
  }

  const signal = monthFetchController.next();
  calLoading = true;
  calError = null;
  calRequiresAuth = false;
  renderCalendarShell();

  try {
    const res = await fetchReleases(calYear, calMonth, signal);
    if (signal.aborted) return;

    calConfigured = res.configured;
    calRequiresAuth = Boolean(res.requiresAuth || res.errorKind === "auth_required");
    calReleases = res.releases;
    calError = res.error ?? null;
    loadedMonthKey =
      !res.configured || calRequiresAuth || res.error ? null : key;
    calLoading = false;
    renderCalendarShell();
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    calLoading = false;
    calError = "Erro inesperado ao carregar lançamentos.";
    loadedMonthKey = null;
    renderCalendarShell();
  }
}

// ── Day Releases Dialog ─────────────────────────────────────────

function renderDayDialogContent(day: number): void {
  if (!dayDialog) return;
  const filtered = getFilteredReleases();
  const byDay = groupReleasesByDay(filtered, calYear, calMonth);
  const rels = byDay.get(day) ?? [];

  const dateLabel = new Date(Date.UTC(calYear, calMonth, day)).toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  const titleText = dateLabel.charAt(0).toUpperCase() + dateLabel.slice(1);

  dayDialog.innerHTML = `
    <div class="modal-header">
      <div style="display:flex;align-items:center;gap:10px;min-inline-size:0">
        <h2 class="modal-title" id="cal-day-dialog-title">${esc(titleText)}</h2>
        <span class="tab-count">${rels.length} jogo${rels.length !== 1 ? "s" : ""}</span>
      </div>
      <button type="button" class="modal-close" id="cal-day-close" aria-label="Fechar">
        ${icon("close", "", 17)}
      </button>
    </div>
    <div class="modal-body">
      ${
        calPlatFilter !== "all"
          ? `<div class="field-hint">Filtrado por plataforma: <strong>${esc(calPlatFilter)}</strong></div>`
          : ""
      }
      <div class="cal-day-list">
        ${
          rels.length
            ? rels.map(renderReleaseRow).join("")
            : `<p class="field-hint">Nenhum lançamento neste dia para o filtro selecionado.</p>`
        }
      </div>
    </div>
  `;
}

function getDayDialog(): HTMLDialogElement {
  if (dayDialog) return dayDialog;
  dayDialog = ensureDialogMount(
    "cal-day-dialog",
    "gv-dialog gv-dialog--md",
    "cal-day-dialog-title",
    "any",
  );

  dayDialog.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("#cal-day-close")) {
      if (dayDialog) closeDialog(dayDialog);
      return;
    }
    const row = target.closest<HTMLButtonElement>("[data-cal-open-release]");
    if (row) {
      const id = Number(row.dataset.calOpenRelease);
      if (Number.isFinite(id)) {
        const fromDay = activeDayNumber;
        if (dayDialog) closeDialog(dayDialog);
        void openReleaseDetail(id, fromDay);
      }
    }
  });

  dayDialog.addEventListener("close", () => {
    activeDayNumber = null;
  });

  return dayDialog;
}

function openDayDialog(day: number): void {
  activeDayNumber = day;
  const dlg = getDayDialog();
  renderDayDialogContent(day);
  openDialog(dlg, "#cal-day-close");
}

// ── Release Detail Dialog ───────────────────────────────────────

function renderReleaseDetailContent(r: IgdbReleaseItem): void {
  if (!gameDialog) return;
  const cover = resolveReleaseCover(r, false);
  const grad = getDeterministicCoverGradient(r.name);
  const year = r.first_release_date
    ? new Date(r.first_release_date * 1000).getUTCFullYear()
    : null;
  const libGame = findGameInLibrary(r.id);

  const sub = [r.developer, r.releaseDateHuman ?? year].filter(Boolean).join(" · ");
  const infoChips: Array<[string, string]> = [];
  if (r.developer) infoChips.push(["Desenvolvedor", r.developer]);
  if (r.releaseDate) {
    infoChips.push(["Lançamento", formatDateBR(r.releaseDate)]);
  } else if (r.releaseDateHuman) {
    infoChips.push(["Previsão", r.releaseDateHuman]);
  } else if (r.first_release_date) {
    const exactDate = new Date(r.first_release_date * 1000).toLocaleDateString(
      "pt-BR",
      { day: "2-digit", month: "long", year: "numeric", timeZone: "UTC" },
    );
    infoChips.push(["Lançamento", exactDate]);
  }
  const displayPlats = r.releasePlatforms?.length ? r.releasePlatforms : r.platforms;
  if (displayPlats.length) infoChips.push(["Plataformas", displayPlats.join(", ")]);
  if (r.hypes && r.hypes > 0) infoChips.push(["Hype IGDB", `${r.hypes} seguidores`]);

  const score = r.totalRating ?? r.rating ?? r.aggregatedRating ?? null;

  const ctaHtml = libGame
    ? `<button type="button" class="cgm-wishlist-btn added" data-cgm-open-lib="${esc(libGame.id)}">
        ${icon("check-circle", "", 16)}
        <span>Na biblioteca (${esc(STATUS[libGame.status].label)}) — Ver detalhes</span>
      </button>`
    : `<button type="button" class="cgm-wishlist-btn" data-cgm-add-wishlist="${r.id}">
        ${icon("star-fill", "", 16)}
        <span>Adicionar à Wishlist</span>
      </button>`;

  gameDialog.innerHTML = `
    <div class="detail-hero">
      <div
        class="hero-bg"
        style="${cover ? `background-image:url('${esc(cover)}')` : `background:${grad.bg}`}"
      ></div>
      <div class="hero-content">
        ${
          cover
            ? `<img class="detail-cover-img" src="${esc(cover)}" alt="Capa de ${esc(r.name)}" />`
            : `<div class="detail-cover-ph" style="background:${grad.bg}" aria-hidden="true">${icon("gamepad", "", 28)}</div>`
        }
        <div class="hero-text">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <h2 class="detail-game-title" id="cal-game-dialog-title">${esc(r.name)}</h2>
            ${r.isPort ? `<span class="game-type-badge game-type-badge--remake">Port</span>` : ""}
          </div>
          ${sub ? `<div class="detail-game-sub">${esc(sub)}</div>` : ""}
          ${
            r.genres.length
              ? `<div class="detail-genres">${r.genres
                  .map((gn) => `<span class="cgm-genre">${esc(gn)}</span>`)
                  .join("")}</div>`
              : ""
          }
        </div>
      </div>
      <button type="button" class="modal-close detail-close-abs" id="cgm-close-btn" aria-label="Fechar detalhes">
        ${icon("close", "", 17)}
      </button>
    </div>

    <div class="modal-body">
      ${
        returnToDayNumber !== null
          ? `<div>
              <button type="button" class="btn-ghost btn-sm" id="cgm-back-day">
                ${icon("arrow-left", "", 14)} Voltar ao dia
              </button>
            </div>`
          : ""
      }

      ${ctaHtml}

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
        r.summary
          ? `<div>
              <div class="d-section-label">Sobre o Jogo</div>
              <p class="detail-summary">${esc(r.summary)}</p>
            </div>`
          : ""
      }

      ${
        infoChips.length
          ? `<div class="d-info-grid">
              ${infoChips
                .map(
                  ([lbl, val]) =>
                    `<div class="d-info-card"><div class="d-info-lbl">${esc(lbl)}</div><div class="d-info-val">${esc(val)}</div></div>`,
                )
                .join("")}
            </div>`
          : ""
      }

      <div id="cgm-ss-section" hidden>
        <div class="d-section-label">Screenshots</div>
        <div class="screenshots-strip" id="cgm-screenshots"></div>
      </div>
    </div>
  `;
}

async function addReleaseToWishlist(r: IgdbReleaseItem, btn: HTMLButtonElement): Promise<void> {
  if (findGameInLibrary(r.id)) {
    showToast("Este jogo já está na sua biblioteca.", { tone: "info" });
    return;
  }

  const releasePlats = r.releasePlatforms?.length ? r.releasePlatforms : r.platforms;
  const chosenPlatform =
    calPlatFilter !== "all" && releasePlats.includes(calPlatFilter)
      ? calPlatFilter
      : releasePlats[0] ?? r.platforms[0] ?? "";

  const year = r.first_release_date
    ? new Date(r.first_release_date * 1000).getUTCFullYear()
    : null;
  const isoReleaseDate =
    r.releaseDate ??
    (r.first_release_date
      ? new Date(r.first_release_date * 1000).toISOString().slice(0, 10)
      : null);

  btn.disabled = true;
  try {
    await store.addGame({
      title: r.name,
      platform: chosenPlatform,
      status: "wishlist",
      rating: 0,
      hours: 0,
      notes: "",
      igdb: {
        id: r.id,
        name: r.name,
        gameType: r.gameType ?? null,
        coverImageId: r.coverImageId ?? null,
        cover_url: safeUrl(r.cover_url),
        summary: r.summary,
        genres: r.genres,
        rating: r.rating,
        aggregatedRating: r.aggregatedRating ?? null,
        totalRating: r.totalRating ?? null,
        hypes: r.hypes ?? null,
        year,
        releaseDate: isoReleaseDate,
        releaseDateHuman: r.releaseDateHuman ?? null,
        developer: r.developer,
        developers: r.developers,
        publishers: r.publishers,
        platforms: r.platforms,
        screenshots: [...activeReleaseScreenshotIds],
        screenshotImageIds: [...activeReleaseScreenshotIds],
      },
    });
    showToast(`"${r.name}" adicionado à Wishlist!`, { tone: "success" });
    if (activeReleaseId === r.id && gameDialog?.open) {
      renderReleaseDetailContent(r);
      renderLoadedScreenshotsIntoModal();
    }
    renderCalendarShell();
  } catch (err) {
    showToast(
      err instanceof Error ? err.message : "Erro ao adicionar à Wishlist.",
      { tone: "error" },
    );
    btn.disabled = false;
  }
}

function renderLoadedScreenshotsIntoModal(): void {
  if (!gameDialog || !activeReleaseScreenshotIds.length) return;
  const wrap = gameDialog.querySelector<HTMLElement>("#cgm-ss-section");
  const strip = gameDialog.querySelector<HTMLElement>("#cgm-screenshots");
  if (!wrap || !strip) return;
  wrap.hidden = false;
  strip.innerHTML = activeReleaseScreenshotIds
    .map(
      (sid, idx) => `
      <button type="button" class="ss-thumb-btn" data-cgm-ss-idx="${idx}" aria-label="Ampliar screenshot ${idx + 1}">
        <img class="ss-thumb" src="${esc(igdbScreenshotUrl(sid, "screenshot_med"))}" alt="" loading="lazy" decoding="async" />
      </button>`,
    )
    .join("");
}

function getGameDialog(): HTMLDialogElement {
  if (gameDialog) return gameDialog;
  gameDialog = ensureDialogMount(
    "cal-game-dialog",
    "gv-dialog gv-dialog--lg",
    "cal-game-dialog-title",
    "any",
  );

  gameDialog.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("#cgm-close-btn")) {
      if (gameDialog) closeDialog(gameDialog);
      return;
    }

    if (target.closest("#cgm-back-day")) {
      const returnDay = returnToDayNumber;
      if (gameDialog) closeDialog(gameDialog);
      if (returnDay !== null) openDayDialog(returnDay);
      return;
    }

    const openLibBtn = target.closest<HTMLButtonElement>("[data-cgm-open-lib]");
    if (openLibBtn?.dataset.cgmOpenLib) {
      const gid = openLibBtn.dataset.cgmOpenLib;
      if (gameDialog) closeDialog(gameDialog);
      openDetailModal(gid);
      return;
    }

    const addBtn = target.closest<HTMLButtonElement>("[data-cgm-add-wishlist]");
    if (addBtn) {
      const id = Number(addBtn.dataset.cgmAddWishlist);
      const r = calReleases.find((x) => x.id === id);
      if (r) void addReleaseToWishlist(r, addBtn);
      return;
    }

    const ssBtn = target.closest<HTMLButtonElement>("[data-cgm-ss-idx]");
    if (ssBtn && activeReleaseScreenshotUrls.length) {
      openLightbox(
        activeReleaseScreenshotUrls,
        Number(ssBtn.dataset.cgmSsIdx || 0),
      );
    }
  });

  gameDialog.addEventListener("close", () => {
    screenshotsController.abort();
    activeReleaseId = null;
    returnToDayNumber = null;
    activeReleaseScreenshotIds = [];
    activeReleaseScreenshotUrls = [];
  });

  return gameDialog;
}

async function openReleaseDetail(
  igdbId: number,
  fromDay: number | null,
): Promise<void> {
  const r = calReleases.find((x) => x.id === igdbId);
  if (!r) return;

  activeReleaseId = r.id;
  returnToDayNumber = fromDay;
  activeReleaseScreenshotIds = [];
  activeReleaseScreenshotUrls = [];

  const dlg = getGameDialog();
  renderReleaseDetailContent(r);
  openDialog(dlg, "#cgm-close-btn");

  const signal = screenshotsController.next();
  const res = await fetchScreenshotsResult(r.id, signal);
  if (signal.aborted || activeReleaseId !== r.id || !dlg.open) return;
  if (res.ok && res.data.length > 0) {
    activeReleaseScreenshotIds = res.data.slice(0, 8);
    activeReleaseScreenshotUrls = activeReleaseScreenshotIds.map((sid) =>
      igdbScreenshotUrl(sid, "screenshot_huge"),
    );
    renderLoadedScreenshotsIntoModal();
  }
}

// ── Public Lifecycle ────────────────────────────────────────────

export function renderCalendarView(): void {
  const state = store.getState();
  if (state.route !== "calendar") return;

  if (!state.initialized && state.loading) {
    calLoading = true;
    calRequiresAuth = false;
    renderCalendarShell();
    return;
  }

  if (!state.igdbConfigured) {
    calConfigured = false;
    calRequiresAuth = false;
    calLoading = false;
    calReleases = [];
    calError = null;
    loadedMonthKey = null;
    renderCalendarShell();
    return;
  }

  const key = monthKey(calYear, calMonth);
  if (!calConfigured || (loadedMonthKey !== key && !calLoading)) {
    calConfigured = true;
    void loadMonthReleases(false);
    return;
  }

  renderCalendarShell();
}

export function initCalendarView(): void {
  if (initialized) return;
  initialized = true;

  const container = document.getElementById("calendar-page");
  if (!container) return;

  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    mobileMediaQuery = window.matchMedia("(max-width: 640px)");
    mobileMediaQuery.addEventListener("change", () => {
      if (store.getState().route === "calendar") {
        renderCalendarShell();
      }
    });
  }

  container.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;

    const radarDetail = target.closest<HTMLButtonElement>("[data-radar-detail]");
    if (radarDetail?.dataset.radarDetail) {
      openDetailModal(radarDetail.dataset.radarDetail);
      return;
    }

    const radarStart = target.closest<HTMLButtonElement>("[data-radar-start]");
    if (radarStart?.dataset.radarStart) {
      const gid = radarStart.dataset.radarStart;
      radarStart.disabled = true;
      void store
        .quickSetStatus(gid, "playing")
        .then((updated) => {
          showToast(`"${updated.title}" movido para Jogando!`, { tone: "success" });
        })
        .catch((err) => {
          showToast(
            err instanceof Error ? err.message : "Erro ao mover jogo.",
            { tone: "error" },
          );
          radarStart.disabled = false;
        });
      return;
    }

    const openRel = target.closest<HTMLButtonElement>("[data-cal-open-release]");
    if (openRel) {
      const id = Number(openRel.dataset.calOpenRelease);
      if (Number.isFinite(id)) {
        void openReleaseDetail(id, null);
      }
      return;
    }

    const dayBtn = target.closest<HTMLButtonElement>("[data-cal-day]");
    if (dayBtn) {
      const d = Number(dayBtn.dataset.calDay);
      if (Number.isFinite(d)) openDayDialog(d);
      return;
    }

    const platBtn = target.closest<HTMLButtonElement>("[data-cal-plat]");
    if (platBtn) {
      calPlatFilter = platBtn.dataset.calPlat ?? "all";
      renderCalendarShell();
      return;
    }

    const actionBtn = target.closest<HTMLButtonElement>("[data-cal-action]");
    if (!actionBtn) return;

    const action = actionBtn.dataset.calAction;
    if (action === "prev") {
      calMonth--;
      if (calMonth < 0) {
        calMonth = 11;
        calYear--;
      }
      void loadMonthReleases(false);
    } else if (action === "next") {
      calMonth++;
      if (calMonth > 11) {
        calMonth = 0;
        calYear++;
      }
      void loadMonthReleases(false);
    } else if (action === "today") {
      const now = new Date();
      calYear = now.getFullYear();
      calMonth = now.getMonth();
      void loadMonthReleases(false);
    } else if (action === "retry") {
      void loadMonthReleases(true);
    } else if (action === "open-auth") {
      openAuthModal("login");
    }
  });

  store.subscribe((state) => {
    const userId = state.user?.id ?? null;
    const authOrConfigChanged =
      userId !== lastObservedUserId ||
      state.igdbConfigured !== lastObservedIgdbConfigured;
    lastObservedUserId = userId;
    lastObservedIgdbConfigured = state.igdbConfigured;

    if (authOrConfigChanged) {
      loadedMonthKey = null;
      calError = null;
      calRequiresAuth = false;
    }

    if (state.route === "calendar") {
      if (authOrConfigChanged) {
        void loadMonthReleases(true);
      } else {
        renderCalendarShell();
      }
    }
  });
}
