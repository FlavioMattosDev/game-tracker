import html2canvas from "html2canvas";
import { getColorByIdx } from "../config/constants";
import * as authService from "../services/auth";
import {
  buildBackupPayload,
  estimateBackupSizeKb,
  parseAndValidateBackup,
  type BackupSummaryStats,
} from "../services/backup";
import * as igdbService from "../services/igdb";
import { store } from "../state/store";
import type { BackupImportMode, BackupPayloadV2 } from "../types/models";
import { formatHours } from "../utils/dates";
import { icon } from "../utils/icons";
import { esc, safeInitial, safeUrl } from "../utils/sanitize";
import { showToast } from "../utils/toast";
import { openAuthModal } from "./authModal";
import { openConfirm } from "./confirmModal";
import { closeDialog, ensureDialogMount, openDialog } from "./dialog";

export type SettingsTab = "account" | "igdb" | "tags" | "backup" | "passport";

const TAB_LIST: Array<{ id: SettingsTab; label: string; iconName: Parameters<typeof icon>[0] }> = [
  { id: "account", label: "Conta & Sync", iconName: "cloud" },
  { id: "igdb", label: "IGDB", iconName: "gamepad" },
  { id: "tags", label: "Tags", iconName: "tag" },
  { id: "backup", label: "Backup", iconName: "download" },
  { id: "passport", label: "Passport", iconName: "id-card" },
];

let dialogEl: HTMLDialogElement | null = null;
let activeTab: SettingsTab = "account";
let pendingBackup: { payload: BackupPayloadV2; stats: BackupSummaryStats; fileName: string } | null =
  null;
let importMode: BackupImportMode = "merge";
let passportGenerated = false;
let scaleObserver: ResizeObserver | null = null;

function formatLastSynced(ts: number | null): string {
  if (!ts) return "Ainda não sincronizado";
  return new Date(ts).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getSettingsDialog(): HTMLDialogElement {
  if (dialogEl) return dialogEl;
  dialogEl = ensureDialogMount(
    "settings-dialog",
    "gv-dialog gv-dialog--lg",
    "settings-dialog-title",
    "any",
  );

  dialogEl.innerHTML = `
    <div class="modal-header">
      <h1 class="modal-title" id="settings-dialog-title">
        ${icon("settings", "", 20)} Configurações
      </h1>
      <button type="button" class="modal-close" id="cfg-close-btn" aria-label="Fechar configurações">
        ${icon("close", "", 17)}
      </button>
    </div>

    <div class="cfg-tabs" role="tablist" aria-label="Categorias de configurações" id="cfg-tablist">
      ${TAB_LIST.map(
        (t) => `
        <button
          type="button"
          role="tab"
          class="cfg-tab"
          id="cfg-tab-${t.id}"
          data-cfg-tab="${t.id}"
          aria-selected="${t.id === activeTab}"
          tabindex="${t.id === activeTab ? "0" : "-1"}"
        >
          ${icon(t.iconName, "", 15)}
          <span>${esc(t.label)}</span>
        </button>`,
      ).join("")}
    </div>

    <div class="modal-body" id="cfg-panels-host">
      ${TAB_LIST.map(
        (t) => `
        <div
          class="cfg-panel"
          role="tabpanel"
          id="cfg-panel-${t.id}"
          aria-labelledby="cfg-tab-${t.id}"
          ${t.id === activeTab ? "" : "hidden"}
        ></div>`,
      ).join("")}
    </div>
  `;

  bindSettingsEvents();
  return dialogEl;
}

function updateTabSelection(nextTab: SettingsTab, focusTab = false): void {
  activeTab = nextTab;
  if (!dialogEl) return;

  dialogEl.querySelectorAll<HTMLButtonElement>("[data-cfg-tab]").forEach((btn) => {
    const isSel = btn.dataset.cfgTab === activeTab;
    btn.setAttribute("aria-selected", String(isSel));
    btn.tabIndex = isSel ? 0 : -1;
    if (isSel) {
      btn.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (focusTab) btn.focus();
    }
  });

  dialogEl.querySelectorAll<HTMLElement>(".cfg-panel").forEach((panel) => {
    panel.hidden = panel.id !== `cfg-panel-${activeTab}`;
  });

  renderActivePanel();
}

function renderActivePanel(): void {
  if (!dialogEl) return;
  if (activeTab === "account") renderAccountPanel();
  else if (activeTab === "igdb") renderIgdbPanel();
  else if (activeTab === "tags") renderTagsPanel();
  else if (activeTab === "backup") renderBackupPanel();
  else if (activeTab === "passport") renderPassportPanel();
}

function renderAccountPanel(): void {
  const panel = dialogEl?.querySelector<HTMLElement>("#cfg-panel-account");
  if (!panel) return;
  const st = store.getState();

  const modeLabel =
    st.syncMode === "cloud"
      ? "Nuvem (Netlify Database)"
      : "Modo Local (localStorage)";

  panel.innerHTML = `
    <div class="cfg-panel-inner">
      <div class="cfg-card">
        <div class="cfg-card-title">${icon("user", "", 16)} Conta</div>
        ${
          st.user
            ? `<p class="cfg-desc">
                Conectado como <strong>${esc(st.user.fullName || st.user.email)}</strong>
                ${st.user.email ? `(${esc(st.user.email)})` : ""}
                ${st.user.isLocalDev ? ' <span class="igdb-badge">Dev Local</span>' : ""}
              </p>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                ${
                  st.identityAvailable && !st.user.isLocalDev
                    ? `<button type="button" class="btn-danger-outline btn-sm" id="cfg-logout-btn">${icon("logout", "", 14)} Sair</button>`
                    : ""
                }
              </div>`
            : `<p class="cfg-desc">
                ${
                  st.identityAvailable
                    ? "Entre na sua conta para sincronizar biblioteca, tags e listas em todos os dispositivos."
                    : "Você está usando o modo local. Quando publicado na Netlify com Identity ativo, o login aparecerá aqui."
                }
              </p>
              ${
                st.identityAvailable
                  ? `<div><button type="button" class="btn-primary btn-sm" id="cfg-login-btn">${icon("user", "", 14)} Entrar / Criar conta</button></div>`
                  : ""
              }`
        }
      </div>

      <div class="cfg-card">
        <div class="cfg-card-title">${icon("cloud", "", 16)} Sincronização</div>
        <p class="cfg-desc">
          Armazenamento ativo: <strong>${esc(modeLabel)}</strong><br />
          Última sincronização: <span class="mono">${esc(formatLastSynced(st.lastSyncedAt))}</span>
        </p>
        ${
          st.syncError
            ? `<div class="inline-banner inline-banner--error">${icon("alert", "", 16)}<span>${esc(st.syncError)}</span></div>`
            : ""
        }
        <div>
          <button type="button" class="btn-ghost btn-sm" id="cfg-resync-btn">
            ${icon("refresh", "", 14)} Sincronizar agora
          </button>
        </div>
      </div>

      <div class="cfg-card">
        <div class="cfg-card-title">${icon("sparkles", "", 16)} Aparência</div>
        <p class="cfg-desc">Escolha entre o tema escuro clássico do GameVault ou o tema claro.</p>
        <div class="import-mode-group">
          <label class="radio-pill">
            <input type="radio" name="cfg-theme" value="dark" ${st.meta.theme === "dark" ? "checked" : ""} />
            ${icon("moon", "", 14)} Escuro
          </label>
          <label class="radio-pill">
            <input type="radio" name="cfg-theme" value="light" ${st.meta.theme === "light" ? "checked" : ""} />
            ${icon("sun", "", 14)} Claro
          </label>
        </div>
      </div>
    </div>
  `;
}

function renderIgdbPanel(): void {
  const panel = dialogEl?.querySelector<HTMLElement>("#cfg-panel-igdb");
  if (!panel) return;
  const configured = store.getState().igdbConfigured;

  panel.innerHTML = `
    <div class="cfg-panel-inner">
      <div class="inline-banner ${configured ? "inline-banner--ok" : "inline-banner--warn"}">
        ${icon(configured ? "check-circle" : "alert", "", 16)}
        <span>
          ${
            configured
              ? "Proxy IGDB ativo no servidor! Busca automática, capas, screenshots e calendário de lançamentos estão disponíveis."
              : "Integração IGDB ainda não configurada no servidor."
          }
        </span>
      </div>

      <div class="cfg-card">
        <div class="cfg-card-title">${icon("link", "", 16)} Proxy Seguro via Netlify Function</div>
        <p class="cfg-desc">
          Por segurança, o GameVault não armazena mais o <code>Client Secret</code> da Twitch no navegador nem usa proxies públicos.
          As consultas passam por <code>POST /api/igdb</code> com cache no servidor.
        </p>
        <p class="cfg-desc">
          Para ativar, configure as variáveis de ambiente na Netlify (ou no arquivo <code>.env</code> local):
          <code>TWITCH_CLIENT_ID</code> e <code>TWITCH_CLIENT_SECRET</code>.
        </p>
        <div>
          <button type="button" class="btn-subtle btn-sm" id="cfg-igdb-recheck">
            ${icon("refresh", "", 14)} Verificar status do servidor
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderTagsPanel(): void {
  const panel = dialogEl?.querySelector<HTMLElement>("#cfg-panel-tags");
  if (!panel) return;
  const tags = store.getState().tags;

  panel.innerHTML = `
    <div class="cfg-panel-inner">
      <div class="form-field">
        <label>Suas Tags (${tags.length})</label>
        <div class="tagmgr-list" id="cfg-tags-list">
          ${
            tags.length
              ? tags
                  .map(
                    (t) => `<span class="tagmgr-pill">
                      <span>${esc(t)}</span>
                      <button type="button" class="tagmgr-del" data-del-tag="${esc(t)}" aria-label="Remover tag ${esc(t)}">
                        ${icon("close", "", 13)}
                      </button>
                    </span>`,
                  )
                  .join("")
              : `<span class="tag-sel-empty">Nenhuma tag criada ainda.</span>`
          }
        </div>
      </div>

      <form id="cfg-tag-form" class="form-field" novalidate>
        <label for="cfg-tag-input">Criar Nova Tag</label>
        <div class="tagmgr-create">
          <input
            type="text"
            id="cfg-tag-input"
            class="form-input"
            placeholder="Ex: favorito, platinado, soulslike…"
            maxlength="28"
          />
          <button type="submit" class="btn-primary btn-sm">
            ${icon("plus", "", 14)} Adicionar
          </button>
        </div>
        <span class="field-error" id="cfg-tag-err"></span>
      </form>

      <p class="field-hint">
        Tags criadas aqui ficam disponíveis ao cadastrar ou editar jogos. Remover uma tag desta lista não a remove dos jogos que já a utilizam.
      </p>
    </div>
  `;
}

function renderBackupPanel(): void {
  const panel = dialogEl?.querySelector<HTMLElement>("#cfg-panel-backup");
  if (!panel) return;
  const st = store.getState();
  const payload = buildBackupPayload(st.games, st.tags, st.lists, st.meta);
  const sizeKb = estimateBackupSizeKb(payload);

  const importSummaryHtml = pendingBackup
    ? `<div class="inline-banner inline-banner--ok">
        ${icon("check-circle", "", 16)}
        <div>
          <strong>Arquivo válido (v${pendingBackup.stats.version}):</strong>
          ${pendingBackup.stats.games} jogo(s), ${pendingBackup.stats.tags} tag(s), ${pendingBackup.stats.lists} lista(s)
          ${
            pendingBackup.stats.exportedAt
              ? ` · exportado em ${new Date(pendingBackup.stats.exportedAt).toLocaleDateString("pt-BR")}`
              : ""
          }
          ${
            pendingBackup.stats.skippedGames > 0 || pendingBackup.stats.skippedLists > 0
              ? `<br /><span class="muted">${pendingBackup.stats.skippedGames} jogo(s) e ${pendingBackup.stats.skippedLists} lista(s) inválidos ignorados.</span>`
              : ""
          }
        </div>
      </div>
      <div class="form-field">
        <label>Modo de Importação</label>
        <div class="import-mode-group">
          <label class="radio-pill">
            <input type="radio" name="cfg-import-mode" value="merge" ${importMode === "merge" ? "checked" : ""} />
            Mesclar com biblioteca atual
          </label>
          <label class="radio-pill">
            <input type="radio" name="cfg-import-mode" value="replace" ${importMode === "replace" ? "checked" : ""} />
            Substituir tudo
          </label>
        </div>
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">
        <button type="button" class="btn-ghost btn-sm" id="cfg-import-cancel">Cancelar</button>
        <button type="button" class="btn-primary btn-sm" id="cfg-import-confirm">
          ${icon("check", "", 14)} Confirmar Importação
        </button>
      </div>`
    : "";

  panel.innerHTML = `
    <div class="cfg-panel-inner">
      <div class="cfg-card">
        <div class="cfg-card-title">${icon("download", "", 16)} Exportar Biblioteca</div>
        <p class="cfg-desc">
          Baixa um arquivo <code>.json</code> completo (v2) com jogos, tags, listas e preferências.
        </p>
        <div class="field-hint mono">
          ${st.games.length} jogo(s) · ${st.tags.length} tag(s) · ${st.lists.length} lista(s) · ~${esc(sizeKb)} KB
        </div>
        <div>
          <button type="button" class="btn-primary btn-sm" id="cfg-export-btn">
            ${icon("download", "", 15)} Baixar backup.json
          </button>
        </div>
      </div>

      <div class="cfg-card">
        <div class="cfg-card-title">${icon("upload", "", 16)} Importar Biblioteca</div>
        <p class="cfg-desc">
          Aceita backups v1 ou v2 (<code>.json</code>). Escolha entre mesclar com os dados atuais ou substituir completamente.
        </p>
        <label class="backup-file-label${pendingBackup ? " has-file" : ""}">
          <input
            type="file"
            id="cfg-import-file"
            accept=".json,application/json"
            class="visually-hidden"
          />
          ${icon(pendingBackup ? "check-circle" : "folder", "", 16)}
          <span>${pendingBackup ? esc(pendingBackup.fileName) : "Escolher arquivo .json"}</span>
        </label>
        <div id="cfg-import-error" role="alert"></div>
        ${importSummaryHtml}
      </div>
    </div>
  `;
}

function buildPassportHtml(): string {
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
      return `<div class="pp-game-cover" style="background:${c.bg}">${esc(safeInitial(g.title))}</div>`;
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
  const box = dialogEl?.querySelector<HTMLElement>("#pp-scale-box");
  const card = dialogEl?.querySelector<HTMLElement>("#passport-card");
  if (!box || !card) return;
  const scale = Math.min(1, box.clientWidth / 600);
  card.style.setProperty("--pp-scale", String(scale));
}

function renderPassportPanel(): void {
  const panel = dialogEl?.querySelector<HTMLElement>("#cfg-panel-passport");
  if (!panel) return;
  const st = store.getState();
  const hasGames = st.games.length > 0;
  const currentName = st.meta.passportName || st.user?.fullName || "";

  panel.innerHTML = `
    <div class="cfg-panel-inner">
      <p class="cfg-desc">
        Gere seu card de jogador em alta definição (<code>1200×680 PNG</code>) com estatísticas, meta anual e capas recentes.
      </p>

      <form id="cfg-passport-name-form" class="form-field">
        <label for="cfg-pp-name">Nome no Passport <span class="muted">(opcional)</span></label>
        <div class="tagmgr-create">
          <input
            type="text"
            id="cfg-pp-name"
            class="form-input"
            maxlength="48"
            value="${esc(currentName)}"
            placeholder="Ex: Gaming Passport"
          />
          <button type="submit" class="btn-ghost btn-sm">Salvar nome</button>
        </div>
      </form>

      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn-primary btn-sm" id="cfg-pp-generate" ${hasGames ? "" : "disabled"}>
          ${icon("sparkles", "", 15)} Gerar Passport
        </button>
        <button type="button" class="btn-subtle btn-sm" id="cfg-pp-download" ${passportGenerated && hasGames ? "" : "hidden"}>
          ${icon("download", "", 15)} Baixar PNG (2×)
        </button>
      </div>

      ${
        !hasGames
          ? `<div class="inline-banner inline-banner--info">${icon("info", "", 16)}<span>Adicione pelo menos um jogo à biblioteca para gerar seu Passport.</span></div>`
          : ""
      }

      <div class="passport-preview-shell" id="cfg-pp-preview-shell" ${passportGenerated && hasGames ? "" : "hidden"}>
        <div class="passport-scale-box" id="pp-scale-box">
          ${passportGenerated && hasGames ? buildPassportHtml() : ""}
        </div>
      </div>
    </div>
  `;

  scaleObserver?.disconnect();
  const box = panel.querySelector<HTMLElement>("#pp-scale-box");
  if (box && passportGenerated && hasGames) {
    updatePassportScale();
    scaleObserver = new ResizeObserver(() => updatePassportScale());
    scaleObserver.observe(box);
  }
}

async function downloadPassportPng(): Promise<void> {
  const btn = dialogEl?.querySelector<HTMLButtonElement>("#cfg-pp-download");
  if (!btn) return;
  btn.disabled = true;
  btn.innerHTML = `<progress class="gv-spinner" aria-label="Exportando"></progress><span>Gerando PNG…</span>`;

  // Render an unscaled offscreen clone at exact 600x340 so html2canvas scale:2 produces crisp 1200x680
  const stage = document.createElement("div");
  stage.style.cssText =
    "position:fixed;left:-9999px;top:0;width:600px;height:340px;pointer-events:none;";
  stage.innerHTML = buildPassportHtml();
  const cloneCard = stage.querySelector<HTMLElement>("#passport-card");
  if (cloneCard) {
    cloneCard.style.setProperty("--pp-scale", "1");
    cloneCard.style.transform = "none";
  }
  document.body.appendChild(stage);

  try {
    // Wait for images (or fallback cleanly if CORS blocks an image)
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
      "Erro ao exportar PNG (verifique conexão das capas) — tente novamente.",
      { tone: "error" },
    );
  } finally {
    stage.remove();
    btn.disabled = false;
    btn.innerHTML = `${icon("download", "", 15)} Baixar PNG (2×)`;
  }
}

function bindSettingsEvents(): void {
  if (!dialogEl) return;

  dialogEl.querySelector("#cfg-close-btn")?.addEventListener("click", () => {
    if (dialogEl) closeDialog(dialogEl);
  });

  dialogEl.addEventListener("close", () => {
    scaleObserver?.disconnect();
    scaleObserver = null;
  });

  // Tab clicks & keyboard ArrowLeft/ArrowRight/Home/End
  const tablist = dialogEl.querySelector<HTMLElement>("#cfg-tablist");
  tablist?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-cfg-tab]");
    if (!btn) return;
    const next = btn.dataset.cfgTab as SettingsTab;
    if (next) updateTabSelection(next, false);
  });

  tablist?.addEventListener("keydown", (e: KeyboardEvent) => {
    const idx = TAB_LIST.findIndex((t) => t.id === activeTab);
    if (idx < 0) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      updateTabSelection(TAB_LIST[(idx + 1) % TAB_LIST.length].id, true);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      updateTabSelection(
        TAB_LIST[(idx - 1 + TAB_LIST.length) % TAB_LIST.length].id,
        true,
      );
    } else if (e.key === "Home") {
      e.preventDefault();
      updateTabSelection(TAB_LIST[0].id, true);
    } else if (e.key === "End") {
      e.preventDefault();
      updateTabSelection(TAB_LIST[TAB_LIST.length - 1].id, true);
    }
  });

  const panelsHost = dialogEl.querySelector("#cfg-panels-host");

  panelsHost?.addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;

    if (target.closest("#cfg-login-btn")) {
      if (dialogEl) closeDialog(dialogEl);
      openAuthModal("login");
      return;
    }

    if (target.closest("#cfg-logout-btn")) {
      try {
        await authService.logout();
        if (dialogEl) closeDialog(dialogEl);
        showToast("Você saiu da sua conta.", { tone: "info" });
        await store.refreshFromStorage();
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Erro ao sair.", {
          tone: "error",
        });
      }
      return;
    }

    if (target.closest("#cfg-resync-btn")) {
      await store.retrySync();
      renderAccountPanel();
      showToast("Biblioteca sincronizada.", { tone: "success" });
      return;
    }

    if (target.closest("#cfg-igdb-recheck")) {
      const ok = await igdbService.checkStatus(true);
      await store.refreshFromStorage();
      renderIgdbPanel();
      showToast(
        ok
          ? "IGDB ativo e respondendo!"
          : "IGDB não configurado no servidor.",
        { tone: ok ? "success" : "warning" },
      );
      return;
    }

    const delTagBtn = target.closest<HTMLButtonElement>("[data-del-tag]");
    if (delTagBtn) {
      const tag = delTagBtn.dataset.delTag;
      if (!tag) return;
      try {
        await store.deleteTag(tag);
        renderTagsPanel();
        showToast(`Tag "${tag}" removida.`, { tone: "info" });
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Erro ao remover tag.", {
          tone: "error",
        });
      }
      return;
    }

    if (target.closest("#cfg-export-btn")) {
      try {
        await store.exportAndDownloadBackup();
        showToast("Backup v2 exportado com sucesso!", { tone: "success" });
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Erro ao exportar.", {
          tone: "error",
        });
      }
      return;
    }

    if (target.closest("#cfg-import-cancel")) {
      pendingBackup = null;
      renderBackupPanel();
      return;
    }

    if (target.closest("#cfg-import-confirm")) {
      if (!pendingBackup) return;
      if (importMode === "replace") {
        const ok = await openConfirm({
          title: "Substituir biblioteca atual?",
          message: `Isso substituirá todos os seus ${store.getState().games.length} jogos atuais pelos ${pendingBackup.stats.games} jogos do backup.`,
          confirmLabel: "Substituir tudo",
          cancelLabel: "Cancelar",
          tone: "danger",
        });
        if (!ok) return;
      }

      const btn = target.closest<HTMLButtonElement>("#cfg-import-confirm");
      if (btn) btn.disabled = true;
      try {
        const counts = await store.importBackup(pendingBackup.payload, importMode);
        pendingBackup = null;
        if (dialogEl) closeDialog(dialogEl);
        showToast(
          `Importação concluída: ${counts.games} jogos, ${counts.tags} tags e ${counts.lists} listas!`,
          { tone: "success" },
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Erro ao importar backup.", {
          tone: "error",
        });
        if (btn) btn.disabled = false;
      }
      return;
    }

    if (target.closest("#cfg-pp-generate")) {
      passportGenerated = true;
      renderPassportPanel();
      return;
    }

    if (target.closest("#cfg-pp-download")) {
      void downloadPassportPng();
    }
  });

  panelsHost?.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;

    if (input.name === "cfg-theme") {
      void store.setTheme(input.value === "light" ? "light" : "dark");
      return;
    }

    if (input.name === "cfg-import-mode") {
      importMode = input.value === "replace" ? "replace" : "merge";
      return;
    }

    if (input.id === "cfg-import-file") {
      const file = input.files?.[0];
      if (!file) return;
      const errBox = panelsHost.querySelector<HTMLElement>("#cfg-import-error");
      if (errBox) errBox.innerHTML = "";
      const reader = new FileReader();
      reader.onload = () => {
        const parsed = parseAndValidateBackup(String(reader.result ?? ""));
        if (!parsed.ok) {
          pendingBackup = null;
          renderBackupPanel();
          const newErr = panelsHost.querySelector<HTMLElement>("#cfg-import-error");
          if (newErr) {
            newErr.innerHTML = `<div class="inline-banner inline-banner--error">${icon("alert", "", 16)}<span>${esc(parsed.error)}</span></div>`;
          }
          return;
        }
        pendingBackup = {
          payload: parsed.payload,
          stats: parsed.stats,
          fileName: file.name,
        };
        renderBackupPanel();
      };
      reader.readAsText(file);
    }
  });

  panelsHost?.addEventListener("submit", async (e) => {
    const form = e.target as HTMLFormElement;
    if (form.id === "cfg-tag-form") {
      e.preventDefault();
      const input = form.querySelector<HTMLInputElement>("#cfg-tag-input");
      const err = form.querySelector<HTMLElement>("#cfg-tag-err");
      if (!input) return;
      const raw = input.value.trim();
      if (!raw) {
        if (err) err.textContent = "Digite o nome da tag.";
        input.focus();
        return;
      }
      try {
        const res = await store.addTag(raw);
        input.value = "";
        renderTagsPanel();
        showToast(
          res.created
            ? `Tag "${res.tag}" criada!`
            : `Tag "${res.tag}" já existe.`,
          { tone: res.created ? "success" : "info" },
        );
      } catch (error) {
        if (err) {
          err.textContent =
            error instanceof Error ? error.message : "Erro ao criar tag.";
        }
      }
      return;
    }

    if (form.id === "cfg-passport-name-form") {
      e.preventDefault();
      const input = form.querySelector<HTMLInputElement>("#cfg-pp-name");
      if (!input) return;
      try {
        await store.setPassportName(input.value);
        if (passportGenerated) renderPassportPanel();
        showToast("Nome do Passport atualizado!", { tone: "success" });
      } catch (error) {
        showToast(
          error instanceof Error ? error.message : "Erro ao salvar nome.",
          { tone: "error" },
        );
      }
    }
  });
}

export function openSettingsModal(tab: SettingsTab = "account"): void {
  pendingBackup = null;
  passportGenerated = false;
  const dlg = getSettingsDialog();
  updateTabSelection(tab, false);
  openDialog(dlg, `#cfg-tab-${tab}`);
}
