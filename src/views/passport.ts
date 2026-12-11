import html2canvas from "html2canvas";
import { openAddGameModal } from "../components/gameModal";
import { getColorByIdx } from "../config/constants";
import { store } from "../state/store";
import { formatHours } from "../utils/dates";
import { icon } from "../utils/icons";
import { esc, safeInitial, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";

let initialized = false;
let scaleObserver: ResizeObserver | null = null;
let exporting = false;
let lastRenderKey = "";

function buildPassportCardHtml(): string {
  const d = store.getPassportSnapshot();
  const hoursStr = formatHours(d.totalHours);
  const dateStr = new Date()
    .toLocaleDateString("pt-BR", { month: "short", year: "numeric" })
    .toUpperCase();

  const coversHtml = d.recentGames
    .map((g) => {
      const cover = safeUrl(g.coverUrl || g.igdb?.cover_url);
      if (cover) {
        return `<div class="pp-game-cover"><img src="${esc(cover)}" alt="" crossorigin="anonymous" referrerpolicy="no-referrer" /></div>`;
      }
      const c = getColorByIdx(g.colorIdx);
      return `<div class="pp-game-cover" style="background:${c.bg}" aria-hidden="true">${esc(safeInitial(g.title))}</div>`;
    })
    .join("");

  const goalStr =
    d.annualGoal.target > 0
      ? ` · Meta ${d.annualGoal.year}: ${d.annualGoal.completed}/${d.annualGoal.target}`
      : "";

  return `
    <div id="passport-card">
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
          <div class="pp-stat-val" style="color:#00FF94">${esc(hoursStr)}</div>
          <div class="pp-stat-lbl">Horas</div>
        </div>
        <div class="pp-stat">
          <div class="pp-stat-val" style="color:#38BDF8">${d.completed}</div>
          <div class="pp-stat-lbl">Zerados</div>
        </div>
        <div class="pp-stat">
          <div class="pp-stat-val" style="color:#FCD34D">${esc(d.avgRating)}${d.avgRating !== "—" ? "★" : ""}</div>
          <div class="pp-stat-lbl">Nota Média</div>
        </div>
        <div class="pp-stat">
          <div class="pp-stat-val" style="color:#A78BFA">${d.total}</div>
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

function updatePassportScale(): void {
  const container = document.getElementById("passport-page");
  const box = container?.querySelector<HTMLElement>("#pp-scale-box");
  const card = container?.querySelector<HTMLElement>("#passport-card");
  if (!box || !card) return;
  const width = box.clientWidth;
  if (width <= 0) return;
  const scale = Math.min(1, width / 600);
  card.style.setProperty("--pp-scale", String(scale));
}

async function downloadPassportPng(): Promise<void> {
  if (exporting) return;
  const container = document.getElementById("passport-page");
  const btn = container?.querySelector<HTMLButtonElement>("#passport-download-btn");
  if (!btn) return;

  exporting = true;
  btn.disabled = true;
  btn.innerHTML = `<progress class="gv-spinner" aria-label="Exportando"></progress><span>Gerando PNG…</span>`;

  // Render an unscaled offscreen clone at exact 600x340 so html2canvas scale:2 produces crisp 1200x680
  const stage = document.createElement("div");
  stage.style.cssText =
    "position:fixed;left:-9999px;top:0;width:600px;height:340px;pointer-events:none;";
  stage.innerHTML = buildPassportCardHtml();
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
            if (img.complete && img.naturalWidth > 0) {
              resolve();
              return;
            }
            const done = () => resolve();
            img.addEventListener("load", done, { once: true });
            img.addEventListener(
              "error",
              () => {
                img.remove();
                resolve();
              },
              { once: true },
            );
            setTimeout(done, 2500);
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
      backgroundColor: "#0d0d1a",
      logging: false,
    });
    const a = document.createElement("a");
    a.download = `gamevault-passport-${new Date().toISOString().slice(0, 10)}.png`;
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
  const currentName = state.meta.passportName || state.user?.fullName || "";
  const renderKey = [
    state.games.length,
    snapshot.name,
    snapshot.totalHours,
    snapshot.completed,
    snapshot.avgRating,
    snapshot.topGenres.join(","),
    snapshot.recentGames.map((g) => `${g.id}:${g.coverUrl ?? g.igdb?.cover_url ?? ""}`).join("|"),
    snapshot.annualGoal.target,
    snapshot.annualGoal.completed,
    snapshot.annualGoal.year,
  ].join("##");

  if (!force && renderKey === lastRenderKey && container.children.length > 0) {
    requestAnimationFrame(() => updatePassportScale());
    return;
  }
  lastRenderKey = renderKey;

  const hasGames = state.games.length > 0;

  if (!hasGames) {
    scaleObserver?.disconnect();
    scaleObserver = null;
    container.innerHTML = `
      <div class="passport-page-wrap">
        <div class="passport-page-header">
          <div>
            <h1 class="page-heading">${icon("award", "", 22)} Gaming Passport</h1>
            <p class="page-subtitle">Gere seu card de jogador em alta definição (1200×680 PNG) para compartilhar.</p>
          </div>
        </div>
        <div class="empty-state">
          <div class="empty-state-icon" aria-hidden="true">${icon("award", "", 28)}</div>
          <h2>Seu Passport ainda está vazio</h2>
          <p>Adicione pelo menos um jogo à biblioteca para gerar seu card personalizado com estatísticas e capas recentes.</p>
          <button type="button" class="btn-primary" data-passport-add-game="true">
            ${icon("plus", "", 16)} Adicionar Primeiro Jogo
          </button>
        </div>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <div class="passport-page-wrap">
      <div class="passport-page-header">
        <div>
          <h1 class="page-heading">${icon("award", "", 22)} Gaming Passport</h1>
          <p class="page-subtitle">Seu card de jogador atualizado automaticamente em alta definição (1200×680 PNG).</p>
        </div>
      </div>

      <section class="passport-stage" aria-label="Prévia do Gaming Passport">
        <div class="passport-preview-shell">
          <div class="passport-scale-box" id="pp-scale-box">
            ${buildPassportCardHtml()}
          </div>
        </div>
      </section>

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
            <button type="submit" class="btn-ghost btn-sm" id="passport-name-save">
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
    </div>
  `;

  scaleObserver?.disconnect();
  const box = container.querySelector<HTMLElement>("#pp-scale-box");
  if (box) {
    requestAnimationFrame(() => updatePassportScale());
    scaleObserver = new ResizeObserver(() => updatePassportScale());
    scaleObserver.observe(box);
  }
}

export function initPassportView(): void {
  if (initialized) return;
  initialized = true;

  const container = document.getElementById("passport-page");
  if (!container) return;

  container.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-passport-add-game]")) {
      openAddGameModal();
      return;
    }
    if (target.closest("#passport-download-btn")) {
      void downloadPassportPng();
    }
  });

  container.addEventListener("submit", async (e) => {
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

  store.subscribe(() => {
    renderPassportView();
  });
}
