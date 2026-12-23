import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO, TEST_EMAIL, TEST_ZONE, zoneFileOf } from "./run";
import { createFakeVm, type FakeVm } from "./fake-vm";
import { configFile } from "../config-file";

/**
 * bin/deploy-caddy.sh on a tailnet-only installation, really run in front of
 * a simulated VM: the zone file says so, SITESOLIDE_TAILNET_ONLY=1, from the
 * workstation's configuration alone; a zone file that changed is deposited
 * even with the Caddyfile unchanged, and the long-running services that read
 * it are restarted; the bare domain is neither waited for nor probed. No test
 * touches a machine: the fake ssh only accepts the tests' host, and the
 * accepted writes are never executed.
 */

const TEMP_DIRS: string[] = [];
let vm: FakeVm;

afterEach(() => {
  vm?.cleanup();
  for (const folder of TEMP_DIRS.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporary(prefix: string): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  TEMP_DIRS.push(folder);
  return folder;
}

/** A repository holding the real scripts and the real Caddyfile, as a deployment hands them. */
function testRepo(): string {
  const repo = temporary("repo-tailnet-");
  mkdirSync(join(repo, "bin"));
  for (const name of ["cli", "config.sh", "deploy-caddy.sh", "portal-guard.ts", "probe.ts"]) symlinkSync(join(REPO, "bin", name), join(repo, "bin", name));
  // settings.ts reads the value the zone file writes from the shared service's module.
  mkdirSync(join(repo, "api"));
  symlinkSync(join(REPO, "api", "src"), join(repo, "api", "src"));
  mkdirSync(join(repo, "infra", "caddy"), { recursive: true });
  writeFileSync(join(repo, "infra", "caddy", "Caddyfile"), readFileSync(join(REPO, "infra", "caddy", "Caddyfile"), "utf8"));
  return repo;
}

/** A configuration folder of its own, the mode recorded or not, as setup writes it. */
function configFolder(tailnetOnly: boolean): string {
  const folder = temporary("config-tailnet-");
  const config = { server: "sample@host.invalid", zone: TEST_ZONE, email: TEST_EMAIL, ...(tailnetOnly ? { tailnetOnly: "true" } : {}) };
  writeFileSync(join(folder, "config.json"), configFile(config));
  return folder;
}

async function deployCaddy(tailnetOnly: boolean, environment: Record<string, string> = {}): Promise<{ code: number; output: string; error: string }> {
  const proc = Bun.spawn(["bash", join(testRepo(), "bin", "deploy-caddy.sh")], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...vm.env, SITESOLIDE_CONFIG_DIR: configFolder(tailnetOnly), SITESOLIDE_ZONE: TEST_ZONE, SITESOLIDE_EMAIL: TEST_EMAIL, ...environment },
  });
  const [output, error] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, output, error };
}

/** The zone file as the script writes it from that configuration. */
function zoneFile(tailnetOnly: boolean): Promise<string> {
  return zoneFileOf({ ...process.env, SITESOLIDE_CONFIG_DIR: configFolder(tailnetOnly), SITESOLIDE_ZONE: TEST_ZONE, SITESOLIDE_EMAIL: TEST_EMAIL });
}

/** A machine whose Caddyfile is this repository's, every write accepted, the zone file as given. */
function machine(zoneFileContent: string): void {
  vm = createFakeVm();
  vm.writeFile("/etc/caddy/Caddyfile", readFileSync(join(REPO, "infra", "caddy", "Caddyfile"), "utf8"));
  vm.writeFile("/etc/caddy/sitesolide.env", zoneFileContent);
  vm.writeFile("/etc/caddy/domaines.map", "");
  vm.acceptWrites([`ls -A /srv/sites/${TEST_ZONE}/public`]);
  vm.answer("caddy validate", "Valid configuration\n");
}

describe("the zone file", () => {
  test("says tailnet-only with its one value, and is empty otherwise, never left out", async () => {
    expect((await zoneFile(true)).split("\n")).toContain("SITESOLIDE_TAILNET_ONLY=1");
    expect((await zoneFile(false)).split("\n")).toContain("SITESOLIDE_TAILNET_ONLY=");
  });
});

describe("bin/deploy-caddy.sh on a tailnet-only installation", () => {
  test("a zone file that changed is deposited with the Caddyfile unchanged, and its readers restarted after it", async () => {
    machine(await zoneFile(false));
    const r = await deployCaddy(true);
    expect(r.code).toBe(0);
    expect(r.output).toContain("unchanged  /etc/caddy/Caddyfile");
    expect(r.output).toContain("TO DEPOSIT /etc/caddy/sitesolide.env");
    const logs = vm.logs();
    // The deposit is one command of several lines, logged line by line.
    const deposited = logs.findIndex((line) => line.includes("install -m 644 -o root -g root") && line.endsWith("sitesolide.env /etc/caddy/sitesolide.env"));
    const restarted = logs.indexOf("ACCEPTED sudo systemctl try-restart sitesolide-api sitesolide-steward");
    expect(deposited).toBeGreaterThan(-1);
    expect(restarted).toBeGreaterThan(deposited);
    expect(restarted).toBeLessThan(logs.indexOf("ACCEPTED sudo systemctl reload caddy"));
  });

  test("a zone file that says it already: nothing to do, nothing restarted", async () => {
    machine(await zoneFile(true));
    const r = await deployCaddy(true);
    expect(r.code).toBe(0);
    expect(r.output).toContain("unchanged  /etc/caddy/sitesolide.env");
    expect(r.output).toContain("nothing to do");
    expect(vm.logs().filter((line) => line.startsWith("ACCEPTED"))).toEqual([]);
  });

  test("a variable left in the workstation's shell changes nothing: the configuration alone says it", async () => {
    machine(await zoneFile(true));
    const r = await deployCaddy(true, { SITESOLIDE_TAILNET_ONLY: "" });
    expect(r.output).toContain("unchanged  /etc/caddy/sitesolide.env");
    machine(await zoneFile(false));
    const publicRun = await deployCaddy(false, { SITESOLIDE_TAILNET_ONLY: "1" });
    expect(publicRun.output).toContain("unchanged  /etc/caddy/sitesolide.env");
  });

  test("a bare domain a project declares is said, never waited for nor probed, and the ask endpoint not asked", async () => {
    machine(await zoneFile(false));
    vm.writeFile("bare-state", "declared");
    vm.writeFile("bare-served", "");
    const r = await deployCaddy(true);
    expect(r.code).toBe(0);
    expect(r.output).toContain(`note: ${TEST_ZONE} is a project's domain, which a tailnet-only installation does not serve`);
    const logs = vm.logs();
    expect(logs.some((line) => line.includes("domaine-autorise"))).toBe(false);
    // Whether the table routes it is not even read: the bare domain is not among the addresses.
    expect(logs).not.toContain("BARE_SERVED");
  });

  test("a public installation still asks for the bare domain it serves", async () => {
    // A zone file from an older release, public: deposited again.
    machine(`${await zoneFile(false)}# older\n`);
    vm.writeFile("bare-state", "declared");
    const r = await deployCaddy(false);
    expect(r.output).toContain("TO DEPOSIT /etc/caddy/sitesolide.env");
    expect(vm.logs()).toContain("BARE_SERVED");
  });
});

describe("bin/deploy-caddy.sh in front of a machine that says tailnet-only", () => {
  test("a configuration without the mode is refused before the lock and any write, the way out said", async () => {
    machine(await zoneFile(true));
    const r = await deployCaddy(false);
    expect(r.code).toBe(1);
    expect(r.error).toContain("is a tailnet-only installation, and the configuration does not say so");
    expect(r.error).toContain('add "tailnetOnly": "true" to config.json');
    expect(r.output).not.toContain("TO DEPOSIT");
    const logs = vm.logs();
    expect(logs).toContain("MACHINE_MODE");
    expect(logs.filter((line) => line.startsWith("ACCEPTED"))).toEqual([]);
    expect(logs.some((line) => line.includes("caddy-lock"))).toBe(false);
  });

  test("the configuration that records the mode goes on, and a public machine takes the mode", async () => {
    machine(await zoneFile(true));
    expect((await deployCaddy(true)).code).toBe(0);
    machine(await zoneFile(false));
    const r = await deployCaddy(true);
    expect(r.code).toBe(0);
    expect(r.output).toContain("TO DEPOSIT /etc/caddy/sitesolide.env");
  });
});
