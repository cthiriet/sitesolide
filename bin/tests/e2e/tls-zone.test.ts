import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Manifest } from "../../cli/manifest";
import { FIRST_CERTIFICATE_MS, TLS_ZONE_FILE, TLS_ZONE_STATES } from "../../cli/tls";
import { REPO, run, TEST_EMAIL, TEST_ZONE } from "./run";
import { createFakeVm, type FakeVm } from "./fake-vm";
import { configFile } from "../config-file";

/**
 * bin/deploy-caddy.sh and the zone's TLS policy, /etc/caddy/tls-zone.caddy,
 * which the Caddyfile imports by name: really run in front of a simulated VM
 * whose fake ssh answers the reading of that policy from what the test lays.
 *
 * A machine without the file stops before any write, whatever token it
 * holds: setup alone lays it. Nothing lists the zone's sites for the ask
 * endpoint any more, /etc/caddy/zone-names, which manual DNS, removed, had
 * every deposit, deploy and removal write. No test touches a machine: the
 * fake ssh only accepts the tests' host, and the accepted writes are never
 * executed.
 */

const TEMP_DIRS: string[] = [];
let vm: FakeVm;

afterEach(() => {
  vm?.cleanup();
  for (const folder of TEMP_DIRS.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A repository holding the real scripts and the real Caddyfile, as a deployment hands them. */
function testRepo(): string {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "repo-tls-")));
  TEMP_DIRS.push(repo);
  mkdirSync(join(repo, "bin"));
  for (const name of ["cli", "config.sh", "deploy-caddy.sh", "generate-domains.sh", "portal-guard.ts"]) symlinkSync(join(REPO, "bin", name), join(repo, "bin", name));
  mkdirSync(join(repo, "infra", "caddy"), { recursive: true });
  writeFileSync(join(repo, "infra", "caddy", "Caddyfile"), readFileSync(join(REPO, "infra", "caddy", "Caddyfile"), "utf8"));
  return repo;
}

async function deployCaddy(arguments_: string[] = [], name = "deploy-caddy.sh"): Promise<{ code: number; output: string; error: string }> {
  const proc = Bun.spawn(["bash", join(testRepo(), "bin", name), ...arguments_], {
    stdout: "pipe",
    stderr: "pipe",
    // The zone has no default, and the test's resolves nowhere.
    env: { ...process.env, ...vm.env, SITESOLIDE_ZONE: TEST_ZONE, SITESOLIDE_EMAIL: TEST_EMAIL },
  });
  const [output, error] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, output, error };
}

/**
 * A machine in service whose Caddyfile differs from the repository's, every
 * write accepted. No landing, so that the verification queries nothing: its
 * two addresses would resolve nowhere.
 */
function machineInService(state: string, validates: boolean): void {
  vm = createFakeVm();
  vm.setTlsZoneState(state);
  vm.writeFile("/etc/caddy/Caddyfile", "# the Caddyfile of 0.6\n");
  vm.acceptWrites([`ls -A /srv/sites/${TEST_ZONE}/public`]);
  if (validates) vm.answer("caddy validate", "Valid configuration\n");
}

/** The first log line that holds every one of these, by index; -1 when none does. */
function lineWith(logs: string[], ...parts: string[]): number {
  return logs.findIndex((line) => parts.every((part) => line.includes(part)));
}

describe("bin/deploy-caddy.sh and a machine without a policy it can use", () => {
  test("with no policy, stops before any write, and lays none", async () => {
    machineInService(TLS_ZONE_STATES.none, true);
    const r = await deployCaddy();
    expect(r.code).toBe(1);
    expect(r.error).toContain(`STOP: ${TLS_ZONE_FILE} is missing`);
    expect(r.error).toContain("sitesolide setup lays it");
    const logs = vm.logs();
    expect(logs.filter((line) => line.startsWith("ACCEPTED") || line.startsWith("REFUSED"))).toEqual([]);
    expect(logs.at(-1)).toBe("LOCK release deploy-caddy");
  });

  test("a policy file that holds no policy, empty or cut short: stops before any write, naming the file", async () => {
    machineInService(TLS_ZONE_STATES.unrecognised, true);
    const r = await deployCaddy();
    expect(r.code).toBe(1);
    expect(r.error).toContain(`STOP: ${TLS_ZONE_FILE} holds no TLS policy this release recognises`);
    // The on_demand policy of manual DNS reads the same: said, for the machine that still holds it.
    expect(r.error).toContain("A machine set up with manual DNS, removed, holds its on_demand policy there");
    expect(vm.logs().filter((line) => line.startsWith("ACCEPTED") || line.startsWith("REFUSED"))).toEqual([]);
    expect(vm.logs().at(-1)).toBe("LOCK release deploy-caddy");
  });

  test("an answer it does not recognise stops it the same way", async () => {
    machineInService("tls-zone: perhaps", true);
    const r = await deployCaddy();
    expect(r.code).toBe(1);
    expect(r.error).toContain(`the state of ${TLS_ZONE_FILE} could not be read`);
    expect(vm.logs().filter((line) => line.startsWith("ACCEPTED"))).toEqual([]);
  });
});

describe("bin/deploy-caddy.sh and a policy already in place", () => {
  test("a provider's: not laid, the zone's sites listed nowhere, the transaction as before", async () => {
    machineInService(TLS_ZONE_STATES.dns, true);
    const r = await deployCaddy();
    expect(r.code).toBe(0);
    expect(r.output).not.toContain("TO LAY");
    const logs = vm.logs();
    expect(lineWith(logs, TLS_ZONE_FILE, "ACCEPTED")).toBe(-1);
    expect(lineWith(logs, "zone-names")).toBe(-1);
    expect(r.output).not.toContain("the zone's sites");
  });

  test("in a dry run: nothing written", async () => {
    vm = createFakeVm();
    vm.setTlsZoneState(TLS_ZONE_STATES.dns);
    vm.writeFile("/etc/caddy/Caddyfile", "# another Caddyfile\n");
    const r = await deployCaddy(["--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.output).toContain("TO DEPOSIT /etc/caddy/Caddyfile");
    expect(vm.logs().filter((line) => line.startsWith("ACCEPTED") || line.startsWith("REFUSED"))).toEqual([]);
  });
});

describe("sitesolide deploy and remove write no list of the zone's sites", () => {
  // Removed as any site is; deployed over SSH, a platform component alone.
  const SHOWCASE: Manifest = { slug: "sample-zone", publicDir: "public" };
  const COMPONENT: Manifest = { slug: "dashboard", start: "/usr/local/bin/bun run server.ts", port: 3022, publicDir: "public" };
  const INSTALL = `ACCEPTED sudo install -m 644 -o sample -g sample /dev/stdin /srv/sites/${COMPONENT.slug}/sitesolide.json`;

  function project(manifest: Manifest = COMPONENT): string {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "project-zone-")));
    TEMP_DIRS.push(folder);
    writeFileSync(join(folder, "sitesolide.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    mkdirSync(join(folder, "public"));
    writeFileSync(join(folder, "public", "index.html"), "<p>test</p>\n");
    return folder;
  }

  /** A configuration aiming at a zone that does not resolve: the final check reaches nobody. */
  function home(): Record<string, string> {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "home-zone-")));
    TEMP_DIRS.push(folder);
    mkdirSync(join(folder, ".config", "sitesolide"), { recursive: true });
    writeFileSync(join(folder, ".config", "sitesolide", "config.json"), configFile({ zone: TEST_ZONE, email: TEST_EMAIL }));
    return { HOME: folder, SITESOLIDE_CONFIG_DIR: join(folder, ".config", "sitesolide") };
  }

  /** A machine carrying the component, whose Caddy accepts the block. No landing: its addresses would resolve nowhere. */
  function carrying(state?: string): void {
    vm = createFakeVm();
    if (state !== undefined) vm.setTlsZoneState(state);
    vm.writeManifest(COMPONENT.slug, `${JSON.stringify(COMPONENT, null, 2)}\n`);
    vm.acceptWrites([`ls -A /srv/sites/${TEST_ZONE}/public`]);
    vm.answer("test -f /etc/systemd/system/dashboard.service", "ABSENT\n");
    vm.answer("caddy validate", "Valid configuration\n");
  }

  test("deploy: the files in place, nothing listed, and the check fails at once, no first certificate waited for", async () => {
    carrying();
    const started = Date.now();
    const r = await run(project(), ["deploy"], { vm, env: home() });
    expect(r.error).toContain(`https://${COMPONENT.slug}.${TEST_ZONE}/ unreachable`);
    expect(Date.now() - started).toBeLessThan(FIRST_CERTIFICATE_MS / 3);
    const logs = vm.logs();
    expect(logs.indexOf(INSTALL)).toBeGreaterThan(-1);
    expect(lineWith(logs, "zone-names")).toBe(-1);
    expect(r.all).not.toContain("zone-names");
    expect(r.all).not.toContain("no answer yet");
  });

  test("remove: the folder gone, nothing listed", async () => {
    vm = createFakeVm();
    vm.writeManifest(SHOWCASE.slug, `${JSON.stringify(SHOWCASE, null, 2)}\n`);
    vm.acceptWrites();
    const r = await run(project(SHOWCASE), ["remove", "--confirm", SHOWCASE.slug], { vm, env: home() });
    const logs = vm.logs();
    const gone = logs.indexOf(`ACCEPTED sudo rm -rf /srv/sites/${SHOWCASE.slug}`);
    expect(gone).toBeGreaterThan(-1);
    expect(lineWith(logs, "zone-names")).toBe(-1);
    expect(r.all).not.toContain("zone-names");
  });

  test("in a dry run, says nothing of them", async () => {
    const r = await run(project(), ["deploy", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.all).not.toContain("zone-names");
  });
});

describe("bin/generate-domains.sh", () => {
  test("reloads Caddy with the table, lists no site of the zone, and checks the shared service", async () => {
    vm = createFakeVm();
    vm.acceptWrites();
    const r = await deployCaddy([], "generate-domains.sh");
    expect(r.code).toBe(0);
    expect(r.error).not.toContain("zone-names");
    const logs = vm.logs();
    const reload = lineWith(logs, "sudo systemctl reload caddy");
    expect(reload).toBeGreaterThan(-1);
    expect(lineWith(logs, "zone-names")).toBe(-1);
    expect(logs.filter((line) => line.startsWith("REFUSED"))).toEqual([]);
    expect(logs).toContain("ACCEPTED sudo curl -fsS http://127.0.0.1:3001/health && echo");
  });
});
