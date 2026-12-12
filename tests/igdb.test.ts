import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getDeterministicCoverGradient,
  normalizePlatformName,
} from "../src/config/constants";
import {
  batchRefreshGames,
  checkStatus,
  clearIgdbCaches,
  createAbortableController,
  extractIgdbImageId,
  fetchGameDetails,
  fetchReleases,
  igdbCoverUrl,
  igdbImageUrl,
  igdbScreenshotUrl,
  IgdbServiceError,
  normalizeIgdbGame,
  searchGames,
  searchGamesResult,
} from "../src/services/igdb";

describe("igdb service & platform helpers", () => {
  beforeEach(() => {
    clearIgdbCaches();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("normalizes raw IGDB v4 payloads including rich metadata & dynamic platforms", () => {
    const norm = normalizeIgdbGame({
      id: 119133,
      name: "Elden Ring",
      slug: "elden-ring",
      gameType: "Jogo Base",
      gameTypeId: 0,
      cover: { image_id: "co4jni" },
      artworks: [{ image_id: "ar1" }],
      summary: "Rise, Tarnished.",
      genres: [{ name: "Role-playing (RPG)" }, { name: "Adventure" }],
      themes: [{ name: "Fantasy" }],
      rating: 94.7,
      aggregated_rating: 95.8,
      total_rating: 95.3,
      hypes: 420,
      first_release_date: 1645747200, // 2022-02-25 UTC
      involved_companies: [
        { developer: false, publisher: true, company: { name: "Bandai Namco" } },
        { developer: true, publisher: false, company: { name: "FromSoftware" } },
      ],
      platforms: [
        { name: "PC (Microsoft Windows)" },
        { name: "PlayStation 5" },
        { name: "Super Nintendo Entertainment System" },
        { name: "Playdate" },
      ],
      screenshots: [{ image_id: "sc1" }, { image_id: "sc2" }],
      timeToBeat: { hastily: 42.5, normally: 61.2, completely: 112 },
      franchises: ["Elden Ring"],
      websites: [{ category: 13, label: "Steam", url: "https://store.steampowered.com/app/1245620" }],
      youtubeVideoIds: ["E3Huy2cdih0"],
    });

    expect(norm).toMatchObject({
      id: 119133,
      name: "Elden Ring",
      slug: "elden-ring",
      gameType: "Jogo Base",
      gameTypeId: 0,
      coverImageId: "co4jni",
      cover_url: "https://images.igdb.com/igdb/image/upload/t_cover_big/co4jni.jpg",
      artworkImageIds: ["ar1"],
      summary: "Rise, Tarnished.",
      genres: ["Role-playing (RPG)", "Adventure"],
      themes: ["Fantasy"],
      rating: 95,
      aggregatedRating: 96,
      totalRating: 95,
      hypes: 420,
      year: 2022,
      releaseDate: "2022-02-25",
      developer: "FromSoftware",
      developers: ["FromSoftware"],
      publishers: ["Bandai Namco"],
      platforms: ["PC", "PS5", "SNES", "Playdate"],
      screenshots: ["sc1", "sc2"],
      screenshotImageIds: ["sc1", "sc2"],
      timeToBeat: { hastily: 42.5, normally: 61.2, completely: 112 },
      franchises: ["Elden Ring"],
      youtubeVideoIds: ["E3Huy2cdih0"],
    });
  });

  it("normalizes known consoles while preserving unknown IGDB platform names", () => {
    expect(normalizePlatformName("PlayStation 2")).toBe("PS2");
    expect(normalizePlatformName("Super Nintendo Entertainment System")).toBe("SNES");
    expect(normalizePlatformName("Nintendo Switch 2")).toBe("Nintendo Switch 2");
    expect(normalizePlatformName("Xbox Series X|S")).toBe("Xbox Series X|S");
    expect(normalizePlatformName("PlayStation Vita")).toBe("PS Vita");
    expect(normalizePlatformName("Playdate")).toBe("Playdate");
    expect(normalizePlatformName("  Dreamcast  ")).toBe("Dreamcast");
  });

  it("computes deterministic cover gradients from title/id seed", () => {
    const a = getDeterministicCoverGradient("Chrono Trigger");
    const b = getDeterministicCoverGradient("  chrono trigger ");
    expect(a).toEqual(b);
    expect(a.bg).toContain("linear-gradient");
    expect(a.accent).toMatch(/^#[0-9A-Fa-f]{6}$/);
  });

  it("sanitizes image IDs and extracts image IDs from IGDB URLs", () => {
    expect(igdbImageUrl("co4jni", "cover_big_2x")).toBe(
      "https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co4jni.jpg",
    );
    expect(igdbCoverUrl("co4jni", "cover_small")).toBe(
      "https://images.igdb.com/igdb/image/upload/t_cover_small/co4jni.jpg",
    );
    expect(igdbScreenshotUrl("../evil?x=1", "screenshot_huge")).toBe(
      "https://images.igdb.com/igdb/image/upload/t_screenshot_huge/evilx1.jpg",
    );
    expect(
      extractIgdbImageId("https://images.igdb.com/igdb/image/upload/t_cover_big/co4jni.jpg"),
    ).toBe("co4jni");
    expect(extractIgdbImageId("https://example.com/custom.png")).toBeNull();
  });

  it("returns typed errors instead of swallowing 401/429/502 on search", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Faça login." }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    const authRes = await searchGamesResult("Elden Ring");
    expect(authRes.ok).toBe(false);
    if (!authRes.ok) {
      expect(authRes.errorKind).toBe("auth_required");
    }

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Rate limited" }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "3" },
      }),
    );

    const rateRes = await searchGamesResult("Chrono");
    expect(rateRes.ok).toBe(false);
    if (!rateRes.ok) {
      expect(rateRes.errorKind).toBe("rate_limited");
      expect(rateRes.retryAfterMs).toBe(3000);
    }

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Upstream fail" }), {
        status: 502,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(searchGames("Zelda")).rejects.toThrow(IgdbServiceError);
  });

  it("caches search queries and details via GET in client LRU cache", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("action=search")) {
        return new Response(
          JSON.stringify({
            action: "search",
            results: [{ id: 1, name: "Hades", gameType: "Jogo Base", platforms: ["PC"] }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          action: "details",
          game: {
            id: 1,
            name: "Hades",
            coverImageId: "co1",
            timeToBeat: { hastily: 18, normally: 24, completely: 90 },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const s1 = await searchGames("Hades");
    const s2 = await searchGames("  hades ");
    expect(s1).toHaveLength(1);
    expect(s2).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const d1 = await fetchGameDetails(1);
    const d2 = await fetchGameDetails(1);
    expect(d1.ok).toBe(true);
    expect(d2.ok).toBe(true);
    if (d1.ok) {
      expect(d1.data?.timeToBeat?.normally).toBe(24);
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sends POST batchRefresh with deduplicated igdbIds", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          action: "batchRefresh",
          games: [{ id: 10, name: "Game A", platforms: ["PC (Microsoft Windows)"] }],
          notFoundIds: [999],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const res = await batchRefreshGames([10, 10, 999]);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.games).toHaveLength(1);
      expect(res.data.games[0].platforms).toEqual(["PC"]);
      expect(res.data.notFoundIds).toEqual([999]);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      action: "batchRefresh",
      igdbIds: [10, 999],
    });
  });

  it("caches monthly releases and avoids duplicate fetches", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          action: "releases",
          releases: [
            {
              id: 10,
              name: "Test Game",
              cover_url: "https://images.igdb.com/igdb/image/upload/t_cover_big/co123.jpg",
              first_release_date: 1741000000,
              releaseDate: "2025-03-03",
              platforms: ["PC (Microsoft Windows)"],
              genres: ["RPG"],
              developer: "Studio",
              summary: null,
              rating: 85,
              hypes: 120,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const first = await fetchReleases(2025, 2);
    const second = await fetchReleases(2025, 2);
    expect(first.configured).toBe(true);
    expect(first.releases).toHaveLength(1);
    expect(first.releases[0].platforms).toEqual(["PC"]);
    expect(first.releases[0].coverImageId).toBe("co123");
    expect(second.releases).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("handles unconfigured IGDB server (503) and status probe cleanly", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Not configured" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    );

    const rel = await fetchReleases(2025, 5);
    expect(rel.configured).toBe(false);
    expect(rel.errorKind).toBe("not_configured");
    expect(rel.releases).toEqual([]);

    const status = await checkStatus(true);
    expect(status).toBe(false);
  });

  it("handles 401 unauthorized on fetchReleases with requiresAuth and errorKind", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    const rel = await fetchReleases(2025, 6);
    expect(rel.configured).toBe(true);
    expect(rel.requiresAuth).toBe(true);
    expect(rel.errorKind).toBe("auth_required");
    expect(rel.releases).toEqual([]);
    expect(rel.error).toContain("Faça login");
  });

  it("aborts superseded requests with createAbortableController", () => {
    const runner = createAbortableController();
    const s1 = runner.next();
    expect(s1.aborted).toBe(false);
    const s2 = runner.next();
    expect(s1.aborted).toBe(true);
    expect(s2.aborted).toBe(false);
    runner.abort();
    expect(s2.aborted).toBe(true);
  });

  it("returns empty array for short queries without fetching", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const res = await searchGames("a");
    expect(res).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("netlify/functions/igdb.mts proxy handler", () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    process.env.NETLIFY_DEV = "true";
    process.env.TWITCH_CLIENT_ID = "test-client";
    process.env.TWITCH_CLIENT_SECRET = "test-secret";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...prevEnv };
  });

  it("supports GET with Netlify-CDN-Cache-Control and preserves DLC/Remake gameType on search", async () => {
    const { default: handler } = await import("../netlify/functions/igdb.mts");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("id.twitch.tv/oauth2/token")) {
        return new Response(JSON.stringify({ access_token: "tok-1", expires_in: 3600 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      expect(String(init?.body)).not.toContain("parent_game = null");
      expect(String(init?.body)).not.toContain("screenshots.image_id");
      return new Response(
        JSON.stringify([
          {
            id: 119133,
            name: "Elden Ring",
            game_type: { id: 0, type: "Main Game" },
            cover: { image_id: "co4jni" },
            first_release_date: 1645747200,
            platforms: [{ name: "PC (Microsoft Windows)" }, { name: "PlayStation 5" }],
          },
          {
            id: 242408,
            name: "Elden Ring: Shadow of the Erdtree",
            game_type: { id: 2, type: "Expansion" },
            cover: { image_id: "co7xyz" },
            first_release_date: 1718928000,
            platforms: [{ name: "PC (Microsoft Windows)" }],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const req = new Request("https://example.test/api/igdb?action=search&query=Elden%20Ring&limit=10", {
      method: "GET",
    });
    const res = await handler(req, { deploy: { context: "dev" } } as never);
    expect(res.status).toBe(200);
    expect(res.headers.get("netlify-cdn-cache-control")).toContain("s-maxage=1800");
    expect(res.headers.get("vary")).toContain("Authorization");
    const body = (await res.json()) as { action: string; results: Array<{ gameType: string; releaseDate: string; coverImageId: string }> };
    expect(body.action).toBe("search");
    expect(body.results).toHaveLength(2);
    expect(body.results[0].gameType).toBe("Jogo Base");
    expect(body.results[0].coverImageId).toBe("co4jni");
    expect(body.results[0].releaseDate).toBe("2022-02-25");
    expect(body.results[1].gameType).toBe("Expansão");
    expect(fetchMock).toHaveBeenCalled();
  });

  it("retries Twitch OAuth token on 401 and returns rich multiquery details with timeToBeat", async () => {
    const { default: handler } = await import("../netlify/functions/igdb.mts");
    let tokenCalls = 0;
    let igdbCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("id.twitch.tv/oauth2/token")) {
        tokenCalls++;
        return new Response(
          JSON.stringify({ access_token: `tok-fresh-${tokenCalls}`, expires_in: 3600 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      igdbCalls++;
      if (igdbCalls === 1) {
        return new Response("Unauthorized", { status: 401 });
      }
      return new Response(
        JSON.stringify([
          {
            name: "game",
            result: [
              {
                id: 555,
                name: "Chrono Trigger",
                game_type: { id: 0, type: "Main Game" },
                cover: { image_id: "coct1" },
                artworks: [{ image_id: "arct1", width: 1920, height: 1080, artwork_type: { id: 1, name: "Artwork" } }],
                screenshots: [{ image_id: "scct1" }],
                platforms: [
                  { name: "Super Nintendo Entertainment System" },
                  { name: "Nintendo DS" },
                  { name: "PC (Microsoft Windows)" },
                ],
                websites: [{ url: "https://store.steampowered.com/app/613830", type: { id: 13, type: "steam" } }],
                videos: [{ video_id: "abc123" }],
              },
            ],
          },
          {
            name: "ttb",
            result: [{ game_id: 555, hastily: 72000, normally: 90000, completely: 144000 }],
          },
          {
            name: "releases",
            result: [
              { date: 794880000, human: "Mar 11, 1995", platform: { name: "Super Nintendo Entertainment System" } },
            ],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const req = new Request("https://example.test/api/igdb?action=details&igdbId=555", {
      method: "GET",
    });
    const res = await handler(req, { deploy: { context: "dev" } } as never);
    expect(res.status).toBe(200);
    expect(res.headers.get("netlify-cdn-cache-control")).toContain("s-maxage=43200");
    expect(igdbCalls).toBe(2);
    const body = (await res.json()) as {
      action: string;
      game: {
        coverImageId: string;
        artworkImageIds: string[];
        platforms: string[];
        timeToBeat: { hastily: number; normally: number; completely: number };
        websites: Array<{ label: string }>;
        youtubeVideoIds: string[];
        platformReleases: Array<{ platform: string; human: string }>;
      };
    };
    expect(body.game.coverImageId).toBe("coct1");
    expect(body.game.artworkImageIds).toEqual(["arct1"]);
    expect(body.game.platforms).toEqual(["SNES", "Nintendo DS", "PC"]);
    expect(body.game.timeToBeat).toEqual({ hastily: 20, normally: 25, completely: 40 });
    expect(body.game.websites[0].label).toBe("Steam");
    expect(body.game.youtubeVideoIds).toEqual(["abc123"]);
    expect(body.game.platformReleases[0]).toMatchObject({ platform: "SNES", human: "Mar 11, 1995" });
  });

  it("enforces strict banner artwork allowlist (rejects logos 5/6/7, White Logo, 4.4:1 wordmarks, alpha, small/missing dims, square/vertical) and ranks scenic 16:9 + artworkSchemaVersion=3", async () => {
    const { selectBannerArtworkIds } = await import("../netlify/functions/igdb.mts");

    const filtered = selectBannerArtworkIds([
      { image_id: "ar_logo_alpha", width: 1920, height: 1080, alpha_channel: true, artwork_type: 1 },
      { image_id: "ar_white_logo_id5", width: 1920, height: 1080, alpha_channel: false, artwork_type: 5 },
      { image_id: "ar_black_logo_id6", width: 1920, height: 1080, alpha_channel: false, artwork_type: 6 },
      { image_id: "ar_colored_logo_id7", width: 1920, height: 1080, alpha_channel: false, artwork_type: 7 },
      { image_id: "ar_white_logo_name", width: 1920, height: 1080, artwork_type: { id: 99, name: "White Logo" } },
      { image_id: "ar_icon_name", width: 1920, height: 1080, artwork_type: { id: 99, name: "Game Icon" } },
      { image_id: "ar_cover_name", width: 1920, height: 1080, artwork_type: { id: 99, name: "Box Cover" } },
      { image_id: "ar_gow_wordmark_4_4", width: 2200, height: 500, alpha_channel: false, artwork_type: 2 },
      { image_id: "ar_missing_dims", alpha_channel: false, artwork_type: 1 },
      { image_id: "ar_too_small", width: 500, height: 281, alpha_channel: false, artwork_type: 1 },
      { image_id: "ar_vertical", width: 800, height: 1200, alpha_channel: false, artwork_type: 2 },
      { image_id: "ar_square", width: 1000, height: 1000, alpha_channel: false, artwork_type: 2 },
      { image_id: "ar_tier2_keyart_logo", width: 1920, height: 1080, alpha_channel: false, artwork_type: 4 },
      { image_id: "ar_tier1_4_3", width: 1600, height: 1200, alpha_channel: false, artwork_type: { id: 2, name: "Concept art" } },
      { image_id: "ar_tier1_hd_16_9", width: 1280, height: 720, alpha_channel: false, artwork_type: 2 },
      { image_id: "ar_tier1_4k_16_9", width: 3840, height: 2160, alpha_channel: false, artwork_type: { id: 1, name: "Artwork" } },
    ]);

    expect(filtered).toEqual([
      "ar_tier1_4k_16_9",
      "ar_tier1_hd_16_9",
      "ar_tier1_4_3",
      "ar_tier2_keyart_logo",
    ]);

    const norm = normalizeIgdbGame({
      id: 119133,
      name: "God of War",
      artworkImageIds: filtered,
      artworkSchemaVersion: 3,
    });
    expect(norm?.artworkImageIds).toEqual([
      "ar_tier1_4k_16_9",
      "ar_tier1_hd_16_9",
      "ar_tier1_4_3",
      "ar_tier2_keyart_logo",
    ]);
    expect(norm?.artworkSchemaVersion).toBe(3);
  });

  it("detects PNG, JPEG, and WebP magic bytes and rejects forged payloads in media handler", async () => {
    const { detectImageMimeFromMagicBytes } = await import("../netlify/functions/media.mts");

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    const fakeSvg = new TextEncoder().encode("<svg onload=alert(1)></svg>");

    expect(detectImageMimeFromMagicBytes(png)).toBe("image/png");
    expect(detectImageMimeFromMagicBytes(jpg)).toBe("image/jpeg");
    expect(detectImageMimeFromMagicBytes(webp)).toBe("image/webp");
    expect(detectImageMimeFromMagicBytes(fakeSvg)).toBeNull();
  });
});
