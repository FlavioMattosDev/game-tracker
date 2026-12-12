import { describe, expect, it } from "vitest";
import {
  diffDays,
  formatDateBR,
  formatHours,
  getIsoYear,
  isValidIsoDate,
  parseLocalDate,
  todayIso,
  toSortableTimestamp,
  validateDateRange,
} from "../src/utils/dates";

describe("dates utils", () => {
  it("validates ISO YYYY-MM-DD calendar dates strictly", () => {
    expect(isValidIsoDate("2025-01-01")).toBe(true);
    expect(isValidIsoDate("2024-02-29")).toBe(true);
    expect(isValidIsoDate("2025-02-29")).toBe(false);
    expect(isValidIsoDate("2025-02-30")).toBe(false);
    expect(isValidIsoDate("2025-13-01")).toBe(false);
    expect(isValidIsoDate("01/01/2025")).toBe(false);
    expect(isValidIsoDate("")).toBe(false);
    expect(isValidIsoDate(null)).toBe(false);
  });

  it("extracts year without UTC-3 off-by-one shift on Jan 1", () => {
    expect(getIsoYear("2025-01-01")).toBe(2025);
    expect(getIsoYear("2024-12-31")).toBe(2024);
    expect(getIsoYear("invalid")).toBeNull();
    const local = parseLocalDate("2025-01-01");
    expect(local?.getFullYear()).toBe(2025);
    expect(local?.getMonth()).toBe(0);
    expect(local?.getDate()).toBe(1);
  });

  it("formats dates to pt-BR DD/MM/YYYY", () => {
    expect(formatDateBR("2025-03-09")).toBe("09/03/2025");
    expect(formatDateBR("bad")).toBe("");
    expect(formatDateBR(undefined)).toBe("");
  });

  it("computes DST-safe calendar day differences", () => {
    expect(diffDays("2025-01-01", "2025-01-01")).toBe(0);
    expect(diffDays("2025-01-01", "2025-01-11")).toBe(10);
    expect(diffDays("2024-02-28", "2024-03-01")).toBe(2);
    expect(diffDays("2025-03-10", "2025-03-01")).toBe(-9);
    expect(diffDays("2025-03-10", null)).toBeNull();
  });

  it("validates date ranges and rejects inverted ranges", () => {
    expect(validateDateRange("", "")).toEqual({ valid: true });
    expect(validateDateRange("2025-01-01", "2025-01-01")).toEqual({
      valid: true,
    });
    expect(validateDateRange("2025-01-01", "2025-02-01")).toEqual({
      valid: true,
    });
    expect(validateDateRange("2025-05-01", "2025-04-01").valid).toBe(false);
    expect(validateDateRange("2025-02-30", "2025-04-01").valid).toBe(false);
  });

  it("converts mixed ISO strings and numeric timestamps cleanly (fixes Passport NaN sort)", () => {
    const t1 = toSortableTimestamp("2025-03-10");
    const t2 = toSortableTimestamp("2025-02-01");
    expect(t1).toBeGreaterThan(t2);
    expect(Number.isNaN(t1 - t2)).toBe(false);
    expect(toSortableTimestamp(1700000000000)).toBe(1700000000000);
    expect(toSortableTimestamp("not-a-date")).toBe(0);
    expect(toSortableTimestamp(null)).toBe(0);
  });

  it("formats hours cleanly", () => {
    expect(formatHours(0)).toBe("0h");
    expect(formatHours(42)).toBe("42h");
    expect(formatHours(12.5)).toBe("12.5h");
    expect(formatHours(-5)).toBe("0h");
  });

  it("returns local todayIso in strict YYYY-MM-DD format", () => {
    const today = todayIso();
    expect(isValidIsoDate(today)).toBe(true);
    const now = new Date();
    const expected = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    expect(today).toBe(expected);
  });
});
