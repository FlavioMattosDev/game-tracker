import html2canvas from "html2canvas";
import { openAddGameModal } from "../components/gameModal";
import { getDeterministicCoverGradient } from "../config/constants";
import { igdbImageUrl } from "../services/igdb";
import { store } from "../state/store";
import type { Game, ThemeMode } from "../types/models";
import { formatHours, todayIso } from "../utils/dates";
import { icon } from "../utils/icons";
import { esc, safeInitial, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";

let initialized = false;
let scaleObserver: ResizeObserver | null = null;
let exporting = false;
let lastRenderKey = "";

const boundHosts = new WeakSet<HTMLElement>();

function resolvePassportCover(g: Game): string | null {
  const manual = safeUrl(g.coverUrl);
  if (manual) return manual;
  if (g.igdb?.coverImageId) {
    return igdbImageUrl(g.igdb.coverImageId, "cover_big");
  }
  return safeUrl(g.igdb?.cover_url);
}

function getCurrentTheme(): ThemeMode {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

export function buildPassportCardHtml(themeOverride?: ThemeMode): string {
  const d = store.getPassportSnapshot();
  const theme = themeOverride ?? getCurrentTheme();
  const isLight = theme === "light";
  const hoursStr = formatHours(d.totalHours);
  const dateStr = new Date()
    .toLocaleDateString("pt-BR", { month: "short", year: "numeric" })
    .toUpperCase();

  const colors = isLight
    ? {
        hours: "#047857",
        completed: "#0369a1",
        rating: "#92400e",
        total: "#6d28d9",
      }
    : {
        hours: "#34d399",
        completed: "#60a5fa",
        rating: "#fbbf24",
        total: "#c4b5fd",
      };

  const coversHtml = d.recentGames
    .map((g) => {
      const cover = resolvePassportCover(g);
      const grad = getDeterministicCoverGradient(g.id || g.title);
      const initial = esc(safeInitial(g.title));
      if (cover) {
        return `<div class="pp-game-cover" style="background:${grad.bg}" data-pp-initial="${initial}"><img src="${esc(cover)}" alt="" crossorigin="anonymous" referrerpolicy="no-referrer" /></div>`;
      }
      return `<div class="pp-game-cover" style="background:${grad.bg}" aria-hidden="true">${initial}</div>`;
    })
    .join("");

  const goalStr =
    d.annualGoal.target > 0
      ? ` · Meta ${d.annualGoal.year}: ${d.annualGoal.completed}/${d.annualGoal.target}`
      : "";

  return `
    <div id="passport-card" data-passport-theme="${theme}">
      <div class="pp-header">
        <div class="pp-avatar">${icon("gamepad", "", 28)}</div>
        <div class="pp-identity">
          <div class="pp-name">${esc(d.name)}</div>
          <div class="pp-tagline">${d.total} jogo${d.total !== 1 ? "s" : ""} na biblioteca · ${d.completed} zerado${d.completed !== 1 ? "s" : ""}${esc(goalStr)}</div>
        </div>
        <div class="pp-logo">GAMEVAULT</div>
      </div>

      <div class="pp-stats-row">
        <div class="pp-stat">
          <div class="pp-stat-val" style="color:${colors.hours}">${esc(hoursStr)}</div>
          <div class="pp-stat-lbl">Horas</div>
        </div>
        <div class="pp-stat">
          <div class="pp-stat-val" style="color:${colors.completed}">${d.completed}</div>
          <div class="pp-stat-lbl">Zerados</div>
        </div>
        <div class="pp-stat">
          <div class="pp-stat-val" style="color:${colors.rating}">${esc(d.avgRating)}${d.avgRating !== "—" ? "★" : ""}</div>
          <div class="pp-stat-lbl">Nota Média</div>
        </div>
        <div class="pp-stat">
          <div class="pp-stat-val" style="color:${colors.total}">${d.total}</div>
          <div class="pp-stat-lbl">Total</div>
        </div>
      </div>

      ${
        d.recentGames.length
          ? `<div>
              <div class="pp-section-lbl">Jogos Recentes</div>
              <div class="pp-games-row">${coversHtml}</div>
            </div>`
          : ""
      }

      <div class="pp-footer">
        <div class="pp-genres">
          ${d.topGenres.map((gn) => `<span class="pp-genre">${esc(gn)}</span>`).join("")}
        </div>
        <div class="pp-date">${esc(dateStr)}</div>
      </div>
    </div>
  `;
}

export function updatePassportScale(host: ParentNode = document): void {
  const box = host.querySelector<HTMLElement>("#pp-scale-box");
  const card = host.querySelector<HTMLElement>("#passport-card");
  if (!box || !card) return;
  const width = box.clientWidth;
  if (width <= 0) return;
  const scale = Math.min(1, width / 600);
  card.style.setProperty("--pp-scale", String(scale));
}

export async function downloadPassportPng(triggerBtn?: HTMLButtonElement | null): Promise<void> {
  if (exporting) return;
  const btn =
    triggerBtn ??
    document.querySelector<HTMLButtonElement>("#passport-download-btn");
  if (!btn) return;

  const theme = getCurrentTheme();
  exporting = true;
  btn.disabled = true;
  btn.innerHTML = `<progress class="gv-spinner" aria-label="Exportando"></progress><span>Gerando PNG…</span>`;

  // Render unscaled offscreen clone at exact 600x340 so scale:2 yields crisp 1200x680
  const stage = document.createElement("div");
  stage.style.cssText =
    "position:fixed;left:-9999px;top:0;width:600px;height:340px;pointer-events:none;";
  stage.innerHTML = buildPassportCardHtml(theme);
  const cloneCard = stage.querySelector<HTMLElement>("#passport-card");
  if (cloneCard) {
    cloneCard.style.setProperty("--pp-scale", "1");
    cloneCard.style.transform = "none";
  }
  document.body.appendChild(stage);

  try {
    const imgs = Array.from(stage.querySelectorAll("img"));
    await Promise.all(
      imgs.map(
        (img) =>
          new Promise<void>((resolve) => {
            const replaceWithFallback = () => {
              const parent = img.parentElement;
              const initial = parent?.dataset.ppInitial ?? "?";
              img.remove();
              if (parent && !parent.textContent?.trim()) {
                parent.textContent = initial;
              }
              resolve();
            };

            if (img.complete && img.naturalWidth > 0) {
              resolve();
              return;
            }
            const timer = setTimeout(replaceWithFallback, 2500);
            img.addEventListener(
              "load",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
            img.addEventListener(
              "error",
              () => {
                clearTimeout(timer);
                replaceWithFallback();
              },
              { once: true },
            );
          }),
      ),
    );

    const target = cloneCard || stage;
    const canvas = await html2canvas(target, {
      scale: 2,
      width: 600,
      height: 340,
      useCORS: true,
      allowTaint: false,
      backgroundColor: theme === "light" ? "#ffffff" : "#070a13",
      logging: false,
    });
    const a = document.createElement("a");
    a.download = `gamevault-passport-${todayIso()}.png`;
    a.href = canvas.toDataURL("image/png");
    a.click();
    showToast("Passport salvo como PNG (1200×680)!", { tone: "success" });
  } catch {
    showToast(
      "Erro ao exportar PNG (verifique a conexão das capas) — tente novamente.",
      { tone: "error" },
    );
  } finally {
    stage.remove();
    exporting = false;
    btn.disabled = false;
    btn.innerHTML = `${icon("download", "", 16)}<span>Baixar PNG (2×)</span>`;
  }
}

/**
 * Renders the Gaming Passport section meant to be embedded inside Estatísticas.
 */
export function renderPassportSectionHtml(themeOverride?: ThemeMode): string {
  const state = store.getState();
  const currentName = state.meta.passportName || state.user?.fullName || "";

  return `
    <section class="passport-embedded-section" id="stats-passport-section" aria-label="Gaming Passport">
      <div class="passport-page-header">
        <div>
          <h2 class="page-heading">${icon("award", "", 20)} Gaming Passport</h2>
          <p class="page-subtitle">Seu card de jogador atualizado automaticamente em alta definição (1200×680 PNG).</p>
        </div>
      </div>

      <div class="passport-stage">
        <div class="passport-preview-shell">
          <div class="passport-scale-box" id="pp-scale-box">
            ${buildPassportCardHtml(themeOverride)}
          </div>
        </div>
      </div>

      <div class="passport-toolbar">
        <form id="passport-name-form" class="passport-name-form form-field" novalidate>
          <label for="passport-name-input">Nome exibido no Passport</label>
          <div class="tagmgr-create">
            <input
              type="text"
              id="passport-name-input"
              class="form-input"
              maxlength="48"
              value="${esc(currentName)}"
              placeholder="Ex: Gaming Passport"
            />
            <button type="submit" class="btn-secondary btn-sm" id="passport-name-save">
              Salvar nome
            </button>
          </div>
        </form>

        <div class="passport-toolbar-actions">
          <button type="button" class="btn-primary" id="passport-download-btn">
            ${icon("download", "", 16)}
            <span>Baixar PNG (2×)</span>
          </button>
        </div>
      </div>
    </section>
  `;
}

/**
 * Attaches image fallbacks, scale ResizeObserver, name save and PNG download
 * to any host element containing `renderPassportSectionHtml()`.
 */
export function bindPassportSection(host: HTMLElement): void {
  scaleObserver?.disconnect();
  const box = host.querySelector<HTMLElement>("#pp-scale-box");
  if (box) {
    requestAnimationFrame(() => updatePassportScale(host));
    scaleObserver = new ResizeObserver(() => updatePassportScale(host));
    scaleObserver.observe(box);
  }

  if (boundHosts.has(host)) return;
  boundHosts.add(host);

  // Graceful CORS/broken cover fallback inside preview card
  host.addEventListener(
    "error",
    (e) => {
      const target = e.target;
      if (target instanceof HTMLImageElement && target.closest(".pp-game-cover")) {
        const parent = target.parentElement;
        const initial = parent?.dataset.ppInitial ?? "?";
        target.remove();
        if (parent && !parent.textContent?.trim()) {
          parent.textContent = initial;
        }
      }
    },
    true,
  );

  host.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-passport-add-game]")) {
      openAddGameModal();
      return;
    }
    const dlBtn = target.closest<HTMLButtonElement>("#passport-download-btn");
    if (dlBtn) {
      void downloadPassportPng(dlBtn);
    }
  });

  host.addEventListener("submit", async (e) => {
    const form = e.target as HTMLFormElement;
    if (form.id !== "passport-name-form") return;
    e.preventDefault();

    const input = form.querySelector<HTMLInputElement>("#passport-name-input");
    const btn = form.querySelector<HTMLButtonElement>("#passport-name-save");
    const val = input?.value.trim() ?? "";

    if (btn) btn.disabled = true;
    try {
      await store.setPassportName(val);
      showToast("Nome do Passport salvo!", { tone: "success" });
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Erro ao salvar nome.",
        { tone: "error" },
      );
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

/**
 * Legacy standalone route support (in case #passport is opened directly).
 */
export function renderPassportView(force = false): void {
  const container = document.getElementById("passport-page");
  if (!container) return;

  const state = store.getState();
  if (state.route !== "passport") {
    scaleObserver?.disconnect();
    scaleObserver = null;
    return;
  }

  const snapshot = store.getPassportSnapshot();
  const renderKey = [
    state.games.length,
    snapshot.name,
    snapshot.totalHours,
    snapshot.completed,
    snapshot.avgRating,
    state.meta.theme,
  ].join("##");

  if (!force && renderKey === lastRenderKey && container.children.length > 0) {
    requestAnimationFrame(() => updatePassportScale(container));
    return;
  }
  lastRenderKey = renderKey;

  if (state.games.length === 0) {
    scaleObserver?.disconnect();
    scaleObserver = null;
    container.innerHTML = `
      <div class="passport-page-wrap">
        <div class="empty-state">
          <div class="empty-state-icon" aria-hidden="true">${icon("award", "", 28)}</div>
          <h2>Seu Passport ainda está vazio</h2>
          <p>Adicione pelo menos um jogo à biblioteca para gerar seu card personalizado.</p>
          <button type="button" class="btn-primary" data-passport-add-game="true">
            ${icon("plus", "", 16)} Adicionar Primeiro Jogo
          </button>
        </div>
      </div>
    `;
    return;
  }

  container.innerHTML = `<div class="passport-page-wrap">${renderPassportSectionHtml(state.meta.theme)}</div>`;
  bindPassportSection(container);
}

export function initPassportView(): void {
  if (initialized) return;
  initialized = true;
  const container = document.getElementById("passport-page");
  if (container) bindPassportSection(container);

  store.subscribe(() => {
    renderPassportView();
  });
}
