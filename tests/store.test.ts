import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getGameTotalHours, parseHashRoute, store } from "../src/state/store";
import { storage } from "../src/services/storage";
import type { Game, GameList } from "../src/types/models";
import { todayIso } from "../src/utils/dates";

const sampleGames: Game[] = [
  {
    id: "g1",
    title: "Elden Ring",
    platform: "PC",
    status: "completed",
    rating: 5,
    hours: 90,
    colorIdx: 0,
    notes: "GOTY",
    tags: ["Ação", "soulslike"],
    dateStart: "2024-12-01",
    dateEnd: "2025-01-01",
    igdb: {
      id: 119133,
      name: "Elden Ring",
      cover_url: "https://images.igdb.com/elden.jpg",
      summary: null,
      genres: ["RPG", "Adventure"],
      rating: 95,
      year: 2022,
      developer: "FromSoftware",
      platforms: ["PC", "PS5"],
      screenshots: [],
    },
    createdAt: 1700000001000,
  },
  {
    id: "g2",
    title: "Hollow Knight: Silksong",
    platform: "Nintendo Switch",
    status: "wishlist",
    rating: 0,
    hours: 0,
    colorIdx: 2,
    notes: "Soon",
    tags: ["metroidvania"],
    createdAt: 1700000002000,
  },
  {
    id: "g3",
    title: "Cyberpunk 2077",
    platform: "PC",
    status: "dropped",
    rating: 3,
    hours: 25,
    colorIdx: 1,
    notes: "Phantom Liberty",
    tags: ["rpg", "favorito"],
    dateEnd: "2025-06-15", // dropped with dateEnd -> must NOT count as completed!
    createdAt: 1700000003000,
  },
  {
    id: "g4",
    title: "God of War",
    platform: "PS5",
    status: "completed",
    rating: 5,
    hours: 30,
    colorIdx: 3,
    notes: "",
    dateEnd: "2025-03-10",
    playthroughs: [
      {
        id: "pt-gow-2026",
        platform: "PC",
        status: "completed",
        hours: 20,
        dateStart: "2026-01-05",
        dateEnd: "2026-01-20",
        notes: "New Game+",
        createdAt: "2026-01-05T10:00:00.000Z",
      },
    ],
    createdAt: 1700000004000,
  },
  {
    id: "g5",
    title: "Hades",
    platform: "PC",
    status: "paused",
    rating: 4,
    hours: 15,
    notes: "",
    tags: ["favorito"],
    createdAt: 1700000005000,
  },
];

describe("GameVault store", () => {
  beforeEach(() => {
    storage.clearLocalCacheOnLogout();
    store._setStateForTesting({
      games: sampleGames.map((g) => ({
        ...g,
        tags: g.tags ? [...g.tags] : undefined,
        playthroughs: g.playthroughs ? g.playthroughs.map((p) => ({ ...p })) : undefined,
      })),
      tags: ["Ação", "soulslike", "metroidvania", "rpg", "favorito"],
      lists: [],
      meta: {
        seeded: true,
        annualGoal: 4,
        annualGoalYear: 2025,
        theme: "dark",
        migratedFromLocalAt: null,
      },
      route: "library",
      currentListId: null,
      routeSearch: {
        library: "",
        lists: "",
        stats: "",
        calendar: "",
        passport: "",
      },
      selectedStatsYear: null,
      filters: {
        status: "all",
        search: "",
        platform: "",
        minRating: 0,
        tag: null,
        genre: null,
        year: null,
        sort: "recent",
        viewMode: "grid",
      },
      hasUndoDelete: false,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("filters separately by personal tag AND IGDB genre simultaneously, plus UTC-safe completed year", () => {
    store.setPlatformFilter("PC");
    // g4 also matches PC via its playthrough!
    expect(store.getFilteredGames().map((g) => g.id)).toEqual(["g5", "g4", "g3", "g1"]);

    store.setMinRatingFilter(5);
    expect(store.getFilteredGames().map((g) => g.id)).toEqual(["g4", "g1"]);

    store.clearFilters();
    // Personal tag "acao" + IGDB genre "RPG" simultaneously
    store.toggleTagFilter("acao");
    store.toggleGenreFilter("RPG");
    expect(store.getFilteredGames().map((g) => g.id)).toEqual(["g1"]);
    expect(store.activeFilterCount()).toBe(2);

    // Personal tag "rpg" should match g3 (tag), NOT g1 (only IGDB genre)
    store.clearFilters();
    store.toggleTagFilter("rpg");
    expect(store.getFilteredGames().map((g) => g.id)).toEqual(["g3"]);

    // Completed year 2025: g1 + g4 count; g3 (dropped with dateEnd 2025-06-15) MUST NOT count
    store.clearFilters();
    store.toggleYearFilter(2025);
    expect(store.getFilteredGames().map((g) => g.id)).toEqual(["g4", "g1"]);
    expect(store.activeFilterCount()).toBe(1);

    // Completed year 2026: g4 matches via completed playthrough!
    store.clearFilters();
    store.toggleYearFilter(2026);
    expect(store.getFilteredGames().map((g) => g.id)).toEqual(["g4"]);

    store.clearFilters();
    expect(store.activeFilterCount()).toBe(0);
  });

  it("separates IGDB genres from personal tags and counts only completed runs/playthroughs in Stats", () => {
    const stats = store.getStatsSnapshot();
    expect(stats.totalGames).toBe(5);
    expect(stats.completedCount).toBe(2);
    // 90 + 0 + 25 + (30 + 20 playthrough) + 15 = 180
    expect(stats.totalHours).toBe(180);

    // Top genre is strictly IGDB (g1 has RPG & Adventure; g3's personal tag "rpg" does NOT pollute genreCounts!)
    expect(stats.genreCounts.map((g) => g.genre)).toEqual(["Adventure", "RPG"]);
    expect(stats.genreCounts.find((g) => g.genre === "RPG")?.count).toBe(1);
    expect(stats.topTag).toBe("favorito"); // g3 + g5
    expect(stats.tagCounts[0]).toEqual({ tag: "favorito", count: 2 });

    // Annual goal 2025: strictly g1 + g4 (ignores dropped g3!)
    expect(stats.annualGoal).toEqual({
      target: 4,
      year: 2025,
      completed: 2,
      percent: 50,
    });
    expect(stats.completedByYear).toEqual([
      { year: 2025, count: 2, titles: ["Elden Ring", "God of War"] },
      { year: 2026, count: 1, titles: ["God of War (Replay)"] },
    ]);

    // Switching selectedStatsYear switches annual goal breakdown to 2026
    store.setSelectedStatsYear(2026);
    const stats2026 = store.getStatsSnapshot();
    expect(stats2026.annualGoal.year).toBe(2026);
    expect(stats2026.annualGoal.completed).toBe(1);
    expect(stats2026.availableGoalYears).toContain(2025);
    expect(stats2026.availableGoalYears).toContain(2026);
  });

  it("returns dynamic platforms ordered by frequency across games and playthroughs", () => {
    const plats = store.getAvailablePlatforms();
    expect(plats[0]).toBe("PC"); // g1, g3, g5 + g4 playthrough = 4
    expect(plats).toContain("PS5");
    expect(plats).toContain("Nintendo Switch");
  });

  it("isolates search per route so navigating between library, lists and calendar does not leak search", () => {
    store.setSearch("elden");
    expect(store.getRouteSearch("library")).toBe("elden");
    expect(store.getState().filters.search).toBe("elden");

    store.navigate("lists");
    expect(store.getState().filters.search).toBe("");
    store.setSearch("top rpg");
    expect(store.getRouteSearch("lists")).toBe("top rpg");

    store.navigate("calendar");
    expect(store.getState().filters.search).toBe("");

    store.navigate("library");
    expect(store.getState().filters.search).toBe("elden");
  });

  it("auto-fills dateStart when transitioning to playing and dateEnd when transitioning to completed", async () => {
    const createSpy = vi
      .spyOn(storage, "createGame")
      .mockImplementation(async (g) => ({ ...g, id: g.id || "new-id", createdAt: Date.now() }));
    const updateSpy = vi
      .spyOn(storage, "updateGame")
      .mockImplementation(async (id, patch) => {
        const cur = store.getState().games.find((g) => g.id === id)!;
        return { ...cur, ...(patch as Partial<Game>) };
      });

    const today = todayIso();

    const added = await store.addGame({
      title: "Hollow Knight",
      platform: "PC",
      status: "playing",
      rating: 0,
      hours: 0,
      notes: "",
    });
    expect(added.dateStart).toBe(today);
    expect(added.dateEnd).toBeUndefined();

    const finished = await store.quickSetStatus(added.id, "completed");
    expect(finished.dateEnd).toBe(today);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it("manages playthroughs (add, update, delete) and aggregates total hours", async () => {
    vi.spyOn(storage, "updateGame").mockImplementation(async (id, patch) => {
      const cur = store.getState().games.find((g) => g.id === id)!;
      return {
        ...cur,
        playthroughs:
          patch.playthroughs === null
            ? undefined
            : patch.playthroughs ?? cur.playthroughs,
      };
    });

    const updated = await store.addPlaythrough("g1", {
      platform: "PS5",
      status: "completed",
      hours: 40,
      notes: "DLC run",
    });
    expect(updated.playthroughs).toHaveLength(1);
    expect(updated.playthroughs?.[0].dateEnd).toBe(todayIso());
    expect(getGameTotalHours(updated)).toBe(130);

    const ptId = updated.playthroughs![0].id;
    const edited = await store.updatePlaythrough("g1", ptId, { hours: 55 });
    expect(getGameTotalHours(edited)).toBe(145);

    const cleared = await store.deletePlaythrough("g1", ptId);
    expect(cleared.playthroughs).toBeUndefined();
    expect(getGameTotalHours(cleared)).toBe(90);
  });

  it("cascades deleteTag to remove deleted tag from all games", async () => {
    vi.spyOn(storage, "deleteTag").mockResolvedValue([
      "Ação",
      "soulslike",
      "metroidvania",
      "rpg",
    ]);

    await store.deleteTag("favorito");
    expect(store.getState().tags).not.toContain("favorito");
    expect(store.getState().games.find((g) => g.id === "g3")?.tags).toEqual(["rpg"]);
    expect(store.getState().games.find((g) => g.id === "g5")?.tags).toBeUndefined();
  });

  it("cleans orphan list entries on deleteGame and restores both game and list entries on undo", () => {
    vi.useFakeTimers();
    const list: GameList = {
      id: "l1",
      name: "Backlog",
      description: "",
      color: "#10B981",
      entries: [
        { entryKey: "game:g2", source: "library", gameId: "g2", title: "Silksong" },
      ],
      createdAt: 1000,
    };
    store._setStateForTesting({ lists: [list] });

    const removed = store.deleteGame("g2", 5000);
    expect(removed?.id).toBe("g2");
    expect(store.getState().games.some((g) => g.id === "g2")).toBe(false);
    expect(store.getState().lists[0].entries).toHaveLength(0);
    expect(store.getState().hasUndoDelete).toBe(true);

    // Pause prevents commit while hovering toast
    store.pausePendingDelete();
    vi.advanceTimersByTime(10_000);
    expect(store.getState().hasUndoDelete).toBe(true);

    // Undo restores both game and list entry
    const restored = store.undoDeleteGame();
    expect(restored?.id).toBe("g2");
    expect(store.getState().games.some((g) => g.id === "g2")).toBe(true);
    expect(store.getState().lists[0].entries).toHaveLength(1);
    expect(store.getState().hasUndoDelete).toBe(false);
  });

  it("prevents duplicate entries across library/IGDB sources in lists and finds games by igdbId", () => {
    expect(store.findGameByIgdbId(119133)?.id).toBe("g1");
    expect(store.findGameByIgdbId(999999)).toBeUndefined();

    const list: GameList = {
      id: "l1",
      name: "Co-op & RPG",
      description: "",
      color: "#10B981",
      entries: [
        { entryKey: "game:g1", source: "library", gameId: "g1", igdbId: 119133, title: "Elden Ring" },
        { entryKey: "game:g2", source: "library", gameId: "g2", title: "Silksong" },
      ],
      createdAt: 1000,
    };
    store._setStateForTesting({ lists: [list] });

    // Recognizes membership by igdbId even when stored as game:g1
    expect(store.isGameInList("l1", undefined, 119133)).toBe(true);
    expect(store.isGameInList("l1", "g1", 119133)).toBe(true);
    expect(store.isGameInList("l1", "g3")).toBe(false);
    expect(store.getListsForGame("g1", 119133)).toHaveLength(1);
  });

  it("refreshes IGDB metadata in batch without overwriting personal fields", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          action: "batchRefresh",
          games: [
            {
              id: 119133,
              name: "Elden Ring",
              coverImageId: "co4jni",
              cover_url: "https://images.igdb.com/igdb/image/upload/t_cover_big/co4jni.jpg",
              summary: "Updated IGDB summary",
              genres: ["RPG", "Adventure"],
              rating: 96,
              year: 2022,
              developer: "FromSoftware",
              platforms: ["PC", "PS5", "PS4"],
              screenshots: ["sc1"],
              timeToBeat: { hastily: 45, normally: 60, completely: 135 },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.spyOn(storage, "updateGame").mockImplementation(async (id, patch) => {
      const cur = store.getState().games.find((g) => g.id === id)!;
      return { ...cur, igdb: patch.igdb ?? cur.igdb };
    });

    const summary = await store.refreshLibraryIgdbMetadata();
    expect(summary).toEqual({ requested: 1, updated: 1, failed: 0 });
    const g1 = store.getState().games.find((g) => g.id === "g1")!;
    // Personal data untouched
    expect(g1.notes).toBe("GOTY");
    expect(g1.hours).toBe(90);
    expect(g1.rating).toBe(5);
    expect(g1.tags).toEqual(["Ação", "soulslike"]);
    // IGDB metadata updated
    expect(g1.igdb?.summary).toBe("Updated IGDB summary");
  });

  it("sorts Passport recent games safely and picks backlog games in pickPlayNext", () => {
    const pp = store.getPassportSnapshot();
    expect(pp.recentGames[0].id).toBe("g4"); // 2026-01-20 playthrough > 2025-01-01
    expect(pp.recentGames[1].id).toBe("g1");
    expect(pp.completed).toBe(2);

    const picked = store.pickPlayNext();
    expect(picked).not.toBeNull();
    expect(["wishlist", "paused"]).toContain(picked?.status);

    const pcPicked = store.pickPlayNext({ platform: "PC" });
    expect(pcPicked?.id).toBe("g5");
  });

  it("parses hash routes cleanly", () => {
    expect(parseHashRoute("#passport")).toEqual({
      route: "passport",
      listId: null,
    });
    expect(parseHashRoute("#lists/abc")).toEqual({
      route: "lists",
      listId: "abc",
    });

    store.navigate("stats");
    expect(store.getState().route).toBe("stats");
    expect(store.getState().currentListId).toBeNull();
  });
});
