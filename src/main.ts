import "./styles/index.css";

import { openAuthModal } from "./components/authModal";
import { openAddGameModal } from "./components/gameModal";
import { initMigrationBanner } from "./components/migrationBanner";
import { openSettingsModal } from "./components/settingsModal";
import { logout } from "./services/auth";
import { store, type AppState } from "./state/store";
import type { PageRoute } from "./types/models";
import { debounce, isTypingTarget } from "./utils/dom";
import { icon, mountIconSprite, type IconName } from "./utils/icons";
import { safeInitial } from "./utils/sanitize";
import { showToast } from "./utils/toast";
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
  setIcon("auth-menu-logout-icon", "logout", 15);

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

function closeAuthMenu(restoreFocus = false): void {
  const menu = document.getElementById("auth-menu");
  const btn = document.getElementById("auth-btn");
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
  if (restoreFocus && btn instanceof HTMLElement) {
    btn.focus();
  }
}

function toggleAuthMenu(): void {
  const menu = document.getElementById("auth-menu");
  const btn = document.getElementById("auth-btn");
  if (!menu || !btn) return;
  const nextOpen = menu.hidden;
  menu.hidden = !nextOpen;
  btn.setAttribute("aria-expanded", String(nextOpen));
}

function updateAuthButton(state: AppState): void {
  const btn = document.getElementById("auth-btn");
  const iconEl = document.getElementById("auth-btn-icon");
  const labelEl = document.getElementById("auth-btn-label");
  const avatarEl = document.getElementById("auth-menu-avatar");
  const nameEl = document.getElementById("auth-menu-name");
  const emailEl = document.getElementById("auth-menu-email");
  if (!btn || !iconEl || !labelEl) return;

  iconEl.innerHTML = icon("user", "", 15);

  if (state.user) {
    const rawName = state.user.fullName?.trim() || state.user.email || "Conta";
    const shortName = rawName.length > 16 ? `${rawName.slice(0, 15)}…` : rawName;
    labelEl.textContent = shortName;
    btn.classList.add("is-active");
    btn.setAttribute("aria-haspopup", "menu");
    btn.setAttribute("aria-label", `Conta: ${rawName}`);
    btn.title = `Conta conectada: ${state.user.email || rawName}`;
    btn.hidden = false;

    if (avatarEl) avatarEl.textContent = safeInitial(rawName);
    if (nameEl) nameEl.textContent = rawName;
    if (emailEl) {
      emailEl.textContent =
        state.user.email && state.user.email !== rawName ? state.user.email : "";
    }
    return;
  }

  closeAuthMenu();
  btn.classList.remove("is-active");
  btn.removeAttribute("aria-haspopup");
  labelEl.textContent = "Entrar";
  btn.setAttribute("aria-label", "Entrar na conta");
  btn.title = "Entrar ou criar conta para sincronizar na nuvem";
  btn.hidden = false;
  if (avatarEl) avatarEl.textContent = "";
  if (nameEl) nameEl.textContent = "";
  if (emailEl) emailEl.textContent = "";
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

  // Auth / Account button & dropdown menu
  document.getElementById("auth-btn")?.addEventListener("click", () => {
    const { user } = store.getState();
    if (user) {
      toggleAuthMenu();
    } else {
      closeAuthMenu();
      openAuthModal("login");
    }
  });

  document
    .getElementById("auth-menu-logout")
    ?.addEventListener("click", async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      try {
        await logout();
        closeAuthMenu();
        await store.refreshFromStorage();
        showToast("Você saiu da conta.", { tone: "info" });
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : "Erro ao sair da conta.",
          { tone: "error" },
        );
      } finally {
        btn.disabled = false;
      }
    });

  // Close account dropdown on outside click
  document.addEventListener("pointerdown", (e) => {
    const menu = document.getElementById("auth-menu");
    const wrap = document.getElementById("auth-menu-wrap");
    if (!menu || menu.hidden || !wrap) return;
    if (e.target instanceof Node && !wrap.contains(e.target)) {
      closeAuthMenu();
    }
  });

  // Settings & Add Game buttons
  document.getElementById("cfg-btn")?.addEventListener("click", () => {
    closeAuthMenu();
    openSettingsModal("appearance");
  });

  document.getElementById("btn-add")?.addEventListener("click", () => {
    closeAuthMenu();
    openAddGameModal();
  });

  // Page Navigation tabs
  document.getElementById("page-nav")?.addEventListener("click", (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLButtonElement>(".page-tab");
    const page = tab?.dataset.page as PageRoute | undefined;
    if (page) {
      closeAuthMenu();
      store.navigate(page);
    }
  });

  // Global keyboard shortcuts ("Escape" closes account menu, "/" search, "n" new game)
  document.addEventListener("keydown", (e) => {
    const authMenu = document.getElementById("auth-menu");
    if (e.key === "Escape" && authMenu && !authMenu.hidden) {
      e.preventDefault();
      closeAuthMenu(true);
      return;
    }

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
