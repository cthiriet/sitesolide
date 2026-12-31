import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_HINT, hintFor } from "../cli/hints";
import { bucketSettings, newest, parseAt, parseRestoreArguments, readSnapshots, runRestore, type RestoreDependencies, type RestoreOptions } from "../cli/restore";
import { runSetup, type Restoring, type SetupOptions } from "../cli/setup";
import { startCloudflareMock, type CloudflareMock } from "./cloudflare-mock";
import { configFile } from "./config-file";
import { bench, EMAIL, HOST, printed, TOKEN, ZONE } from "./setup-fakes";

/**
 * `sitesolide restore` on the workstation: the plan read from a bucket, which
 * a script stands for restic on, and what reaches setup and the machine. The
 * machine's own half is dashboard/tests/backup-rebuild.test.ts.
 */

const T = Date.UTC(2026, 11, 20, 10, 0, 0);
const HOUR = 60 * 60 * 1000;
const PASSPHRASE = "bench-fake-passphrase-0123";
const HASH = "$argon2id$v=19$m=65536,t=2,p=1$bG9zdA$bG9zdGhhc2g";
const homes: string[] = [];
let mock: CloudflareMock | null = null;
afterEach(async () => {
  await mock?.stop();
  mock = null;
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "sitesolide-restore-"));
  homes.push(made);
  return made;
}

const id = (n: number) => n.toString(16).padStart(64, "0");
const entry = (n: number, name: string, at: number, extra: Record<string, unknown> = {}) => ({ id: id(n), hostname: "sitesolide", paths: [`/${name}.tar`], tags: ["scheduled"], time: new Date(at).toISOString(), summary: { total_bytes_processed: 2048 }, ...extra });

const SITES: Record<string, object> = {
  shop: { slug: "shop", start: "bun run server.ts", port: 3040, portal: true, domain: { name: "shop.invalid", active: true } },
  blog: { slug: "blog", publicDir: "public", lock: true },
  empty: { slug: "empty", start: "bun run server.ts", port: 3041 },
};

/** A bucket: restic is a script that checks the passphrase and hands over the listing or an archive. */
function bucket(options: { listing?: object[]; caddy?: Record<string, string>; sites?: Record<string, object>; files?: Record<string, string> } = {}): string {
  const root = folder();
  const archive = (n: number, files: Record<string, string>) => {
    const tree = join(root, `t${n}`);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(tree, "data", path, ".."), { recursive: true });
      writeFileSync(join(tree, "data", path), content);
    }
    const made = Bun.spawnSync(["tar", "--format=ustar", "-cf", join(root, `${id(n)}.tar`), "-C", tree, "data"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    if (made.exitCode !== 0) throw new Error(made.stderr.toString());
  };
  const caddy = { SITESOLIDE_ZONE: ZONE, SITESOLIDE_ACME_EMAIL: EMAIL, SITESOLIDE_CONTACT: "", SITESOLIDE_TAILNET_ONLY: "", ...options.caddy };
  archive(1, {
    "etc/caddy/sitesolide.env": Object.entries(caddy).map(([name, value]) => `${name}='${value}'\n`).join(""),
    "etc/caddy/cloudflare.env": `CLOUDFLARE_API_TOKEN=${TOKEN}\n`,
    "etc/sitesolide/dashboard.env": `PASSWORD_HASH=${HASH}\n`,
    "etc/sitesolide/portal.env": `PASSWORD_HASH=${HASH}\n`,
    "etc/sitesolide/projects/shop/env": "KEY=bench-fake-shop-secret\n",
    ...options.files,
  });
  archive(2, { "shop/app/server.ts": "x", "empty/app/server.ts": "x", "blog/public/index.html": "x", ...Object.fromEntries(Object.entries(options.sites ?? SITES).map(([slug, manifest]) => [`${slug}/sitesolide.json`, JSON.stringify(manifest)])) });
  const listing = options.listing ?? [entry(1, "machine", T), entry(2, "machine-code", T), entry(3, "shop", T - 5 * HOUR), entry(4, "shop", T - 30 * HOUR), entry(5, "gone", T), entry(6, "dashboard", T), entry(7, "shop", T, { tags: ["pre-restore"] }), entry(8, "shop", T, { hostname: "laptop" })];
  writeFileSync(join(root, "listing.json"), JSON.stringify(listing));
  const script = join(root, "restic");
  writeFileSync(script, `#!/bin/sh
printf '%s\\n' "$*" >> ${root}/calls
[ "$RESTIC_PASSWORD" = "${PASSPHRASE}" ] || { echo "Fatal: wrong password" >&2; exit 12; }
[ -z "$RESTIC_PASSWORD_FILE" ] || exit 1
[ "$1 $2" = "--no-lock --no-cache" ] || exit 1
case "$3" in snapshots) cat ${root}/listing.json;; dump) cat ${root}/$4.tar;; esac
`);
  chmodSync(script, 0o755);
  return script;
}

const BUCKET = { BACKUP_S3_ENDPOINT: "https://s3.test-zone.invalid", BACKUP_S3_BUCKET: "bench-fake", BACKUP_S3_ACCESS_KEY_ID: "bench-fake-id", BACKUP_S3_SECRET_ACCESS_KEY: "bench-fake-secret", BACKUP_ENCRYPTION_PASSPHRASE: PASSPHRASE };

type World = { deps: RestoreDependencies; print: ReturnType<typeof printed>; setups: { options: SetupOptions; restoring: Restoring }[]; requests: { server: string; request: { bucket: Record<string, string>; mode: string; snapshots: Record<string, string>; chosen?: boolean } }[]; answer: object[]; typed: string[] };

function world(overrides: Partial<RestoreDependencies> = {}, environment: Record<string, string> = {}): World {
  const print = printed();
  const own: World = { print, setups: [], requests: [], typed: [], answer: [{ type: "phase", text: "Reading" }, { type: "site", slug: "shop", ok: true, door: "Restricted", detail: "data" }, { type: "note", text: "open the firewall" }, { type: "done", ok: true }], deps: undefined as never };
  own.deps = {
    environment: { ...BUCKET, SITESOLIDE_CONFIG_DIR: folder(), RESTIC_PASSWORD_FILE: "/bench-fake/other", ...environment },
    output: print.output,
    asking: { visible: async (question) => (own.typed.push(question), /^type (\S+) /.exec(question)?.[1] ?? ""), hidden: async () => null },
    restic: null,
    now: () => T + 30 * 60_000,
    setup: async (options, restoring) => (own.setups.push({ options, restoring }), 0),
    machine: async (server, request, line) => {
      own.requests.push({ server, request: JSON.parse(request) });
      for (const event of own.answer) line(JSON.stringify(event));
      return { code: 0, error: "" };
    },
    ...overrides,
  };
  return own;
}
const parsed = (...arguments_: string[]) => parseRestoreArguments(arguments_) as RestoreOptions;

describe("the command line", () => {
  test("what it takes, what goes to setup, what it refuses", () => {
    expect(parsed("root@203.0.113.10", "--zone", ZONE, "--ssh-from", "198.51.100.0/24", "--skip-dns")).toMatchObject({ server: "root@203.0.113.10", zone: ZONE, setup: ["--ssh-from", "198.51.100.0/24", "--skip-dns"] });
    expect(parsed("--dry-run")).toMatchObject({ server: null, dryRun: true });
    for (const bad of [[], ["root@a", "root@b"], ["host-alone"], ["--data-only", "root@a"], ["--data-only", "--skip-dns"], ["--dryrun"], ["--zone"], ["--dry-run", "--at", "yesterday"], ["--dry-run", "--zone", "x"], ["root@-oProxyCommand=x"]]) {
      expect({ bad, refused: "message" in parseRestoreArguments(bad) }).toEqual({ bad, refused: true });
    }
  });

  test("--at: a day is its end, a time is itself, in UTC", () => {
    expect(parseAt("2026-12-20")).toBe(Date.UTC(2026, 11, 20, 23, 59, 59));
    expect(parseAt("2026-12-20T14:00")).toBe(Date.UTC(2026, 11, 20, 14, 0, 59));
    expect(parseAt("2026-12-20T14:00:05")).toBe(Date.UTC(2026, 11, 20, 14, 0, 5));
    for (const bad of ["2026-02-31", "20/12/2026", "2026-12-20T25:00", ""]) expect(parseAt(bad)).toBeNull();
  });
});

describe("the bucket", () => {
  test("only the runs' own snapshots count, the newest of each folder, or as of a date", () => {
    const listed = readSnapshots(JSON.stringify([entry(1, "shop", T), entry(2, "shop", T - HOUR), entry(3, "shop", T + HOUR, { tags: ["pre-restore"] }), entry(4, "x/../y", T), entry(5, "blog", T, { hostname: "other" })]));
    expect(listed.map((snapshot) => snapshot.id)).toEqual([id(1), id(2)]);
    expect(newest(listed, null).get("shop")!.id).toBe(id(1));
    expect(newest(listed, T - 1).get("shop")!.id).toBe(id(2));
    expect(newest(listed, T - 2 * HOUR).size).toBe(0);
  });

  test("its settings come from the environment, the rest is asked for, the secrets without echo", async () => {
    const asked: string[] = [];
    const asking = { visible: async (question: string) => (asked.push(`seen ${question}`), "bench-fake"), hidden: async (question: string) => (asked.push(`hidden ${question}`), "bench-fake-hidden") };
    const found = await bucketSettings({ BACKUP_S3_ENDPOINT: "https://x.invalid" }, asking);
    expect(found).toMatchObject({ BACKUP_S3_ENDPOINT: "https://x.invalid", BACKUP_S3_SECRET_ACCESS_KEY: "bench-fake-hidden", BACKUP_ENCRYPTION_PASSPHRASE: "bench-fake-hidden" });
    expect(asked.filter((question) => question.startsWith("hidden"))).toHaveLength(2);
    expect(asked.join()).not.toContain("endpoint");
    expect(bucketSettings({}, null)).rejects.toThrow("the bucket's settings are missing");
  });

  test("a wrong passphrase, no restic: said, nothing changed", async () => {
    const wrong = world({ restic: bucket() }, { BACKUP_ENCRYPTION_PASSPHRASE: "bench-fake-wrong-passphrase" });
    expect(await runRestore(parsed("--dry-run"), wrong.deps)).toBe(1);
    expect(wrong.print.errors[0]!.message).toBe("the passphrase does not open these backups");
    const none = world();
    expect(await runRestore(parsed("--dry-run"), none.deps)).toBe(1);
    expect(none.print.errors[0]!.message).toContain("restic is not installed");
    for (const { print } of [wrong, none]) expect(print.everything()).not.toContain("bench-fake");
  });
});

describe("the plan", () => {
  test("--dry-run: every site, who opens it, its data, and what to know; nothing else is touched", async () => {
    const restic = bucket();
    const it = world({ restic });
    expect(await runRestore(parsed("--dry-run"), it.deps)).toBe(0);
    const said = it.print.lines.join("\n");
    expect(said).toMatch(/shop +Restricted +data of 2026-12-20 05:00 UTC, 2 KB/);
    expect(said).toMatch(/blog +Restricted +a static site/);
    expect(said).toContain("blog opened with a code, which this release no longer has: it comes back Restricted");
    expect(said).toMatch(/empty +Public +NO DATA in the backup/);
    expect(said).toContain("data with no deployed code, of projects removed or deployed just before: gone.");
    expect(said).toContain("the last backup is 30 minutes old: if the lost server still runs, turn it off first");
    expect(said).toContain("older data than the rest: shop, 2026-12-20 05:00 UTC");
    expect(said).toContain("shop answers on shop.invalid");
    expect(it.print.results[0]).toMatchObject({ dryRun: true, zone: ZONE });
    expect(it.setups).toEqual([]);
    expect(it.requests).toEqual([]);
    expect(it.print.everything()).not.toContain("bench-fake");
    // Nothing is written to the bucket, not even a lock.
    for (const call of readFileSync(join(restic, "..", "calls"), "utf8").trim().split("\n")) expect(call).toMatch(/^--no-lock --no-cache (snapshots|dump) /);
  });

  test("what would come back otherwise than it was is said before the yes", async () => {
    const it = world({
      restic: bucket({
        listing: [entry(1, "machine", T), entry(2, "machine-code", T - 48 * HOUR), entry(3, "shop", T), entry(4, "cache", T - 900 * HOUR)],
        sites: { shop: { ...SITES.shop, unsaved: true }, cache: { slug: "cache", start: "bun run server.ts", port: 3050, backup: false } },
        files: { "etc/caddy/locks/00-dashboard-tailnet.caddy": "#\n" },
      }),
    });
    expect(await runRestore(parsed("root@203.0.113.20"), it.deps)).toBe(0);
    const said = it.print.lines.join("\n");
    expect(said).toContain("who may open each site, are of 2026-12-18 10:00 UTC, older than the rest");
    expect(said).toContain("shop's unsaved/ folder is in no backup");
    expect(said).toContain("cache's code is not in this backup");
    expect(said).toContain("it comes back public, until the server joins the tailnet");
    // "backup": false: an old snapshot from before is not what the owner wants back.
    expect(said).toMatch(/cache +Public +data left out of the backups/);
    expect(it.requests[0]!.request.snapshots.cache).toBeUndefined();
  });

  test("another zone, or a backup without the deployed code, stops it", async () => {
    const other = world({ restic: bucket() });
    expect(await runRestore(parsed("--dry-run", "--zone", "other-zone.invalid"), other.deps)).toBe(1);
    expect(other.print.errors[0]!.message).toBe(`this is the backup of ${ZONE}, not of other-zone.invalid`);
    const old = world({ restic: bucket({ listing: [entry(1, "machine", T)] }) });
    expect(await runRestore(parsed("--dry-run"), old.deps)).toBe(1);
    expect(old.print.errors[0]!.message).toBe("this backup holds no deployed code");
  });
});

describe("the restore", () => {
  test("setup first, with the lost server's passwords and DNS token, then the machine's own half", async () => {
    const it = world({ restic: bucket() });
    expect(await runRestore(parsed("root@203.0.113.20"), it.deps)).toBe(0);
    expect(it.typed).toEqual(["type 203.0.113.20 to go on, anything else stops here: "]);
    expect(it.setups).toHaveLength(1);
    expect(it.setups[0]!.options).toMatchObject({ host: "203.0.113.20", login: "root", user: "deploy", zone: ZONE, email: EMAIL, dnsReplace: true, tailnetOnly: false });
    expect(it.setups[0]!.restoring).toEqual({ dashboardHash: HASH, portalHash: HASH });
    expect(it.deps.environment.CLOUDFLARE_API_TOKEN).toBe(TOKEN);
    // The bucket's keys go to the machine's standard input, and to no script of setup's.
    expect(it.deps.environment.BACKUP_S3_SECRET_ACCESS_KEY).toBeUndefined();
    expect(it.requests).toEqual([{ server: "deploy@203.0.113.20", request: { bucket: BUCKET, mode: "all", chosen: false, snapshots: { machine: "machine-20261220T100000Z.tar", "machine-code": "machine-code-20261220T100000Z.tar", dashboard: "dashboard-20261220T100000Z.tar", shop: "shop-20261220T050000Z.tar" } } }]);
    expect(it.print.checks).toEqual([{ step: "shop", title: "shop", status: "ok", detail: "Restricted, data" }]);
    expect(it.print.lines).toContain("   open the firewall");
    expect(it.print.results[0]).toMatchObject({ dryRun: false, zone: ZONE, notes: ["open the firewall"] });
    expect(it.print.everything()).not.toMatch(/bench-fake|cf-test-token|argon2/);
  });

  test("not confirmed, or nobody to confirm: nothing is changed", async () => {
    const no = world({ restic: bucket() });
    no.deps.asking = { visible: async () => "yes", hidden: async () => null };
    expect(await runRestore(parsed("root@203.0.113.20"), no.deps)).toBe(1);
    const nobody = world({ restic: bucket(), asking: null });
    expect(await runRestore(parsed("root@203.0.113.20"), nobody.deps)).toBe(1);
    expect(nobody.print.errors[0]!.message).toContain("--yes");
    expect([...no.setups, ...nobody.setups, ...no.requests, ...nobody.requests]).toEqual([]);
  });

  test("a server that answered its tailnet alone never comes back public", async () => {
    const it = world({ restic: bucket({ caddy: { SITESOLIDE_TAILNET_ONLY: "1" } }) });
    expect(await runRestore(parsed("root@203.0.113.20", "--yes"), it.deps)).toBe(0);
    expect(it.setups[0]!.options).toMatchObject({ tailnetOnly: true, tailscale: "tag:server" });
  });

  test("the tag recorded for the lost server is kept; the DNS token of the backup, refused, is named", async () => {
    const it = world({ restic: bucket({ caddy: { SITESOLIDE_TAILNET_ONLY: "1" } }), setup: async (options) => (it.setups.push({ options, restoring: { dashboardHash: null, portalHash: null } }), 1) });
    writeFileSync(join(it.deps.environment.SITESOLIDE_CONFIG_DIR!, "config.json"), configFile({ server: "deploy@198.51.100.7", zone: ZONE, email: EMAIL, tailscale: "tag:prod" }));
    expect(await runRestore(parsed("root@203.0.113.20", "--yes"), it.deps)).toBe(1);
    expect(it.setups[0]!.options).toMatchObject({ tailnetOnly: true, tailscale: null });
    expect(it.print.lines.join("\n")).toContain("export CLOUDFLARE_API_TOKEN");
  });

  test("setup that fails stops there; a project that fails, a refusal and a cut connection end in an error", async () => {
    const setup = world({ restic: bucket(), setup: async () => 1 });
    expect(await runRestore(parsed("root@203.0.113.20", "--yes"), setup.deps)).toBe(1);
    expect(setup.requests).toEqual([]);
    const run = async (answer: object[]) => {
      const it = world({ restic: bucket() });
      it.answer = answer;
      expect(await runRestore(parsed("root@203.0.113.20", "--yes"), it.deps)).toBe(1);
      expect(it.print.results).toEqual([]);
      return it.print.errors[0]!;
    };
    const failed = await run([{ type: "site", slug: "shop", ok: false, door: "Restricted", detail: "it did not start" }, { type: "done", ok: false }]);
    expect(failed).toMatchObject({ message: "1 project(s) could not be put back", details: ["shop: it did not start", expect.stringContaining("run the same command again")] });
    expect((await run([{ type: "refused", message: "this server already serves mine" }])).message).toContain("already serves mine");
    expect((await run([{ type: "phase", text: "Reading" }])).message).toContain("ended before the restore did");
  });

  test("--data-only: the configured server, no setup, no code nor settings named", async () => {
    const it = world({ restic: bucket() });
    expect(await runRestore(parsed("--data-only"), it.deps)).toBe(1);
    expect(it.print.errors[0]!.message).toContain("no server is configured");
    const ready = world({ restic: bucket() });
    writeFileSync(join(ready.deps.environment.SITESOLIDE_CONFIG_DIR!, "config.json"), configFile({ server: "deploy@198.51.100.7", zone: ZONE, email: EMAIL }));
    expect(await runRestore(parsed("--data-only"), ready.deps)).toBe(0);
    expect(ready.setups).toEqual([]);
    expect(ready.requests[0]).toMatchObject({ server: "deploy@198.51.100.7", request: { mode: "data" } });
    expect(Object.keys(ready.requests[0]!.request.snapshots).sort()).toEqual(["gone", "shop"]);
  });

  test("every refusal has its hint", () => {
    for (const message of ["usage: sitesolide restore <user@host>", "the bucket's settings are missing", "the passphrase does not open these backups", "the bucket could not be read", "a restore is confirmed at a terminal, or with --yes", "the restore stopped on the server: x", "1 project(s) could not be put back"]) {
      expect({ message, generic: hintFor(message) === DEFAULT_HINT }).toEqual({ message, generic: false });
    }
  });
});

describe("setup, for a restore", () => {
  const OPTIONS = { login: "root", host: HOST, zone: ZONE, email: EMAIL, contact: null, user: "deploy", skipDns: false, dnsReplace: true, dryRun: false, tokenStdin: false, acme: null, sshFrom: null, sshInterfaces: null, sshPublic: false, tailscale: null, tailscaleKeyStdin: false, tailnetOnly: false, hostKey: null, configDir: null, json: false } satisfies SetupOptions;

  test("takes the place of the server the configuration names, its passwords kept and none drawn nor shown", async () => {
    mock = startCloudflareMock({ token: TOKEN });
    const home = folder();
    mkdirSync(join(home, ".config", "sitesolide"), { recursive: true });
    const config = join(home, ".config", "sitesolide", "config.json");
    writeFileSync(config, configFile({ server: "deploy@198.51.100.7", zone: ZONE, email: EMAIL, token: "op://bench/fake/token" }));
    const b = bench(mock, home, {});
    const print = printed();
    expect(await runSetup(OPTIONS, b.deps(print, { restoring: { dashboardHash: HASH, portalHash: HASH } }))).toBe(0);
    expect(JSON.parse(readFileSync(config, "utf8")).installations[ZONE]).toMatchObject({ server: `deploy@${HOST}`, token: "op://bench/fake/token" });
    expect(b.drawn.count).toBe(0);
    expect(print.secrets).toEqual([]);
    expect(b.kit.tasks.map((task) => task.name)).not.toContain("dashboard-password.sh");
    for (const step of ["setup:dashboard-password:run", "setup:portal-password:run"]) expect(b.machine.calls.find((call) => call.tag === step)!.input).toContain(`PASSWORD_HASH=${HASH}`);
    expect(print.everything()).not.toContain("argon2");
    expect(print.results).toEqual([]);
  });

  test("a machine reinstalled at the same address is a new one, whatever this workstation recorded of the old", async () => {
    mock = startCloudflareMock({ token: TOKEN });
    for (const marker of [true, false]) {
      const home = folder();
      const own = join(home, ".config", "sitesolide");
      mkdirSync(own, { recursive: true });
      writeFileSync(join(own, "config.json"), configFile({ server: `deploy@${HOST}`, zone: ZONE, email: EMAIL }));
      if (marker) writeFileSync(join(own, "setup.json"), JSON.stringify({ installations: { [ZONE]: { server: `deploy@${HOST}`, startedAt: "2026-01-01T00:00:00Z", rootClosed: true } } }));
      const b = bench(mock, home, {});
      const print = printed();
      expect({ marker, code: await runSetup(OPTIONS, b.deps(print, { restoring: { dashboardHash: HASH, portalHash: HASH } })), errors: print.errors }).toEqual({ marker, code: 0, errors: [] });
      expect(b.machine.calls[0]!.account).toBe("root");
    }
  });
});
