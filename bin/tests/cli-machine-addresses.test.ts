import { describe, expect, test } from "bun:test";
import { machineAddresses } from "../cli/machine-addresses";

/** A resolver that knows only the names it is given. */
function resolver(table: Record<string, string[]>): (name: string) => Promise<string[]> {
  return async (name) => table[name] ?? [];
}

describe("machineAddresses", () => {
  test("a tailnet SSH host: the preview name gives the public address a domain points to", async () => {
    const found = await machineAddresses(
      "box.tail1234.ts.net",
      "shop.example.com",
      resolver({ "box.tail1234.ts.net": ["100.64.0.10"], "shop.example.com": ["203.0.113.7"] }),
    );
    expect(found.has("203.0.113.7")).toBe(true);
    expect(found.has("100.64.0.10")).toBe(true);
  });

  test("an SSH host given as an IP counts as it is", async () => {
    const found = await machineAddresses("203.0.113.7", "shop.example.com", resolver({}));
    expect([...found]).toEqual(["203.0.113.7"]);
  });

  test("names that resolve nowhere leave the set empty: nothing points here", async () => {
    expect((await machineAddresses("box.invalid", "shop.invalid", resolver({}))).size).toBe(0);
  });
});
