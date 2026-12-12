import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPO, TEST_EMAIL, TEST_ZONE } from "./run";
import { configFile } from "../config-file";

/**
 * bin/generate-domains.sh, its remote commands really run, in a folder that
 * stands in for the machine. The simulated VM of the other tests records the
 * writes without running them, and what is checked here is what they do: where
 * the table waits before root installs it, and which table comes back when
 * Caddy refuses the new one.
 *
 * The `ssh` of these tests runs the command on this workstation after
 * rewriting /etc/caddy, /tmp and /run/sitesolide-gatekeeper into the folder,
 * for the tests' host alone; `sudo` runs its arguments as the current account,
 * `install` drops the ownership, and `caddy`, `systemctl` and `curl` only
 * answer. Nothing leaves the folder, and no machine is reached.
 */

const HOST = "sample@host.invalid";
const TEMP_DIRS: string[] = [];

afterEach(() => {
  for (const folder of TEMP_DIRS.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporary(prefix: string): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  TEMP_DIRS.push(folder);
  return folder;
}

const OLD_TABLE = "old.example.invalid old\n";
const NEW_TABLE = "new.example.invalid new\n";

function machine(caddyValidates: boolean): { root: string; env: Record<string, string> } {
  const root = temporary("machine-domains-");
  for (const folder of ["etc/caddy", "tmp", "run", "bin"]) mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, "etc/caddy/domaines.map"), OLD_TABLE);
  writeFileSync(join(root, "etc/caddy/cloudflare.env"), "");
  writeFileSync(join(root, "etc/caddy/sitesolide.env"), "");
  const script = (name: string, lines: string[]): void => {
    writeFileSync(join(root, "bin", name), ["#!/bin/bash", ...lines, ""].join("\n"));
    chmodSync(join(root, "bin", name), 0o755);
  };
  // /tmp first: the folder itself is under the workstation's /tmp, which must not be rewritten twice.
  const rewrite = `sed -e "s#/tmp/#${root}/tmp/#g" -e "s#/etc/caddy#${root}/etc/caddy#g" -e "s#/run/sitesolide-gatekeeper#${root}/run/sitesolide-gatekeeper#g"`;
  script("ssh", [
    'while [ "$#" -gt 0 ] && [ "$1" != "$SITESOLIDE_SERVER" ]; do case "$1" in -o) shift 2 ;; -*) shift ;; *) echo "fake ssh: unexpected host $1" >&2; exit 255 ;; esac; done',
    '[ "$#" -gt 0 ] || { echo "fake ssh: no host" >&2; exit 255; }',
    "shift",
    `command="$(printf '%s' "$*" | ${rewrite})"`,
    `printf '%s\\n---\\n' "$command" >> "${root}/commands"`,
    'exec bash -c "$command"',
  ]);
  script("rsync", [`[ "$1" = -a ] || exit 1`, `destination="$(printf '%s' "\${3#*:}" | ${rewrite})"`, 'cp "$2" "$destination"']);
  script("sudo", ['exec "$@"']);
  // root:root cannot be given here: the ownership is dropped, the rest is install's.
  script("install", ['arguments=()', 'while [ "$#" -gt 0 ]; do case "$1" in -o|-g) shift 2 ;; *) arguments+=("$1"); shift ;; esac; done', 'exec /usr/bin/install "${arguments[@]}"']);
  script("caddy", [`echo "caddy $*" >> "${root}/calls"`, `exit ${caddyValidates ? 0 : 1}`]);
  script("systemctl", [`echo "systemctl $*" >> "${root}/calls"`]);
  script("curl", ["echo ok"]);
  // The machine's Bun, by its path in the command: the table the manifests give.
  mkdirSync(join(root, "usr/local/bin"), { recursive: true });
  return { root, env: { PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`, SITESOLIDE_SERVER: HOST, FAKE_MACHINE: root } };
}

/** A repository holding the real script, as a deployment hands it. */
function testRepo(): string {
  const repo = temporary("repo-domains-");
  mkdirSync(join(repo, "bin"));
  for (const name of ["cli", "config.sh", "generate-domains.sh", "portal-guard.ts"]) symlinkSync(join(REPO, "bin", name), join(repo, "bin", name));
  mkdirSync(join(repo, "api"));
  symlinkSync(join(REPO, "api", "src"), join(repo, "api", "src"));
  return repo;
}

async function generateDomains(m: { root: string; env: Record<string, string> }): Promise<{ code: number; output: string; error: string }> {
  const config = temporary("config-domains-");
  writeFileSync(join(config, "config.json"), configFile({ server: HOST, zone: TEST_ZONE, email: TEST_EMAIL }));
  // The one command of the script that names a file outside the rewritten folders: the machine's generator.
  const ssh = join(m.root, "bin", "ssh");
  writeFileSync(ssh, readFileSync(ssh, "utf8").replace('exec bash -c "$command"', `case "$command" in *scripts/generate-domains.ts*) printf '%s' '${NEW_TABLE.trimEnd()}'; echo; exit 0 ;; esac\nexec bash -c "$command"`));
  const proc = Bun.spawn(["bash", join(testRepo(), "bin", "generate-domains.sh")], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...m.env, SITESOLIDE_CONFIG_DIR: config, SITESOLIDE_ZONE: TEST_ZONE, SITESOLIDE_EMAIL: TEST_EMAIL },
  });
  const [output, error] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  return { code: await proc.exited, output, error };
}

const table = (root: string) => readFileSync(join(root, "etc/caddy/domaines.map"), "utf8");
const calls = (root: string) => (existsSync(join(root, "calls")) ? readFileSync(join(root, "calls"), "utf8") : "");

describe("bin/generate-domains.sh, its commands run", () => {
  test("a valid table is installed, Caddy reloaded, and nothing is left in /tmp", async () => {
    const m = machine(true);
    const r = await generateDomains(m);
    expect({ code: r.code, error: r.error }).toEqual({ code: 0, error: expect.any(String) });
    expect(table(m.root)).toBe(NEW_TABLE);
    expect(calls(m.root)).toContain("systemctl reload caddy");
    expect(readdirSync(join(m.root, "tmp"))).toEqual([]);
  });

  test("a table Caddy refuses: the one in service comes back, Caddy is not reloaded", async () => {
    const m = machine(false);
    const r = await generateDomains(m);
    expect(r.code).not.toBe(0);
    expect(r.error).toContain("invalid configuration, previous table restored");
    expect(table(m.root)).toBe(OLD_TABLE);
    expect(calls(m.root)).not.toContain("systemctl reload caddy");
    expect(readdirSync(join(m.root, "tmp"))).toEqual([]);
  });

  test("a table left in /tmp by an earlier run, or planted there, is never the one restored", async () => {
    const m = machine(false);
    // Read-only, so that the copy of the table in service over it fails as
    // root's does over another account's file in /tmp (fs.protected_regular).
    writeFileSync(join(m.root, "tmp", "domaines.map.before"), "attacker.example.invalid victim\n");
    chmodSync(join(m.root, "tmp", "domaines.map.before"), 0o444);
    const r = await generateDomains(m);
    expect(r.code).not.toBe(0);
    expect(table(m.root)).toBe(OLD_TABLE);
    expect(table(m.root)).not.toContain("attacker");
  });

  test("the table never waits under a name another account could have laid", async () => {
    const m = machine(true);
    // A table planted under the old fixed name, a link to it included, is not what root installs.
    writeFileSync(join(m.root, "planted"), "attacker.example.invalid victim\n");
    chmodSync(join(m.root, "planted"), 0o444);
    symlinkSync(join(m.root, "planted"), join(m.root, "tmp", "domaines.map"));
    const r = await generateDomains(m);
    expect(r.code).toBe(0);
    expect(table(m.root)).toBe(NEW_TABLE);
    expect(readFileSync(join(m.root, "planted"), "utf8")).toContain("attacker");
    expect(readFileSync(join(m.root, "commands"), "utf8")).not.toMatch(/\/tmp\/domaines\.map(\.before)?(\s|$)/m);
  });
});
