import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODE_FOLDER, MACHINE_FOLDER, snapshotName } from "../borrowed/backups";
import { DOOR_PAGE_MARKER } from "../borrowed/page";
import { doorOf, readRebuildRequest, rebuild, REBUILD_STATE_NAME, type RebuildDependencies, type RebuildEvent, type RebuildRequest } from "../src/backup/rebuild";
import { takeLock } from "../src/backup/lock";
import { runBackups } from "../src/backup/run";
import type { InstallRequest } from "../src/control/protocol";
import { audit, createAccounts, NO_RESTIC, project, tree, type Tree } from "./backup-fixtures";

/**
 * A server lost, its backups made by the real run, and a new tree put back
 * from them. systemctl is recorded, and its start of an installer moves the
 * saved code as the installer does, which tests/installer-pipeline.test.ts
 * holds to its own part.
 */

const T = Date.UTC(2026, 11, 20, 10, 0, 0);
const ZONE = "test-zone.invalid";
const roots: string[] = [];
let lost: Tree;
let passphrase: string;
let lostMachine: string;

const write = (root: string, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
};

const CODE = "ABCDEFGH23";
const MACHINE = {
  "etc/sitesolide/dashboard.env": "PASSWORD_HASH=bench-fake-dashboard\n",
  "etc/sitesolide/portal.env": "PASSWORD_HASH=bench-fake-portal\n",
  "etc/sitesolide/dashboard-backup.env": "BACKUP_S3_BUCKET=bench-fake\n",
  "etc/sitesolide/projects/shop/env": "KEY=bench-fake-shop\n",
  "etc/sitesolide/projects/shop/files/cert.pem": "bench-fake-cert\n",
  "etc/caddy/Caddyfile": "the lost release's\n",
  "etc/caddy/cloudflare.env": "CLOUDFLARE_API_TOKEN=bench-fake-old\n",
  "etc/caddy/sitesolide.env": `SITESOLIDE_ZONE='${ZONE}'\n`,
  "etc/caddy/locks-codes.json": JSON.stringify({ blog: CODE, gone: "GGGGGGGGGG" }),
  "etc/caddy/locks/verrous.caddy": "# the lost locks\n",
  "etc/caddy/locks/00-dashboard-tailnet.caddy": "# tailnet\n",
  "var/lib/sitesolide-steward/access.json": '{"lost":true}',
  "var/lib/sitesolide-steward/team.json": JSON.stringify({ version: 2, tokens: [{ id: "0123456789ab", label: "ci", email: "ci@test-zone.invalid", createdAt: 1, expiresAt: null, revokedAt: null, lastUsedAt: null, hash: "a".repeat(64), scope: { slugs: ["shop"], create: true, outbound: false, domain: false, public: false, secrets: false, all: false } }], owners: { shop: "0123456789ab" } }),
  "var/lib/sitesolide-steward/precedents/projects/shop/env": "KEY=bench-fake-before\n",
  "var/lib/sitesolide-steward/rate-limit.json": "{}",
  "var/lib/sitesolide-steward/installs/shop.json": "{}",
};
const SHOP = { start: "bun run server.ts", port: 3040, portal: true, publicPorts: [7000] };

beforeAll(async () => {
  if (NO_RESTIC) return;
  const holder = mkdtempSync(join(tmpdir(), "rebuild-lost-"));
  roots.push(holder);
  lostMachine = join(holder, "machine");
  write(lostMachine, MACHINE);
  write(join(holder, "code"), {
    "shop/app/server.ts": "serve()",
    "shop/sitesolide.json": JSON.stringify({ slug: "shop", ...SHOP }),
    "blog/public/index.html": "<h1>blog</h1>",
    "blog/sitesolide.json": JSON.stringify({ slug: "blog", publicDir: "public", lock: true }),
    "asleep/app/server.ts": "serve()",
    "asleep/sitesolide.json": JSON.stringify({ slug: "asleep", start: "bun run server.ts", port: 3041, disabled: true }),
  });
  lost = tree({ BACKUP_MACHINE_DIR: join(holder, "machine"), BACKUP_CODE_DIR: join(holder, "code") });
  roots.push(lost.root);
  createAccounts(join(project(lost.sites, "shop", SHOP), "app.db"), 50);
  writeFileSync(join(project(lost.sites, "asleep", { port: 3041, disabled: true }), "note.txt"), "asleep's");
  project(lost.sites, "blog", { start: undefined, port: undefined, publicDir: "public", lock: true });
  writeFileSync(join(project(lost.sites, "portal", { port: 3002 }), "key"), "the portal's key");
  // The code's fingerprint is taken of the sites as deployed.
  mkdirSync(join(lost.sites, "shop", "app"));
  const status = await runBackups({ config: lost.config, now: () => T, log: () => undefined });
  expect(status).toMatchObject({ ok: true });
  passphrase = readFileSync(lost.config.repositoryKey, "utf8");
});
const made: string[] = [];
afterEach(() => made.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

type Fresh = Tree & { events: RebuildEvent[]; calls: string[]; deps: RebuildDependencies; request: RebuildRequest; fails: Set<string>; places: Record<"etc" | "steward" | "caddy", string> };

/** A machine setup has just installed. */
function fresh(): Fresh {
  const own = tree();
  made.push(own.root);
  const { root, sites, config } = own;
  write(root, {
    "etc/dashboard.env": "PASSWORD_HASH=bench-fake-drawn\n",
    "steward/access.json": '{"lost":false}',
    "caddy/Caddyfile": "this release's\n",
    "caddy/cloudflare.env": "CLOUDFLARE_API_TOKEN=bench-fake-new\n",
    "caddy/locks-codes.json": "{}",
    "caddy/locks/verrous.caddy": "",
    "results/.keep": "",
  });
  for (const slug of ["dashboard", "portal"]) mkdirSync(join(sites, slug, "data"), { recursive: true });
  const events: RebuildEvent[] = [];
  const calls: string[] = [];
  const fails = new Set<string>();
  const deps: RebuildDependencies = {
    config,
    places: { secrets: join(root, "etc"), steward: join(root, "steward"), caddy: join(root, "caddy"), doorPages: join(root, "garde"), installerRun: join(root, "results") },
    deployAccount: null,
    caddyGroup: null,
    now: () => Date.now(),
    log: () => undefined,
    emit: (event) => events.push(event),
    useradd: async () => ({ code: 0, output: "" }),
    sync: async () => {
      calls.push("sync");
      return { code: fails.has("sync") ? 1 : 0, output: "" };
    },
    observationMs: 0,
    stepMs: 1,
    systemctl: async (args) => {
      calls.push(args.join(" "));
      if (fails.has(args.join(" "))) return { code: 1, output: "" };
      const slug = args[0] === "start" ? /^sitesolide-installer@(.+)\.service$/.exec(args[1]!)?.[1] : undefined;
      if (slug !== undefined) {
        const asked = JSON.parse(readFileSync(join(root, "steward", "installs", `${slug}.json`), "utf8")) as InstallRequest;
        expect(asked).toMatchObject({ slug, restored: true, creating: false, manifest: readFileSync(join(sites, slug, "sitesolide.json"), "utf8") });
        // The data is in place before the first start.
        calls.push(`data ${slug} ${existsSync(join(sites, slug, "data")) ? readdirSync(join(sites, slug, "data")).sort().join(",") : "none"}`);
        const failed = fails.has(slug);
        if (!failed) for (const part of readdirSync(join(sites, ".restored", slug))) if (part !== "sitesolide.json") renameSync(join(sites, ".restored", slug, part), join(sites, slug, part));
        writeFileSync(join(root, "results", `${asked.deployment}.json`), JSON.stringify({ state: failed ? "failed" : "succeeded", error: failed ? { code: "service-failed", message: "it did not start" } : null }));
      }
      return { code: 0, output: "" };
    },
  };
  const names = [MACHINE_FOLDER, CODE_FOLDER, "shop", "asleep", "portal"];
  const request: RebuildRequest = {
    mode: "all",
    chosen: false,
    bucket: {
      BACKUP_S3_ENDPOINT: "https://s3.test-zone.invalid",
      BACKUP_S3_BUCKET: "bench-fake",
      BACKUP_S3_ACCESS_KEY_ID: "bench-fake-id",
      BACKUP_S3_SECRET_ACCESS_KEY: "bench-fake-key",
      BACKUP_ENCRYPTION_PASSPHRASE: passphrase,
      BACKUP_ISOLATION: "none",
      BACKUP_OFFSITE_REPOSITORY: lost.config.repository,
    },
    snapshots: Object.fromEntries(names.map((folder) => [folder, snapshotName(folder, T, "scheduled")])),
  };
  return { ...own, events, calls, deps, request, fails, places: { etc: join(root, "etc"), steward: join(root, "steward"), caddy: join(root, "caddy") } };
}

const read = (...path: string[]) => readFileSync(join(...path), "utf8");
const outcomes = (events: RebuildEvent[]) => events.filter((event) => event.type === "site");
const refusal = (events: RebuildEvent[]) => events.find((event) => event.type === "refused")?.message ?? null;

describe.skipIf(NO_RESTIC)("a lost server", () => {
  test("comes back whole: access, secrets, code, then data before the first start", async () => {
    const it = fresh();
    expect(await rebuild(it.deps, it.request)).toBe(true);
    expect(outcomes(it.events)).toEqual([
      { type: "site", slug: "asleep", ok: true, door: "off", detail: "data of 2026-12-20 10:00 UTC" },
      { type: "site", slug: "blog", ok: true, door: "Anyone with the code", detail: "a static site" },
      { type: "site", slug: "shop", ok: true, door: "Restricted", detail: "data of 2026-12-20 10:00 UTC" },
    ]);
    // Who may enter.
    expect(read(it.places.steward, "access.json")).toBe('{"lost":true}');
    expect(read(it.places.steward, "precedents", "projects", "shop", "env")).toContain("bench-fake-before");
    expect(existsSync(join(it.places.steward, "rate-limit.json"))).toBe(false);
    expect(existsSync(join(it.places.steward, "installs", "shop.json"))).toBe(false);
    expect(read(it.places.etc, "dashboard.env")).toContain("bench-fake-dashboard");
    expect(read(it.places.etc, "projects", "shop", "files", "cert.pem")).toContain("bench-fake-cert");
    expect(statSync(join(it.places.etc, "projects", "shop", "env")).mode & 0o777).toBe(0o600);
    expect(statSync(join(it.places.etc, "projects", "shop")).mode & 0o777).toBe(0o700);
    expect(JSON.parse(read(it.places.caddy, "locks-codes.json"))).toEqual({ blog: CODE });
    // The codes are in the locks in the clear: never readable by a project's service.
    expect(read(it.places.caddy, "locks", "verrous.caddy")).toContain(`@lock_key_blog query key=${CODE}`);
    expect(statSync(join(it.places.caddy, "locks", "verrous.caddy")).mode & 0o777).toBe(0o640);
    // The page that asks for the code, for the site that has one and no other.
    expect(readdirSync(join(it.root, "garde"))).toEqual(["blog"]);
    expect(read(it.root, "garde", "blog", "index.html")).toContain(DOOR_PAGE_MARKER);
    // This machine's own stays: its release's configuration, its DNS token.
    expect(read(it.places.caddy, "Caddyfile")).toBe("this release's\n");
    expect(read(it.places.caddy, "cloudflare.env")).toContain("bench-fake-new");
    expect(existsSync(join(it.places.caddy, "locks", "00-dashboard-tailnet.caddy"))).toBe(false);
    // The data, whole, and there before the installer.
    expect(audit(join(it.sites, "shop", "data", "app.db"))).toMatchObject({ integrity: "ok", total: 200000 });
    expect(it.calls).toContain("data shop app.db");
    expect(read(it.sites, "portal", "data", "key")).toBe("the portal's key");
    // Nothing left behind, and the bucket's settings back, before the run.
    expect(existsSync(join(it.sites, ".restored"))).toBe(false);
    expect(readdirSync(join(it.sites, "shop")).sort()).toEqual(["app", "data", "sitesolide.json"]);
    expect(read(it.places.etc, "dashboard-backup.env")).toContain("BACKUP_S3_BUCKET");
    expect(it.calls.at(-1)).toBe("start --no-block sitesolide-backup.service");
    expect(it.calls.indexOf("start sitesolide-steward.service")).toBeLessThan(it.calls.indexOf("start sitesolide-installer@asleep.service"));
    // What it cannot do is said, and no secret is.
    const said = JSON.stringify(it.events);
    expect(said).toContain("shop listens on a public port");
    expect(said).toContain("--dashboard-tailnet");
    expect(said).not.toContain("bench-fake");
    expect(said).not.toContain(passphrase);
  });

  test("goes on after a project failed: the others once, the failed one again, its data not extracted twice", async () => {
    const it = fresh();
    it.fails.add("shop");
    expect(await rebuild(it.deps, it.request)).toBe(false);
    expect(outcomes(it.events)).toContainEqual({ type: "site", slug: "shop", ok: false, door: "Restricted", detail: "it did not start" });
    expect(outcomes(it.events).filter((event) => event.type === "site" && event.ok)).toHaveLength(2);
    // What the owner changed since is not undone by the second run.
    writeFileSync(join(it.places.steward, "access.json"), '{"since":true}');
    writeFileSync(join(it.sites, "shop", "data", "since.txt"), "kept");
    it.fails.clear();
    it.calls.length = 0;
    expect(await rebuild(it.deps, it.request)).toBe(true);
    expect(it.calls.filter((call) => call.startsWith("start sitesolide-installer@"))).toEqual(["start sitesolide-installer@shop.service"]);
    expect(read(it.places.steward, "access.json")).toBe('{"since":true}');
    expect(existsSync(join(it.sites, "shop", "data", "since.txt"))).toBe(true);
    // Done: a third run changes nothing, and says again what was done and what is left.
    it.events.length = 0;
    it.calls.length = 0;
    expect(await rebuild(it.deps, it.request)).toBe(true);
    expect(it.calls).toEqual([]);
    expect(outcomes(it.events).map((event) => event.type === "site" && [event.slug, event.ok])).toEqual([["asleep", true], ["blog", true], ["shop", true]]);
    expect(JSON.stringify(it.events)).toContain("shop listens on a public port");
    // Another moment is another restore: not answered as if done.
    it.events.length = 0;
    expect(await rebuild(it.deps, { ...it.request, chosen: true })).toBe(false);
    expect(refusal(it.events)).toContain("already restored");
  });

  test("every project is there before the steward starts: it would take back the name of a missing one from its token", async () => {
    const it = fresh();
    const systemctl = it.deps.systemctl;
    let there: string[] = [];
    it.deps.systemctl = async (args, ms) => {
      if (args.join(" ") === "start sitesolide-steward.service") there = readdirSync(it.sites).filter((name) => existsSync(join(it.sites, name, "sitesolide.json")));
      return systemctl(args, ms);
    };
    expect(await rebuild(it.deps, it.request)).toBe(true);
    expect(there).toEqual(expect.arrayContaining(["asleep", "blog", "shop"]));
  });

  test("nothing is noted as done before the disk has it", async () => {
    const it = fresh();
    const { sync } = it.deps;
    const noted: unknown[] = [];
    it.deps.sync = async () => {
      const path = join(it.root, "state", REBUILD_STATE_NAME);
      const state = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
      noted.push(state === null ? null : [state.access, state.data.length, state.deployed.length]);
      return sync();
    };
    expect(await rebuild(it.deps, it.request)).toBe(true);
    // Each flush comes while the step it covers is not noted yet.
    expect(noted).toEqual([null, [false, 0, 0], [true, 0, 0], [true, 1, 0], [true, 1, 0], [true, 1, 1], [true, 1, 1], [true, 1, 2], [true, 2, 2], [true, 2, 2], [true, 2, 3]]);
    // A disk that does not answer stops it, the step not noted.
    const bad = fresh();
    bad.fails.add("sync");
    expect(await rebuild(bad.deps, bad.request)).toBe(false);
    expect(refusal(bad.events)).toContain("could not be flushed");
    expect(existsSync(join(bad.root, "state", REBUILD_STATE_NAME))).toBe(false);
  });

  test("what the owner did between two runs is not undone: deployed, removed, set again", async () => {
    const it = fresh();
    const { config, emit } = it.deps;
    it.deps.emit = (event) => {
      emit(event);
      if (event.type === "phase") it.deps.config = event.text.startsWith("shop:") ? { ...config, restic: "/usr/bin/false" } : config;
    };
    expect(await rebuild(it.deps, it.request)).toBe(false);
    // shop, whose data did not come, is deployed from its folder and lives; asleep is removed; the bucket's key is changed.
    write(join(it.sites, "shop"), { "app/server.ts": "newer()", "data/orders.txt": "new orders" });
    rmSync(join(it.sites, "asleep"), { recursive: true });
    writeFileSync(join(it.places.etc, "dashboard-backup.env"), "BACKUP_S3_BUCKET=rotated\n");
    it.deps.emit = emit;
    it.deps.config = config;
    it.events.length = 0;
    it.calls.length = 0;
    expect(await rebuild(it.deps, it.request)).toBe(true);
    expect(it.calls.filter((call) => call.includes("installer@"))).toEqual([]);
    expect(readdirSync(join(it.sites, "shop", "data"))).toEqual(["orders.txt"]);
    expect(read(it.sites, "shop", "app", "server.ts")).toBe("newer()");
    expect(existsSync(join(it.sites, "asleep"))).toBe(false);
    expect(read(it.places.etc, "dashboard-backup.env")).toContain("rotated");
    expect(outcomes(it.events)).toContainEqual({ type: "site", slug: "asleep", ok: true, door: null, detail: "removed from this server since the earlier run: left so" });
    expect(JSON.stringify(it.events)).toContain("its data was not put back over what it holds now");
  });

  test("a setting that the owner wrote before the last step stays", async () => {
    const it = fresh();
    writeFileSync(join(it.places.etc, "dashboard-backup.env"), "BACKUP_S3_BUCKET=rotated\n");
    expect(await rebuild(it.deps, it.request)).toBe(true);
    expect(read(it.places.etc, "dashboard-backup.env")).toBe("BACKUP_S3_BUCKET=rotated\n");
  });

  test("a deployment made after a failed installation is told from what that one left", async () => {
    const it = fresh();
    it.fails.add("shop");
    expect(await rebuild(it.deps, it.request)).toBe(false);
    // Its own leftovers do not stop it.
    write(join(it.sites, "shop"), { "app/server.ts": "newer()" });
    it.fails.clear();
    it.calls.length = 0;
    expect(await rebuild(it.deps, it.request)).toBe(true);
    expect(it.calls.filter((call) => call.includes("installer@"))).toEqual([]);
    expect(read(it.sites, "shop", "app", "server.ts")).toBe("newer()");
  });

  test("snapshots gone since the first run: the new plan's take over; --at for others is refused", async () => {
    const it = fresh();
    it.fails.add("shop");
    expect(await rebuild(it.deps, it.request)).toBe(false);
    const path = join(it.root, "state", REBUILD_STATE_NAME);
    const state = JSON.parse(readFileSync(path, "utf8"));
    const T0 = T - 40 * 24 * 60 * 60 * 1000;
    state.snapshots = Object.fromEntries(Object.keys(state.snapshots).map((folder) => [folder, snapshotName(folder, T0, "scheduled")]));
    writeFileSync(path, JSON.stringify(state));
    expect(await rebuild(it.deps, { ...it.request, chosen: true })).toBe(false);
    expect(refusal(it.events)).toContain("other snapshots than --at asks for");
    it.fails.clear();
    it.events.length = 0;
    expect(await rebuild(it.deps, it.request)).toBe(true);
    // A new plan before anything was laid is simply the plan.
    const early = fresh();
    write(join(early.root, "state"), { [REBUILD_STATE_NAME]: JSON.stringify({ ...state, access: false, data: [], deployed: [], notes: [], outcomes: {}, tried: {} }) });
    write(join(early.sites, "old"), { "sitesolide.json": "{}" });
    expect(await rebuild(early.deps, { ...early.request, chosen: true })).toBe(true);
    expect(existsSync(join(early.sites, "old"))).toBe(false);
  });

  test("a site whose code the backup lacks comes back closed, with a new code", async () => {
    const codes = join(lostMachine, "etc/caddy/locks-codes.json");
    const kept = readFileSync(codes, "utf8");
    writeFileSync(codes, "{}\n");
    try {
      const later = T + 60 * 60 * 1000;
      expect(await runBackups({ config: lost.config, now: () => later, log: () => undefined })).toMatchObject({ ok: true });
      const it = fresh();
      it.request.snapshots[MACHINE_FOLDER] = snapshotName(MACHINE_FOLDER, later, "scheduled");
      expect(await rebuild(it.deps, it.request)).toBe(true);
      const drawn = JSON.parse(read(it.places.caddy, "locks-codes.json")).blog;
      expect(drawn).toMatch(/^[A-Z2-9]{10}$/);
      expect(read(it.places.caddy, "locks", "verrous.caddy")).toContain(`query key=${drawn}`);
      const said = JSON.stringify(it.events);
      expect(said).toContain("blog's code was not in the backup");
      expect(said).not.toContain(drawn);
    } finally {
      writeFileSync(codes, kept);
    }
  });

  test("a code set after the saved copy of the code closes its site", async () => {
    const codes = join(lostMachine, "etc/caddy/locks-codes.json");
    const kept = readFileSync(codes, "utf8");
    writeFileSync(codes, JSON.stringify({ blog: CODE, asleep: "HHHHHHHHHH" }));
    try {
      const later = T + 2 * 60 * 60 * 1000;
      expect(await runBackups({ config: lost.config, now: () => later, log: () => undefined })).toMatchObject({ ok: true });
      const it = fresh();
      it.request.snapshots[MACHINE_FOLDER] = snapshotName(MACHINE_FOLDER, later, "scheduled");
      expect(await rebuild(it.deps, it.request)).toBe(true);
      expect(JSON.parse(read(it.sites, "asleep", "sitesolide.json"))).toMatchObject({ lock: true, disabled: true });
      expect(read(it.places.caddy, "locks", "verrous.caddy")).toContain("query key=HHHHHHHHHH");
    } finally {
      writeFileSync(codes, kept);
    }
  });

  test("every account is there before the first installation, and a restore may run every install, whatever the token that deployed the project", async () => {
    const it = fresh();
    const order: string[] = [];
    const scopes: Record<string, boolean> = {};
    it.deps.useradd = async (account) => (order.push(account), { code: 0, output: "" });
    const systemctl = it.deps.systemctl;
    it.deps.systemctl = async (args, ms) => {
      const slug = /installer@(.+)\.service$/.exec(args[1] ?? "")?.[1];
      if (slug !== undefined) {
        order.push(`install ${slug}`);
        scopes[slug] = JSON.parse(readFileSync(join(it.root, "steward", "installs", `${slug}.json`), "utf8")).scope.outbound;
      }
      return systemctl(args, ms);
    };
    expect(await rebuild(it.deps, it.request)).toBe(true);
    expect(order.slice(0, 3)).toEqual(["site-asleep", "site-shop", "site-asleep"]);
    expect(order.filter((step) => step.startsWith("install"))).toEqual(["install asleep", "install blog", "install shop"]);
    expect(scopes).toEqual({ asleep: true, blog: true, shop: true });
  });

  test("a manifest the owner changed between two runs is kept", async () => {
    const it = fresh();
    it.fails.add("shop");
    expect(await rebuild(it.deps, it.request)).toBe(false);
    const changed = JSON.stringify({ slug: "shop", ...SHOP, description: "changed since" });
    writeFileSync(join(it.sites, "shop", "sitesolide.json"), changed);
    it.fails.clear();
    expect(await rebuild(it.deps, it.request)).toBe(true);
    expect(read(it.sites, "shop", "sitesolide.json")).toBe(changed);
  });

  test("a server that has projects of its own is never written on", async () => {
    const it = fresh();
    project(it.sites, "mine");
    expect(await rebuild(it.deps, it.request)).toBe(false);
    expect(refusal(it.events)).toContain("already serves mine");
    expect(it.calls).toEqual([]);
    expect(read(it.places.steward, "access.json")).toBe('{"lost":false}');
    expect(existsSync(join(it.root, "state", REBUILD_STATE_NAME))).toBe(false);
  });

  test("codes Caddy refuses stop it with its own back: no site goes up without its code", async () => {
    const it = fresh();
    let reloads = 0;
    const systemctl = it.deps.systemctl;
    it.deps.systemctl = async (args, ms) => (args[0] === "reload" && ++reloads === 1 ? { code: 1, output: "" } : systemctl(args, ms));
    expect(await rebuild(it.deps, it.request)).toBe(false);
    expect(refusal(it.events)).toContain("Caddy refused");
    expect(read(it.places.caddy, "locks-codes.json")).toBe("{}");
    expect(it.calls.some((call) => call.includes("installer@"))).toBe(false);
  });

  test("data that cannot be read leaves its project unstarted, and the others back", async () => {
    const it = fresh();
    const { config, emit } = it.deps;
    it.deps.emit = (event) => {
      emit(event);
      // The bucket stops answering for this project alone.
      if (event.type === "phase") it.deps.config = event.text.startsWith("shop:") ? { ...config, restic: "/usr/bin/false" } : config;
    };
    expect(await rebuild(it.deps, it.request)).toBe(false);
    expect(it.calls).not.toContain("start sitesolide-installer@shop.service");
    expect(outcomes(it.events)).toContainEqual(expect.objectContaining({ slug: "shop", ok: false, detail: expect.stringContaining("could not be read from the bucket") }));
    expect(outcomes(it.events).filter((event) => event.type === "site" && event.ok)).toHaveLength(2);
    it.deps.config = config;
    it.deps.emit = emit;
    expect(await rebuild(it.deps, it.request)).toBe(true);
    expect(audit(join(it.sites, "shop", "data", "app.db"))).toMatchObject({ integrity: "ok" });
  });

  test("a wrong passphrase, and a snapshot gone since the plan", async () => {
    const it = fresh();
    expect(await rebuild(it.deps, { ...it.request, bucket: { ...it.request.bucket, BACKUP_ENCRYPTION_PASSPHRASE: "bench-fake-wrong-passphrase" } })).toBe(false);
    expect(refusal(it.events)).toContain("the passphrase is not the one");
    it.events.length = 0;
    expect(await rebuild(it.deps, { ...it.request, snapshots: { ...it.request.snapshots, shop: snapshotName("shop", T + 1000, "scheduled") } })).toBe(false);
    expect(refusal(it.events)).toContain("no longer holds shop-");
    expect(it.calls).toEqual([]);
  });
});

describe.skipIf(NO_RESTIC)("the data alone", () => {
  test("replaces the data of what is deployed, through a restore that can be undone, and nothing else", async () => {
    const it = fresh();
    writeFileSync(join(project(it.sites, "shop", SHOP), "hacked.txt"), "x");
    const { [MACHINE_FOLDER]: _machine, [CODE_FOLDER]: _code, ...snapshots } = it.request.snapshots;
    // systemd knows no unit here: nothing to stop.
    it.deps.systemctl = async (args) => (it.calls.push(args.join(" ")), { code: 0, output: "not-found\n" });
    expect(await rebuild(it.deps, { ...it.request, mode: "data", snapshots })).toBe(true);
    expect(outcomes(it.events).map((event) => event.type === "site" && [event.slug, event.detail.slice(0, 18)])).toEqual([
      ["asleep", "not deployed here:"],
      ["shop", "Restored shop from"],
    ]);
    expect(audit(join(it.sites, "shop", "data", "app.db"))).toMatchObject({ integrity: "ok" });
    expect(existsSync(join(it.sites, "shop", "data", "hacked.txt"))).toBe(false);
    expect(read(it.places.steward, "access.json")).toBe('{"lost":false}');
    expect(existsSync(join(it.root, "state", REBUILD_STATE_NAME))).toBe(false);
  });

  test("the data alone, run again after one failed: the ones put back have lived since, and are left alone", async () => {
    const it = fresh();
    for (const slug of ["shop", "asleep"]) writeFileSync(join(project(it.sites, slug, { port: slug === "shop" ? 3040 : 3041 }), "old.txt"), "old");
    const request: RebuildRequest = { ...it.request, mode: "data", snapshots: { shop: it.request.snapshots.shop!, asleep: it.request.snapshots.asleep! } };
    const { config, emit } = it.deps;
    it.deps.emit = (event) => {
      emit(event);
      if (event.type === "phase") it.deps.config = event.text.startsWith("shop:") ? { ...config, restic: "/usr/bin/false" } : config;
    };
    expect(await rebuild(it.deps, request)).toBe(false);
    it.deps.emit = emit;
    it.deps.config = config;
    writeFileSync(join(it.sites, "asleep", "data", "since.txt"), "since");
    it.events.length = 0;
    expect(await rebuild(it.deps, request)).toBe(true);
    expect(existsSync(join(it.sites, "asleep", "data", "since.txt"))).toBe(true);
    expect(audit(join(it.sites, "shop", "data", "app.db"))).toMatchObject({ integrity: "ok" });
    // Over: asked again, it is a restore of its own.
    expect(await rebuild(it.deps, request)).toBe(true);
    expect(existsSync(join(it.sites, "asleep", "data", "since.txt"))).toBe(false);
  });

  test("the data alone, while an earlier run is still at work: nothing it stopped is started", async () => {
    const it = fresh();
    writeFileSync(join(project(it.sites, "shop", { port: 3040 }), "old.txt"), "old");
    const held = takeLock(it.deps.config.runFolder, "rebuild", undefined, undefined, "rebuild.lock");
    expect(held.ok).toBe(true);
    write(join(it.deps.config.runFolder, "restore"), { "shop.stopped": "shop.service\n" });
    expect(await rebuild(it.deps, { ...it.request, mode: "data" })).toBe(false);
    expect(refusal(it.events)).toContain("still going on here");
    expect(it.calls).toEqual([]);
  });

  test("a server with none of the projects is told to deploy them first", async () => {
    const it = fresh();
    expect(await rebuild(it.deps, { ...it.request, mode: "data" })).toBe(false);
    expect(refusal(it.events)).toContain("deploy them first");
  });
});

describe("the request and the words", () => {
  test("a request is read whole or refused", () => {
    const good: RebuildRequest = { bucket: { A: "b" }, mode: "all", chosen: true, snapshots: { shop: "shop-20261220T100000Z.tar" } };
    expect(readRebuildRequest(JSON.stringify(good))).toEqual(good);
    for (const bad of ["", "[]", JSON.stringify({ ...good, mode: "x" }), JSON.stringify({ ...good, bucket: { A: 1 } }), JSON.stringify({ ...good, snapshots: { shop: "blog-20261220T100000Z.tar" } }), JSON.stringify({ ...good, snapshots: { "../x": "../x-20261220T100000Z.tar" } })]) {
      expect(readRebuildRequest(bad)).toBeNull();
    }
  });

  test("a door is said as the dashboard says it", () => {
    expect([{}, { portal: true }, { lock: true }, { disabled: true, portal: true }].map((part) => doorOf({ slug: "x", ...part } as never))).toEqual(["Public", "Restricted", "Anyone with the code", "off"]);
  });
});
