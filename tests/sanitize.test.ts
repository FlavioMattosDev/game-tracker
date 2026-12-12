import { describe, expect, it } from "vitest";
import {
  clampHours,
  clampRating,
  esc,
  normalizeTag,
  safeHexColor,
  safeHttpsUrl,
  safeInitial,
  safeUrl,
} from "../src/utils/sanitize";

describe("sanitize utils", () => {
  it("escapes HTML special chars, single/double quotes, and backslashes", () => {
    expect(esc(`<script>alert('xss' & "1" \\)</script>`)).toBe(
      "&lt;script&gt;alert(&#39;xss&#39; &amp; &quot;1&quot; &#92;)&lt;/script&gt;",
    );
    expect(esc(null)).toBe("");
    expect(esc(undefined)).toBe("");
    expect(esc(42)).toBe("42");
  });

  it("allows only safe http(s) and relative URLs and blocks dangerous schemes", () => {
    expect(safeUrl("https://images.igdb.com/cover.jpg")).toBe(
      "https://images.igdb.com/cover.jpg",
    );
    expect(safeUrl("http://localhost:5173/img.png")).toBe(
      "http://localhost:5173/img.png",
    );
    expect(safeUrl("/assets/cover.png")).toBe("/assets/cover.png");
    expect(safeUrl("./cover.png")).toBe("./cover.png");
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("JAVASCRIPT:alert(1)")).toBeNull();
    expect(safeUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeUrl("vbscript:msgbox(1)")).toBeNull();
    expect(safeUrl("//evil.example/x.js")).toBeNull();
    expect(safeUrl("https://ok.com/\nnewline")).toBeNull();
    expect(safeUrl("")).toBeNull();
  });

  it("enforces strictly https:// in safeHttpsUrl", () => {
    expect(safeHttpsUrl("https://images.igdb.com/cover.jpg")).toBe(
      "https://images.igdb.com/cover.jpg",
    );
    expect(safeHttpsUrl("http://images.igdb.com/cover.jpg")).toBeNull();
    expect(safeHttpsUrl("/assets/cover.png")).toBeNull();
    expect(safeHttpsUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpsUrl("")).toBeNull();
  });

  it("normalizes tags with accent-insensitive dedup key and 28-char limit", () => {
    const a = normalizeTag("  Ação   RPG  ");
    const b = normalizeTag("acao rpg");
    expect(a).toEqual({ display: "Ação RPG", key: "acao rpg" });
    expect(b).toEqual({ display: "acao rpg", key: "acao rpg" });
    expect(a?.key).toBe(b?.key);

    const long = normalizeTag("a".repeat(50));
    expect(long?.display.length).toBe(28);
    expect(normalizeTag("   ")).toBeNull();
  });

  it("clamps hours and ratings safely", () => {
    expect(clampHours(-20)).toBe(0);
    expect(clampHours("abc")).toBe(0);
    expect(clampHours("12.5")).toBe(12.5);
    expect(clampHours(999999)).toBe(100_000);

    expect(clampRating(-1)).toBe(0);
    expect(clampRating(6)).toBe(5);
    expect(clampRating(3.6)).toBe(4);
    expect(clampRating("nope")).toBe(0);
  });

  it("computes safe initials and hex colors", () => {
    expect(safeInitial("elden ring")).toBe("E");
    expect(safeInitial("  ")).toBe("?");
    expect(safeInitial(null)).toBe("?");
    expect(safeHexColor("#00FF94")).toBe("#00FF94");
    expect(safeHexColor("red; background:url(x)", "#111111")).toBe("#111111");
  });
});
