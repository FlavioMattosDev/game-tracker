import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseHashRoute, store } from "../src/state/store";
import type { Game, GameList } from "../src/types/models";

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
      genres: ["RPG"],
      rating: 95,
      year: 2022,
      developer: "FromSoftware",
      platforms: ["PC"],
      screenshots: [],
    },
    createdAt: 1700000001000,
  },
  {
    id: "g2",
    title: "Hollow Knight: Silksong",
    platform: "Switch",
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
    status: "paused",
    rating: 4,
    hours: 25,
    colorIdx: 1,
    notes: "Phantom Liberty",
    tags: ["rpg"],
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
    createdAt: 1700000004000,
  },
];

describe("GameVault store", () => {
  beforeEach(() => {
    store._setStateForTesting({
      games: sampleGames.map((g) => ({ ...g })),
      tags: ["Ação", "soulslike", "metroidvania", "rpg"],
      lists: [],
      meta: {
        seeded: true,
        annualGoal: 4,
        annualGoalYear: 2025,
        theme: "dark",
        migratedFromLocalAt: null,
      },
      filters: {
        status: "all",
        search: "",
        platform: "",
        minRating: 0,
        tag: null,
        year: null,
        sort: "recent",
        viewMode: "grid",
      },
    });
  });

  it("filters by status, platform, minRating, accent-insensitive tag, and UTC-safe year", () => {
    store.setPlatformFilter("PC");
    expect(store.getFilteredGames().map((g) => g.id)).toEqual(["g3", "g1"]);

    store.setMinRatingFilter(5);
    expect(store.getFilteredGames().map((g) => g.id)).toEqual(["g1"]);

    store.clearFilters();
    store.toggleTagFilter("acao"); // matches "Ação"
    expect(store.getFilteredGames().map((g) => g.id)).toEqual(["g1"]);

    store.clearFilters();
    store.toggleYearFilter(2025); // 2025-01-01 must count in 2025!
    expect(store.getFilteredGames().map((g) => g.id)).toEqual(["g4", "g1"]);
    expect(store.activeFilterCount()).toBe(1);

    store.clearFilters();
    expect(store.activeFilterCount()).toBe(0);
  });

  it("computes unified Stats KPI + Chart genres and annual goal progress", () => {
    const stats = store.getStatsSnapshot();
    expect(stats.totalGames).toBe(4);
    expect(stats.completedCount).toBe(2);
    expect(stats.totalHours).toBe(145);
    // "RPG" appears in g1 (igdb.genres) and g3 (tags) -> top genre must be consistent
    expect(stats.topGenre?.toLowerCase()).toBe("rpg");
    expect(stats.genreCounts[0].genre).toBe(stats.topGenre);
    expect(stats.genreCounts[0].count).toBe(2);
    expect(stats.annualGoal).toEqual({
      target: 4,
      year: 2025,
      completed: 2,
      percent: 50,
    });
    expect(stats.completedByYear).toEqual([
      { year: 2025, count: 2, titles: ["Elden Ring", "God of War"] },
    ]);
  });

  it("sorts Passport recent games safely by ISO dateEnd without NaN bug", () => {
    const pp = store.getPassportSnapshot();
    // g4 (2025-03-10) must come before g1 (2025-01-01)
    expect(pp.recentGames[0].id).toBe("g4");
    expect(pp.recentGames[1].id).toBe("g1");
    expect(pp.completed).toBe(2);
  });

  it("picks from backlog (wishlist/paused) in pickPlayNext", () => {
    const picked = store.pickPlayNext();
    expect(picked).not.toBeNull();
    expect(["wishlist", "paused"]).toContain(picked?.status);

    const pcPicked = store.pickPlayNext({ platform: "PC" });
    expect(pcPicked?.id).toBe("g3");
  });

  it("supports 5-second delete undo before remote commit", () => {
    vi.useFakeTimers();
    const removed = store.deleteGame("g2", 5000);
    expect(removed?.id).toBe("g2");
    expect(store.getState().games.some((g) => g.id === "g2")).toBe(false);
    expect(store.getState().hasUndoDelete).toBe(true);

    const restored = store.undoDeleteGame();
    expect(restored?.id).toBe("g2");
    expect(store.getState().games.some((g) => g.id === "g2")).toBe(true);
    expect(store.getState().hasUndoDelete).toBe(false);
    vi.useRealTimers();
  });

  it("checks dual-source membership for library and IGDB list entries", () => {
    const list: GameList = {
      id: "l1",
      name: "Co-op & RPG",
      description: "",
      color: "#00FF94",
      entries: [
        { entryKey: "game:g2", source: "library", gameId: "g2", title: "Silksong" },
        { entryKey: "igdb:119133", source: "igdb", igdbId: 119133, title: "Elden Ring" },
      ],
      createdAt: 1000,
    };
    store._setStateForTesting({ lists: [list] });

    expect(store.isGameInList("l1", "g2")).toBe(true);
    expect(store.isGameInList("l1", "g1", 119133)).toBe(true);
    expect(store.isGameInList("l1", "g3")).toBe(false);
    expect(store.getListsForGame("g1", 119133)).toHaveLength(1);
  });

  it("parses #passport and navigates to passport route cleanly", () => {
    expect(parseHashRoute("#passport")).toEqual({
      route: "passport",
      listId: null,
    });
    expect(parseHashRoute("#/passport")).toEqual({
      route: "passport",
      listId: null,
    });
    expect(parseHashRoute("#lists/abc")).toEqual({
      route: "lists",
      listId: "abc",
    });

    store.navigate("passport");
    expect(store.getState().route).toBe("passport");
    expect(store.getState().currentListId).toBeNull();
  });
});
