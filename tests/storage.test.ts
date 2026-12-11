import { afterEach, describe, expect, it, vi } from "vitest";
import { storage } from "../src/services/storage";
import type { Game } from "../src/types/models";

const baseMeta = {
  seeded: false,
  annualGoal: 0,
  annualGoalYear: 2026,
  theme: "dark" as const,
  migratedFromLocalAt: null,
};

describe("storage bootstrap & mock cleanup", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts fresh cloud account completely empty without seeding mock games", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          user: { id: "u1", email: "user@example.com" },
          games: [],
          tags: [],
          lists: [],
          meta: baseMeta,
          igdbConfigured: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const snap = await storage.bootstrap();
    expect(snap.mode).toBe("cloud");
    expect(snap.games).toEqual([]);
    expect(snap.tags).toEqual([]);
    expect(snap.lists).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("auto-cleans previously seeded mock games and demo tags in cloud mode", async () => {
    const mockGames: Game[] = [
      {
        id: "seed-elden-ring",
        title: "Elden Ring",
        platform: "PC",
        status: "completed",
        rating: 5,
        hours: 87,
        colorIdx: 0,
        notes: "Uma obra-prima absoluta.",
        tags: ["soulslike", "favorito"],
        createdAt: 1700000000000,
      },
      {
        id: "seed-silksong",
        title: "Hollow Knight: Silksong",
        platform: "",
        status: "wishlist",
        rating: 0,
        hours: 0,
        colorIdx: 5,
        notes: "QUANDO???",
        createdAt: 1700000000001,
      },
    ];

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            user: { id: "u1", email: "user@example.com" },
            games: mockGames,
            tags: ["soulslike", "favorito", "rpg"],
            lists: [],
            meta: { ...baseMeta, seeded: true },
            igdbConfigured: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            mode: "replace",
            counts: { games: 0, tags: 0, lists: 0 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    const snap = await storage.bootstrap();
    expect(snap.games).toEqual([]);
    expect(snap.tags).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/backup/import");
    const sentBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(sentBody.mode).toBe("replace");
    expect(sentBody.games).toEqual([]);
    expect(sentBody.tags).toEqual([]);
  });

  it("preserves user-created games and their tags while removing only seeded mocks", async () => {
    const userGame: Game = {
      id: "user-custom-1",
      title: "Elden Ring",
      platform: "PS5",
      status: "playing",
      rating: 5,
      hours: 40,
      colorIdx: 1,
      notes: "Meu save real",
      tags: ["rpg", "meu-favorito"],
      createdAt: 1700000010000,
    };
    const mockGame: Game = {
      id: "seed-elden-ring",
      title: "Elden Ring",
      platform: "PC",
      status: "completed",
      rating: 5,
      hours: 87,
      colorIdx: 0,
      notes: "Uma obra-prima absoluta.",
      tags: ["soulslike", "favorito"],
      createdAt: 1700000000000,
    };

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            user: { id: "u1", email: "user@example.com" },
            games: [userGame, mockGame],
            tags: ["rpg", "meu-favorito", "soulslike", "favorito"],
            lists: [],
            meta: { ...baseMeta, seeded: true },
            igdbConfigured: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            mode: "replace",
            counts: { games: 1, tags: 2, lists: 0 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    const snap = await storage.bootstrap();
    expect(snap.games).toHaveLength(1);
    expect(snap.games[0].id).toBe("user-custom-1");
    // "rpg" kept because userGame uses it; "meu-favorito" kept; demo-only tags removed
    expect(snap.tags).toEqual(["rpg", "meu-favorito"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("starts local fallback mode completely empty when API is unavailable", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("Offline"));

    const snap = await storage.bootstrap();
    expect(snap.mode).toBe("local");
    expect(snap.games).toEqual([]);
    expect(snap.tags).toEqual([]);
    expect(snap.lists).toEqual([]);
  });
});
