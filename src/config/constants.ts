export const STORAGE_KEYS = {
  LEGACY_GAMES: "gamevault_games",
  LEGACY_TAGS: "gv_tags",
  LEGACY_LISTS: "gv_lists",
  LEGACY_IGDB_CREDS: "gv_igdb_creds",
  LEGACY_IGDB_TOKEN: "gv_igdb_token",
  CACHE_V2: "gv_cache_v2",
  LOCAL_META: "gv_local_meta_v2",
  MIGRATED_V1: "gv_migrated_v1",
  THEME: "gv_theme",
  VIEW_MODE: "gv_view_mode",
} as const;

export const COLORS = [
  {
    bg: "linear-gradient(135deg,#1a1a2e,#16213e,#0f3460)",
    accent: "#e94560",
    name: "Carmesim",
  },
  {
    bg: "linear-gradient(135deg,#0d0d0d,#1a0a2e,#16213e)",
    accent: "#9b59b6",
    name: "Ametista",
  },
  {
    bg: "linear-gradient(135deg,#0a0a1a,#1a0a2e,#0a1a2e)",
    accent: "#3498db",
    name: "Cobalto",
  },
  {
    bg: "linear-gradient(135deg,#0a0a0a,#1a2a1a,#0d3b0d)",
    accent: "#2ecc71",
    name: "Esmeralda",
  },
  {
    bg: "linear-gradient(135deg,#1a0a0a,#2d1515,#3b1f0d)",
    accent: "#e74c3c",
    name: "Rubi",
  },
  {
    bg: "linear-gradient(135deg,#1a1a0a,#2a2015,#3b300d)",
    accent: "#f39c12",
    name: "Âmbar",
  },
  {
    bg: "linear-gradient(135deg,#0a1a1a,#0d2e2e,#0a2a2a)",
    accent: "#1abc9c",
    name: "Turquesa",
  },
  {
    bg: "linear-gradient(135deg,#1a0a1a,#2e0d2e,#2a0a2a)",
    accent: "#e91e63",
    name: "Magenta",
  },
] as const;

export const LIST_COLORS = [
  "#00FF94",
  "#38BDF8",
  "#A78BFA",
  "#FB923C",
  "#F472B6",
  "#FCD34D",
  "#34D399",
  "#F87171",
] as const;

export const CHART_COLORS = [
  "#00FF94",
  "#38BDF8",
  "#A78BFA",
  "#FB923C",
  "#F472B6",
  "#FCD34D",
  "#F87171",
  "#34D399",
] as const;

export const STATUS = {
  playing: {
    label: "Jogando",
    color: "#00FF94",
    bg: "rgba(0,255,148,.15)",
    border: "rgba(0,255,148,.28)",
  },
  completed: {
    label: "Zerado",
    color: "#38BDF8",
    bg: "rgba(56,189,248,.15)",
    border: "rgba(56,189,248,.28)",
  },
  wishlist: {
    label: "Wishlist",
    color: "#FCD34D",
    bg: "rgba(252,211,77,.15)",
    border: "rgba(252,211,77,.28)",
  },
  paused: {
    label: "Pausado",
    color: "#94A3B8",
    bg: "rgba(148,163,184,.14)",
    border: "rgba(148,163,184,.25)",
  },
  dropped: {
    label: "Dropado",
    color: "#F87171",
    bg: "rgba(248,113,113,.15)",
    border: "rgba(248,113,113,.28)",
  },
} as const;

export const STATUS_ORDER = [
  "playing",
  "completed",
  "wishlist",
  "paused",
  "dropped",
] as const;

export const PLATFORMS = [
  "PC",
  "PS5",
  "PS4",
  "Xbox",
  "Switch",
  "Mobile",
  "Outro",
] as const;

export const PLATFORM_MAP: Record<string, string> = {
  "PC (Microsoft Windows)": "PC",
  Linux: "PC",
  Mac: "PC",
  "PlayStation 5": "PS5",
  "PlayStation 4": "PS4",
  "Xbox Series X|S": "Xbox",
  "Xbox One": "Xbox",
  "Nintendo Switch": "Switch",
  "Nintendo Switch 2": "Switch",
  Android: "Mobile",
  iOS: "Mobile",
};

export const MONTH_NAMES = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
] as const;

export const DAY_NAMES = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"] as const;

export function normalizePlatform(name: string | null | undefined): string {
  if (!name) return "";
  return PLATFORM_MAP[name] ?? name;
}

export function getColorByIdx(idx: number | null | undefined) {
  const n = typeof idx === "number" && Number.isFinite(idx) ? Math.floor(idx) : 0;
  const safeIdx = ((n % COLORS.length) + COLORS.length) % COLORS.length;
  return COLORS[safeIdx];
}
