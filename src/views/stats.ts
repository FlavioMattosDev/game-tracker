import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  DoughnutController,
  LinearScale,
  Tooltip,
} from "chart.js";

Chart.register(
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  DoughnutController,
  LinearScale,
  Tooltip,
);
import { openDetailModal } from "../components/detailModal";
import { openAddGameModal } from "../components/gameModal";
import {
  CHART_COLORS,
  getColorByIdx,
  STATUS,
  STATUS_ORDER,
} from "../config/constants";
import { store, type StatsSnapshot } from "../state/store";
import type { Game } from "../types/models";
import { formatHours } from "../utils/dates";
import { icon } from "../utils/icons";
import { esc, safeInitial, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";

let initialized = false;
const chartInstances = new Map<string, Chart>();
let lastRenderKey = "";

function destroyChart(key: string): void {
  const existing = chartInstances.get(key);
  if (existing) {
    existing.destroy();
    chartInstances.delete(key);
  }
}

export function destroyAllStatsCharts(): void {
  for (const chart of chartInstances.values()) {
    chart.destroy();
  }
  chartInstances.clear();
}

function getThemeChartPalette() {
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) =>
    styles.getPropertyValue(name).trim() || fallback;
  const isLight = document.documentElement.dataset.theme === "light";

  return {
    text: read("--text", isLight ? "#0f172a" : "#eef0f8"),
    muted: read("--text-secondary", isLight ? "#475569" : "#94a3b8"),
    grid: isLight ? "rgba(15, 23, 42, 0.08)" : "rgba(255, 255, 255, 0.06)",
    cardBg: read("--card", isLight ? "#ffffff" : "#12121f"),
    greenFill: isLight ? "rgba(5, 150, 105, 0.24)" : "rgba(0, 255, 148, 0.26)",
    greenBorder: isLight ? "#059669" : "#00ff94",
    yellowBase: isLight ? "180, 83, 9" : "252, 211, 77",
    tooltipBg: isLight ? "#0f172a" : "#161628",
    tooltipText: "#eef0f8",
  };
}

function renderTopGameRow(game: Game, idx: number, valueHtml: string): string {
  const cover = safeUrl(game.coverUrl || game.igdb?.cover_url);
  const color = getColorByIdx(game.colorIdx);
  return `
    <div class="top-game-row">
      <span class="top-game-rank">#${idx + 1}</span>
      ${
        cover
          ? `<img class="top-game-cover" src="${esc(cover)}" alt="" loading="lazy" decoding="async" />`
          : `<div class="top-game-cover-ph" style="background:${color.bg}" aria-hidden="true">${esc(safeInitial(game.title))}</div>`
      }
      <div class="top-game-info">
        <button
          type="button"
          class="top-game-title"
          data-stats-open-game="${esc(game.id)}"
          style="text-align:start;inline-size:100%"
          title="${esc(game.title)}"
        >${esc(game.title)}</button>
        <div class="top-game-meta">${esc(game.platform || "—")}</div>
      </div>
      <span class="top-game-val">${valueHtml}</span>
    </div>
  `;
}

function renderCharts(stats: StatsSnapshot): void {
  const palette = getThemeChartPalette();

  Chart.defaults.color = palette.muted;
  Chart.defaults.font.family = "'Outfit', sans-serif";
  Chart.defaults.borderColor = palette.grid;

  // 1. Status Donut
  destroyChart("donut");
  const donutCanvas = document.getElementById("chart-donut") as HTMLCanvasElement | null;
  if (donutCanvas) {
    const statusCounts = STATUS_ORDER.map((s) => stats.statusCounts[s]);
    const statusColors = STATUS_ORDER.map((s) => STATUS[s].color);
    chartInstances.set(
      "donut",
      new Chart(donutCanvas, {
        type: "doughnut",
        data: {
          labels: STATUS_ORDER.map((s) => STATUS[s].label),
          datasets: [
            {
              data: statusCounts,
              backgroundColor: statusColors,
              borderWidth: 2,
              borderColor: palette.cardBg,
              hoverBorderColor: palette.cardBg,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: "66%",
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: palette.tooltipBg,
              titleColor: palette.tooltipText,
              bodyColor: palette.tooltipText,
              callbacks: {
                label: (ctx) => ` ${ctx.label}: ${ctx.raw}`,
              },
            },
          },
        },
      }),
    );
  }

  // 2. Rating Distribution
  destroyChart("rating");
  const ratingCanvas = document.getElementById("chart-rating") as HTMLCanvasElement | null;
  if (ratingCanvas) {
    chartInstances.set(
      "rating",
      new Chart(ratingCanvas, {
        type: "bar",
        data: {
          labels: ["1★", "2★", "3★", "4★", "5★"],
          datasets: [
            {
              data: stats.ratingCounts,
              backgroundColor: stats.ratingCounts.map(
                (_, i) => `rgba(${palette.yellowBase}, ${(0.32 + i * 0.14).toFixed(2)})`,
              ),
              borderColor: `rgba(${palette.yellowBase}, 0.8)`,
              borderWidth: 1,
              borderRadius: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: palette.tooltipBg,
              titleColor: palette.tooltipText,
              bodyColor: palette.tooltipText,
              callbacks: {
                label: (ctx) =>
                  ` ${ctx.raw} jogo${Number(ctx.raw) !== 1 ? "s" : ""}`,
              },
            },
          },
          scales: {
            x: {
              grid: { display: false },
              ticks: { color: palette.muted },
            },
            y: {
              beginAtZero: true,
              grid: { color: palette.grid },
              ticks: { color: palette.muted, stepSize: 1, precision: 0 },
            },
          },
        },
      }),
    );
  }

  // 3. Added Timeline (12 months)
  destroyChart("timeline");
  const timelineCanvas = document.getElementById(
    "chart-timeline",
  ) as HTMLCanvasElement | null;
  if (timelineCanvas) {
    chartInstances.set(
      "timeline",
      new Chart(timelineCanvas, {
        type: "bar",
        data: {
          labels: stats.timeline.map((m) => m.label),
          datasets: [
            {
              label: "Jogos adicionados",
              data: stats.timeline.map((m) => m.count),
              backgroundColor: palette.greenFill,
              borderColor: palette.greenBorder,
              borderWidth: 1.5,
              borderRadius: 5,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: palette.tooltipBg,
              titleColor: palette.tooltipText,
              bodyColor: palette.tooltipText,
            },
          },
          scales: {
            x: {
              grid: { display: false },
              ticks: { color: palette.muted, maxRotation: 40 },
            },
            y: {
              beginAtZero: true,
              grid: { color: palette.grid },
              ticks: { color: palette.muted, stepSize: 1, precision: 0 },
            },
          },
        },
      }),
    );
  }

  // 4. Completed by Year
  destroyChart("years");
  const yearsCanvas = document.getElementById("chart-years") as HTMLCanvasElement | null;
  if (yearsCanvas && stats.completedByYear.length > 0) {
    chartInstances.set(
      "years",
      new Chart(yearsCanvas, {
        type: "bar",
        data: {
          labels: stats.completedByYear.map((y) => String(y.year)),
          datasets: [
            {
              label: "Jogos zerados",
              data: stats.completedByYear.map((y) => y.count),
              backgroundColor: stats.completedByYear.map(
                (_, i) => `${CHART_COLORS[i % CHART_COLORS.length]}99`,
              ),
              borderColor: stats.completedByYear.map(
                (_, i) => CHART_COLORS[i % CHART_COLORS.length],
              ),
              borderWidth: 2,
              borderRadius: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: palette.tooltipBg,
              titleColor: palette.tooltipText,
              bodyColor: palette.tooltipText,
              callbacks: {
                label: (ctx) => {
                  const item = stats.completedByYear[ctx.dataIndex];
                  if (!item) return ` ${ctx.raw} jogo(s)`;
                  const titles = item.titles.join(", ");
                  const short =
                    titles.length > 80 ? `${titles.slice(0, 80)}…` : titles;
                  return ` ${item.count} jogo${item.count !== 1 ? "s" : ""}: ${short}`;
                },
              },
            },
          },
          scales: {
            x: {
              grid: { display: false },
              ticks: { color: palette.muted },
            },
            y: {
              beginAtZero: true,
              grid: { color: palette.grid },
              ticks: { color: palette.muted, stepSize: 1, precision: 0 },
            },
          },
        },
      }),
    );
  }
}

export function renderStatsView(force = false): void {
  const container = document.getElementById("stats-page");
  if (!container) return;

  const state = store.getState();
  if (state.route !== "stats") {
    return;
  }

  const renderKey = [
    state.games.length,
    state.games.map((g) => `${g.id}:${g.status}:${g.rating}:${g.hours}:${g.dateEnd ?? ""}:${g.updatedAt ?? g.createdAt}`).join("|"),
    state.meta.theme,
    state.meta.annualGoal,
    state.meta.annualGoalYear ?? "",
  ].join("##");

  if (!force && renderKey === lastRenderKey && container.children.length > 0) {
    return;
  }
  lastRenderKey = renderKey;

  const stats = store.getStatsSnapshot();

  // Proper empty state — destroy old Chart.js instances so no stale canvas remains
  if (stats.totalGames === 0) {
    destroyAllStatsCharts();
    container.innerHTML = `
      <h1 class="sr-only">Estatísticas da Biblioteca</h1>
      <div class="empty-state">
        <div class="empty-state-icon" aria-hidden="true">${icon("chart", "", 28)}</div>
        <h2>Nenhuma estatística ainda</h2>
        <p>Adicione jogos à sua biblioteca para acompanhar horas jogadas, distribuição de notas, gêneros favoritos e sua meta anual.</p>
        <button type="button" class="btn-primary" data-stats-add-game="true">
          ${icon("plus", "", 16)} Adicionar Primeiro Jogo
        </button>
      </div>
    `;
    return;
  }

  const kpis = [
    {
      label: "Total de Jogos",
      val: String(stats.totalGames),
      sub: `${stats.completedCount} zerado${stats.completedCount !== 1 ? "s" : ""}`,
      color: "var(--text)",
    },
    {
      label: "Horas Totais",
      val: formatHours(stats.totalHours),
      sub:
        stats.avgCompletionHours !== null
          ? `${stats.avgCompletionHours}h/jogo (zerados)`
          : "sem dados de conclusão",
      color: "var(--purple)",
    },
    {
      label: "Nota Média",
      val: stats.avgRating !== null ? `${stats.avgRating.toFixed(1)}★` : "—",
      sub: `${stats.ratedCount} avaliado${stats.ratedCount !== 1 ? "s" : ""}`,
      color: "var(--yellow)",
    },
    {
      label: "Gênero Favorito",
      val: stats.topGenre || "—",
      sub: "gêneros e tags",
      color: "var(--green)",
    },
    {
      label: "Jogando Agora",
      val: String(stats.playingCount),
      sub: "em andamento",
      color: "var(--blue)",
    },
    {
      label: "Na Wishlist",
      val: String(stats.wishlistCount),
      sub: "para jogar",
      color: "var(--orange)",
    },
  ];

  const maxPlat = stats.platformHours[0]?.hours || 1;
  const maxGenre = stats.genreCounts[0]?.count || 1;
  const { annualGoal } = stats;

  const statusSummaryText = STATUS_ORDER.map(
    (s) => `${STATUS[s].label}: ${stats.statusCounts[s]}`,
  ).join(", ");
  const ratingSummaryText = stats.ratingCounts
    .map((c, idx) => `${idx + 1} estrela${idx > 0 ? "s" : ""}: ${c}`)
    .join(", ");
  const timelineSummaryText = stats.timeline
    .filter((m) => m.count > 0)
    .map((m) => `${m.label}: ${m.count}`)
    .join(", ");
  const yearsSummaryText = stats.completedByYear
    .map((y) => `${y.year}: ${y.count} jogos`)
    .join(", ");

  container.innerHTML = `
    <h1 class="sr-only">Estatísticas da Biblioteca</h1>

    <!-- 6 KPI Cards -->
    <section class="kpi-row" aria-label="Indicadores principais">
      ${kpis
        .map(
          (k) => `
          <div class="kpi-card">
            <div class="kpi-label">${esc(k.label)}</div>
            <div class="kpi-value" style="color:${k.color}" title="${esc(k.val)}">${esc(k.val)}</div>
            <div class="kpi-sub">${esc(k.sub)}</div>
          </div>`,
        )
        .join("")}
    </section>

    <!-- Annual Completion Goal Card -->
    <section class="goal-card" aria-label="Meta anual de jogos zerados">
      <div class="goal-header">
        <h2 class="goal-title">
          <span style="color:var(--green)" aria-hidden="true">${icon("trophy", "", 18)}</span>
          <span>Meta Anual de ${annualGoal.year}</span>
        </h2>
        <form class="goal-edit-form" id="annual-goal-form">
          <label for="goal-target-input" class="field-hint">Meta:</label>
          <input
            type="number"
            id="goal-target-input"
            class="form-input goal-input"
            min="0"
            max="500"
            step="1"
            value="${annualGoal.target}"
            aria-label="Meta de jogos zerados em ${annualGoal.year}"
          />
          <button type="submit" class="btn-primary btn-sm" id="goal-save-btn">
            Salvar meta
          </button>
        </form>
      </div>
      <div
        class="goal-bar-track"
        role="progressbar"
        aria-label="Progresso da meta anual"
        aria-valuenow="${annualGoal.percent}"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div class="goal-bar-fill" style="width:${annualGoal.percent}%"></div>
      </div>
      <div class="goal-meta">
        <span>
          ${
            annualGoal.target > 0
              ? `<strong>${annualGoal.completed}</strong> de <strong>${annualGoal.target}</strong> jogos zerados em ${annualGoal.year} (${annualGoal.percent}%)`
              : `Defina quantos jogos pretende zerar em ${annualGoal.year} (atualmente ${annualGoal.completed} zerado${annualGoal.completed !== 1 ? "s" : ""} com data de fim neste ano).`
          }
        </span>
        ${
          annualGoal.target > 0 && annualGoal.completed >= annualGoal.target
            ? `<span style="color:var(--green);font-weight:700">${icon("sparkles", "", 14)} Meta atingida!</span>`
            : annualGoal.target > 0
              ? `<span>Faltam ${Math.max(0, annualGoal.target - annualGoal.completed)} jogo${annualGoal.target - annualGoal.completed !== 1 ? "s" : ""}</span>`
              : ""
        }
      </div>
    </section>

    <!-- Charts & Breakdowns Grid -->
    <div class="charts-grid">
      <!-- 1. Status Donut -->
      <figure class="chart-card" id="chart-status-card">
        <figcaption>
          <div class="chart-title">Distribuição por Status</div>
          <div class="chart-sub">Como está sua biblioteca</div>
        </figcaption>
        <div class="donut-wrap">
          <div class="donut-canvas-box">
            <canvas id="chart-donut" role="img" aria-label="Gráfico de rosca: distribuição por status"></canvas>
          </div>
          <div class="donut-legend">
            ${STATUS_ORDER.map(
              (s) => `
              <div class="legend-row">
                <span class="legend-dot" style="background:${STATUS[s].color}" aria-hidden="true"></span>
                <span class="legend-label">${esc(STATUS[s].label)}</span>
                <span class="legend-val">${stats.statusCounts[s]}</span>
              </div>`,
            ).join("")}
          </div>
        </div>
        <p class="sr-only">${esc(statusSummaryText)}</p>
      </figure>

      <!-- 2. Rating Distribution -->
      <figure class="chart-card" id="chart-rating-card">
        <figcaption>
          <div class="chart-title">Distribuição de Notas</div>
          <div class="chart-sub">Quantos jogos por estrela</div>
        </figcaption>
        <div class="chart-canvas-wrap">
          <canvas id="chart-rating" role="img" aria-label="Gráfico de barras: distribuição de notas de 1 a 5 estrelas"></canvas>
        </div>
        <p class="sr-only">${esc(ratingSummaryText)}</p>
      </figure>

      <!-- 3. Hours by Platform -->
      <section class="chart-card" aria-label="Horas por Plataforma">
        <div>
          <h2 class="chart-title">Horas por Plataforma</h2>
          <div class="chart-sub">Onde você mais joga</div>
        </div>
        <div class="hbar-list">
          ${
            stats.platformHours.length
              ? stats.platformHours
                  .map(
                    (p, i) => `
                    <div class="hbar-row">
                      <span class="hbar-label" title="${esc(p.platform)}">${esc(p.platform)}</span>
                      <div class="hbar-track" aria-hidden="true">
                        <div class="hbar-fill" style="width:${((p.hours / maxPlat) * 100).toFixed(1)}%;background:${CHART_COLORS[i % CHART_COLORS.length]}"></div>
                      </div>
                      <span class="hbar-val">${esc(formatHours(p.hours))}</span>
                    </div>`,
                  )
                  .join("")
              : `<p class="field-hint">Adicione plataformas e horas aos seus jogos.</p>`
          }
        </div>
      </section>

      <!-- 4. Favorite Genres -->
      <section class="chart-card" aria-label="Gêneros Favoritos">
        <div>
          <h2 class="chart-title">Gêneros Favoritos</h2>
          <div class="chart-sub">Gêneros IGDB e tags personalizadas</div>
        </div>
        <div class="hbar-list">
          ${
            stats.genreCounts.length
              ? stats.genreCounts
                  .map(
                    (g, i) => `
                    <div class="hbar-row">
                      <span class="hbar-label" title="${esc(g.genre)}">${esc(g.genre)}</span>
                      <div class="hbar-track" aria-hidden="true">
                        <div class="hbar-fill" style="width:${((g.count / maxGenre) * 100).toFixed(1)}%;background:${CHART_COLORS[i % CHART_COLORS.length]}"></div>
                      </div>
                      <span class="hbar-val">${g.count}</span>
                    </div>`,
                  )
                  .join("")
              : `<p class="field-hint">Adicione tags aos jogos ou vincule títulos do IGDB.</p>`
          }
        </div>
      </section>

      <!-- 5. Games Added Timeline -->
      <figure class="chart-card full">
        <figcaption>
          <div class="chart-title">Jogos Adicionados</div>
          <div class="chart-sub">Últimos 12 meses</div>
        </figcaption>
        <div class="chart-canvas-wrap">
          <canvas id="chart-timeline" role="img" aria-label="Gráfico de barras: jogos adicionados nos últimos 12 meses"></canvas>
        </div>
        <p class="sr-only">${esc(timelineSummaryText || "Nenhum jogo adicionado nos últimos 12 meses.")}</p>
      </figure>

      <!-- 6. Top 5 by Hours -->
      <section class="chart-card" aria-label="Mais Horas Jogadas">
        <div>
          <h2 class="chart-title">Mais Horas Jogadas</h2>
          <div class="chart-sub">Top 5 por tempo</div>
        </div>
        <div>
          ${
            stats.topByHours.length
              ? stats.topByHours
                  .map((g, i) =>
                    renderTopGameRow(
                      g,
                      i,
                      `<span style="color:var(--purple)">${esc(formatHours(g.hours))}</span>`,
                    ),
                  )
                  .join("")
              : `<p class="field-hint">Nenhum jogo com horas registradas.</p>`
          }
        </div>
      </section>

      <!-- 7. Top 5 Rated -->
      <section class="chart-card" aria-label="Melhores Notas">
        <div>
          <h2 class="chart-title">Melhores Notas</h2>
          <div class="chart-sub">Top 5 avaliados</div>
        </div>
        <div>
          ${
            stats.topRated.length
              ? stats.topRated
                  .map((g, i) =>
                    renderTopGameRow(
                      g,
                      i,
                      `<span style="color:var(--yellow)" aria-label="${g.rating} de 5 estrelas">${"★".repeat(g.rating)}</span>`,
                    ),
                  )
                  .join("")
              : `<p class="field-hint">Nenhum jogo avaliado ainda.</p>`
          }
        </div>
      </section>

      <!-- 8. Completed by Year -->
      ${
        stats.completedByYear.length > 0
          ? `<figure class="chart-card full" id="chart-year-card">
              <figcaption>
                <div class="chart-title" style="display:inline-flex;align-items:center;gap:7px">
                  <span style="color:var(--yellow)" aria-hidden="true">${icon("trophy", "", 16)}</span>
                  <span>Zerados por Ano</span>
                </div>
                <div class="chart-sub">Quantos jogos você concluiu em cada ano (baseado na data de fim)</div>
              </figcaption>
              <div class="chart-canvas-wrap">
                <canvas id="chart-years" role="img" aria-label="Gráfico de barras: jogos zerados por ano"></canvas>
              </div>
              <p class="sr-only">${esc(yearsSummaryText)}</p>
            </figure>`
          : ""
      }
    </div>
  `;

  renderCharts(stats);
}

export function initStatsView(): void {
  if (initialized) return;
  initialized = true;

  const container = document.getElementById("stats-page");
  if (!container) return;

  container.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-stats-add-game]")) {
      openAddGameModal();
      return;
    }
    const openBtn = target.closest<HTMLButtonElement>("[data-stats-open-game]");
    if (openBtn?.dataset.statsOpenGame) {
      openDetailModal(openBtn.dataset.statsOpenGame);
    }
  });

  container.addEventListener("submit", async (e) => {
    const form = e.target as HTMLFormElement;
    if (form.id !== "annual-goal-form") return;
    e.preventDefault();

    const input = form.querySelector<HTMLInputElement>("#goal-target-input");
    const btn = form.querySelector<HTMLButtonElement>("#goal-save-btn");
    const rawVal = Number(input?.value ?? 0);
    const cleanVal = Number.isFinite(rawVal)
      ? Math.max(0, Math.min(500, Math.floor(rawVal)))
      : 0;

    if (btn) btn.disabled = true;
    try {
      const year =
        store.getState().meta.annualGoalYear ?? new Date().getFullYear();
      await store.setAnnualGoal(cleanVal, year);
      showToast(
        cleanVal > 0
          ? `Meta de ${year} atualizada para ${cleanVal} jogos!`
          : `Meta anual de ${year} removida.`,
        { tone: "success" },
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Erro ao salvar meta anual.",
        { tone: "error" },
      );
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  store.subscribe(() => {
    renderStatsView();
  });
}
