import { describe, expect, test } from "bun:test";
import { SIZE_MAX_AGE_MS, keptSize, readMeminfo, readShowBlocks, sizeWindow } from "../src/sizes";

/** The first millisecond of a window of `slug`. */
function turnOf(slug: string): number {
  const base = 1_800_000_000_000;
  let low = base;
  let high = base + SIZE_MAX_AGE_MS;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (sizeWindow(slug, middle) === sizeWindow(slug, base)) low = middle;
    else high = middle;
  }
  return high;
}

describe("the size kept from the previous snapshot", () => {
  const turn = turnOf("shop");
  const earlier = { bytes: 4096, deployed: 1000 };

  test("kept through its window, whatever the number of passes", () => {
    for (const minutes of [1, 2, 7, 14]) expect(keptSize("shop", earlier, turn, 1000, turn + minutes * 60_000)).toBe(4096);
    expect(keptSize("shop", earlier, turn + 14 * 60_000, 1000, turn + SIZE_MAX_AGE_MS - 1)).toBe(4096);
  });

  test("measured again at the turn of the window: never older than fifteen minutes and one pass", () => {
    expect(keptSize("shop", earlier, turn, 1000, turn + SIZE_MAX_AGE_MS)).toBeNull();
    // Measured a minute before the turn, it is measured again at the turn.
    expect(keptSize("shop", earlier, turn - 60_000, 1000, turn)).toBeNull();
    // A snapshot of hours ago, and a clock that went backwards.
    expect(keptSize("shop", earlier, turn - 6 * 3_600_000, 1000, turn)).toBeNull();
    expect(keptSize("shop", earlier, turn + SIZE_MAX_AGE_MS, 1000, turn)).toBeNull();
  });

  test("measured when the manifest's date moved, appeared or went", () => {
    expect(keptSize("shop", earlier, turn, 2000, turn + 60_000)).toBeNull();
    expect(keptSize("shop", earlier, turn, null, turn + 60_000)).toBeNull();
    expect(keptSize("shop", { bytes: 4096, deployed: null }, turn, 1000, turn + 60_000)).toBeNull();
    // A folder with no manifest keeps its size like any other.
    expect(keptSize("shop", { bytes: 4096, deployed: null }, turn, null, turn + 60_000)).toBe(4096);
    expect(keptSize("shop", { bytes: 4096 }, turn, null, turn + 60_000)).toBe(4096);
  });

  test("measured when there is no previous reading of it, or no size in it", () => {
    expect(keptSize("shop", undefined, turn, 1000, turn + 60_000)).toBeNull();
    expect(keptSize("shop", earlier, null, 1000, turn + 60_000)).toBeNull();
    for (const bytes of [null, undefined, "4096", -1, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
      expect(keptSize("shop", { bytes, deployed: 1000 }, turn, 1000, turn + 60_000)).toBeNull();
    }
    expect(keptSize("shop", { bytes: 0, deployed: 1000 }, turn, 1000, turn + 60_000)).toBe(0);
  });

  test("the projects' windows do not all turn on the same pass", () => {
    const slugs = Array.from({ length: 15 }, (_, i) => `site${i}`);
    const minutes = new Set(slugs.map((slug) => Math.floor((turnOf(slug) % SIZE_MAX_AGE_MS) / 60_000)));
    expect(minutes.size).toBeGreaterThan(5);
  });
});

describe("the memory, read from /proc/meminfo", () => {
  test("total and available in bytes, as free -b prints them", () => {
    const text = "MemTotal:       24548412 kB\nMemFree:         1916240 kB\nMemAvailable:   15166884 kB\nBuffers:          123456 kB\n";
    expect(readMeminfo(text)).toEqual({ total: 25137573888, available: 15530889216 });
  });

  test("a line that is missing or does not read is unknown, never zero", () => {
    expect(readMeminfo("")).toEqual({ total: null, available: null });
    expect(readMeminfo("MemTotal:       24548412 kB\n")).toEqual({ total: 25137573888, available: null });
    expect(readMeminfo("MemTotal: many kB\nSwapMemAvailable: 12 kB\n")).toEqual({ total: null, available: null });
  });
});

describe("the blocks of a systemctl show of several units", () => {
  test("one per unit, in order, a value keeping its own equals signs", () => {
    expect(readShowBlocks("LoadState=loaded\nActiveState=active\n\nLoadState=not-found\n\nLoadState=loaded\nResult=a=b\n")).toEqual([
      { LoadState: "loaded", ActiveState: "active" },
      { LoadState: "not-found" },
      { LoadState: "loaded", Result: "a=b" },
    ]);
  });

  test("one unit alone is one block", () => {
    expect(readShowBlocks("LoadState=loaded\n")).toEqual([{ LoadState: "loaded" }]);
    expect(readShowBlocks("")).toEqual([{}]);
  });
});
