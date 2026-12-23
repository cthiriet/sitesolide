import { describe, expect, test } from "bun:test";
import { decideBlock, DOMAIN_GENERATIONS, DOMAIN_TABLE, domainLeftOpen, FILE_GENERATIONS, FORWARD_GENERATIONS, gatesDomain, generateFragment, HEADLESS_ANSWER, INACTIVE_ANSWER, INACTIVE_HEADER, INACTIVE_VALUE, isEarlierGeneration, isSwitchedOff, ZONE_HOST, IMPORT_LOCKS, matcher, SITE_VARIABLE, zoneTls } from "../cli/fragment";
import { buildFragment, SITE_VARIABLE as LOCKS_SITE_VARIABLE, stanzaClosesEveryAddress } from "../../api/src/locks";
import { PLATFORM_COMPONENTS, validate, type Manifest } from "../cli/manifest";
import { fragmentPassesAgents, fragmentPassesIdentity, IDENTITY_STRIP, PORTAL_GENERATIONS, PORTAL_PORT, portalStanza } from "../cli/portal";
import { block } from "./caddy-lab";

const MIXED: Manifest = {
  slug: "budget",
  port: 3022,
  publicDir: "public",
  start: "bun run server.ts",
};
const API: Manifest = { slug: "my-api", port: 3041, start: "uvicorn app:api" };
const SHOWCASE: Manifest = { slug: "notes", publicDir: "dist" };

describe("the three shapes", () => {
  test("a static showcase has no fragment", () => {
    // The zone's wildcard block already serves it; writing it a fragment would
    // add one more file to validate without changing anything.
    expect(generateFragment(SHOWCASE)).toBeNull();
    expect(generateFragment({ ...SHOWCASE, domain: { name: "x.test", active: true } })).toBeNull();
  });

  test("an API without files goes entirely to the service", () => {
    const routes = block(generateFragment(API) ?? "", "(my-api-routes) {");
    expect(routes).toInclude("reverse_proxy 127.0.0.1:3041");
    expect(routes).not.toInclude("file_server");
    expect(routes).not.toInclude("root *");
  });

  test("a mixed project serves the files and proxies the rest", () => {
    const routes = block(generateFragment(MIXED) ?? "", "(budget-routes) {");
    expect(routes).toInclude("root * /srv/sites/budget/public");
    expect(routes).toInclude("@dynamic not file");
    expect(routes).toInclude("reverse_proxy @dynamic 127.0.0.1:3022");
    expect(routes).toInclude("file_server");
  });
});

describe("a project that serves no page", () => {
  /** A queue consumer and a sync: services, none of them public, and no publicDir. */
  const HEADLESS: Manifest = {
    slug: "relay",
    services: {
      queue: { start: "/srv/sites/relay/app/queue", internal: true },
      sync: { start: "/srv/sites/relay/app/sync", schedule: "hourly" },
    },
  };

  test("its address answers a line saying so, a 200 every probe of the machine accepts", () => {
    const routes = block(generateFragment(HEADLESS) ?? "", "(relay-routes) {");
    expect(routes).toInclude(`\trespond "${HEADLESS_ANSWER}" 200\n`);
    expect(routes).not.toInclude("reverse_proxy");
    expect(routes).not.toInclude("file_server");
    expect(HEADLESS_ANSWER).not.toMatch(/["\\{}\n]/);
  });

  test("it keeps its block, its lock import and its portal door, as any other", () => {
    const fragment = generateFragment(HEADLESS)!;
    expect(fragment).toInclude(`relay.${ZONE_HOST} {`);
    expect(fragment).toInclude(IMPORT_LOCKS);
    const closed = generateFragment({ ...HEADLESS, portal: true })!;
    expect(closed).toInclude("forward_auth @portal_guard");
    expect(closed).toInclude(`respond "${HEADLESS_ANSWER}" 200`);
  });

  test("an internal server without a public one answers that line too: Caddy never reaches it", () => {
    const fragment = generateFragment({ slug: "relay", services: { jobs: { start: "/y", port: 3051, internal: true } } })!;
    expect(fragment).toInclude(`respond "${HEADLESS_ANSWER}" 200`);
    expect(fragment).not.toInclude("3051");
  });

  test("with a publicDir, internal services alone leave the block as it was: the files, and no line", () => {
    const fragment = generateFragment({ slug: "lab", publicDir: "public", services: { jobs: { start: "/y", port: 3051, internal: true } } })!;
    const routes = block(fragment, "(lab-routes) {");
    expect(routes).toInclude("root * /srv/sites/lab/public");
    expect(routes).toInclude("file_server");
    expect(routes).not.toInclude("respond");
    expect(routes).not.toInclude("reverse_proxy");
    // The fingerprint of that block before projects without a page existed,
    // in the portal generation of then; the current one only adds the line
    // that takes an agent key off.
    const manifest = { slug: "lab", publicDir: "public", services: { jobs: { start: "/y", port: 3051, internal: true } } } as const;
    const before = generateFragment(manifest, "identity")!;
    expect(new Bun.CryptoHasher("sha256").update(before).digest("hex")).toBe("1a0e4ac82814d105fbe4906617aa14649af87f8a3c2e4812f479cc4604d2f640");
    expect(fragment).toBe(before.replace("\trequest_header -X_sitesolide*\n", "\trequest_header -X_sitesolide*\n\trequest_header -Sitesolide-Key\n"));
  });
});

describe("the matcher", () => {
  test("by default, everything that is not a file", () => {
    expect(matcher(MIXED)).toBe("not file");
  });

  test("a declared whitelist wins", () => {
    // It is not a configuration to fill in: it is a security choice, for a
    // service whose very home page depends on a session.
    expect(matcher({ ...MIXED, routes: ["/api/*", "/login"] })).toBe(
      "path /api/* /login",
    );
  });

  test("no matcher without a public folder", () => {
    expect(matcher(API)).toBeNull();
  });
});

describe("the four non negotiable rules", () => {
  test("no handle anywhere", () => {
    // All the handles of a same block form an exclusive group: the lock's one
    // would win, and the visitor holding the right code would receive a 200
    // with an empty body. Measured in the laboratory.
    for (const manifest of [MIXED, API]) {
      const fragment = generateFragment(manifest) ?? "";
      for (const line of fragment.split("\n")) {
        if (line.trimStart().startsWith("#")) continue;
        expect(line).not.toInclude("handle");
      }
    }
  });

  test("the preview block imports tls-zone", () => {
    // Without it, this block obtains its own certificate instead of sharing
    // the wildcard, and nothing says so.
    const preview = block(generateFragment(MIXED) ?? "", `budget.${ZONE_HOST} {`);
    expect(preview).toInclude("\timport tls-zone\n");
  });

  test("a platform component's preview block imports the strict policy, a site's never", () => {
    // The dashboard and the portal take the post-quantum hybrid alone; every
    // other site the hybrid, then X25519 for link-preview crawlers.
    for (const slug of PLATFORM_COMPONENTS) {
      const preview = block(generateFragment({ ...MIXED, slug }) ?? "", `${slug}.${ZONE_HOST} {`);
      expect(preview).toInclude("\timport tls-zone-strict\n");
      expect(preview).not.toInclude("\timport tls-zone\n");
      expect(zoneTls(slug)).toBe("import tls-zone-strict");
    }
    expect(generateFragment(MIXED) ?? "").not.toInclude("tls-zone-strict");
    expect(zoneTls("budget")).toBe("import tls-zone");
  });

  test("the preview block imports the locks, by glob", () => {
    const preview = block(generateFragment(MIXED) ?? "", `budget.${ZONE_HOST} {`);
    expect(preview).toInclude(IMPORT_LOCKS);
    for (const line of (generateFragment(MIXED) ?? "").split("\n")) {
      if (!line.includes("/etc/caddy/locks")) continue;
      expect(line.trim()).toBe(IMPORT_LOCKS);
    }
  });

  test("the domain's block imports the locks too, saying whose site it serves; no other block does", () => {
    // The stanza recognises the domain by the variable, never by its name: a
    // domain closes with the preview without the stanza knowing it.
    const manifest = { ...MIXED, domain: { name: "sample-agency.example", aliases: ["shop.sample-agency.example"], active: true } };
    const fragment = generateFragment(manifest) ?? "";
    const preview = block(fragment, `budget.${ZONE_HOST} {`);
    const domain = block(fragment, "sample-agency.example {");
    expect(domain).toInclude(`\tvars ${SITE_VARIABLE} budget\n`);
    expect(domain).toInclude(`\t${IMPORT_LOCKS}\n`);
    expect(fragment.split(preview).join("").split(domain).join("")).not.toInclude("/etc/caddy/locks");
  });

  test("the variable is the one the preview locks match on", () => {
    expect(SITE_VARIABLE).toBe(LOCKS_SITE_VARIABLE);
  });

  test("the site's own domain does not import tls-zone", () => {
    // The server's Cloudflare token only covers the served zone: this domain
    // goes through on_demand.
    const manifest = { ...MIXED, domain: { name: "sample-agency.example", active: true } };
    const domain = block(generateFragment(manifest) ?? "", "sample-agency.example {");
    expect(domain).not.toInclude("tls-zone");
    expect(domain).toInclude("on_demand");
  });
});

describe("preview", () => {
  test("carries the noindex, which its specificity makes it lose", () => {
    // This block comes before the zone's wildcard and therefore does not
    // inherit its header.
    const preview = block(generateFragment(MIXED) ?? "", `budget.${ZONE_HOST} {`);
    expect(preview).toInclude("noindex");
  });

  test("the two blocks share the same routes snippet", () => {
    const manifest = { ...MIXED, domain: { name: "sample-agency.example", active: true } };
    const fragment = generateFragment(manifest) ?? "";
    expect(fragment.match(/import budget-routes/g)).toHaveLength(2);
    expect(fragment.match(/\(budget-routes\) \{/g)).toHaveLength(1);
  });
});

describe("headers specific to the site", () => {
  test("laid in the snippet, hence on every block", () => {
    // Without them, a generator replacing a hand written fragment would
    // silently cut what that fragment allowed: a site that uses the
    // microphone declares a Permissions-Policy for it there, without which it
    // stays silent.
    const manifest = {
      ...MIXED,
      headers: { "Permissions-Policy": "microphone=(self), camera=()" },
    };
    const routes = block(generateFragment(manifest) ?? "", "(budget-routes) {");
    expect(routes).toInclude('header Permissions-Policy "microphone=(self), camera=()"');
  });

  test("a declared X-Robots-Tag does not double the preview block's one", () => {
    // Caddy would then add two headers of the same name, and the engine would
    // read both values.
    const manifest = { ...MIXED, headers: { "X-Robots-Tag": "noindex, nofollow, noarchive" } };
    const fragment = generateFragment(manifest) ?? "";
    const written = fragment.split("\n").filter((l) => l.trim().startsWith("header X-Robots-Tag"));
    expect(written).toHaveLength(1);
    expect(written[0]).toInclude("noarchive");
  });

  test("without a declaration, the default noindex stays on the preview alone", () => {
    const fragment = generateFragment(MIXED) ?? "";
    const preview = block(fragment, `budget.${ZONE_HOST} {`);
    expect(preview).toInclude('header X-Robots-Tag "noindex, nofollow"');
  });

  test("a value validate() refuses is never written, even past validate()", () => {
    // The second barrier: a manifest that reached the generator without the
    // validation, the token's placeholder or a quote that ends the value.
    for (const value of ["{$CLOUDFLARE_API_TOKEN}", "{env.CLOUDFLARE_API_TOKEN}", 'x"\n\trespond "owned', "x\\"]) {
      expect(() => generateFragment({ ...MIXED, headers: { "X-Leak": value } })).toThrow("never written into a Caddy block");
    }
    expect(() => generateFragment({ ...MIXED, headers: { "+X-Leak": "x" } })).toThrow("never written into a Caddy block");
  });

  test("whatever validate() accepts, no placeholder can reach a header line", () => {
    // Values drawn from every printable character, the ones Caddy reads as
    // syntax included, with a fixed seed: the validation keeps some, refuses
    // the others, and the generated lines of the ones it keeps carry no brace,
    // no dollar, and no quote but the two around the value.
    let seed = 20261004;
    const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
    const alphabet = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), "{$", "{env.", "\n", "\t", "é"];
    let kept = 0;
    for (let round = 0; round < 2000; round++) {
      const value = Array.from({ length: 1 + Math.floor(next() * 24) }, () => alphabet[Math.floor(next() * alphabet.length)]).join("");
      const manifest = { ...MIXED, headers: { "X-Fuzz": value } };
      if (validate(manifest).length > 0) {
        expect(() => generateFragment(manifest)).toThrow();
        continue;
      }
      kept++;
      const line = (generateFragment(manifest) ?? "").split("\n").find((l) => l.startsWith("\theader X-Fuzz "))!;
      const inside = line.slice('\theader X-Fuzz "'.length, -1);
      expect(line.endsWith('"')).toBe(true);
      expect(inside).toBe(value);
      expect(inside).not.toMatch(/[{}$"\\`\n\t]/);
    }
    expect(kept).toBeGreaterThan(100);
  });
});

describe("routes", () => {
  test("a top-level route validate() refuses is never written into the matcher", () => {
    for (const route of ['/x\n\theader Leak "{$CLOUDFLARE_API_TOKEN}"', "/x{env.A}", "/a b"]) {
      expect(() => generateFragment({ ...MIXED, routes: [route] })).toThrow("never written into a Caddy block");
    }
    const services = { web: { start: "/bin/web", port: 3040 }, api: { start: "/bin/api", port: 3041, routes: ["/api/*\n}"] } };
    expect(() => generateFragment({ slug: "budget", publicDir: "public", services })).toThrow("never written into a Caddy block");
  });

  test("an exemption validate() refuses is never written into the portal's matcher", () => {
    expect(() => generateFragment({ ...MIXED, portal: true, portalExempt: ["/hook {$A}"] })).toThrow("never written into a Caddy block");
  });

  test("a slug or a service name validate() refuses is never written into a Caddy block, even past validate()", () => {
    // The same second barrier as the routes and the headers: the slug names
    // the block, its snippet and its address, and a service name names a
    // matcher; a `\n`, a brace or a space in either opens a block of the
    // attacker's choosing, which could serve or proxy another host. validate()
    // refuses both, and so must the generator reached without it.
    expect(() => generateFragment({ ...MIXED, slug: 'a\n}\nevil.example.com {\n\trespond "x" 200' })).toThrow("never written into a Caddy block");
    const services = { "web\n}\nevil.example.com {": { start: "/bin/web", port: 3040 } };
    expect(() => generateFragment({ slug: "budget", publicDir: "public", services } as Manifest)).toThrow("never written into a Caddy block");
  });
});

describe("portal", () => {
  const PROTECTED: Manifest = { ...MIXED, portal: true, portalExempt: ["/webhooks/*"] };

  test("a protected site goes through forward_auth in its preview block", () => {
    const preview = block(generateFragment(PROTECTED) ?? "", `budget.${ZONE_HOST} {`);
    expect(preview).toInclude(`forward_auth @portal_guard 127.0.0.1:${PORTAL_PORT} {`);
    expect(preview).toInclude(`reverse_proxy /_portal/* 127.0.0.1:${PORTAL_PORT} {`);
    expect(preview).toInclude("@portal_guard not path /_portal/* /webhooks/*");
    // A path that Caddy and the service would read differently is refused.
    expect(preview).toInclude("@portal_ambiguous expression");
    expect(preview).toInclude('respond @portal_ambiguous "400: ambiguous path" 400');
    // The host the portal believes in comes from Caddy, never from the visitor.
    expect(preview.match(/header_up X-Portal-Hote \{host\}/g)?.length).toBe(2);
  });

  test("the stanza uses no handle, which would form a group with the lock", () => {
    for (const generation of PORTAL_GENERATIONS) {
      for (const line of portalStanza(PROTECTED, generation)) {
        if (line.trimStart().startsWith("#")) continue;
        expect(line).not.toMatch(/\bhandle\b/);
      }
    }
  });

  test("one route, and only to take the visitor's identity headers off before the portal is asked", () => {
    // Order is what this route is for: Caddy keeps it inside, and sorts
    // request_header after forward_auth outside. Anything else slipped into it
    // would run in the order written: nothing else goes in, and the comparison
    // of blocks reads a route in its order (comparison.ts).
    const stanza = portalStanza(PROTECTED)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    const start = stanza.indexOf("route {");
    expect(stanza.filter((line) => /\broute\b/.test(line))).toEqual(["route {"]);
    expect(stanza.slice(start, start + 4)).toEqual([
      "route {",
      "request_header -X-Sitesolide*",
      "request_header -X_sitesolide*",
      `forward_auth @portal_guard 127.0.0.1:${PORTAL_PORT} {`,
    ]);
    expect(stanza).toContain("copy_headers X-Sitesolide-User X-Sitesolide-User-Name X-Sitesolide-Role X-Sitesolide-Agent");
    // The agent key goes after the portal's answer, inside the same route: the portal reads it, the site never does.
    const keyStrip = stanza.indexOf("request_header -Sitesolide-Key");
    expect(keyStrip).toBeGreaterThan(stanza.indexOf("copy_headers X-Sitesolide-User X-Sitesolide-User-Name X-Sitesolide-Role X-Sitesolide-Agent"));
    expect(stanza.slice(keyStrip + 1)).toEqual(["}"]);
    expect(stanza.slice(start)).toEqual([
      "route {",
      "request_header -X-Sitesolide*",
      "request_header -X_sitesolide*",
      `forward_auth @portal_guard 127.0.0.1:${PORTAL_PORT} {`,
      "uri /verifier",
      "header_up X-Portal-Hote {host}",
      "lb_try_duration 5s",
      "header_up X-Portal-Agent-Keys 1",
      "copy_headers X-Sitesolide-User X-Sitesolide-User-Name X-Sitesolide-Role X-Sitesolide-Agent",
      "}",
      "request_header -Sitesolide-Key",
      "}",
    ]);
  });

  test("the identity generation is the stanza from before agent keys: no agent name, the key handed on", () => {
    const earlier = portalStanza(PROTECTED, "identity").map((line) => line.trim());
    expect(earlier).toContain("copy_headers X-Sitesolide-User X-Sitesolide-User-Name X-Sitesolide-Role");
    expect(earlier.join("\n")).not.toContain("Sitesolide-Key");
    expect(earlier.join("\n")).not.toContain("X-Sitesolide-Agent");
  });

  test("a protected block from before agent keys upgrades without --force; only the current one passes agents", () => {
    const before = generateFragment(PROTECTED, "identity")!;
    expect(before).not.toBe(generateFragment(PROTECTED));
    expect(isEarlierGeneration(before, PROTECTED)).toBe(true);
    expect(decideBlock({ manifest: PROTECTED, inService: before, replace: false, doorConfirmed: false })).toBe("upgrades");
    expect(fragmentPassesIdentity(before)).toBe(true);
    expect(fragmentPassesAgents(before)).toBe(false);
    expect(fragmentPassesAgents(generateFragment(PROTECTED)!)).toBe(true);
  });

  test("a block that does not go through the portal takes an agent key off too, and its earlier generation upgrades without --force", () => {
    const current = generateFragment(MIXED)!;
    expect(current).toContain("\trequest_header -Sitesolide-Key\n");
    const before = generateFragment(MIXED, "identity")!;
    expect(before).not.toContain("Sitesolide-Key");
    expect(isEarlierGeneration(before, MIXED)).toBe(true);
    expect(decideBlock({ manifest: MIXED, inService: before, replace: false, doorConfirmed: false })).toBe("upgrades");
  });

  test("the earlier generation is the stanza from before identities, line for line", () => {
    const earlier = portalStanza(PROTECTED, "cookie")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(earlier.slice(-6)).toEqual([
      "@portal_guard not path /_portal/* /webhooks/*",
      `forward_auth @portal_guard 127.0.0.1:${PORTAL_PORT} {`,
      "uri /verifier",
      "header_up X-Portal-Hote {host}",
      "lb_try_duration 5s",
      "}",
    ]);
    expect(earlier.join("\n")).not.toInclude("X-Sitesolide");
    expect(earlier.join("\n")).not.toMatch(/\broute\b/);
  });

  test("whether a block hands the site who is in: the current one does, the earlier one does not", () => {
    expect(fragmentPassesIdentity(generateFragment(PROTECTED)!)).toBe(true);
    expect(fragmentPassesIdentity(generateFragment(PROTECTED, "cookie")!)).toBe(false);
    expect(fragmentPassesIdentity(generateFragment(MIXED)!)).toBe(false);
  });

  test("an unprotected site does not have the stanza", () => {
    expect(generateFragment(MIXED)).not.toInclude("forward_auth");
    expect(portalStanza(MIXED)).toEqual([]);
  });

  /** The strip lines of a text, comments aside, trimmed. */
  const strips = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("request_header -X"));
  const STRIP = IDENTITY_STRIP.map((pattern) => `request_header -${pattern}`);
  const DOMAIN: Manifest = { ...MIXED, domain: { name: "sample-agency.example", active: true } };

  test("the dash and the underscore spellings are both taken off, in Go's canonical case", () => {
    // An app server that merges X_Sitesolide_User with X-Sitesolide-User would
    // otherwise read the visitor's underscore form as the portal's. The case is
    // the one Go gives a name on arrival: X_sitesolide_user, X-Sitesolide_user.
    expect(STRIP).toEqual(["request_header -X-Sitesolide*", "request_header -X_sitesolide*"]);
  });

  test("a site not behind the portal takes the visitor's identity headers off too, in its own block", () => {
    // Turned off from the dashboard, a site would otherwise hand its app the
    // X-Sitesolide-Role: admin a stranger sends.
    const fragment = generateFragment(MIXED)!;
    expect(strips(block(fragment, `budget.${ZONE_HOST} {`))).toEqual(STRIP);
    // Never in the snippet: protected blocks import it, and a strip there would
    // only hold as long as their forward_auth stays inside its route.
    expect(strips(block(fragment, "(budget-routes) {"))).toEqual([]);
  });

  test("so does a customer domain, which never goes through the portal", () => {
    const fragment = generateFragment(DOMAIN)!;
    expect(strips(block(fragment, "sample-agency.example {"))).toEqual(STRIP);
    expect(strips(block(fragment, `budget.${ZONE_HOST} {`))).toEqual(STRIP);
    expect(strips(block(fragment, "(budget-routes) {"))).toEqual([]);
  });

  test("a protected block takes them off inside its route alone", () => {
    const preview = block(generateFragment(PROTECTED)!, `budget.${ZONE_HOST} {`);
    expect(strips(preview)).toEqual(STRIP);
    expect(strips(block(preview, "route {"))).toEqual(STRIP);
  });

  test("the earlier generation took nothing off, protected or not", () => {
    for (const manifest of [MIXED, PROTECTED, DOMAIN]) {
      expect(strips(generateFragment(manifest, "cookie")!)).toEqual([]);
    }
  });

  test("the portal's own block refuses an ambiguous path, which would slip past its allow list", () => {
    // /admin/sharing/..%2f..%2fsante passed Caddy's @dynamic path /sante and
    // reached the admin routes on the portal's port.
    const portal: Manifest = { slug: "portal", port: PORTAL_PORT, publicDir: "public", start: "bun run server.ts", routes: ["/sante"] };
    const preview = block(generateFragment(portal)!, `portal.${ZONE_HOST} {`);
    expect(preview).toInclude("@portal_ambiguous expression");
    expect(preview).toInclude('respond @portal_ambiguous "400: ambiguous path" 400');
    expect(generateFragment(portal, "cookie")).not.toInclude("@portal_ambiguous");
    // Another open site keeps its allow list as it was.
    expect(generateFragment({ ...portal, slug: "library" })).not.toInclude("@portal_ambiguous");
  });
});

/**
 * The block a deployment generates, against the one the machine serves.
 *
 * This decision used to be taken against a copy of every block kept on the
 * workstation. It is taken against the machine now, and it has to keep the two
 * protections it gave: a block edited by hand is never overwritten in silence,
 * and a door changed from the dashboard is caught up without --force.
 */
describe("the site's own domain", () => {
  const OWN: Manifest = { ...MIXED, domain: { name: "sample-agency.example", active: true } };

  test("its other names send to it: the www of a second level domain, every alias and theirs", () => {
    const fragment = generateFragment({ ...OWN, domain: { ...OWN.domain!, aliases: ["sample-agency.test", "shop.sample-agency.example"] } })!;
    const aliases = block(fragment, "www.sample-agency.example, sample-agency.test, www.sample-agency.test, shop.sample-agency.example {");
    expect(aliases).toInclude("\tredir https://sample-agency.example{uri} permanent\n");
    expect(aliases).toInclude("on_demand");
    expect(aliases).not.toInclude("tls-zone");
    expect(aliases).not.toInclude("import budget-routes");
  });

  test("a third level domain with no alias has no other name, and no block to send it", () => {
    const fragment = generateFragment({ ...OWN, domain: { name: "shop.sample-agency.example", active: true } })!;
    expect(fragment).not.toInclude("redir");
  });

  test("behind the portal, guarded as the preview, announcing its host then the site's address", () => {
    const fragment = generateFragment({ ...OWN, portal: true })!;
    const domain = block(fragment, "sample-agency.example {");
    expect(domain).toInclude(`forward_auth @portal_guard 127.0.0.1:${PORTAL_PORT} {`);
    expect(domain.match(/header_up X-Portal-Hote "\{host\} budget\.\{\$SITESOLIDE_ZONE\}"/g)?.length).toBe(2);
    expect(fragmentPassesIdentity(domain)).toBe(true);
    for (const pattern of IDENTITY_STRIP) expect(domain).toInclude(`request_header -${pattern}`);
    // The preview announces its host alone, as before.
    const preview = block(fragment, `budget.${ZONE_HOST} {`);
    expect(preview.match(/header_up X-Portal-Hote \{host\}\n/g)?.length).toBe(2);
  });

  test("open, it takes the visitor's identity headers off and asks no portal", () => {
    const domain = block(generateFragment(OWN)!, "sample-agency.example {");
    expect(domain).not.toInclude("forward_auth");
    for (const pattern of IDENTITY_STRIP) expect(domain).toInclude(`\trequest_header -${pattern}\n`);
  });

  test("each of its blocks serves only while the table carries the domain for this site, and answers a 404 otherwise", () => {
    const fragment = generateFragment({ ...OWN, portal: true })!;
    const gate = [
      "\tmap sample-agency.example {sitesolide_domain} {",
      '\t\tdefault "__unknown"',
      `\t\timport ${DOMAIN_TABLE}`,
      "\t}",
      "\t@domain_active vars {sitesolide_domain} budget",
      "\thandle @domain_active {",
    ].join("\n");
    // The header names the installation by its zone, which Caddy substitutes.
    const off = ["\thandle {", `\t\theader ${INACTIVE_HEADER} "${INACTIVE_VALUE} ${ZONE_HOST}"`, '\t\theader Cache-Control "no-store"', `\t\trespond "${INACTIVE_ANSWER}" 404`, "\t}"].join("\n");
    expect(DOMAIN_TABLE).toBe("/etc/caddy/domaines.map");
    expect(INACTIVE_ANSWER).not.toMatch(/["\\{}\n]/);
    for (const header of ["sample-agency.example {", "www.sample-agency.example {"]) {
      const own = block(fragment, header);
      expect(own).toInclude(gate);
      expect(own).toInclude(off);
      // The table asked for the domain's own name, on every name of it: never
      // {host}, which a map compares exactly against a table in lower case.
      expect(own).not.toInclude("map {host}");
    }
    // Everything the domain's block did, its door and the lock's import
    // among them, inside the first handle; nothing of it outside.
    const served = block(block(fragment, "sample-agency.example {"), "handle @domain_active {");
    for (const line of [`vars ${SITE_VARIABLE} budget`, IMPORT_LOCKS, "forward_auth @portal_guard", "reverse_proxy /_portal/*", "import budget-routes"]) {
      expect(served).toInclude(line);
    }
    const outside = block(fragment, "sample-agency.example {").replace(served, "");
    for (const line of ["/etc/caddy/locks", "forward_auth", "reverse_proxy", "import budget-routes", "request_header"]) expect(outside).not.toInclude(line);
    expect(block(block(fragment, "www.sample-agency.example {"), "handle @domain_active {")).toInclude("\t\tredir https://sample-agency.example{uri} permanent\n");
    // The preview's block has no gate: it answers in either state.
    expect(block(fragment, `budget.${ZONE_HOST} {`)).not.toInclude("domaines.map");
    expect(block(fragment, `budget.${ZONE_HOST} {`)).not.toMatch(/\bhandle\b/);
  });

  test("the gate's two handles are the block's only ones, beside the lock's", () => {
    // The lock's handles, imported inside the first, form a group there with
    // nothing of the site's: rule 3 of fragment.ts's header holds inside it.
    const own = block(generateFragment({ ...OWN, lock: true })!, "sample-agency.example {");
    const handles = own.split("\n").filter((line) => !line.trimStart().startsWith("#") && /\bhandle\b/.test(line));
    expect(handles.map((line) => line.trim())).toEqual(["handle @domain_active {", "handle {"]);
  });

  test("a value of the header says switched off whichever installation wrote it, and nothing else does", () => {
    for (const value of ["inactive", "inactive test-zone.invalid", "inactive other-zone.invalid"]) expect(isSwitchedOff(value)).toBe(true);
    for (const value of [null, undefined, "", "inactivetest-zone.invalid", "active test-zone.invalid", "Inactive"]) expect(isSwitchedOff(value)).toBe(false);
  });

  test("whether the block in service switches the domain off with the table, read on every block of its names", () => {
    const withAlias: Manifest = { ...OWN, domain: { ...OWN.domain!, aliases: ["sample-agency.test"] } };
    for (const manifest of [OWN, withAlias, { ...withAlias, portal: true as const }, { ...withAlias, lock: true as const }]) {
      expect(gatesDomain(generateFragment(manifest), manifest)).toBe(true);
      // Generated before the gate, or with the proxies of before.
      expect(gatesDomain(generateFragment(manifest, "agent", "hidden", "gated", "peer"), manifest)).toBe(true);
      expect(gatesDomain(generateFragment(manifest, "agent", "hidden", "closable"), manifest)).toBe(false);
      expect(gatesDomain(generateFragment(manifest, "agent", "hidden", "open"), manifest)).toBe(false);
    }
    expect(gatesDomain(null, OWN)).toBe(false);
    expect(gatesDomain(generateFragment(OWN), MIXED)).toBe(false);
    // The domain's block gated, its other names' block left without it.
    const gated = generateFragment(withAlias)!;
    const bare = gated.replace(block(gated, "www.sample-agency.example, sample-agency.test, www.sample-agency.test {"), "www.sample-agency.example, sample-agency.test, www.sample-agency.test {\n\tredir https://sample-agency.example{uri} permanent\n}");
    expect(gatesDomain(bare, withAlias)).toBe(false);
    // Without the fallback, the domain switched off would not say so.
    expect(gatesDomain(gated.replace("\thandle {\n", "\troute {\n"), withAlias)).toBe(false);
  });

  test("a hand edit that moves lines out of the gate, or leaves a block of the domain's names without it, is a hand edit", () => {
    const withAlias: Manifest = { ...OWN, portal: true, domain: { ...OWN.domain!, aliases: ["sample-agency.test"] } };
    const gated = generateFragment(withAlias)!;
    const domainBlock = block(gated, "sample-agency.example {");
    const outside = gated.replace(domainBlock, domainBlock.replace("\t\timport budget-routes\n", "").replace("\thandle {\n", "\timport budget-routes\n\thandle {\n"));
    const aliases = block(gated, "www.sample-agency.example, sample-agency.test, www.sample-agency.test {");
    const bare = gated.replace(aliases, "www.sample-agency.example, sample-agency.test, www.sample-agency.test {\n\ttls {\n\t\ton_demand\n\t\tprotocols tls1.3\n\t\tcurves x25519mlkem768 x25519\n\t}\n\tredir https://sample-agency.example{uri} permanent\n}");
    for (const edited of [outside, bare]) {
      expect(edited).not.toBe(gated);
      expect(isEarlierGeneration(edited, withAlias)).toBe(false);
      expect(decideBlock({ manifest: withAlias, inService: edited, replace: false, doorConfirmed: true })).toBe("diverged");
      expect(domainLeftOpen(withAlias, { block: edited, caddyfile: null, locks: null })).toBe("the Caddy block in service is not the one this sitesolide.json generates");
    }
  });

  test("no block of an earlier generation holds a handle: they compare as they did before handles counted whole", () => {
    const manifests: Manifest[] = [MIXED, API, OWN, { ...OWN, portal: true }, { ...OWN, lock: true, domain: { ...OWN.domain!, aliases: ["sample-agency.test"] } }];
    for (const manifest of manifests) {
      for (const generation of PORTAL_GENERATIONS) {
        for (const files of FILE_GENERATIONS) {
          for (const domains of DOMAIN_GENERATIONS.filter((one) => one !== "gated")) {
            for (const forwarded of FORWARD_GENERATIONS) {
              const earlier = generateFragment(manifest, generation, files, domains, forwarded)!;
              expect(earlier.split("\n").filter((line) => !line.trimStart().startsWith("#") && /\bhandle\b/.test(line))).toEqual([]);
            }
          }
        }
      }
    }
  });

  test("a name validate() refuses is never written into a block, even past validate()", () => {
    for (const name of ["Sample-Agency.example", "sample-agency.example {\n\trespond owned", "{env.CLOUDFLARE_API_TOKEN}.example"]) {
      expect(() => generateFragment({ ...OWN, domain: { name, active: true } })).toThrow("never written into a Caddy block");
      expect(() => generateFragment({ ...OWN, domain: { name: "sample-agency.example", aliases: [name], active: true } })).toThrow("never written into a Caddy block");
    }
  });

  test("the block the release before wrote, served whether the table carries the domain or not, is upgraded without --force", () => {
    const before = generateFragment(OWN, "agent", "hidden", "closable")!;
    expect(before).not.toInclude(DOMAIN_TABLE);
    expect(isEarlierGeneration(before, OWN)).toBe(true);
    expect(decideBlock({ manifest: OWN, inService: before, replace: false, doorConfirmed: false })).toBe("upgrades");
    // Before the visitor's address too, and behind the portal.
    const closed = { ...OWN, portal: true as const };
    expect(decideBlock({ manifest: closed, inService: generateFragment(closed, "agent", "hidden", "closable", "peer"), replace: false, doorConfirmed: false })).toBe("upgrades");
    // Its door changed since by the dashboard: followed.
    expect(decideBlock({ manifest: closed, inService: before, replace: false, doorConfirmed: true })).toBe("follows-door");
    // Hand-edited: still a hand edit.
    expect(decideBlock({ manifest: OWN, inService: `${before}\n\theader X-Extra yes`, replace: false, doorConfirmed: false })).toBe("diverged");
    expect(isEarlierGeneration(generateFragment(OWN)!, OWN)).toBe(false);
    // Without a domain, the three generations are one block.
    expect(generateFragment(MIXED, "agent", "hidden", "closable")).toBe(generateFragment(MIXED));
  });

  test("the block from before the sites fell back to X25519 is upgraded without --force", () => {
    // A site with its own domain: its on-demand blocks named the hybrid alone.
    const before = generateFragment(OWN, "agent", "hidden", "gated", "visitor", "hybrid")!;
    expect(before).toInclude("\t\tcurves x25519mlkem768\n");
    expect(generateFragment(OWN)!).toInclude("\t\tcurves x25519mlkem768 x25519\n");
    expect(isEarlierGeneration(before, OWN)).toBe(true);
    expect(decideBlock({ manifest: OWN, inService: before, replace: false, doorConfirmed: false })).toBe("upgrades");
    expect(domainLeftOpen({ ...OWN, portal: true }, { block: generateFragment({ ...OWN, portal: true }, "identity", "hidden", "gated", "visitor", "hybrid"), caddyfile: null, locks: null })).toBeNull();
    // A platform component: its preview block imported the zone's snippet.
    for (const slug of PLATFORM_COMPONENTS) {
      const component = { ...MIXED, slug };
      const earlier = generateFragment(component, "agent", "hidden", "gated", "visitor", "hybrid")!;
      expect(earlier).toInclude("\timport tls-zone\n");
      expect(isEarlierGeneration(earlier, component)).toBe(true);
    }
    // A site without a domain: the two generations are one block.
    expect(generateFragment(MIXED, "agent", "hidden", "gated", "visitor", "hybrid")).toBe(generateFragment(MIXED));
  });

  test("the block of 0.21.0, which named neither protocols nor curves, is upgraded without --force", () => {
    for (const manifest of [OWN, { ...OWN, portal: true as const }]) {
      const before = generateFragment(manifest, "identity", "hidden", "gated", "visitor", "classic")!;
      expect(before).toInclude("\ttls {\n\t\ton_demand\n\t}\n");
      expect(before).not.toInclude("curves");
      expect(decideBlock({ manifest, inService: before, replace: false, doorConfirmed: false })).toBe("upgrades");
    }
  });

  test("the block an earlier release wrote, its domain alone and open, is upgraded without --force", () => {
    const earlier = generateFragment(OWN, "agent", "hidden", "open")!;
    expect(earlier).not.toInclude(SITE_VARIABLE);
    expect(isEarlierGeneration(earlier, OWN)).toBe(true);
    expect(decideBlock({ manifest: OWN, inService: earlier, replace: false, doorConfirmed: false })).toBe("upgrades");
    // Two releases behind, before the identities too.
    expect(decideBlock({ manifest: OWN, inService: generateFragment(OWN, "cookie", "plain", "open"), replace: false, doorConfirmed: false })).toBe("upgrades");
    // Closed since by the dashboard: the door is followed.
    expect(decideBlock({ manifest: { ...OWN, portal: true }, inService: earlier, replace: false, doorConfirmed: true })).toBe("follows-door");
    // Without a domain, the two generations are one block.
    expect(generateFragment(MIXED, "agent", "hidden", "open")).toBe(generateFragment(MIXED));
  });
});

describe("a closed site's domain switched on: what Caddy serves must close it", () => {
  const OWN: Manifest = { ...MIXED, portal: true, domain: { name: "sample-agency.example", active: false } };
  const STATIC: Manifest = { slug: "notes", publicDir: "dist", lock: true, domain: { name: "notes.example", active: false } };
  const CADDYFILE = "https:// {\n\tvars sitesolide_site {folder}\n\timport /etc/caddy/locks/*.caddy\n}\n";
  const locks = (slug: string) => buildFragment([{ slug, host: `${slug}.test-zone.invalid`, lock: true, code: "K7M2PQ" }]);
  const earlier = (slug: string) => locks(slug).replace(new RegExp(`^@lock_host_${slug} expression .*$`, "m"), `@lock_host_${slug} host ${slug}.test-zone.invalid`);

  test("an app: the block this manifest generates, nothing else", () => {
    expect(domainLeftOpen(OWN, { block: generateFragment(OWN), caddyfile: null, locks: null })).toBeNull();
    // A block whose proxies predate the visitor's address, or that predates
    // the gate, closes the domain all the same once switched on.
    for (const [domains, forwarded] of [
      ["gated", "peer"],
      ["closable", "visitor"],
      ["closable", "peer"],
    ] as const) {
      expect(domainLeftOpen(OWN, { block: generateFragment(OWN, "agent", "hidden", domains, forwarded), caddyfile: null, locks: null })).toBeNull();
    }
    for (const block of [null, generateFragment(OWN, "agent", "hidden", "open"), generateFragment({ ...OWN, domain: { ...OWN.domain!, aliases: ["shop.sample-agency.example"] } })]) {
      expect(domainLeftOpen(OWN, { block, caddyfile: null, locks: null })).toBe("the Caddy block in service is not the one this sitesolide.json generates");
    }
  });

  test("a static site: a Caddyfile whose nameless block says whose site it serves", () => {
    expect(domainLeftOpen(STATIC, { block: null, caddyfile: CADDYFILE, locks: locks("notes") })).toBeNull();
    expect(domainLeftOpen(STATIC, { block: null, caddyfile: "https:// {\n}\n", locks: locks("notes") })).toBe("the Caddyfile in service predates closing a static site's own domain");
  });

  test("a code: its stanza in the form that closes every address, read as the gatekeeper reads it", () => {
    expect(domainLeftOpen(STATIC, { block: null, caddyfile: CADDYFILE, locks: earlier("notes") })).toBe("the code's stanza in service predates closing a site's own domain");
    expect(domainLeftOpen(STATIC, { block: null, caddyfile: CADDYFILE, locks: null })).toBe("the code's stanza in service predates closing a site's own domain");
    expect(domainLeftOpen(STATIC, { block: null, caddyfile: CADDYFILE, locks: locks("other") })).toBe("the code's stanza in service predates closing a site's own domain");
    for (const fragment of [locks("notes"), earlier("notes"), locks("other")]) {
      expect(domainLeftOpen(STATIC, { block: null, caddyfile: CADDYFILE, locks: fragment }) === null).toBe(stanzaClosesEveryAddress(fragment, "notes"));
    }
  });
});

describe("the block against the one in service", () => {
  const OPEN: Manifest = { slug: "budget", port: 3030, start: "bun run server.ts" };
  const CLOSED: Manifest = { ...OPEN, portal: true };
  const block = (manifest: Manifest) => generateFragment(manifest) as string;
  const decide = (manifest: Manifest, inService: string | null, replace = false, doorConfirmed = false) =>
    decideBlock({ manifest, inService, replace, doorConfirmed });

  test("none in service, or the same directives: deposited", () => {
    expect(decide(OPEN, null)).toBe("deposit");
    expect(decide(OPEN, block(OPEN))).toBe("deposit");
    // Comments do not count: a block whose text differs by them alone is the same.
    expect(decide(OPEN, `# a comment\n${block(OPEN)}`)).toBe("deposit");
  });

  test("different by the door alone, the machine carrying that door: it follows the dashboard", () => {
    // The dashboard closed the site: the manifest read on the machine says
    // portal, the block in service is still the open one.
    expect(decide(CLOSED, block(OPEN), false, true)).toBe("follows-door");
    expect(decide(OPEN, block(CLOSED), false, true)).toBe("follows-door");
  });

  test("different by the door, without the machine confirming it: the local door does not win in silence", () => {
    expect(decide(CLOSED, block(OPEN))).toBe("diverged");
  });

  test("different by anything else: refused, even with the door confirmed", () => {
    const edited = block({ ...OPEN, port: 3031 });
    expect(decide(OPEN, edited)).toBe("diverged");
    expect(decide(CLOSED, block({ ...OPEN, port: 3031 }), false, true)).toBe("diverged");
  });

  test("--force replaces what differs", () => {
    expect(decide(OPEN, block({ ...OPEN, port: 3031 }), true)).toBe("forced");
  });

  test("what the manifest on the machine generates is the generator's own: a changed manifest replaces it without --force", () => {
    // The dashboard's own manifest gained headers: the block in service is
    // the one its previous manifest, deposited on the machine, generates, and
    // `upgrade`, which never forces, stopped there on every machine.
    const before: Manifest = { ...OPEN, port: 3031 };
    const decideWith = (manifest: Manifest, inService: string, previous: Manifest | null) => decideBlock({ manifest, inService, replace: false, doorConfirmed: true, previous });
    expect(decideWith(OPEN, block(before), before)).toBe("manifest-changed");
    expect(decideWith({ ...OPEN, headers: { "X-Frame-Options": "DENY" } }, block(OPEN), OPEN)).toBe("manifest-changed");
    // As an earlier release generated it from that manifest, too.
    expect(decideWith(OPEN, generateFragment(before, "cookie")!, before)).toBe("manifest-changed");
    // A block edited by hand matches neither, and still stops the deployment.
    expect(decideWith(OPEN, `${block(before)}\nheader X-Hand "edited"\n`, before)).toBe("diverged");
    expect(decideWith(OPEN, block({ ...OPEN, port: 3032 }), before)).toBe("diverged");
    expect(decideWith(OPEN, block(before), null)).toBe("diverged");
  });

  test("a project without a block has nothing to decide", () => {
    expect(decide({ slug: "brochure", publicDir: "public" }, "anything")).toBe("deposit");
  });

  test("a protected block from before identities is upgraded without --force", () => {
    const earlier = generateFragment(CLOSED, "cookie")!;
    expect(isEarlierGeneration(earlier, CLOSED)).toBe(true);
    expect(decide(CLOSED, earlier)).toBe("upgrades");
    expect(isEarlierGeneration(block(CLOSED), CLOSED)).toBe(false);
  });

  test("so is an open one, which gains the strip of the visitor's identity headers", () => {
    // Every open block on the machine today: none of them needs --force.
    const earlier = generateFragment(OPEN, "cookie")!;
    expect(isEarlierGeneration(earlier, OPEN)).toBe(true);
    expect(decide(OPEN, earlier)).toBe("upgrades");
    expect(isEarlierGeneration(block(OPEN), OPEN)).toBe(false);
    // And the dashboard closed it since: the door is followed all the same.
    expect(decide(CLOSED, earlier, false, true)).toBe("follows-door");
  });

  test("the routes snippet moved inside the route, ahead of forward_auth, is a hand edit", () => {
    // Every line still there: only the order inside the route says the site is
    // served before the portal is asked.
    const moved = block(CLOSED)
      .replace("\timport budget-routes\n", "")
      .replace("\troute {\n", "\troute {\n\t\timport budget-routes\n");
    expect(moved).not.toBe(block(CLOSED));
    expect(decide(CLOSED, moved)).toBe("diverged");
  });

  test("the dashboard's door is followed whichever release wrote the block in service", () => {
    // A dashboard not yet upgraded closed the site with the earlier stanza.
    expect(decide(OPEN, generateFragment(CLOSED, "cookie"), false, true)).toBe("follows-door");
    expect(decide(OPEN, generateFragment(CLOSED, "cookie"))).toBe("diverged");
  });

  test("the file server hides .git and .env; a block from before it did is upgraded without --force", () => {
    const SERVED: Manifest = { ...OPEN, publicDir: "public" };
    expect(block(SERVED)).toInclude("\tfile_server {\n\t\thide .git .env*\n\t}");
    const before = generateFragment(SERVED, "agent", "plain")!;
    expect(before).toInclude("\tfile_server\n");
    expect(isEarlierGeneration(before, SERVED)).toBe(true);
    expect(decide(SERVED, before)).toBe("upgrades");
    // Both releases behind at once: a protected block from before identities
    // and before hide.
    const closed = { ...SERVED, portal: true as const };
    expect(decide(closed, generateFragment(closed, "cookie", "plain"))).toBe("upgrades");
    expect(decide({ ...SERVED, portal: undefined }, generateFragment(closed, "cookie", "plain"), false, true)).toBe("follows-door");
    // A project of several services serving files hides them too; one with no
    // public folder has no file server, and its block did not change.
    expect(generateFragment({ slug: "lab", publicDir: "public", services: { web: { start: "x", port: 3040 } } })).toInclude("hide .git .env*");
    expect(block(OPEN)).not.toInclude("file_server");
    expect(isEarlierGeneration(block(OPEN), OPEN)).toBe(false);
    // Hand-edited before hide: still a hand edit.
    expect(decide(SERVED, `${before}\n\theader X-Extra yes`)).toBe("diverged");
  });

  test("every proxy hands its service the visitor's address; a block from before it did is upgraded without --force", () => {
    const SERVED: Manifest = { ...OPEN, publicDir: "public" };
    const forwarded = "{\n\t\theader_up X-Forwarded-For {client_ip}\n\t}\n";
    expect(block(OPEN)).toInclude(`\treverse_proxy 127.0.0.1:${OPEN.port} ${forwarded}`);
    expect(block(SERVED)).toInclude(`\treverse_proxy @dynamic 127.0.0.1:${OPEN.port} ${forwarded}`);
    const before = generateFragment(SERVED, "agent", "hidden", "closable", "peer")!;
    expect(before).toInclude(`\treverse_proxy @dynamic 127.0.0.1:${OPEN.port}\n`);
    expect(before).not.toInclude("X-Forwarded-For");
    expect(isEarlierGeneration(before, SERVED)).toBe(true);
    expect(decide(SERVED, before)).toBe("upgrades");
    // Three releases behind at once: before identities, before hide, before the visitor's address.
    const closed = { ...SERVED, portal: true as const };
    expect(decide(closed, generateFragment(closed, "cookie", "plain", "closable", "peer"))).toBe("upgrades");
    // The portal's own stanza is not a service of the project's: it keeps its form.
    expect(block(closed)).toInclude("\treverse_proxy /_portal/* 127.0.0.1:");
    expect(block(closed)).not.toInclude("forward_auth @portal_guard 127.0.0.1:3026 {\n\t\t\theader_up X-Forwarded-For");
    // Hand-edited before the visitor's address: still a hand edit.
    expect(decide(SERVED, `${before}\n\theader X-Extra yes`)).toBe("diverged");
  });

  test("an earlier block edited by hand is still a hand edit", () => {
    const edited = generateFragment({ ...CLOSED, port: 3031 }, "cookie")!;
    expect(isEarlierGeneration(edited, CLOSED)).toBe(false);
    expect(decide(CLOSED, edited)).toBe("diverged");
    expect(decide(CLOSED, `${generateFragment(CLOSED, "cookie")}\n\theader X-Extra yes`)).toBe("diverged");
  });
});

