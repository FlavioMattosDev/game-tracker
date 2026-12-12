import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "../src/config/constants";
import { storage } from "../src/services/storage";
import type { Game } from "../src/types/models";

const baseMeta = {
  seeded: false,
  annualGoal: 0,
  annualGoalYear: 2026,
  theme: "dark" as const,
  migratedFromLocalAt: null,
};

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
    key: (idx: number) => Array.from(map.keys())[idx] ?? null,
  };
}

describe("storage bootstrap, sync resilience & cleanup", () => {
  beforeEach(() => {
    storage.clearLocalCacheOnLogout();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    storage.clearLocalCacheOnLogout();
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
    expect(snap.tags).toEqual(["rpg", "meu-favorito"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("starts local fallback mode empty and records lastError when API is unavailable", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("Offline"));

    const snap = await storage.bootstrap();
    expect(snap.mode).toBe("local");
    expect(snap.games).toEqual([]);
    expect(snap.tags).toEqual([]);
    expect(snap.lists).toEqual([]);
    expect(storage.getSyncState().lastError).toBe("Offline");
  });

  it("sends explicit nulls on cloud PATCH and clears optional fields locally", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            user: { id: "u1", email: "u@example.com" },
            games: [
              {
                id: "g1",
                title: "Celeste",
                platform: "PC",
                status: "completed",
                rating: 5,
                hours: 15,
                notes: "Hard",
                tags: ["indie"],
                dateStart: "2026-01-01",
                dateEnd: "2026-01-10",
                coverUrl: "https://example.com/celeste.jpg",
                createdAt: 1700000000000,
              },
            ],
            tags: ["indie"],
            lists: [],
            meta: baseMeta,
            igdbConfigured: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            game: {
              id: "g1",
              title: "Celeste",
              platform: "PC",
              status: "completed",
              rating: 5,
              hours: 15,
              notes: "",
              createdAt: 1700000000000,
              version: 2,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    await storage.bootstrap();
    await storage.updateGame("g1", {
      notes: null,
      tags: [],
      dateStart: null,
      dateEnd: null,
      coverUrl: null,
      igdb: null,
    });

    const patchBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(patchBody).toMatchObject({
      notes: null,
      tags: [],
      dateStart: null,
      dateEnd: null,
      coverUrl: null,
      igdb: null,
    });
  });

  it("queues transient cloud 503 mutations and flushes them before background reconcile", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      // 1. bootstrap enters cloud mode
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            user: { id: "u1", email: "u@example.com" },
            games: [
              {
                id: "g1",
                title: "Hades",
                platform: "PC",
                status: "playing",
                rating: 4,
                hours: 10,
                notes: "",
                createdAt: 1700000000000,
                version: 1,
              },
            ],
            tags: [],
            lists: [],
            meta: baseMeta,
            igdbConfigured: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      // 2. PATCH fails transiently with 503 -> queued
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Service Unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      )
      // 3. Reconcile flushes queued PATCH successfully
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            game: {
              id: "g1",
              title: "Hades",
              platform: "PC",
              status: "playing",
              rating: 4,
              hours: 15,
              notes: "",
              createdAt: 1700000000000,
              version: 2,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      // 4. Reconcile pulls fresh bootstrap after flush
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            user: { id: "u1", email: "u@example.com" },
            games: [
              {
                id: "g1",
                title: "Hades",
                platform: "PC",
                status: "playing",
                rating: 4,
                hours: 15,
                notes: "",
                createdAt: 1700000000000,
                version: 2,
              },
            ],
            tags: [],
            lists: [],
            meta: baseMeta,
            igdbConfigured: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    await storage.bootstrap();
    const optimistic = await storage.updateGame("g1", { hours: 15 });
    expect(optimistic.hours).toBe(15);
    expect(storage.getPendingRetryCount()).toBe(1);

    const reconciled = await storage.reconcileFromCloud();
    expect(reconciled).not.toBeNull();
    expect(reconciled?.games[0].hours).toBe(15);
    expect(storage.getPendingRetryCount()).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("detects unauthenticated local CACHE_V2 games on cloud login and wipes cache on logout", async () => {
    const mem = createMemoryStorage();
    vi.stubGlobal("window", { localStorage: mem });

    // User creates a game locally while logged out
    mem.setItem(
      STORAGE_KEYS.CACHE_V2,
      JSON.stringify({
        games: [
          {
            id: "local-1",
            title: "Hollow Knight",
            platform: "PC",
            status: "playing",
            rating: 5,
            hours: 20,
            notes: "",
            createdAt: 1700000000000,
          },
        ],
        tags: ["metroidvania"],
        lists: [],
        meta: baseMeta,
        savedAt: Date.now(),
        ownerUserId: null,
      }),
    );

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          user: { id: "u-new", email: "new@example.com" },
          games: [],
          tags: [],
          lists: [],
          meta: baseMeta,
          igdbConfigured: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    await storage.bootstrap();
    const detected = storage.detectLegacyLocalData(baseMeta);
    expect(detected).not.toBeNull();
    expect(detected?.games.map((g) => g.title)).toEqual(["Hollow Knight"]);
    expect(detected?.source).toBe("v2");

    // Logout must wipe CACHE_V2 and LOCAL_META so private data does not leak
    storage.clearLocalCacheOnLogout();
    expect(mem.getItem(STORAGE_KEYS.CACHE_V2)).toBeNull();
    expect(mem.getItem(STORAGE_KEYS.LOCAL_META)).toBeNull();

    vi.unstubAllGlobals();
  });
});
