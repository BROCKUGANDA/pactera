// Money precision tests — the financial bedrock. Amounts are minor-unit digit
// strings (stroops for XLM); all arithmetic must be exact via BigInt.

import { describe, expect, it } from "vitest";
import { addMinor, subMinor, cmpMinor, mulBpsMinor, sumMinor, toMinor, fromMinor, formatMinor, MinorAmount } from "@/lib/money";

describe("minor-unit money", () => {
  it("converts major to minor exactly", () => {
    expect(toMinor("1990")).toBe("19900000000");
    expect(toMinor("0.0000001")).toBe("1");
    expect(toMinor("48.5")).toBe("485000000");
    expect(toMinor("12.3456789")).toBe("123456789");
  });

  it("rejects invalid amounts", () => {
    expect(() => toMinor("abc")).toThrow();
    expect(() => toMinor("-5")).toThrow();
    expect(() => toMinor("1.2.3")).toThrow();
    // Over-precision (>7dp for XLM) is refused, never truncated.
    expect(() => toMinor("1.12345678")).toThrow(/more precision/);
    expect(() => toMinor("0.00000001")).toThrow(/more precision/);
    expect(MinorAmount.safeParse("12x").success).toBe(false);
    expect(MinorAmount.safeParse("-1").success).toBe(false);
    expect(MinorAmount.safeParse("0").success).toBe(true);
  });

  it("round-trips minor → major → minor", () => {
    for (const v of ["0", "1", "9999999", "19900000000", "123456789"]) {
      expect(toMinor(fromMinor(v))).toBe(v);
    }
  });

  it("adds and subtracts without floating error", () => {
    expect(addMinor("0.1".replace(".", ""), "0.2".replace(".", ""))).toBe("3");
    expect(addMinor("19900000000", "5970000000")).toBe("25870000000");
    expect(subMinor("19900000000", "5970000000")).toBe("13930000000");
    expect(() => subMinor("1", "2")).toThrow("Negative amount result");
  });

  it("compares exactly", () => {
    expect(cmpMinor("100", "99")).toBe(1);
    expect(cmpMinor("100", "100")).toBe(0);
    expect(cmpMinor("99", "100")).toBe(-1);
    // Big values beyond Number.MAX_SAFE_INTEGER
    expect(cmpMinor("99999999999999999999", "99999999999999999998")).toBe(1);
  });

  it("computes settlement fees precisely", () => {
    expect(mulBpsMinor("19900000000", 25)).toBe("49750000"); // 0.25% of 1990 XLM
    expect(mulBpsMinor("100000000", 0)).toBe("0");
    expect(mulBpsMinor("100000000", 10000)).toBe("100000000"); // 100%
  });

  it("rounds fee multiplication half-up at exactly .5 minor unit", () => {
    // 1000001 * 5000bps = 500000.5 minor units → 500001 (not truncation 500000)
    expect(mulBpsMinor("1000001", 5000)).toBe("500001");
    expect(mulBpsMinor("1000000", 5000)).toBe("500000");
    expect(mulBpsMinor("999999", 5000)).toBe("500000"); // 499999.5 → 500000
  });

  it("sums allocations", () => {
    expect(sumMinor(["5970000000", "9950000000", "3980000000"])).toBe("19900000000");
    expect(sumMinor([])).toBe("0");
  });

  it("formats grouped display", () => {
    expect(formatMinor("19900000000")).toBe("1,990");
    expect(formatMinor("597000000")).toBe("59.7");
    expect(formatMinor("0")).toBe("0");
  });
});
