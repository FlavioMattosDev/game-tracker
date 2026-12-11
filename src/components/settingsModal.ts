import * as authService from "../services/auth";
import { store } from "../state/store";
import { icon } from "../utils/icons";
import { esc } from "../utils/sanitize";
import { showToast } from "../utils/toast";
import { openAuthModal } from "./authModal";
import { closeDialog, ensureDialogMount, openDialog } from "./dialog";

export type SettingsTab = "account" | "tags";

const TAB_LIST: Array<{
  id: SettingsTab;
  label: string;
  iconName: Parameters<typeof icon>[0];
}> = [
  { id: "account", label: "Conta & Aparência", iconName: "user" },
  { id: "tags", label: "Tags", iconName: "tag" },
];

let dialogEl: HTMLDialogElement | null = null;
let activeTab: SettingsTab = "account";

function getSettingsDialog(): HTMLDialogElement {
  if (dialogEl) return dialogEl;
  dialogEl = ensureDialogMount(
    "settings-dialog",
    "gv-dialog gv-dialog--md",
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
  else renderTagsPanel();
}

function renderAccountPanel(): void {
  const panel = dialogEl?.querySelector<HTMLElement>("#cfg-panel-account");
  if (!panel) return;
  const st = store.getState();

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
                    ? `<button type="button" class="btn-danger-outline btn-sm" id="cfg-logout-btn">${icon("logout", "", 14)} <span>Sair</span></button>`
                    : ""
                }
              </div>`
            : `<p class="cfg-desc">
                ${
                  st.identityAvailable
                    ? "Entre na sua conta para salvar e acessar sua biblioteca em qualquer dispositivo."
                    : "Você está usando o modo local. Quando publicado na Netlify com Identity ativo, o login aparecerá aqui."
                }
              </p>
              ${
                st.identityAvailable
                  ? `<div><button type="button" class="btn-primary btn-sm" id="cfg-login-btn">${icon("user", "", 14)} <span>Entrar / Criar conta</span></button></div>`
                  : ""
              }`
        }
      </div>

      <div class="cfg-card">
        <div class="cfg-card-title">${icon("sparkles", "", 16)} Aparência</div>
        <p class="cfg-desc">Alterne entre o Modo Escuro clássico do GameVault e o Modo Claro.</p>
        <div class="theme-toggle-group" role="radiogroup" aria-label="Tema da interface">
          <label class="theme-choice-pill">
            <input type="radio" name="cfg-theme" value="dark" class="visually-hidden" ${st.meta.theme === "dark" ? "checked" : ""} />
            ${icon("moon", "", 15)}
            <span>Modo Escuro</span>
          </label>
          <label class="theme-choice-pill">
            <input type="radio" name="cfg-theme" value="light" class="visually-hidden" ${st.meta.theme === "light" ? "checked" : ""} />
            ${icon("sun", "", 15)}
            <span>Modo Claro</span>
          </label>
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
            ${icon("plus", "", 14)} <span>Adicionar</span>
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

function bindSettingsEvents(): void {
  if (!dialogEl) return;

  dialogEl.querySelector("#cfg-close-btn")?.addEventListener("click", () => {
    if (dialogEl) closeDialog(dialogEl);
  });

  const tablist = dialogEl.querySelector<HTMLElement>("#cfg-tablist");
  tablist?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(
      "[data-cfg-tab]",
    );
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
    }
  });

  panelsHost?.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.name === "cfg-theme") {
      void store.setTheme(input.value === "light" ? "light" : "dark");
    }
  });

  panelsHost?.addEventListener("submit", async (e) => {
    const form = e.target as HTMLFormElement;
    if (form.id !== "cfg-tag-form") return;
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
        res.created ? `Tag "${res.tag}" criada!` : `Tag "${res.tag}" já existe.`,
        { tone: res.created ? "success" : "info" },
      );
    } catch (error) {
      if (err) {
        err.textContent =
          error instanceof Error ? error.message : "Erro ao criar tag.";
      }
    }
  });
}

export function openSettingsModal(tab: SettingsTab = "account"): void {
  const dlg = getSettingsDialog();
  updateTabSelection(tab, false);
  openDialog(dlg, `#cfg-tab-${tab}`);
}
