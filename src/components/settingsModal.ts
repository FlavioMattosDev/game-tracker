import { store } from "../state/store";
import { icon } from "../utils/icons";
import { esc } from "../utils/sanitize";
import { showToast } from "../utils/toast";
import { openAuthModal } from "./authModal";
import { closeDialog, ensureDialogMount, openDialog } from "./dialog";

export type SettingsTab = "appearance" | "tags";

type ThemePreference = "dark" | "light" | "auto";
const THEME_AUTO_KEY = "gv_theme_auto";

const TAB_LIST: Array<{
  id: SettingsTab;
  label: string;
  iconName: Parameters<typeof icon>[0];
}> = [
  { id: "appearance", label: "Aparência", iconName: "sparkles" },
  { id: "tags", label: "Tags", iconName: "tag" },
];

let dialogEl: HTMLDialogElement | null = null;
let activeTab: SettingsTab = "appearance";
let igdbSyncing = false;
let mediaQueryBound = false;

function isAutoThemeEnabled(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(THEME_AUTO_KEY) === "1";
  } catch {
    return false;
  }
}

function setAutoThemeFlag(enabled: boolean): void {
  try {
    if (typeof window === "undefined") return;
    if (enabled) window.localStorage.setItem(THEME_AUTO_KEY, "1");
    else window.localStorage.removeItem(THEME_AUTO_KEY);
  } catch {
    // ignore
  }
}

function resolveSystemTheme(): "dark" | "light" {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return "dark";
}

function ensureSystemThemeListener(): void {
  if (mediaQueryBound || typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return;
  }
  mediaQueryBound = true;
  const mq = window.matchMedia("(prefers-color-scheme: light)");
  mq.addEventListener("change", (e) => {
    if (isAutoThemeEnabled()) {
      void store.setTheme(e.matches ? "light" : "dark");
    }
  });
}

function getCurrentThemePref(): ThemePreference {
  if (isAutoThemeEnabled()) return "auto";
  return store.getState().meta.theme;
}

function getSettingsDialog(): HTMLDialogElement {
  if (dialogEl) return dialogEl;
  ensureSystemThemeListener();
  dialogEl = ensureDialogMount(
    "settings-dialog",
    "gv-dialog gv-dialog--md",
    "settings-dialog-title",
    "any",
  );

  dialogEl.innerHTML = `
    <div class="modal-header">
      <h2 class="modal-title" id="settings-dialog-title">
        ${icon("settings", "", 20)}
        <span>Configurações</span>
      </h2>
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
          aria-controls="cfg-panel-${t.id}"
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
  if (activeTab === "appearance") renderAppearancePanel();
  else renderTagsPanel();
}

function renderAppearancePanel(): void {
  const panel = dialogEl?.querySelector<HTMLElement>("#cfg-panel-appearance");
  if (!panel) return;
  const st = store.getState();
  const pref = getCurrentThemePref();
  const linkedCount = st.games.filter((g) => Boolean(g.igdb?.id)).length;

  panel.innerHTML = `
    <div class="cfg-panel-inner">
      <div class="cfg-card">
        <div class="cfg-card-title">${icon("sparkles", "", 16)} Tema da interface</div>
        <p class="cfg-desc">Escolha entre o tema escuro, claro ou automático conforme o sistema operacional.</p>
        <div class="theme-toggle-group" role="radiogroup" aria-label="Tema da interface">
          <label class="theme-choice-pill">
            <input type="radio" name="cfg-theme" value="dark" class="visually-hidden" ${pref === "dark" ? "checked" : ""} />
            ${icon("moon", "", 15)}
            <span>Escuro</span>
          </label>
          <label class="theme-choice-pill">
            <input type="radio" name="cfg-theme" value="light" class="visually-hidden" ${pref === "light" ? "checked" : ""} />
            ${icon("sun", "", 15)}
            <span>Claro</span>
          </label>
          <label class="theme-choice-pill">
            <input type="radio" name="cfg-theme" value="auto" class="visually-hidden" ${pref === "auto" ? "checked" : ""} />
            ${icon("compass", "", 15)}
            <span>Automático</span>
          </label>
        </div>
      </div>

      <div class="cfg-card">
        <div class="cfg-card-title">${icon("refresh", "", 16)} Catálogo IGDB</div>
        <p class="cfg-desc">
          Atualize capas HD, artworks, tempo estimado para zerar, notas e metadados dos seus
          <strong>${linkedCount}</strong> jogo${linkedCount !== 1 ? "s" : ""} vinculado${linkedCount !== 1 ? "s" : ""} ao IGDB.
          Seus dados pessoais (status, horas, notas, datas e replays) nunca são alterados.
        </p>
        <div>
          <button
            type="button"
            class="btn-subtle btn-sm"
            id="cfg-igdb-batch-btn"
            ${igdbSyncing || linkedCount === 0 ? "disabled" : ""}
          >
            ${
              igdbSyncing
                ? '<progress class="gv-spinner" aria-label="Sincronizando"></progress><span>Atualizando catálogo IGDB…</span>'
                : `${icon("refresh", "", 15)}<span>Sincronizar biblioteca com IGDB</span>`
            }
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
        <label>Suas tags pessoais (${tags.length})</label>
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
        <label for="cfg-tag-input">Criar nova tag</label>
        <div class="tagmgr-create">
          <input
            type="text"
            id="cfg-tag-input"
            class="form-input"
            placeholder="Ex: favorito, platinado, coop…"
            maxlength="28"
          />
          <button type="submit" class="btn-primary btn-sm">
            ${icon("plus", "", 14)} <span>Adicionar</span>
          </button>
        </div>
        <span class="field-error" id="cfg-tag-err"></span>
      </form>

      <p class="field-hint">
        Tags pessoais são separadas dos gêneros do IGDB. Remover uma tag aqui também a remove em cascata de todos os jogos que a utilizam.
      </p>
    </div>
  `;
}

async function handleBatchRefresh(): Promise<void> {
  if (igdbSyncing) return;
  igdbSyncing = true;
  renderAppearancePanel();
  try {
    const res = await store.refreshLibraryIgdbMetadata();
    if (res.errorKind === "auth_required") {
      showToast("Faça login para sincronizar metadados com o IGDB.", {
        tone: "warning",
        action: {
          label: "Entrar",
          onClick: () => {
            if (dialogEl) closeDialog(dialogEl);
            openAuthModal("login");
          },
        },
      });
      return;
    }
    if (res.errorKind) {
      showToast(res.message || "Erro ao sincronizar catálogo IGDB.", {
        tone: "error",
      });
      return;
    }
    if (res.requested === 0) {
      showToast("Nenhum jogo vinculado ao IGDB para atualizar.", { tone: "info" });
      return;
    }
    showToast(
      `Catálogo atualizado: ${res.updated} de ${res.requested} jogo${res.requested !== 1 ? "s" : ""} sincronizado${res.updated !== 1 ? "s" : ""}.`,
      { tone: "success" },
    );
  } catch (err) {
    showToast(
      err instanceof Error ? err.message : "Erro ao sincronizar com IGDB.",
      { tone: "error" },
    );
  } finally {
    igdbSyncing = false;
    renderAppearancePanel();
  }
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

    if (target.closest("#cfg-igdb-batch-btn")) {
      void handleBatchRefresh();
      return;
    }

    const delTagBtn = target.closest<HTMLButtonElement>("[data-del-tag]");
    if (!delTagBtn) return;
    const tag = delTagBtn.dataset.delTag;
    if (!tag) return;
    try {
      await store.deleteTag(tag);
      renderTagsPanel();
      showToast(`Tag "${tag}" removida de sua biblioteca.`, { tone: "info" });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Erro ao remover tag.", {
        tone: "error",
      });
    }
  });

  panelsHost?.addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    if (input.name === "cfg-theme") {
      const val = input.value as ThemePreference;
      if (val === "auto") {
        setAutoThemeFlag(true);
        void store.setTheme(resolveSystemTheme());
      } else {
        setAutoThemeFlag(false);
        void store.setTheme(val === "light" ? "light" : "dark");
      }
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

export function openSettingsModal(tab: SettingsTab = "appearance"): void {
  const dlg = getSettingsDialog();
  updateTabSelection(tab, false);
  openDialog(dlg, `#cfg-tab-${tab}`);
}
