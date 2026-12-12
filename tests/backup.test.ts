import { describe, expect, it } from "vitest";
import {
  applyBackupToDataset,
  buildBackupPayload,
  parseAndValidateBackup,
  sanitizeGame,
  sanitizeList,
} from "../src/services/backup";
import type { Game, GameList, UserMeta } from "../src/types/models";

const baseMeta: UserMeta = {
  seeded: true,
  annualGoal: 12,
  annualGoalYear: 2026,
  theme: "dark",
  migratedFromLocalAt: null,
};

describe("backup service", () => {
  it("parses and sanitizes legacy V1 backups including V1 list entries", () => {
    const raw = JSON.stringify({
      version: 1,
      exportedAt: "2025-05-01T12:00:00.000Z",
      games: [
        {
          id: "g1",
          title: "Elden Ring",
          platform: "PC",
          status: "completed",
          rating: 99,
          hours: -10,
          colorIdx: -3,
          notes: "Great",
          tags: ["Ação", "acao", "Soulslike"],
          dateStart: "2025-02-01",
          dateEnd: "2025-01-01", // inverted -> cleared
          coverUrl: "javascript:alert(1)", // unsafe -> stripped
          createdAt: 1700000000000,
        },
        {
          // malformed: missing title -> skipped instead of crashing
          id: "bad",
          status: "invalid_status",
        },
      ],
      tags: ["Ação", "acao", "Indie"],
      lists: [
        {
          id: "l1",
          name: "Top RPGs",
          color: "not-a-color",
          entries: [
            {
              igdbId: 119133,
              igdbData: {
                id: 119133,
                name: "Elden Ring",
                cover_url: "https://images.igdb.com/cover.jpg",
                rating: 95.4,
              },
            },
          ],
        },
      ],
    });

    const res = parseAndValidateBackup(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.stats.version).toBe(1);
    expect(res.stats.games).toBe(1);
    expect(res.stats.skippedGames).toBe(1);
    expect(res.stats.tags).toBe(2);
    expect(res.stats.lists).toBe(1);

    const g = res.payload.games[0];
    expect(g.rating).toBe(5);
    expect(g.hours).toBe(0);
    expect(g.colorIdx).toBeGreaterThanOrEqual(0);
    expect(g.dateStart).toBe("2025-02-01");
    expect(g.dateEnd).toBeUndefined();
    expect(g.coverUrl).toBeUndefined();
    expect(g.tags).toEqual(["Ação", "Soulslike"]);

    const list = res.payload.lists[0];
    expect(list.color).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(list.entries).toHaveLength(1);
    expect(list.entries[0].entryKey).toBe("igdb:119133");
    expect(list.entries[0].source).toBe("igdb");
    expect(list.entries[0].igdbData?.rating).toBe(95);
  });

  it("enforces aligned validation limits, strict https coverUrl, and sanitizes playthroughs", () => {
    const longListName = "A".repeat(75);
    const longListDesc = "B".repeat(220);
    const cleanList = sanitizeList({
      id: "l-long",
      name: longListName,
      description: longListDesc,
      color: "#10B981",
    });
    expect(cleanList?.name.length).toBe(75);
    expect(cleanList?.description.length).toBe(220);

    const longNotes = "N".repeat(8000);
    const cleanGame = sanitizeGame({
      id: "g-pt",
      title: "Hades",
      platform: "Nintendo Switch 2",
      status: "completed",
      rating: 5,
      hours: 50,
      notes: longNotes,
      coverUrl: "http://insecure.example/cover.jpg", // must be stripped (https only)
      playthroughs: [
        {
          id: "pt-1",
          platform: "PS5",
          status: "completed",
          hours: 22.5,
          dateStart: "2026-01-10",
          dateEnd: "2026-01-25",
          notes: "Replay 100%",
          createdAt: "2026-01-10T12:00:00.000Z",
        },
        {
          id: "pt-2",
          platform: "PC",
          status: "completed",
          hours: 10,
          dateStart: "2026-03-01",
          dateEnd: "2026-02-31", // invalid calendar date -> stripped
          createdAt: "2026-03-01T12:00:00.000Z",
        },
      ],
      createdAt: 1700000000000,
    });

    expect(cleanGame).not.toBeNull();
    expect(cleanGame?.notes.length).toBe(8000);
    expect(cleanGame?.coverUrl).toBeUndefined();
    expect(cleanGame?.playthroughs).toHaveLength(2);
    expect(cleanGame?.playthroughs?.[0].hours).toBe(22.5);
    expect(cleanGame?.playthroughs?.[1].dateEnd).toBeUndefined();
  });

  it("rejects invalid JSON or missing games array gracefully", () => {
    expect(parseAndValidateBackup("{bad json").ok).toBe(false);
    expect(parseAndValidateBackup(JSON.stringify({ tags: [] })).ok).toBe(false);
    expect(parseAndValidateBackup("[]").ok).toBe(false);
  });

  it("replaces empty tags[] cleanly in replace mode (fixes legacy bug)", () => {
    const current = {
      games: [
        {
          id: "g1",
          title: "Old",
          platform: "PC",
          status: "playing",
          rating: 4,
          hours: 10,
          colorIdx: 0,
          notes: "",
          createdAt: 1000,
        } satisfies Game,
      ],
      tags: ["old-tag"],
      lists: [] as GameList[],
      meta: baseMeta,
    };

    const next = applyBackupToDataset(
      current,
      { games: [], tags: [], lists: [] },
      "replace",
    );

    expect(next.games).toEqual([]);
    expect(next.tags).toEqual([]);
    expect(next.lists).toEqual([]);
    expect(next.meta.seeded).toBe(true);
  });

  it("merges games, playthroughs, tags, and dual-source list entries in merge mode", () => {
    const g1: Game = {
      id: "g1",
      title: "Hades",
      platform: "PC",
      status: "playing",
      rating: 4,
      hours: 20,
      colorIdx: 1,
      notes: "",
      tags: ["roguelike"],
      playthroughs: [
        {
          id: "pt-a",
          platform: "PC",
          status: "completed",
          hours: 15,
          dateEnd: "2024-06-01",
          createdAt: "2024-06-01T00:00:00.000Z",
        },
      ],
      createdAt: 1000,
    };
    const l1: GameList = {
      id: "l1",
      name: "Favorites",
      description: "",
      color: "#10B981",
      entries: [
        {
          entryKey: "game:g1",
          source: "library",
          gameId: "g1",
          title: "Hades",
        },
      ],
      createdAt: 1000,
    };

    const next = applyBackupToDataset(
      { games: [g1], tags: ["Roguelike"], lists: [l1], meta: baseMeta },
      {
        games: [
          {
            ...g1,
            hours: 35,
            tags: ["indie"],
            playthroughs: [
              {
                id: "pt-b",
                platform: "Nintendo Switch",
                status: "completed",
                hours: 18,
                dateEnd: "2025-07-01",
                createdAt: "2025-07-01T00:00:00.000Z",
              },
            ],
          },
          {
            id: "g2",
            title: "Celeste",
            platform: "Nintendo Switch",
            status: "completed",
            rating: 5,
            hours: 12,
            colorIdx: 2,
            notes: "",
            createdAt: 2000,
          },
        ],
        tags: ["roguelike", "Indie"],
        lists: [
          {
            ...l1,
            entries: [
              {
                entryKey: "igdb:99",
                source: "igdb",
                igdbId: 99,
                title: "Celeste",
              },
            ],
          },
        ],
      },
      "merge",
    );

    expect(next.games).toHaveLength(2);
    const mergedHades = next.games.find((g) => g.id === "g1");
    expect(mergedHades?.hours).toBe(35);
    expect(mergedHades?.tags).toEqual(["roguelike", "indie"]);
    expect(mergedHades?.playthroughs?.map((p) => p.id)).toEqual(["pt-a", "pt-b"]);
    expect(next.tags).toEqual(["Roguelike", "Indie"]);
    expect(next.lists[0].entries.map((e) => e.entryKey)).toEqual([
      "game:g1",
      "igdb:99",
    ]);
  });

  it("builds V2 payload with meta", () => {
    const payload = buildBackupPayload([], ["indie"], [], baseMeta);
    expect(payload.version).toBe(2);
    expect(payload.tags).toEqual(["indie"]);
    expect(payload.meta?.annualGoal).toBe(12);
  });
});
