import { describe, expect, it } from "vitest";
import {
  dedupeTags,
  gameCreateSchema,
  gameUpdateSchema,
  igdbRequestSchema,
  isAllowedNoteImageUrl,
  isSafeHttpsUrl,
  isSafeHttpUrl,
  isValidIsoDate,
  listCreateSchema,
  listEntryInputSchema,
  noteImageSchema,
  playthroughSchema,
  sanitizeImportedGame,
  sanitizeImportedList,
} from "../netlify/lib/validation.mts";

describe("backend netlify/lib/validation.mts", () => {
  it("validates real calendar ISO dates and rejects impossible dates", () => {
    expect(isValidIsoDate("2024-02-29")).toBe(true); // leap year
    expect(isValidIsoDate("2025-02-29")).toBe(false); // non-leap year
    expect(isValidIsoDate("2026-02-31")).toBe(false);
    expect(isValidIsoDate("2026-04-31")).toBe(false);
    expect(isValidIsoDate("2026-13-01")).toBe(false);
    expect(isValidIsoDate("2026-01-01")).toBe(true);
  });

  it("validates gameCreateSchema, requires https:// for coverUrl, and rejects bad dates", () => {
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
      playthroughs: [
        {
          id: "pt-1",
          platform: "PC",
          status: "completed",
          hours: 20,
          dateStart: "2025-01-01",
          dateEnd: "2025-02-01",
          createdAt: "2025-01-01T10:00:00.000Z",
        },
      ],
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.tags).toEqual(["Roguelike", "Ação"]);
      expect(ok.data.playthroughs).toHaveLength(1);
    }

    expect(
      gameCreateSchema.safeParse({
        title: "Impossible Date",
        dateStart: "2026-02-31",
      }).success,
    ).toBe(false);

    expect(
      gameCreateSchema.safeParse({
        title: "Bad Dates",
        dateStart: "2025-05-01",
        dateEnd: "2025-04-01",
      }).success,
    ).toBe(false);

    expect(
      gameCreateSchema.safeParse({
        title: "Insecure Cover",
        coverUrl: "http://example.com/cover.jpg",
      }).success,
    ).toBe(false);

    expect(
      gameCreateSchema.safeParse({
        title: "XSS",
        coverUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);

    expect(gameUpdateSchema.safeParse({ hours: -5 }).success).toBe(false);
  });

  it("allows explicitly clearing optional fields via null / empty string / empty array on PATCH", () => {
    const clearPatch = gameUpdateSchema.safeParse({
      notes: null,
      tags: null,
      dateStart: null,
      dateEnd: "",
      coverUrl: null,
      igdb: null,
      playthroughs: null,
    });
    expect(clearPatch.success).toBe(true);
    if (clearPatch.success) {
      expect(clearPatch.data.notes).toBeNull();
      expect(clearPatch.data.tags).toBeNull();
      expect(clearPatch.data.dateStart).toBeNull();
      expect(clearPatch.data.dateEnd).toBeNull();
      expect(clearPatch.data.coverUrl).toBeNull();
      expect(clearPatch.data.igdb).toBeNull();
      expect(clearPatch.data.playthroughs).toBeNull();
    }

    const emptyArrays = gameUpdateSchema.safeParse({
      tags: [],
      playthroughs: [],
    });
    expect(emptyArrays.success).toBe(true);
  });

  it("validates playthroughSchema ranges and calendar dates", () => {
    expect(
      playthroughSchema.safeParse({
        id: "p1",
        platform: "Switch",
        status: "completed",
        hours: 45,
        dateStart: "2024-02-29",
        dateEnd: "2024-03-10",
      }).success,
    ).toBe(true);

    expect(
      playthroughSchema.safeParse({
        id: "p2",
        dateStart: "2025-05-10",
        dateEnd: "2025-05-01",
      }).success,
    ).toBe(false);
  });

  it("validates dual-source list entries and aligned list limits (80 / 240)", () => {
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

    expect(listEntryInputSchema.safeParse({ source: "library" }).success).toBe(false);

    const longValidList = listCreateSchema.safeParse({
      name: "A".repeat(80),
      description: "B".repeat(240),
      color: "#10B981",
    });
    expect(longValidList.success).toBe(true);

    expect(listCreateSchema.safeParse({ name: "A".repeat(81) }).success).toBe(false);
    expect(
      listCreateSchema.safeParse({ name: "Ok", description: "B".repeat(241) }).success,
    ).toBe(false);
  });

  it("validates igdbRequestSchema including details and batchRefresh", () => {
    expect(igdbRequestSchema.safeParse({ action: "status" }).success).toBe(true);
    expect(
      igdbRequestSchema.safeParse({ action: "search", query: "Zelda" }).success,
    ).toBe(true);
    expect(
      igdbRequestSchema.safeParse({ action: "search", query: "a" }).success,
    ).toBe(false);
    expect(
      igdbRequestSchema.safeParse({ action: "details", igdbId: 119133 }).success,
    ).toBe(true);
    const batch = igdbRequestSchema.safeParse({
      action: "batchRefresh",
      igdbIds: [10, 20, 10],
    });
    expect(batch.success).toBe(true);
    if (batch.success && batch.data.action === "batchRefresh") {
      expect(batch.data.igdbIds).toEqual([10, 20]);
    }
    expect(
      igdbRequestSchema.safeParse({ action: "batchRefresh", igdbIds: [] }).success,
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
    expect(isSafeHttpsUrl("http://ok.com/a.jpg")).toBe(false);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(dedupeTags(["Ação", "acao", "  RPG  "])).toEqual(["Ação", "RPG"]);

    const g = sanitizeImportedGame({
      title: "Legacy Game",
      status: "bogus",
      hours: -50,
      rating: 10,
      coverUrl: "http://insecure.example/a.jpg",
      dateStart: "2026-02-31",
      dateEnd: "2025-05-01",
      igdb: {
        id: 119133,
        name: "Elden Ring",
        cover_url: "https://images.igdb.com/igdb/image/upload/t_cover_big/co4jni.jpg",
      },
      playthroughs: [
        { id: "r1", platform: "PS5", status: "completed", hours: 50, dateStart: "2025-01-01", dateEnd: "2025-02-01" },
      ],
    });
    expect(g).not.toBeNull();
    expect(g?.status).toBe("playing");
    expect(g?.hours).toBe(0);
    expect(g?.rating).toBe(5);
    expect(g?.coverUrl).toBeUndefined();
    expect(g?.dateStart).toBeUndefined();
    expect(g?.dateEnd).toBe("2025-05-01");
    expect(g?.igdb?.coverImageId).toBe("co4jni");
    expect(g?.playthroughs).toHaveLength(1);

    const list = sanitizeImportedList({
      id: "l1",
      name: "Old List",
      color: "invalid",
      entries: [{ igdbId: 42, igdbData: { name: "Doom", cover_url: "javascript:x" } }],
    });
    expect(list?.color).toBe("#10B981");
    expect(list?.entries[0].entryKey).toBe("igdb:42");
    expect(list?.entries[0].coverUrl).toBeNull();
  });

  it("validates noteImageSchema, max 12 images, and clearing noteImages on PATCH", () => {
    expect(isAllowedNoteImageUrl("/api/media?gameId=g1&id=m1")).toBe(true);
    expect(isAllowedNoteImageUrl("https://cdn.example.com/shot.webp")).toBe(true);
    expect(isAllowedNoteImageUrl("http://cdn.example.com/shot.webp")).toBe(false);
    expect(isAllowedNoteImageUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedNoteImageUrl("/api/media?gameId=../etc&id=1")).toBe(false);

    const okImg = noteImageSchema.safeParse({
      id: "m1",
      url: "/api/media?gameId=g1&id=m1",
      caption: "  Boss fight! ",
      width: 1600,
      height: 900,
      sizeBytes: 185000,
      createdAt: "2026-04-01T12:00:00.000Z",
    });
    expect(okImg.success).toBe(true);
    if (okImg.success) {
      expect(okImg.data.caption).toBe("Boss fight!");
    }

    const tooMany = Array.from({ length: 13 }, (_, i) => ({
      id: `m-${i}`,
      url: `/api/media?gameId=g1&id=m-${i}`,
      createdAt: "2026-04-01T12:00:00.000Z",
    }));
    expect(
      gameCreateSchema.safeParse({ title: "Elden Ring", noteImages: tooMany }).success,
    ).toBe(false);

    const clearNotes = gameUpdateSchema.safeParse({ noteImages: null });
    expect(clearNotes.success).toBe(true);
    if (clearNotes.success) {
      expect(clearNotes.data.noteImages).toBeNull();
    }

    const sanitized = sanitizeImportedGame({
      title: "Elden Ring",
      bannerUrl: "/api/media?gameId=g1&id=ok1",
      noteImages: [
        { id: "ok1", url: "/api/media?gameId=g1&id=ok1", createdAt: "2026-04-01T00:00:00Z" },
        { id: "bad1", url: "javascript:evil()", createdAt: "2026-04-01T00:00:00Z" },
      ],
      igdb: { id: 119133, name: "Elden Ring", artworkSchemaVersion: 3 },
    });
    expect(sanitized?.noteImages).toHaveLength(1);
    expect(sanitized?.noteImages?.[0].id).toBe("ok1");
    expect(sanitized?.bannerUrl).toBe("/api/media?gameId=g1&id=ok1");
    expect(sanitized?.igdb?.artworkSchemaVersion).toBe(3);

    expect(
      gameCreateSchema.safeParse({
        title: "God of War",
        bannerUrl: "https://images.igdb.com/igdb/image/upload/t_720p/sc1.jpg",
      }).success,
    ).toBe(true);
    expect(
      gameCreateSchema.safeParse({
        title: "God of War",
        bannerUrl: "/api/media?gameId=g1&id=m1",
      }).success,
    ).toBe(true);
    expect(
      gameCreateSchema.safeParse({
        title: "Bad Banner",
        bannerUrl: "http://insecure.example/b.jpg",
      }).success,
    ).toBe(false);
    expect(
      gameCreateSchema.safeParse({
        title: "Bad Banner XSS",
        bannerUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);

    const clearBannerNull = gameUpdateSchema.safeParse({ bannerUrl: null });
    expect(clearBannerNull.success).toBe(true);
    if (clearBannerNull.success) expect(clearBannerNull.data.bannerUrl).toBeNull();

    const clearBannerEmpty = gameUpdateSchema.safeParse({ bannerUrl: "" });
    expect(clearBannerEmpty.success).toBe(true);
    if (clearBannerEmpty.success) expect(clearBannerEmpty.data.bannerUrl).toBeNull();
  });
});
