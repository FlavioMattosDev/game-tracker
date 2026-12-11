import "./styles/index.css";

import { openAuthModal } from "./components/authModal";
import { openAddGameModal } from "./components/gameModal";
import { initMigrationBanner } from "./components/migrationBanner";
import { openSettingsModal } from "./components/settingsModal";
import { store, type AppState } from "./state/store";
import type { PageRoute } from "./types/models";
import { debounce, isTypingTarget } from "./utils/dom";
import { icon, mountIconSprite, type IconName } from "./utils/icons";
import { initCalendarView, renderCalendarView } from "./views/calendar";
import { initLibraryView, renderLibraryView } from "./views/library";
import { initListsView, renderListsView } from "./views/lists";
import { initPassportView, renderPassportView } from "./views/passport";
import { initStatsView, renderStatsView } from "./views/stats";

const PAGE_SECTIONS: Record<PageRoute, string> = {
  library: "library-page",
  lists: "lists-page",
  stats: "stats-page",
  calendar: "calendar-page",
  passport: "passport-page",
};

function mountShellIcons(): void {
  mountIconSprite();

  const setIcon = (id: string, name: IconName, size = 16) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = icon(name, "", size);
  };

  setIcon("logo-mark", "gamepad", 17);
  setIcon("search-icon", "search", 15);
  setIcon("search-clear", "close", 14);
  setIcon("cfg-btn-icon", "settings", 17);
  setIcon("btn-add-icon", "plus", 16);

  document
    .querySelectorAll<HTMLElement>(".page-tab-icon[data-icon]")
    .forEach((el) => {
      const name = el.dataset.icon as IconName | undefined;
      if (name) el.innerHTML = icon(name, "", 16);
    });
}

function updateSearchUi(state: AppState): void {
  const wrap = document.getElementById("search-wrap");
  const input = document.getElementById("search") as HTMLInputElement | null;
  const clearBtn = document.getElementById("search-clear");
  const kbd = document.getElementById("search-kbd");
  if (!wrap || !input) return;

  const searchable = state.route === "library" || state.route === "lists";
  wrap.classList.toggle("is-hidden", !searchable);
  input.disabled = !searchable;

  input.placeholder =
    state.route === "lists"
      ? "Buscar nas listas..."
      : "Buscar na biblioteca...";

  // Sync external clears (e.g. "Limpar filtros" button) without clobbering active typing
  if (document.activeElement !== input && input.value !== state.filters.search) {
    input.value = state.filters.search;
  }

  const hasText = input.value.length > 0;
  if (clearBtn) clearBtn.hidden = !hasText;
  if (kbd) kbd.hidden = hasText;
}

function updateAuthButton(state: AppState): void {
  const btn = document.getElementById("auth-btn");
  const iconEl = document.getElementById("auth-btn-icon");
  const labelEl = document.getElementById("auth-btn-label");
  if (!btn || !iconEl || !labelEl) return;

  iconEl.innerHTML = icon("user", "", 15);

  if (state.user) {
    const rawName = state.user.fullName || state.user.email || "Conta";
    const shortName = rawName.length > 16 ? `${rawName.slice(0, 15)}…` : rawName;
    labelEl.textContent = shortName;
    btn.classList.add("is-active");
    btn.setAttribute("aria-label", `Conta: ${rawName}`);
    btn.title = `Conectado como ${state.user.email || rawName}`;
    btn.hidden = false;
    return;
  }

  btn.classList.remove("is-active");
  if (state.identityAvailable || state.authRequired) {
    labelEl.textContent = "Entrar";
    btn.setAttribute("aria-label", "Entrar na conta");
    btn.title = "Entrar ou criar conta para sincronizar na nuvem";
    btn.hidden = false;
  } else {
    labelEl.textContent = "Conta";
    btn.setAttribute("aria-label", "Conta e aparência");
    btn.title = "Conta e preferências";
    btn.hidden = false;
  }
}

let lastActiveRoute: PageRoute | null = null;

function updateNavigationAndViews(state: AppState): void {
  document.querySelectorAll<HTMLButtonElement>(".page-tab").forEach((tab) => {
    const page = tab.dataset.page as PageRoute | undefined;
    const isActive = page === state.route;
    tab.classList.toggle("active", isActive);
    if (isActive) {
      tab.setAttribute("aria-current", "page");
      if (lastActiveRoute !== state.route) {
        tab.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
      }
    } else {
      tab.removeAttribute("aria-current");
    }
  });

  (Object.entries(PAGE_SECTIONS) as Array<[PageRoute, string]>).forEach(
    ([route, sectionId]) => {
      const el = document.getElementById(sectionId);
      if (el) el.hidden = route !== state.route;
    },
  );

  const routeChanged = lastActiveRoute !== state.route;
  lastActiveRoute = state.route;

  if (routeChanged) {
    if (state.route === "library") renderLibraryView();
    else if (state.route === "lists") renderListsView();
    else if (state.route === "stats") renderStatsView(true);
    else if (state.route === "calendar") renderCalendarView();
    else if (state.route === "passport") renderPassportView(true);
  }
}

function syncShell(state: AppState): void {
  updateSearchUi(state);
  updateAuthButton(state);
  updateNavigationAndViews(state);
}

function wireShellEvents(): void {
  const logoLink = document.getElementById("logo-link");
  logoLink?.addEventListener("click", (e) => {
    e.preventDefault();
    store.navigate("library");
  });

  // Contextual search with debounce + clear button
  const searchInput = document.getElementById("search") as HTMLInputElement | null;
  const clearBtn = document.getElementById("search-clear");
  const kbd = document.getElementById("search-kbd");

  const debouncedSetSearch = debounce((val: string) => {
    store.setSearch(val);
  }, 180);

  searchInput?.addEventListener("input", () => {
    const val = searchInput.value;
    if (clearBtn) clearBtn.hidden = val.length === 0;
    if (kbd) kbd.hidden = val.length > 0;
    debouncedSetSearch(val);
  });

  searchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && searchInput.value) {
      e.preventDefault();
      debouncedSetSearch.cancel();
      searchInput.value = "";
      if (clearBtn) clearBtn.hidden = true;
      if (kbd) kbd.hidden = false;
      store.setSearch("");
    }
  });

  clearBtn?.addEventListener("click", () => {
    debouncedSetSearch.cancel();
    if (searchInput) {
      searchInput.value = "";
      searchInput.focus();
    }
    clearBtn.hidden = true;
    if (kbd) kbd.hidden = false;
    store.setSearch("");
  });

  // Auth / Account button
  document.getElementById("auth-btn")?.addEventListener("click", () => {
    const { user, identityAvailable, authRequired } = store.getState();
    if (user) {
      openSettingsModal("account");
    } else if (identityAvailable || authRequired) {
      openAuthModal("login");
    } else {
      openSettingsModal("account");
    }
  });

  // Settings & Add Game buttons
  document.getElementById("cfg-btn")?.addEventListener("click", () => {
    openSettingsModal();
  });

  document.getElementById("btn-add")?.addEventListener("click", () => {
    openAddGameModal();
  });

  // Page Navigation tabs
  document.getElementById("page-nav")?.addEventListener("click", (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLButtonElement>(".page-tab");
    const page = tab?.dataset.page as PageRoute | undefined;
    if (page) {
      store.navigate(page);
    }
  });

  // Global keyboard shortcuts ("/" search, "n" new game when not typing & no modal open)
  document.addEventListener("keydown", (e) => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTypingTarget(e.target)) return;
    if (document.querySelector("dialog[open]")) return;

    if (e.key === "/") {
      e.preventDefault();
      const { route } = store.getState();
      if (route !== "library" && route !== "lists") {
        store.navigate("library");
      }
      if (searchInput) {
        searchInput.disabled = false;
        searchInput.focus();
        searchInput.select();
      }
      return;
    }

    if (e.key.toLowerCase() === "n") {
      e.preventDefault();
      openAddGameModal();
    }
  });
}

async function bootstrap(): Promise<void> {
  mountShellIcons();
  wireShellEvents();

  // Initialize banner & all views
  initMigrationBanner();
  initLibraryView();
  initListsView();
  initStatsView();
  initCalendarView();
  initPassportView();

  store.subscribe((state) => {
    syncShell(state);
  });

  // Render initial shell + skeleton before async bootstrap finishes
  syncShell(store.getState());
  renderLibraryView();

  await store.init();

  // Ensure active view renders after initialization
  const state = store.getState();
  syncShell(state);
  if (state.route === "library") renderLibraryView();
  else if (state.route === "lists") renderListsView();
  else if (state.route === "stats") renderStatsView(true);
  else if (state.route === "calendar") renderCalendarView();
  else if (state.route === "passport") renderPassportView(true);

  // Handle Netlify Identity invite / recovery / auth-required flows
  if (state.pendingInviteToken) {
    openAuthModal("invite", state.pendingInviteToken);
  } else if (state.recoveryMode) {
    openAuthModal("reset");
  } else if (state.authRequired && state.identityAvailable) {
    openAuthModal("login");
  }
}

void bootstrap();
