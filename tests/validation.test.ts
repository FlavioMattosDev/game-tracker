import { describe, expect, it } from "vitest";
import {
  dedupeTags,
  gameCreateSchema,
  gameUpdateSchema,
  igdbRequestSchema,
  isSafeHttpUrl,
  listCreateSchema,
  listEntryInputSchema,
  sanitizeImportedGame,
  sanitizeImportedList,
} from "../netlify/lib/validation.mts";

describe("backend netlify/lib/validation.mts", () => {
  it("validates gameCreateSchema and rejects inverted date ranges or unsafe URLs", () => {
    const ok = gameCreateSchema.safeParse({
      title: "Hades II",
      platform: "PC",
      status: "playing",
      rating: 5,
      hours: 20,
      dateStart: "2025-01-01",
      dateEnd: "2025-02-01",
      coverUrl: "https://images.igdb.com/cover.jpg",
      tags: ["Roguelike", "roguelike", "Ação", "acao"],
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.tags).toEqual(["Roguelike", "Ação"]);
    }

    const inverted = gameCreateSchema.safeParse({
      title: "Bad Dates",
      dateStart: "2025-05-01",
      dateEnd: "2025-04-01",
    });
    expect(inverted.success).toBe(false);

    const xssUrl = gameCreateSchema.safeParse({
      title: "XSS",
      coverUrl: "javascript:alert(1)",
    });
    expect(xssUrl.success).toBe(false);

    const negHours = gameUpdateSchema.safeParse({ hours: -5 });
    expect(negHours.success).toBe(false);
  });

  it("validates dual-source list entries (library gameId and IGDB igdbId)", () => {
    const libEntry = listEntryInputSchema.safeParse({
      source: "library",
      gameId: "abc-123",
      title: "Hollow Knight",
    });
    expect(libEntry.success).toBe(true);
    if (libEntry.success) {
      expect(libEntry.data.entryKey).toBe("game:abc-123");
      expect(libEntry.data.source).toBe("library");
    }

    const igdbEntry = listEntryInputSchema.safeParse({
      source: "igdb",
      igdbId: 119133,
      title: "Elden Ring",
    });
    expect(igdbEntry.success).toBe(true);
    if (igdbEntry.success) {
      expect(igdbEntry.data.entryKey).toBe("igdb:119133");
      expect(igdbEntry.data.source).toBe("igdb");
    }

    const invalid = listEntryInputSchema.safeParse({ source: "library" });
    expect(invalid.success).toBe(false);

    const list = listCreateSchema.safeParse({
      name: "Favoritos",
      color: "#00FF94",
    });
    expect(list.success).toBe(true);
  });

  it("validates igdbRequestSchema discriminated union", () => {
    expect(igdbRequestSchema.safeParse({ action: "status" }).success).toBe(true);
    expect(
      igdbRequestSchema.safeParse({ action: "search", query: "Zelda" }).success,
    ).toBe(true);
    expect(
      igdbRequestSchema.safeParse({ action: "search", query: "a" }).success,
    ).toBe(false);
    expect(
      igdbRequestSchema.safeParse({ action: "releases", year: 2025, month: 11 })
        .success,
    ).toBe(true);
    expect(
      igdbRequestSchema.safeParse({ action: "releases", year: 2025, month: 12 })
        .success,
    ).toBe(false);
  });

  it("sanitizes imported legacy games & lists without crashing on dirty data", () => {
    expect(isSafeHttpUrl("https://ok.com/a.jpg")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(dedupeTags(["Ação", "acao", "  RPG  "])).toEqual(["Ação", "RPG"]);

    const g = sanitizeImportedGame({
      title: "Legacy Game",
      status: "bogus",
      hours: -50,
      rating: 10,
      coverUrl: "javascript:evil()",
      dateStart: "2025-06-01",
      dateEnd: "2025-05-01",
    });
    expect(g).not.toBeNull();
    expect(g?.status).toBe("playing");
    expect(g?.hours).toBe(0);
    expect(g?.rating).toBe(5);
    expect(g?.coverUrl).toBeUndefined();
    expect(g?.dateEnd).toBeUndefined();

    const list = sanitizeImportedList({
      id: "l1",
      name: "Old List",
      color: "invalid",
      entries: [{ igdbId: 42, igdbData: { name: "Doom", cover_url: "javascript:x" } }],
    });
    expect(list?.color).toBe("#00FF94");
    expect(list?.entries[0].entryKey).toBe("igdb:42");
    expect(list?.entries[0].coverUrl).toBeNull();
  });
});
