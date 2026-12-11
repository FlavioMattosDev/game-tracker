import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkStatus,
  clearIgdbCaches,
  createAbortableController,
  fetchReleases,
  igdbCoverUrl,
  igdbScreenshotUrl,
  normalizeIgdbGame,
  searchGames,
} from "../src/services/igdb";

describe("igdb service", () => {
  beforeEach(() => {
    clearIgdbCaches();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("normalizes raw IGDB v4 payloads consistently", () => {
    const norm = normalizeIgdbGame({
      id: 119133,
      name: "Elden Ring",
      cover: { image_id: "co4jni" },
      summary: "Rise, Tarnished.",
      genres: [{ name: "Role-playing (RPG)" }, { name: "Adventure" }],
      rating: 94.7,
      first_release_date: 1645747200, // 2022-02-25 UTC
      involved_companies: [
        { developer: false, company: { name: "Bandai Namco" } },
        { developer: true, company: { name: "FromSoftware" } },
      ],
      platforms: [
        { name: "PC (Microsoft Windows)" },
        { name: "PlayStation 5" },
      ],
      screenshots: [{ image_id: "sc1" }, { image_id: "sc2" }],
    });

    expect(norm).toEqual({
      id: 119133,
      name: "Elden Ring",
      cover_url: "https://images.igdb.com/igdb/image/upload/t_cover_big/co4jni.jpg",
      summary: "Rise, Tarnished.",
      genres: ["Role-playing (RPG)", "Adventure"],
      rating: 95,
      year: 2022,
      developer: "FromSoftware",
      platforms: ["PC", "PS5"],
      screenshots: ["sc1", "sc2"],
    });
  });

  it("sanitizes image IDs for cover and screenshot URLs", () => {
    expect(igdbCoverUrl("co4jni", "cover_small")).toBe(
      "https://images.igdb.com/igdb/image/upload/t_cover_small/co4jni.jpg",
    );
    expect(igdbScreenshotUrl("../evil?x=1", "screenshot_huge")).toBe(
      "https://images.igdb.com/igdb/image/upload/t_screenshot_huge/evilx1.jpg",
    );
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
              cover_url: "https://images.igdb.com/a.jpg",
              first_release_date: 1741000000,
              platforms: ["PC (Microsoft Windows)"],
              genres: ["RPG"],
              developer: "Studio",
              summary: null,
              rating: 85,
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
    expect(rel.releases).toEqual([]);

    const status = await checkStatus(true);
    expect(status).toBe(false);
  });

  it("handles 401 unauthorized on fetchReleases with requiresAuth flag", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    const rel = await fetchReleases(2025, 6);
    expect(rel.configured).toBe(true);
    expect(rel.requiresAuth).toBe(true);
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
