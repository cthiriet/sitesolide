import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTable, type Decision } from "../src/domains";
import { createRoutes } from "../src/routes";
import { createZone } from "../src/zone";

/**
 * What the ask endpoint answers on a zone whose DNS is at Cloudflare, word
 * for word, on a public installation and on a tailnet-only one. These are the
 * decisions Caddy acts on during a handshake: a change here is a certificate
 * issued that was not, or refused that was not, and nothing else in the suite
 * pins the whole table at once.
 */

const ZONE = "test-zone.invalid";
const T0 = 1_000_000;

/** /etc/caddy/tls-zone.caddy as `sitesolide setup` lays it for Cloudflare, see bin/tests/cloudflare-golden.test.ts. */
const CLOUDFLARE_POLICY = [
  "# The served zone's TLS policy, imported by name by the (tls-zone) snippet of",
  "# /etc/caddy/Caddyfile: the zone's own blocks and every app's preview block",
  "# take it. Laid by sitesolide setup from the DNS chosen there (bin/cli/tls.ts).",
  "# Not to be edited by hand: the shared service reads it too, to know whether",
  "# the zone's names are certified on demand.",
  "#",
  "# Cloudflare: one certificate for the zone and one for its wildcard, through a",
  "# DNS-01 challenge. The credentials are read from Caddy's environment, which",
  "# systemd loads from /etc/caddy/cloudflare.env: never written here, this file",
  "# is readable by all.",
  "tls {",
  "\tdns cloudflare {env.CLOUDFLARE_API_TOKEN}",
  "}",
  "",
].join("\n");

/** The domain table: the bare domain a project declares, a customer domain, and a name of the zone listed by mistake. */
const TABLE = `\t${ZONE} landing\n\tsample-agency.example agency\n\tlisted.${ZONE} agency\n`;

const temporary: string[] = [];
afterEach(() => {
  while (temporary.length > 0) rmSync(temporary.pop()!, { recursive: true, force: true });
});

/**
 * The machine's /etc/caddy as it stands, the zone's policy and a list of
 * sites left over from a release that had manual DNS included: the service
 * reads the domain table alone, and neither of the two changes an answer.
 */
function machine(tailnetOnly: boolean): ReturnType<typeof createTable> {
  const dir = mkdtempSync(join(tmpdir(), "sitesolide-golden-"));
  temporary.push(dir);
  writeFileSync(join(dir, "domaines.map"), TABLE);
  writeFileSync(join(dir, "tls-zone.caddy"), CLOUDFLARE_POLICY);
  writeFileSync(join(dir, "zone-names"), "kanban\n");
  return createTable(join(dir, "domaines.map"), 10_000, createZone({ zone: ZONE }), tailnetOnly);
}

const ASKED = [
  ZONE,
  `www.${ZONE}`,
  `kanban.${ZONE}`,
  `listed.${ZONE}`,
  `absent.${ZONE}`,
  `two.labels.${ZONE}`,
  "sample-agency.example",
  "www.sample-agency.example",
  "unknown.example",
  `KANBAN.${ZONE}.:443`,
  "203.0.113.10",
  "",
] as const;

const WILDCARD: Decision = { allowed: false, reason: "covered by the wildcard" };
const TAILNET: Decision = { allowed: false, reason: "a tailnet-only installation, which no certificate authority reaches" };

const PUBLIC: Record<(typeof ASKED)[number], Decision> = {
  [ZONE]: { allowed: true, reason: "the zone itself" },
  [`www.${ZONE}`]: { allowed: true, reason: "the zone's www" },
  [`kanban.${ZONE}`]: WILDCARD,
  [`listed.${ZONE}`]: WILDCARD,
  [`absent.${ZONE}`]: WILDCARD,
  [`two.labels.${ZONE}`]: WILDCARD,
  "sample-agency.example": { allowed: true, reason: "active client domain" },
  "www.sample-agency.example": { allowed: false, reason: "unknown domain" },
  "unknown.example": { allowed: false, reason: "unknown domain" },
  [`KANBAN.${ZONE}.:443`]: WILDCARD,
  "203.0.113.10": { allowed: false, reason: "invalid host name" },
  "": { allowed: false, reason: "invalid host name" },
};

describe("the ask endpoint on a Cloudflare zone, word for word", () => {
  test("a public installation: the zone, its www and the table's customer domains, and nothing of the zone's other names", () => {
    const table = machine(false);
    expect(Object.fromEntries(ASKED.map((host) => [host, table.decide(host, T0)]))).toEqual(PUBLIC);
  });

  test("a tailnet-only installation: every name refused, an invalid one as invalid", () => {
    const table = machine(true);
    const expected = Object.fromEntries(ASKED.map((host) => [host, PUBLIC[host].reason === "invalid host name" ? PUBLIC[host] : TAILNET]));
    expect(Object.fromEntries(ASKED.map((host) => [host, table.decide(host, T0)]))).toEqual(expected);
  });

  test("over HTTP, as Caddy asks: 200 and ok for a name allowed, 403 and the reason for any other", async () => {
    for (const tailnetOnly of [false, true]) {
      const routes = createRoutes(machine(tailnetOnly), () => T0);
      for (const host of ASKED) {
        const response = routes.domainAllowed(new Request(`http://127.0.0.1:3001/interne/domaine-autorise?domain=${encodeURIComponent(host)}`));
        const decision = tailnetOnly && PUBLIC[host].reason !== "invalid host name" ? TAILNET : PUBLIC[host];
        expect({ host, tailnetOnly, status: response.status, body: await response.text() }).toEqual({
          host,
          tailnetOnly,
          status: decision.allowed ? 200 : 403,
          body: decision.allowed ? "ok" : decision.reason,
        });
      }
    }
  });
});
