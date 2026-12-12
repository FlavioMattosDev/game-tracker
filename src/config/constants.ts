import type { GameStatus } from "../types/models";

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
    bg: "linear-gradient(145deg, #0b1628 0%, #102a3c 55%, #0b3b36 100%)",
    accent: "#10B981",
    name: "Esmeralda",
  },
  {
    bg: "linear-gradient(145deg, #10152b 0%, #1c2347 55%, #2b275a 100%)",
    accent: "#818CF8",
    name: "Índigo",
  },
  {
    bg: "linear-gradient(145deg, #0c1729 0%, #12294a 55%, #163d66 100%)",
    accent: "#38BDF8",
    name: "Cobalto",
  },
  {
    bg: "linear-gradient(145deg, #1f1422 0%, #331c35 55%, #47213e 100%)",
    accent: "#F472B6",
    name: "Ametista",
  },
  {
    bg: "linear-gradient(145deg, #1f1612 0%, #352315 55%, #4a3118 100%)",
    accent: "#F59E0B",
    name: "Âmbar",
  },
  {
    bg: "linear-gradient(145deg, #211218 0%, #381923 55%, #4d202b 100%)",
    accent: "#FB7185",
    name: "Carmesim",
  },
  {
    bg: "linear-gradient(145deg, #0b1d24 0%, #11343e 55%, #174954 100%)",
    accent: "#2DD4BF",
    name: "Turquesa",
  },
  {
    bg: "linear-gradient(145deg, #131826 0%, #1f273c 55%, #2c3652 100%)",
    accent: "#94A3B8",
    name: "Ardósia",
  },
] as const;

export const LIST_COLORS = [
  "#10B981",
  "#38BDF8",
  "#818CF8",
  "#F59E0B",
  "#F472B6",
  "#2DD4BF",
  "#FB7185",
  "#A78BFA",
] as const;

export const CHART_COLORS = [
  "#10B981",
  "#38BDF8",
  "#818CF8",
  "#F59E0B",
  "#F472B6",
  "#2DD4BF",
  "#FB7185",
  "#A78BFA",
] as const;

export interface StatusMeta {
  label: string;
  cssVar: string;
  className: string;
  badgeClass: string;
  /** CSS variable references for backward compatibility with inline styles. */
  color: string;
  bg: string;
  border: string;
}

export const STATUS: Record<GameStatus, StatusMeta> = {
  playing: {
    label: "Jogando",
    cssVar: "--status-playing",
    className: "status-badge--playing",
    badgeClass: "badge--playing",
    color: "var(--status-playing)",
    bg: "var(--status-playing-bg)",
    border: "var(--status-playing-border)",
  },
  completed: {
    label: "Zerado",
    cssVar: "--status-completed",
    className: "status-badge--completed",
    badgeClass: "badge--completed",
    color: "var(--status-completed)",
    bg: "var(--status-completed-bg)",
    border: "var(--status-completed-border)",
  },
  wishlist: {
    label: "Wishlist",
    cssVar: "--status-wishlist",
    className: "status-badge--wishlist",
    badgeClass: "badge--wishlist",
    color: "var(--status-wishlist)",
    bg: "var(--status-wishlist-bg)",
    border: "var(--status-wishlist-border)",
  },
  paused: {
    label: "Pausado",
    cssVar: "--status-paused",
    className: "status-badge--paused",
    badgeClass: "badge--paused",
    color: "var(--status-paused)",
    bg: "var(--status-paused-bg)",
    border: "var(--status-paused-border)",
  },
  dropped: {
    label: "Dropado",
    cssVar: "--status-dropped",
    className: "status-badge--dropped",
    badgeClass: "badge--dropped",
    color: "var(--status-dropped)",
    bg: "var(--status-dropped-bg)",
    border: "var(--status-dropped-border)",
  },
};

export const STATUS_ORDER: readonly GameStatus[] = [
  "playing",
  "completed",
  "wishlist",
  "paused",
  "dropped",
] as const;

/**
 * Fallback platform list ONLY for manual games added without IGDB metadata.
 * IGDB-linked games dynamically expose their own normalized IGDB platforms.
 */
export const FALLBACK_PLATFORMS = [
  "PC",
  "PS5",
  "PS4",
  "PS3",
  "Xbox Series X|S",
  "Xbox One",
  "Nintendo Switch",
  "Nintendo Switch 2",
  "Steam Deck",
  "iOS",
  "Android",
  "Mac",
  "Linux",
  "Outro",
] as const;

/** @deprecated Prefer dynamic IGDB platforms or FALLBACK_PLATFORMS for manual entries. */
export const PLATFORMS = FALLBACK_PLATFORMS;

/**
 * Canonical mapping from raw IGDB platform names to concise, consistent labels.
 * Unknown IGDB platforms are preserved cleanly instead of collapsed to "Outro".
 */
export const PLATFORM_MAP: Record<string, string> = {
  // Desktop / PC
  "PC (Microsoft Windows)": "PC",
  "PC DOS": "PC",
  DOS: "PC",
  Windows: "PC",
  Linux: "Linux",
  Mac: "Mac",
  "Mac OS": "Mac",
  macOS: "Mac",
  "Web browser": "Web",
  "Steam Deck": "Steam Deck",

  // PlayStation family
  "PlayStation 5": "PS5",
  "PlayStation 4": "PS4",
  "PlayStation 3": "PS3",
  "PlayStation 2": "PS2",
  PlayStation: "PS1",
  "PlayStation Portable": "PSP",
  "PlayStation Vita": "PS Vita",
  "PlayStation VR": "PS VR",
  "PlayStation VR2": "PS VR2",

  // Xbox family
  "Xbox Series X|S": "Xbox Series X|S",
  "Xbox One": "Xbox One",
  "Xbox 360": "Xbox 360",
  Xbox: "Xbox",

  // Nintendo family
  "Nintendo Switch": "Nintendo Switch",
  "Nintendo Switch 2": "Nintendo Switch 2",
  "Nintendo 3DS": "Nintendo 3DS",
  "New Nintendo 3DS": "Nintendo 3DS",
  "Nintendo DS": "Nintendo DS",
  "Nintendo DSi": "Nintendo DS",
  "Wii U": "Wii U",
  Wii: "Wii",
  "Nintendo GameCube": "GameCube",
  "Nintendo 64": "N64",
  "Nintendo 64DD": "N64",
  "Super Nintendo Entertainment System": "SNES",
  "Super Famicom": "SNES",
  "Nintendo Entertainment System": "NES",
  "Family Computer": "NES",
  "Family Computer Disk System": "NES",
  "Game Boy Advance": "GBA",
  "Game Boy Color": "Game Boy Color",
  "Game Boy": "Game Boy",
  "Virtual Boy": "Virtual Boy",

  // Sega family
  "Sega Mega Drive/Genesis": "Mega Drive",
  "Sega Genesis": "Mega Drive",
  "Sega Saturn": "Sega Saturn",
  Dreamcast: "Dreamcast",
  "Sega Master System/Mark III": "Master System",
  "Sega Game Gear": "Game Gear",
  "Sega CD": "Sega CD",
  "Sega 32X": "Sega 32X",

  // Classic / Arcade / Other
  Arcade: "Arcade",
  "Neo Geo AES": "Neo Geo",
  "Neo Geo MVS": "Neo Geo",
  "Neo Geo CD": "Neo Geo",
  "Neo Geo Pocket": "Neo Geo Pocket",
  "Neo Geo Pocket Color": "Neo Geo Pocket",
  "Atari 2600": "Atari 2600",
  "Atari 5200": "Atari 5200",
  "Atari 7800": "Atari 7800",
  "Atari Jaguar": "Atari Jaguar",
  "Atari Lynx": "Atari Lynx",
  "TurboGrafx-16/PC Engine": "PC Engine",
  "PC Engine SuperGrafx": "PC Engine",
  "3DO Interactive Multiplayer": "3DO",
  "WonderSwan": "WonderSwan",
  "WonderSwan Color": "WonderSwan",
  "Commodore C64/128/MAX": "Commodore 64",
  Amiga: "Amiga",
  "Google Stadia": "Stadia",
  "Amazon Luna": "Luna",

  // VR
  "Meta Quest 2": "VR",
  "Meta Quest 3": "VR",
  "Oculus Quest": "VR",
  "Oculus Rift": "VR",
  "Oculus Go": "VR",
  "Oculus VR": "VR",
  SteamVR: "VR",
  "Windows Mixed Reality": "VR",
  Daydream: "VR",
  "Gear VR": "VR",

  // Mobile
  iOS: "iOS",
  Android: "Android",
  "Windows Phone": "Mobile",
  "Windows Mobile": "Mobile",
};

/**
 * IGDB v4 `game_type` (and legacy `category`) enum mapped to friendly PT-BR labels.
 */
export const IGDB_GAME_TYPE_LABELS: Record<number, string> = {
  0: "Jogo Base",
  1: "DLC",
  2: "Expansão",
  3: "Bundle",
  4: "Expansão Standalone",
  5: "Mod",
  6: "Episódio",
  7: "Temporada",
  8: "Remake",
  9: "Remaster",
  10: "Edição",
  11: "Port",
  12: "Fork",
  13: "Pack",
  14: "Atualização",
};

/**
 * IGDB v4 website categories mapped to clean store/official labels.
 */
export const IGDB_WEBSITE_LABELS: Record<number, string> = {
  1: "Site Oficial",
  2: "Wikia",
  3: "Wikipedia",
  10: "App Store",
  11: "App Store",
  12: "Google Play",
  13: "Steam",
  15: "itch.io",
  16: "Epic Games",
  17: "GOG",
  18: "Discord",
  19: "Bluesky",
  22: "Xbox",
  23: "PlayStation",
  24: "Nintendo",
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

/**
 * Normalizes known IGDB platform names while preserving any unknown platform
 * cleanly as-is (never collapsing unknown platforms to "Outro").
 */
export function normalizePlatformName(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = raw.trim().replace(/\s+/g, " ");
  if (!cleaned) return "";
  return PLATFORM_MAP[cleaned] ?? cleaned;
}

/** Backward-compatible alias for `normalizePlatformName`. */
export function normalizePlatform(name: string | null | undefined): string {
  return normalizePlatformName(name);
}

export function getColorByIdx(idx: number | null | undefined) {
  const n = typeof idx === "number" && Number.isFinite(idx) ? Math.floor(idx) : 0;
  const safeIdx = ((n % COLORS.length) + COLORS.length) % COLORS.length;
  return COLORS[safeIdx];
}

/**
 * Deterministically picks a refined cover fallback gradient from any string seed
 * (e.g. game title or ID), removing the need for manual cover color pickers.
 */
export function getDeterministicCoverGradient(seed: string): {
  bg: string;
  accent: string;
} {
  const normalized = (seed || "gamevault").trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const idx = (hash >>> 0) % COLORS.length;
  const picked = COLORS[idx];
  return { bg: picked.bg, accent: picked.accent };
}

export function getIgdbGameTypeLabel(typeId: number | null | undefined): string | null {
  if (typeof typeId !== "number" || !Number.isInteger(typeId)) return null;
  return IGDB_GAME_TYPE_LABELS[typeId] ?? null;
}

export function getIgdbWebsiteLabel(category: number | null | undefined): string | null {
  if (typeof category !== "number" || !Number.isInteger(category)) return null;
  return IGDB_WEBSITE_LABELS[category] ?? null;
}
