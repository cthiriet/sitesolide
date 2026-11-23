/**
 * What www.<zone> answers, in a real Caddy on the workstation (admin off, free
 * port, stopped by its PID), the wildcard block as the Caddyfile writes it.
 * On a public machine it sends to the bare domain; on a tailnet-only one,
 * whose bare domain never answers, it answers 404 itself. Either way nothing
 * of a folder is served on that name, not even one called www.
 *
 * NEVER `caddy stop`, `caddy start` or `caddy reload`: they address the
 * administration API of the instance in service, whatever `--config` says.
 * See the Production section of AGENTS.md. Skipped with no `caddy`.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { block, freePort, waitFor } from "./caddy-lab";

const CADDY = Bun.which("caddy");
const REPO_ROOT = join(import.meta.dir, "..", "..");
const ZONE = "example.localhost";
const CADDYFILE = readFileSync(join(REPO_ROOT, "infra", "caddy", "Caddyfile"), "utf8");
let caddy: ReturnType<typeof Bun.spawn> | undefined;
let folder = "";
afterEach(() => {
  caddy?.kill();
  caddy = undefined;
  if (folder !== "") rmSync(folder, { recursive: true, force: true });
});

/** The wildcard block on a local port, the mode as the zone file states it; undefined leaves the variable out. */
async function serve(tailnetOnly: string | undefined, port: number): Promise<void> {
  folder = mkdtempSync(join(tmpdir(), "www-"));
  for (const slug of ["www", "site"]) {
    mkdirSync(join(folder, "sites", slug, "public"), { recursive: true });
    writeFileSync(join(folder, "sites", slug, "public", "index.html"), `${slug} folder`);
  }
  mkdirSync(join(folder, "caddy-sites"));
  mkdirSync(join(folder, "locks"));
  const wildcard = block(CADDYFILE, "*.{$SITESOLIDE_ZONE} {")
    .replace("*.{$SITESOLIDE_ZONE} {", `http://*.${ZONE}:${port} {`)
    .replace("\timport tls-zone\n", "")
    .replaceAll("/srv/sites/", `${folder}/sites/`)
    .replace("root /etc/caddy/sites", `root ${folder}/caddy-sites`)
    .replace("/etc/caddy/locks/*.caddy", `${folder}/locks/*.caddy`);
  writeFileSync(join(folder, "Caddyfile"), ["{", "\tadmin off", "\tauto_https off", "}", block(CADDYFILE, "(commun) {"), wildcard].join("\n"));
  const env: Record<string, string | undefined> = { ...process.env, SITESOLIDE_SLUG: "{labels.2}", SITESOLIDE_ZONE: ZONE, HOME: folder, XDG_DATA_HOME: join(folder, "data"), XDG_CONFIG_HOME: join(folder, "config") };
  delete env.SITESOLIDE_TAILNET_ONLY;
  if (tailnetOnly !== undefined) env.SITESOLIDE_TAILNET_ONLY = tailnetOnly;
  caddy = Bun.spawn([CADDY!, "run", "--config", join(folder, "Caddyfile"), "--adapter", "caddyfile"], { env, stdout: "ignore", stderr: "ignore" });
  await waitFor(`http://127.0.0.1:${port}/`);
}

const get = (port: number, host: string, path = "/") => fetch(`http://127.0.0.1:${port}${path}`, { headers: { Host: `${host}:${port}` }, redirect: "manual" });

describe.skipIf(CADDY === null)("www.<zone> in a real Caddy", () => {
  for (const [label, value] of [["empty", ""], ["left out, a zone file from before", undefined]] as const) {
    test(`public, the mode ${label}: a permanent redirect to the bare domain, nothing served`, async () => {
      const port = freePort();
      await serve(value, port);
      const response = await get(port, `www.${ZONE}`, "/index.html?a=1");
      expect(response.status).toBe(301);
      expect(response.headers.get("location")).toBe(`https://${ZONE}/index.html?a=1`);
      expect(await response.text()).not.toInclude("www folder");
    });
  }

  test("tailnet-only: a 404 of its own, no redirect, nothing of the www folder", async () => {
    const port = freePort();
    await serve("1", port);
    for (const path of ["/", "/index.html"]) {
      const response = await get(port, `www.${ZONE}`, path);
      expect(response.status).toBe(404);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toBe("");
    }
  });

  test("tailnet-only: the previews are served as before", async () => {
    const port = freePort();
    await serve("1", port);
    const response = await get(port, `site.${ZONE}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("site folder");
  });
});
