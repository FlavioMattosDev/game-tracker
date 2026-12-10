import { afterEach, describe, expect, it, vi } from "vitest";
import { SEED_GAMES } from "../src/config/constants";
import { storage } from "../src/services/storage";

describe("storage cloud bootstrap seeding", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("seeds SEED_GAMES once on fresh cloud account (games=[] & seeded=false)", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            user: { id: "u1", email: "dev@local", isLocalDev: true },
            games: [],
            tags: [],
            lists: [],
            meta: {
              seeded: false,
              annualGoal: 0,
              annualGoalYear: 2026,
              theme: "dark",
              migratedFromLocalAt: null,
            },
            igdbConfigured: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            mode: "merge",
            counts: { games: SEED_GAMES.length, tags: 5, lists: 0 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    const snap = await storage.bootstrap();
    expect(snap.mode).toBe("cloud");
    expect(snap.meta.seeded).toBe(true);
    expect(snap.games).toHaveLength(SEED_GAMES.length);
    expect(snap.tags.length).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/backup/import");
  });

  it("does NOT re-seed when cloud account has games=[] and seeded=true", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          user: { id: "u1", email: "dev@local", isLocalDev: true },
          games: [],
          tags: [],
          lists: [],
          meta: {
            seeded: true,
            annualGoal: 0,
            annualGoalYear: 2026,
            theme: "dark",
            migratedFromLocalAt: null,
          },
          igdbConfigured: false,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const snap = await storage.bootstrap();
    expect(snap.mode).toBe("cloud");
    expect(snap.meta.seeded).toBe(true);
    expect(snap.games).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
