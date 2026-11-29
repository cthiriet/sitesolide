import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TAILNET_ONLY } from "../src/config";
import { createTable } from "../src/domains";
import { createZone } from "../src/zone";
import { createRoutes } from "../src/routes";
import { tailnetOnlyFromEnvironment } from "../src/tailnet-only";

/**
 * The zone's own names in the ask endpoint: the zone and its www allowed,
 * every other name refused as covered by the wildcard, whatever the machine
 * holds in /etc/caddy, and nothing at all on a tailnet-only machine.
 */

const ZONE = "test-zone.invalid";
const T0 = 1_000_000;

const temporary: string[] = [];

afterEach(() => {
  while (temporary.length > 0) rmSync(temporary.pop()!, { recursive: true, force: true });
});

/** A table whose customer domains are `table`, around the zone, tailnet-only or not. */
function tableWith(table = "\tsample-agency.example agency", tailnetOnly = false): ReturnType<typeof createTable> {
  const dir = mkdtempSync(join(tmpdir(), "sitesolide-table-"));
  temporary.push(dir);
  const path = join(dir, "domaines.map");
  writeFileSync(path, table);
  // What a machine that had manual DNS before may still carry beside the
  // table: an on_demand policy and a list of its sites. Neither is read.
  writeFileSync(join(dir, "tls-zone.caddy"), "tls {\n\ton_demand\n}\n");
  writeFileSync(join(dir, "zone-names"), "kanban\nportal\ndashboard\n");
  return createTable(path, 10_000, createZone({ zone: ZONE }), tailnetOnly);
}

describe("the zone's own names", () => {
  test("refuses every name under the zone as covered by the wildcard, listed in the table or not, a deployed site or not", () => {
    // The zone's blocks never ask, and a name that reaches the endpoint must
    // not get a second certificate.
    const table = tableWith(`\t${ZONE} agency\n\tkanban.${ZONE} kanban`);
    for (const host of [`kanban.${ZONE}`, `portal.${ZONE}`, `random.${ZONE}`, `a.b.${ZONE}`]) {
      expect({ host, decision: table.decide(host, T0) }).toEqual({ host, decision: { allowed: false, reason: "covered by the wildcard" } });
    }
  });

  test("allows the zone itself and its www: the bare domain is certified on demand", () => {
    // The project that declares the zone serves it from the customer
    // domains' block or its own app block, both on demand, and an app's
    // block claims the www beside it. Two names, renewed, never multiplied.
    const table = tableWith("");
    expect(table.decide(ZONE, T0)).toEqual({ allowed: true, reason: "the zone itself" });
    expect(table.decide(`www.${ZONE}`, T0)).toEqual({ allowed: true, reason: "the zone's www" });
  });

  test("leaves the customer domains to the table", () => {
    const table = tableWith();
    expect(table.decide("sample-agency.example", T0)).toEqual({ allowed: true, reason: "active client domain" });
    expect(table.decide("unknown.test", T0)).toEqual({ allowed: false, reason: "unknown domain" });
  });

  test("never lets the customer domain table allow a name of the zone", () => {
    const table = tableWith(`\tevil.${ZONE} agency\n\ta.b.${ZONE} agency`);
    expect(table.decide(`evil.${ZONE}`, T0)).toEqual({ allowed: false, reason: "covered by the wildcard" });
    expect(table.decide(`a.b.${ZONE}`, T0)).toEqual({ allowed: false, reason: "covered by the wildcard" });
  });
});

describe("a name outside the zone", () => {
  test("is not the zone's to decide, even when its name ends like the zone's", () => {
    const zone = createZone({ zone: ZONE });
    expect(zone.decide("sample-agency.example")).toBeNull();
    expect(zone.decide(`kanban${ZONE}`)).toBeNull();
    expect(zone.decide(`kanban.${ZONE}.evil.test`)).toBeNull();
  });

  test("with no zone configured, no name is the zone's", () => {
    const zone = createZone({ zone: "" });
    expect(zone.decide(`kanban.${ZONE}`)).toBeNull();
    expect(zone.decide(ZONE)).toBeNull();
  });
});

describe("a tailnet-only installation", () => {
  const TABLE = `\t${ZONE} landing\n\tsample-agency.example agency`;

  test("refuses every name on demand: the zone, its www, a deployed site, a customer domain of the table", () => {
    // No authority reaches the machine: each of these would be a failed
    // authorization, and enough of them rate limit the account.
    const table = tableWith(TABLE, true);
    for (const host of [ZONE, `www.${ZONE}`, `kanban.${ZONE}`, "sample-agency.example"]) {
      expect(table.decide(host, T0)).toEqual({ allowed: false, reason: "a tailnet-only installation, which no certificate authority reaches" });
    }
  });

  test("the ask endpoint answers 403 for the bare domain", async () => {
    const routes = createRoutes(tableWith(TABLE, true), () => T0);
    const response = routes.domainAllowed(new Request(`http://127.0.0.1:3001/interne/domaine-autorise?domain=${ZONE}`));
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("tailnet-only");
  });

  test("a public installation still allows the zone and the table's domains", () => {
    const table = tableWith(TABLE);
    expect(table.decide(ZONE, T0).allowed).toBe(true);
    expect(table.decide("sample-agency.example", T0).allowed).toBe(true);
  });

  test("is read from the one value the zone file writes, and is off by default here", () => {
    expect(tailnetOnlyFromEnvironment({ SITESOLIDE_TAILNET_ONLY: "1" })).toBe(true);
    for (const value of [undefined, "", "0", "true", "yes", " 1"]) {
      expect(tailnetOnlyFromEnvironment({ SITESOLIDE_TAILNET_ONLY: value })).toBe(false);
    }
    expect(TAILNET_ONLY).toBe(false);
  });
});
