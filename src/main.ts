import "./styles/index.css";

import { openAuthModal } from "./components/authModal";
import { openAddGameModal } from "./components/gameModal";
import { initMigrationBanner } from "./components/migrationBanner";
import { openSettingsModal } from "./components/settingsModal";
import { store, type AppState } from "./state/store";
import type { PageRoute } from "./types/models";
import { debounce, isTypingTarget } from "./utils/dom";
import { icon, mountIconSprite, type IconName } from "./utils/icons";
import { safeInitial } from "./utils/sanitize";
import { showToast } from "./utils/toast";
import { initCalendarView, renderCalendarView } from "./views/calendar";
import { initLibraryView, renderLibraryView } from "./views/library";
import { initListsView, renderListsView } from "./views/lists";
import { initStatsView, renderStatsView } from "./views/stats";

type ActiveRoute = "library" | "calendar" | "lists" | "stats";

const PAGE_SECTIONS: Record<ActiveRoute, string> = {
  library: "library-page",
  calendar: "calendar-page",
  lists: "lists-page",
  stats: "stats-page",
};

const SEARCH_PLACEHOLDERS: Partial<Record<ActiveRoute, string>> = {
  library: "Buscar na biblioteca...",
  lists: "Buscar nas listas...",
  calendar: "Filtrar lançamentos...",
};

function resolveActiveRoute(route: PageRoute): ActiveRoute {
  return route === "passport" ? "stats" : route;
}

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
      if (name) el.innerHTML = icon(name, "", 17);
    });
}

function updateThemeToggleUi(state: AppState): void {
  const btn = document.getElementById("btn-theme-toggle");
  const iconEl = document.getElementById("theme-toggle-icon");
  if (!btn || !iconEl) return;

  const isDark = state.meta.theme === "dark";
  iconEl.innerHTML = icon(isDark ? "sun" : "moon", "", 17);
  const label = isDark ? "Mudar para tema claro" : "Mudar para tema escuro";
  btn.setAttribute("aria-label", label);
  btn.title = label;
}

function updateSearchUi(state: AppState): void {
  const wrap = document.getElementById("search-wrap");
  const input = document.getElementById("search") as HTMLInputElement | null;
  const clearBtn = document.getElementById("search-clear");
  const kbd = document.getElementById("search-kbd");
  if (!wrap || !input) return;

  const activeRoute = resolveActiveRoute(state.route);
  const searchable =
    activeRoute === "library" ||
    activeRoute === "lists" ||
    activeRoute === "calendar";

  wrap.classList.toggle("is-hidden", !searchable);
  input.disabled = !searchable;

  input.placeholder =
    SEARCH_PLACEHOLDERS[activeRoute] ?? "Buscar na biblioteca...";

  const routeQuery = store.getRouteSearch(activeRoute);
  // Sync route switches or external clears without clobbering active typing
  if (document.activeElement !== input && input.value !== routeQuery) {
    input.value = routeQuery;
  }

  const hasText = input.value.length > 0;
  if (clearBtn) clearBtn.hidden = !hasText;
  if (kbd) kbd.hidden = hasText;
}

function isAuthMenuOpen(): boolean {
  const menu = document.getElementById("auth-menu");
  return Boolean(menu && !menu.hidden);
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

function openAuthMenu(focusFirstItem = false): void {
  const menu = document.getElementById("auth-menu");
  const btn = document.getElementById("auth-btn");
  if (!menu || !btn) return;
  menu.hidden = false;
  btn.setAttribute("aria-expanded", "true");
  if (focusFirstItem) {
    const firstItem = menu.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])');
    requestAnimationFrame(() => firstItem?.focus());
  }
}

function toggleAuthMenu(focusFirstItem = false): void {
  if (isAuthMenuOpen()) {
    closeAuthMenu(false);
  } else {
    openAuthMenu(focusFirstItem);
  }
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

let lastActiveRoute: ActiveRoute | null = null;

function updateNavigationAndViews(state: AppState): void {
  // Redirect legacy #passport route seamlessly to Stats (where Passport now lives)
  if (state.route === "passport") {
    store.navigate("stats");
    return;
  }

  const activeRoute = resolveActiveRoute(state.route);

  // Sync BOTH desktop #page-nav and mobile #bottom-nav tabs
  document
    .querySelectorAll<HTMLButtonElement>("#page-nav .page-tab, #bottom-nav .page-tab")
    .forEach((tab) => {
      const page = tab.dataset.page as ActiveRoute | undefined;
      const isActive = page === activeRoute;
      tab.classList.toggle("active", isActive);
      if (isActive) {
        tab.setAttribute("aria-current", "page");
      } else {
        tab.removeAttribute("aria-current");
      }
    });

  (Object.entries(PAGE_SECTIONS) as Array<[ActiveRoute, string]>).forEach(
    ([route, sectionId]) => {
      const el = document.getElementById(sectionId);
      if (el) el.hidden = route !== activeRoute;
    },
  );
  const legacyPassport = document.getElementById("passport-page");
  if (legacyPassport) legacyPassport.hidden = true;

  const routeChanged = lastActiveRoute !== activeRoute;
  lastActiveRoute = activeRoute;

  if (routeChanged) {
    if (activeRoute === "library") renderLibraryView();
    else if (activeRoute === "lists") renderListsView();
    else if (activeRoute === "stats") renderStatsView(true);
    else if (activeRoute === "calendar") renderCalendarView();
  }
}

function syncShell(state: AppState): void {
  updateThemeToggleUi(state);
  updateSearchUi(state);
  updateAuthButton(state);
  updateNavigationAndViews(state);
}

function wireShellEvents(): void {
  const logoLink = document.getElementById("logo-link");
  logoLink?.addEventListener("click", (e) => {
    e.preventDefault();
    closeAuthMenu();
    store.navigate("library");
  });

  // Theme toggle button in topbar
  document.getElementById("btn-theme-toggle")?.addEventListener("click", () => {
    try {
      window.localStorage.removeItem("gv_theme_auto");
    } catch {
      // ignore
    }
    void store.toggleTheme();
  });

  // Contextual search with debounce + clear button (library, lists, calendar)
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

  // Auth / Account button & accessible dropdown menu
  const authBtn = document.getElementById("auth-btn");
  const authMenu = document.getElementById("auth-menu");

  authBtn?.addEventListener("click", () => {
    const { user } = store.getState();
    if (user) {
      toggleAuthMenu(true);
    } else {
      closeAuthMenu();
      openAuthModal("login");
    }
  });

  authBtn?.addEventListener("keydown", (e) => {
    const { user } = store.getState();
    if (!user) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openAuthMenu(true);
    }
  });

  authMenu?.addEventListener("keydown", (e) => {
    const items = Array.from(
      authMenu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'),
    );
    if (!items.length) return;
    const currentIdx = items.indexOf(document.activeElement as HTMLElement);

    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(currentIdx + 1) % items.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(currentIdx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeAuthMenu(true);
    } else if (e.key === "Tab") {
      closeAuthMenu(false);
    }
  });

  document
    .getElementById("auth-menu-logout")
    ?.addEventListener("click", async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      try {
        closeAuthMenu();
        await store.logout();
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
    const wrap = document.getElementById("auth-menu-wrap");
    if (!isAuthMenuOpen() || !wrap) return;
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

  // Page Navigation tabs (both desktop topbar and mobile bottom bar)
  const handleNavClick = (e: Event) => {
    const tab = (e.target as HTMLElement).closest<HTMLButtonElement>(".page-tab");
    const page = tab?.dataset.page as PageRoute | undefined;
    if (page) {
      closeAuthMenu();
      store.navigate(page);
    }
  };
  document.getElementById("page-nav")?.addEventListener("click", handleNavClick);
  document.getElementById("bottom-nav")?.addEventListener("click", handleNavClick);

  // Global keyboard shortcuts ("Escape" closes account menu, "/" search, "n" new game)
  document.addEventListener("keydown", (e) => {
    if (isAuthMenuOpen()) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeAuthMenu(true);
      }
      // Block `/` and `n` while account dropdown menu is open
      return;
    }

    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTypingTarget(e.target)) return;
    if (document.querySelector("dialog[open]")) return;

    if (e.key === "/") {
      const wrap = document.getElementById("search-wrap");
      if (!searchInput || !wrap || wrap.classList.contains("is-hidden") || searchInput.disabled) {
        return;
      }
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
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

  // Initialize banner & all 4 views (Passport is embedded inside Stats)
  initMigrationBanner();
  initLibraryView();
  initCalendarView();
  initListsView();
  initStatsView();

  store.subscribe((state) => {
    syncShell(state);
  });

  // Render initial shell + skeleton before async bootstrap finishes
  syncShell(store.getState());
  renderLibraryView();

  await store.init();
  store.startAutoSync();

  // Ensure active view renders after initialization
  const state = store.getState();
  syncShell(state);
  const activeRoute = resolveActiveRoute(state.route);
  if (activeRoute === "library") renderLibraryView();
  else if (activeRoute === "lists") renderListsView();
  else if (activeRoute === "stats") renderStatsView(true);
  else if (activeRoute === "calendar") renderCalendarView();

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
