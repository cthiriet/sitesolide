import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "../../cli/envfile";
import { createFakeVm, type FakeVm } from "./fake-vm";
import { REPO, TEST_EMAIL, TEST_ZONE, zoneFileOf } from "./run";
import { configFile } from "../config-file";

/**
 * /etc/caddy/sitesolide.env has two readers that must agree: systemd, which
 * loads it as an EnvironmentFile for Caddy and every unit of the platform, and
 * bash, which sources it as root to validate Caddy's configuration. A zone, an
 * email or a contact address written raw was a command in the second: these
 * tests write the file with the script's own function, read it both ways, and
 * run bin/deploy-caddy.sh in front of a simulated VM. No test touches a
 * machine.
 */

const TEMP_DIRS: string[] = [];
let vm: FakeVm | undefined;

afterEach(() => {
  vm?.cleanup();
  vm = undefined;
  for (const folder of TEMP_DIRS.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporary(prefix: string): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  TEMP_DIRS.push(folder);
  return folder;
}

function configFolder(): string {
  const folder = temporary("config-zone-file-");
  writeFileSync(join(folder, "config.json"), configFile({ server: "sample@host.invalid", zone: TEST_ZONE, email: TEST_EMAIL }));
  return folder;
}

function zoneFile(environment: Record<string, string> = {}): Promise<string> {
  return zoneFileOf({ ...process.env, SITESOLIDE_CONFIG_DIR: configFolder(), SITESOLIDE_ZONE: TEST_ZONE, SITESOLIDE_EMAIL: TEST_EMAIL, SITESOLIDE_CONTACT: "", ...environment });
}

const NAMES = ["SITESOLIDE_ZONE", "SITESOLIDE_ACME_EMAIL", "SITESOLIDE_SLUG", "SITESOLIDE_CONTACT", "SITESOLIDE_TAILNET_ONLY"] as const;

/** The file as bash reads it, sourced the way the validation sources it, in an empty folder. */
async function sourcedByBash(text: string): Promise<{ values: Record<string, string>; folder: string }> {
  const folder = temporary("sourced-");
  const file = join(folder, "sitesolide.env");
  writeFileSync(file, text);
  const printed = NAMES.map((name) => `printf '%s=%s\\n' ${name} "\${${name}-<unset>}"`).join("; ");
  const proc = Bun.spawn(["bash", "-c", `set -a; . ${file}; set +a; ${printed}`], { cwd: folder, stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "" } });
  const output = await new Response(proc.stdout).text();
  expect(await proc.exited).toBe(0);
  return { values: Object.fromEntries(output.trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])), folder };
}

/** The file as systemd's EnvironmentFile= rules read it, by the parser the steward writes its files with. */
function readAsSystemd(text: string): Record<string, string> {
  const parsed = parseEnv(text);
  if (!parsed.ok) throw new Error(`line ${parsed.line}: ${parsed.reason}`);
  return Object.fromEntries(parsed.document.lines.flatMap((line) => (line.kind === "assignment" ? [[line.key, line.value]] : [])));
}

/** The file as systemd itself reads it, where a user manager runs; null elsewhere. */
async function readBySystemd(text: string): Promise<Record<string, string> | null> {
  if (Bun.which("systemd-run") === null) return null;
  const folder = temporary("systemd-");
  const file = join(folder, "sitesolide.env");
  writeFileSync(file, text);
  const proc = Bun.spawn(["systemd-run", "--user", "--quiet", "--wait", "--pipe", "--collect", "-p", `EnvironmentFile=${file}`, "/usr/bin/env"], { stdout: "pipe", stderr: "pipe" });
  const output = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) return null;
  const all = Object.fromEntries(output.trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  return Object.fromEntries(NAMES.map((name) => [name, all[name] ?? "<unset>"]));
}

describe("the zone file, read by systemd and sourced by bash", () => {
  const CONTACT = `owner+site@${TEST_ZONE}`;
  const expected = { SITESOLIDE_ZONE: TEST_ZONE, SITESOLIDE_ACME_EMAIL: TEST_EMAIL, SITESOLIDE_SLUG: "{labels.2}", SITESOLIDE_CONTACT: CONTACT, SITESOLIDE_TAILNET_ONLY: "" };

  test("the zone, the email and the contact address are written single-quoted", async () => {
    const lines = (await zoneFile({ SITESOLIDE_CONTACT: CONTACT })).split("\n");
    expect(lines).toContain(`SITESOLIDE_ZONE='${TEST_ZONE}'`);
    expect(lines).toContain(`SITESOLIDE_ACME_EMAIL='${TEST_EMAIL}'`);
    expect(lines).toContain(`SITESOLIDE_CONTACT='${CONTACT}'`);
    // The mode stays bare: the machine's mode is read with grep -x on that line.
    expect(lines).toContain("SITESOLIDE_TAILNET_ONLY=");
  });

  test("both readers give the same values, the ones configured", async () => {
    const text = await zoneFile({ SITESOLIDE_CONTACT: CONTACT });
    expect((await sourcedByBash(text)).values).toEqual(expected);
    expect(readAsSystemd(text)).toEqual(expected);
  });

  test("an empty contact address is empty to both", async () => {
    const text = await zoneFile();
    expect((await sourcedByBash(text)).values.SITESOLIDE_CONTACT).toBe("");
    expect(readAsSystemd(text).SITESOLIDE_CONTACT).toBe("");
  });

  test("systemd itself reads the same values, where a user manager runs", async () => {
    const read = await readBySystemd(await zoneFile({ SITESOLIDE_CONTACT: CONTACT }));
    if (read === null) {
      console.log("no systemd user manager here: the parser's reading above stands alone");
      return;
    }
    expect(read).toEqual(expected);
  });

  const HOSTILE = [
    ["SITESOLIDE_EMAIL", "a@b.c;touch planted"],
    ["SITESOLIDE_EMAIL", "x@$(touch planted).y"],
    ["SITESOLIDE_EMAIL", "x@`touch planted`.y"],
    ["SITESOLIDE_CONTACT", "a@b.c;touch planted"],
    ["SITESOLIDE_CONTACT", "a@b.c' ; touch planted ; '"],
    ["SITESOLIDE_CONTACT", "a@b.c\ntouch planted"],
    ["SITESOLIDE_ZONE", "$(touch planted).invalid"],
    ["SITESOLIDE_ZONE", "test-zone.invalid touch planted"],
  ] as const;

  test("a value that would be a command to bash is refused, and no file is written", async () => {
    for (const [name, value] of HOSTILE) {
      let text: string | null = null;
      let refusal = "";
      try {
        text = await zoneFile({ [name]: value });
      } catch (error) {
        refusal = (error as Error).message;
      }
      // What the file would have done, sourced as root, when it was written at all.
      const planted = text === null ? false : existsSync(join((await sourcedByBash(text).catch(() => ({ folder: "/nonexistent" }))).folder, "planted"));
      expect({ name, value, written: text !== null, planted }).toEqual({ name, value, written: false, planted: false });
      expect(refusal).toContain(`${name} cannot be written to /etc/caddy/sitesolide.env`);
    }
  });
});

describe("bin/deploy-caddy.sh with a hostile contact address", () => {
  function testRepo(): string {
    const repo = temporary("repo-zone-file-");
    mkdirSync(join(repo, "bin"));
    for (const name of ["cli", "config.sh", "deploy-caddy.sh", "portal-guard.ts"]) symlinkSync(join(REPO, "bin", name), join(repo, "bin", name));
    mkdirSync(join(repo, "api"));
    symlinkSync(join(REPO, "api", "src"), join(repo, "api", "src"));
    mkdirSync(join(repo, "infra", "caddy"), { recursive: true });
    writeFileSync(join(repo, "infra", "caddy", "Caddyfile"), readFileSync(join(REPO, "infra", "caddy", "Caddyfile"), "utf8"));
    return repo;
  }

  test("stops before anything is read from or sent to the machine", async () => {
    vm = createFakeVm();
    vm.acceptWrites();
    const proc = Bun.spawn(["bash", join(testRepo(), "bin", "deploy-caddy.sh")], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, ...vm.env, SITESOLIDE_CONFIG_DIR: configFolder(), SITESOLIDE_ZONE: TEST_ZONE, SITESOLIDE_EMAIL: TEST_EMAIL, SITESOLIDE_CONTACT: "a@b.c;touch planted" },
    });
    const error = await new Response(proc.stderr).text();
    expect(await proc.exited).toBe(1);
    expect(error).toContain("SITESOLIDE_CONTACT cannot be written to /etc/caddy/sitesolide.env");
    expect(vm.logs()).toEqual([]);
  });
});
