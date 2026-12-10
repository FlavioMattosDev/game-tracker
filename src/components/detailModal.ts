import { getColorByIdx, STATUS, STATUS_ORDER } from "../config/constants";
import { igdbScreenshotUrl } from "../services/igdb";
import { store } from "../state/store";
import type { Game, GameStatus } from "../types/models";
import { diffDays, formatDateBR, formatHours } from "../utils/dates";
import { icon } from "../utils/icons";
import { esc, safeInitial, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";
import { openConfirm } from "./confirmModal";
import { closeDialog, ensureDialogMount, openDialog } from "./dialog";
import { openEditGameModal } from "./gameModal";
import { openLightbox } from "./lightbox";

let dialogEl: HTMLDialogElement | null = null;
let currentGameId: string | null = null;
let screenshotUrls: string[] = [];

function renderStars(n: number): string {
  return `<span class="stars" aria-label="${n} de 5 estrelas">${[1, 2, 3, 4, 5]
    .map(
      (i) =>
        `<span class="star ${i <= n ? "on" : "off"}" aria-hidden="true">★</span>`,
    )
    .join("")}</span>`;
}

function renderDetailContent(game: Game): void {
  if (!dialogEl) return;
  const ig = game.igdb;
  const color = getColorByIdx(game.colorIdx);
  const cover = safeUrl(game.coverUrl || ig?.cover_url);
  const statusInfo = STATUS[game.status];
  const lists = store.getState().lists;

  screenshotUrls = (ig?.screenshots ?? [])
    .slice(0, 8)
    .map((sid) => igdbScreenshotUrl(sid, "screenshot_huge"));

  const heroSub = [ig?.developer, ig?.year].filter(Boolean).join(" · ");
  const infoItems: Array<[string, string]> = [];
  if (ig?.developer) infoItems.push(["Desenvolvedor", ig.developer]);
  if (ig?.year) infoItems.push(["Lançamento", String(ig.year)]);
  if (ig?.platforms?.length) infoItems.push(["Plataformas", ig.platforms.join(", ")]);

  const startFormatted = formatDateBR(game.dateStart);
  const endFormatted = formatDateBR(game.dateEnd);
  const daysBetween = diffDays(game.dateStart, game.dateEnd);

  dialogEl.innerHTML = `
    <div class="detail-hero">
      <div
        class="hero-bg"
        style="${cover ? `background-image:url('${esc(cover)}')` : `background:${color.bg}`}"
      ></div>
      <div class="hero-content">
        ${
          cover
            ? `<img class="detail-cover-img" src="${esc(cover)}" alt="Capa de ${esc(game.title)}" />`
            : `<div class="detail-cover-ph" style="background:${color.bg}" aria-hidden="true">${esc(safeInitial(game.title))}</div>`
        }
        <div class="hero-text">
          <h1 class="detail-game-title" id="detail-dialog-title">${esc(game.title)}</h1>
          ${heroSub ? `<div class="detail-game-sub">${esc(heroSub)}</div>` : ""}
          ${
            ig?.genres?.length
              ? `<div class="detail-genres">${ig.genres
                  .map((g) => `<span class="d-genre">${esc(g)}</span>`)
                  .join("")}</div>`
              : ""
          }
        </div>
      </div>
      <button type="button" class="modal-close detail-close-abs" id="detail-close-btn" aria-label="Fechar detalhes">
        ${icon("close", "", 17)}
      </button>
    </div>

    <div class="modal-body">
      <div class="d-user-stats">
        <div class="d-stat-card">
          <div class="d-stat-lbl">Status</div>
          <div class="d-stat-val" style="color:${statusInfo.color}">${esc(statusInfo.label)}</div>
        </div>
        <div class="d-stat-card">
          <div class="d-stat-lbl">Nota</div>
          <div class="d-stat-val">${game.rating > 0 ? renderStars(game.rating) : '<span class="muted">—</span>'}</div>
        </div>
        <div class="d-stat-card">
          <div class="d-stat-lbl">Horas</div>
          <div class="d-stat-val">${game.hours > 0 ? esc(formatHours(game.hours)) : "—"}</div>
        </div>
        <div class="d-stat-card">
          <div class="d-stat-lbl">Plataforma</div>
          <div class="d-stat-val">${game.platform ? esc(game.platform) : "—"}</div>
        </div>
      </div>

      <!-- Quick Actions: +1h / +5h + Quick Status -->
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
        lists.length
          ? `<div>
              <div class="d-section-label">Adicionar / Remover de Listas</div>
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

      <div class="d-actions">
        <button type="button" class="btn-subtle" id="detail-edit-btn">
          ${icon("edit", "", 15)} Editar
        </button>
        <button type="button" class="btn-danger-outline" id="detail-del-btn">
          ${icon("trash", "", 15)} Remover
        </button>
      </div>

      ${
        startFormatted || endFormatted
          ? `<div class="d-dates-row">
              ${
                startFormatted
                  ? `<div class="d-date-chip"><span class="d-date-chip-lbl">Início</span><span class="d-date-chip-val">${esc(startFormatted)}</span></div>`
                  : ""
              }
              ${
                endFormatted
                  ? `<div class="d-date-chip"><span class="d-date-chip-lbl">Fim / Zerado</span><span class="d-date-chip-val">${esc(endFormatted)}</span></div>`
                  : ""
              }
              ${
                daysBetween !== null && daysBetween >= 0
                  ? `<span class="d-days-badge">${icon("clock", "", 13)} ${daysBetween === 0 ? "Mesmo dia" : `${daysBetween} dias`}</span>`
                  : ""
              }
            </div>`
          : ""
      }

      <div>
        <div class="d-section-label">Notas Pessoais</div>
        <div class="d-notes-box">
          ${
            game.notes?.trim()
              ? `<div class="detail-notes-val">${esc(game.notes)}</div>`
              : `<div class="detail-notes-empty">Sem notas pessoais ainda.</div>`
          }
        </div>
      </div>

      ${
        game.tags?.length
          ? `<div>
              <div class="d-section-label">Tags</div>
              <div style="display:flex;flex-wrap:wrap;gap:6px">
                ${game.tags.map((t) => `<span class="tag-pill">${esc(t)}</span>`).join("")}
              </div>
            </div>`
          : ""
      }

      ${
        ig && (ig.rating || ig.summary || infoItems.length || screenshotUrls.length)
          ? `<div class="d-divider"></div>`
          : ""
      }

      ${
        ig?.rating
          ? `<div class="igdb-rating-bar">
              <div>
                <div class="igdb-score-num">${Math.round(ig.rating)}</div>
                <div class="igdb-score-label">IGDB Score</div>
              </div>
              <div class="igdb-bar-track" aria-hidden="true">
                <div class="igdb-bar-fill" style="width:${Math.max(0, Math.min(100, ig.rating))}%"></div>
              </div>
            </div>`
          : ""
      }

      ${
        ig?.summary
          ? `<div>
              <div class="d-section-label">Sobre o Jogo</div>
              <p class="detail-summary">${esc(ig.summary)}</p>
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
        screenshotUrls.length
          ? `<div>
              <div class="d-section-label">Screenshots</div>
              <div class="screenshots-strip">
                ${(ig?.screenshots ?? [])
                  .slice(0, 8)
                  .map(
                    (sid, idx) =>
                      `<button type="button" class="ss-thumb-btn" data-ss-idx="${idx}" aria-label="Ampliar captura de tela ${idx + 1}">
                        <img class="ss-thumb" src="${esc(igdbScreenshotUrl(sid, "screenshot_big"))}" alt="" loading="lazy" />
                      </button>`,
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }
    </div>
  `;
}

function getDetailDialog(): HTMLDialogElement {
  if (dialogEl) return dialogEl;
  dialogEl = ensureDialogMount(
    "detail-dialog",
    "gv-dialog gv-dialog--lg",
    "detail-dialog-title",
    "any",
  );

  dialogEl.addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;
    if (!currentGameId || !dialogEl) return;

    if (target.closest("#detail-close-btn")) {
      closeDialog(dialogEl);
      return;
    }

    if (target.closest("#detail-edit-btn")) {
      const id = currentGameId;
      closeDialog(dialogEl);
      openEditGameModal(id);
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
      const removed = store.deleteGame(game.id, 5000);
      if (removed) {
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
      return;
    }

    const hourBtn = target.closest<HTMLButtonElement>("[data-quick-hours]");
    if (hourBtn) {
      const delta = Number(hourBtn.dataset.quickHours || 0);
      if (delta > 0) {
        hourBtn.disabled = true;
        try {
          const updated = await store.quickAddHours(currentGameId, delta);
          renderDetailContent(updated);
          showToast(`+${delta}h registradas (${formatHours(updated.hours)}).`, {
            tone: "success",
          });
        } catch (err) {
          showToast(
            err instanceof Error ? err.message : "Erro ao atualizar horas.",
            { tone: "error" },
          );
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
        if (refreshed) renderDetailContent(refreshed);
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
      }
      return;
    }

    const ssBtn = target.closest<HTMLButtonElement>("[data-ss-idx]");
    if (ssBtn) {
      openLightbox(screenshotUrls, Number(ssBtn.dataset.ssIdx || 0));
    }
  });

  dialogEl.addEventListener("change", async (e) => {
    const select = e.target as HTMLSelectElement;
    if (select.id !== "detail-quick-status" || !currentGameId) return;
    const nextStatus = select.value as GameStatus;
    try {
      const updated = await store.quickSetStatus(currentGameId, nextStatus);
      renderDetailContent(updated);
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

  dialogEl.addEventListener("close", () => {
    currentGameId = null;
  });

  return dialogEl;
}

export function openDetailModal(gameId: string): void {
  const game = store.getState().games.find((g) => g.id === gameId);
  if (!game) return;
  currentGameId = gameId;
  const dlg = getDetailDialog();
  renderDetailContent(game);
  openDialog(dlg, "#detail-close-btn");
}
