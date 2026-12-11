import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { domainCountCommand } from "../sitesolide";

/**
 * Whether the domains table carries a name, run here as the machine runs it:
 * a plain shell and grep, over a table of the shape Caddy reads.
 */
const root = mkdtempSync(join(tmpdir(), "domain-table-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function count(name: string, table: string): string {
  const path = join(root, "domaines.map");
  writeFileSync(path, table);
  const proc = Bun.spawnSync(["sh", "-c", domainCountCommand(name, path)]);
  return proc.stdout.toString().trim();
}

describe("the domains table", () => {
  test("a name is counted on its own line, its dots read as dots", () => {
    expect(count("shop.example.com", "shop.example.com 1\n")).toBe("1");
    expect(count("shop.example.com", "  shop.example.com 1\n")).toBe("1");
    // A dot is not any character: another project's name is not this one.
    expect(count("shop.example.com", "shop-example.com 1\nshopxexample.com 1\n")).toBe("0");
    // Nor is a longer name that starts with it.
    expect(count("shop.example.com", "shop.example.community 1\n")).toBe("0");
  });
});
