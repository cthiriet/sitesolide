import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { STORAGE_INDEX } from "../borrowed/storage";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideSlug, everyProject, scopeRefusals } from "../src/control/policy";
import { INSTALLER_TEMPLATE, type Identity, type InstallRequest, type PlanResponse, type Scope } from "../src/control/protocol";
import { createControlSteward } from "../src/control/steward";
import { createControlSystem, type ControlSystem } from "../src/control/system";
import { readScope } from "../src/control/tokens";
import { finalManifest, replaceable } from "../src/installer/pipeline";

/**
 * The owner's own token for every project, `scope.all`: what the owner
 * deploys with now that no deployment goes over SSH. It reaches every project
 * the machine carries but the platform's and those a live token of chosen projects holds,
 * creates under a name a removed project left, takes a name back, replaces a
 * file edited by hand, keeps a `lock` key, and is bounded by no token cap.
 */

const ZONE = "test-zone.invalid";
const UNLOCK = "unlock-token-of-the-secrets-routes";
const DEPLOYMENT = "00112233445566778899aabb";
const NONE: Scope = { slugs: [], create: false, outbound: false, domain: false, public: false, secrets: false };
const EVERY: Scope = { slugs: [], create: true, outbound: true, domain: true, public: true, secrets: true, all: true };

const toClean: string[] = [];
afterEach(() => {
  for (const folder of toClean.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function identity(scope: Scope): Identity {
  return { id: "aaaaaaaaaaaa", label: "Laptop", email: "owner", expiresAt: null, scope, owned: [] };
}

describe("the scope", () => {
  test("all carries every permission with it, whatever the other flags say; absent, it reads false", () => {
    expect(readScope({ ...NONE, all: true }, ZONE)).toEqual(EVERY);
    expect(readScope(NONE, ZONE)).toEqual(NONE);
    expect(readScope({ ...NONE, all: "yes" }, ZONE)).toEqual({ refusal: "scope.all must be true or false" });
  });

  test("only a scope that says all is treated as every project", () => {
    expect(everyProject(identity(EVERY))).toBe(true);
    expect(everyProject(identity({ ...EVERY, all: false }))).toBe(false);
  });

  test("another token's name is refused with --adopt named, a new name is a creation", () => {
    const every = identity(EVERY);
    const held = decideSlug(every, "shop", { exists: true, owner: "bbbbbbbbbbbb", zone: ZONE });
    expect(held).toMatchObject({ kind: "refused", error: "out-of-scope" });
    expect(held.kind === "refused" && held.message).toContain("--adopt");
    expect(decideSlug(every, "fresh", { exists: false, owner: null, zone: ZONE })).toEqual({ kind: "allowed", creating: true });
    expect(decideSlug(every, "dashboard", { exists: true, owner: null, zone: ZONE })).toMatchObject({ kind: "refused", error: "reserved" });
  });

  test("no token cap, and the lock key kept, for it alone", () => {
    const big = { slug: "shop", start: "/usr/local/bin/bun run s.ts", port: 3040, memory: "2G", lock: true };
    expect(scopeRefusals(big as never, EVERY, "shop")).toEqual([]);
    const refused = scopeRefusals(big as never, { ...EVERY, all: false }, "shop");
    expect(refused.some((line) => line.startsWith("lock:"))).toBe(true);
    expect(refused.some((line) => line.startsWith("memory:"))).toBe(true);
  });
});

describe("the installer", () => {
  test("--force replaces a file edited by hand, only when asked", () => {
    expect(replaceable("[Service]\nUser=root\n", "[Service]\nUser=site-shop\n", null)).toBe(false);
    expect(replaceable("[Service]\nUser=root\n", "[Service]\nUser=site-shop\n", null, true)).toBe(true);
  });

  test("the owner's token adds a name to a domain switched on, which keeps its switch", () => {
    const before = `${JSON.stringify({ slug: "shop", publicDir: "public", domain: { name: "shop.example", active: true } })}\n`;
    const asked = JSON.stringify({ slug: "shop", publicDir: "public", domain: { name: "shop.example", aliases: ["shop.example.org"] } });
    const request = (scope: Scope): InstallRequest => ({
      deployment: DEPLOYMENT,
      slug: "shop",
      requestedAt: 0,
      token: { id: "aaaaaaaaaaaa", email: "owner" },
      scope,
      creating: false,
      manifest: asked,
    });
    const deposited = new Map([["shop", before]]);
    expect(() => finalManifest(request({ ...EVERY, all: false }), deposited)).toThrow("switched on");
    const final = finalManifest(request(EVERY), deposited);
    expect(final.manifest.domain?.active).toBe(true);
  });
});

type Setup = { root: string; calls: string[]; handler: ReturnType<typeof createControlSteward> };

function setup(): Setup {
  const root = mkdtempSync(join(tmpdir(), "control-every-"));
  toClean.push(root);
  for (const folder of ["state", "sites", "units", "installer"]) mkdirSync(join(root, folder));
  writeFileSync(join(root, "units", INSTALLER_TEMPLATE), "[Service]\n");
  const calls: string[] = [];
  const real = createControlSystem({
    stateFolder: join(root, "state"),
    sitesDir: join(root, "sites"),
    unitsFolder: join(root, "units"),
    installerFolder: join(root, "installer"),
    systemctl: "/bin/false",
    journalctl: "/bin/false",
    backups: null,
  });
  const system: ControlSystem = {
    ...real,
    now: () => 1_800_000_000_000,
    async systemctl(arguments_) {
      calls.push(arguments_.join(" "));
      return arguments_[0] === "is-active" ? { code: 3, output: "inactive\n" } : { code: 0, output: "" };
    },
  };
  return { root, calls, handler: createControlSteward(system, { zone: ZONE, isUnlocked: async (token) => token === UNLOCK, uidRoot: null }) };
}

const call = (s: Setup, method: string, path: string, body: unknown) =>
  s.handler(new Request(`http://steward${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

function deployed(s: Setup, slug: string, manifest: object): void {
  mkdirSync(join(s.root, "sites", slug), { recursive: true });
  writeFileSync(join(s.root, "sites", slug, "sitesolide.json"), `${JSON.stringify({ slug, ...manifest })}\n`);
}

describe("the steward", () => {
  test("it reaches every project the machine carries, but the platform's and another token's", async () => {
    const s = setup();
    const created = await call(s, "POST", "/tokens/create", { token: UNLOCK, label: "Laptop", holder: "owner", expiresAt: null, scope: { ...NONE, all: true } });
    const { secret } = (await created.json()) as { secret: string };
    const other = await call(s, "POST", "/tokens/create", { token: UNLOCK, label: "CI", holder: "owner", expiresAt: null, scope: { ...NONE, create: true } });
    const { secret: ci } = (await other.json()) as { secret: string };
    deployed(s, "blog", { publicDir: "public" });
    deployed(s, "dashboard", { start: "x", port: 3001 });
    // The CI token creates `shop`: its own name, which the owner takes back with --adopt alone.
    expect((await call(s, "POST", "/control/deploy", { bearer: ci, deployment: DEPLOYMENT, slug: "shop", manifest: JSON.stringify({ slug: "shop", start: "x" }) })).status).toBe(202);
    deployed(s, "shop", { start: "x", port: 3040 });
    const at = 1_800_000_000_000;
    const result = { deployment: DEPLOYMENT, slug: "shop", state: "succeeded", startedAt: at, updatedAt: at, finishedAt: at, log: [], error: null, url: null, allocated: [], missingSecrets: null, laid: true };
    writeFileSync(join(s.root, "installer", `${DEPLOYMENT}.json`), `${JSON.stringify(result)}\n`, { mode: 0o600 });
    const who = (await (await call(s, "POST", "/control/authenticate", { bearer: secret })).json()) as { identity: Identity };
    expect(who.identity.scope.slugs).toEqual(["blog"]);
    const held = await call(s, "POST", "/control/preflight", { bearer: secret, slug: "shop" });
    expect(await held.json()).toMatchObject({ error: "out-of-scope", message: expect.stringContaining("--adopt") });
    // --adopt: the name taken back, then it is the owner's token's to deploy.
    const taken = await call(s, "DELETE", "/control/claim", { bearer: secret, slug: "shop" });
    expect(taken.status).toBe(200);
    expect(await taken.json()).toMatchObject({ slug: "shop", released: expect.any(String) });
    expect(await (await call(s, "POST", "/control/preflight", { bearer: secret, slug: "shop" })).json()).toMatchObject({ creating: false });
    // Any other token is refused the take back.
    expect(await (await call(s, "DELETE", "/control/claim", { bearer: ci, slug: "blog" })).json()).toMatchObject({ error: "out-of-scope" });
  });

  test("a name another token of the owner's or a dead one holds is deployed without --adopt, its hold and its store as they were", async () => {
    const s = setup();
    const mint = async (label: string, scope: Scope, expiresAt: number | null = null) =>
      (await (await call(s, "POST", "/tokens/create", { token: UNLOCK, label, holder: "owner", expiresAt, scope })).json()) as { secret: string; token: { id: string } };
    const laptop = await mint("Laptop", { ...NONE, all: true });
    const sessions = await mint("Sessions", { ...NONE, all: true });
    const ci = await mint("CI", { ...NONE, create: true });
    const path = join(s.root, "state", "team.json");
    const registry = () => JSON.parse(readFileSync(path, "utf8")) as { tokens: { id: string; expiresAt: number | null }[]; owners: Record<string, string> };
    const hold = (owners: Record<string, string>) => writeFileSync(path, JSON.stringify({ ...registry(), owners }), { mode: 0o600 });
    const preflight = async (bearer: string, slug: string) => (await call(s, "POST", "/control/preflight", { bearer, slug })).json();
    for (const slug of ["shop", "blog"]) deployed(s, slug, { start: "x", port: 3040 });
    hold({ shop: laptop.token.id, blog: ci.token.id });

    // The owner's other token holds shop: reached. The live CI token holds blog: --adopt.
    expect(await preflight(sessions.secret, "shop")).toMatchObject({ creating: false });
    expect(await preflight(sessions.secret, "blog")).toMatchObject({ error: "out-of-scope", message: expect.stringContaining("--adopt") });
    // A token of chosen projects gains nothing.
    expect(await preflight(ci.secret, "shop")).toMatchObject({ error: "out-of-scope" });

    // Deployed, shop stays recorded as the laptop's, which still reaches it.
    const manifest = JSON.stringify({ slug: "shop", start: "x" });
    expect((await call(s, "POST", "/control/deploy", { bearer: sessions.secret, deployment: DEPLOYMENT, slug: "shop", manifest })).status).toBe(202);
    expect(registry().owners).toEqual({ shop: laptop.token.id, blog: ci.token.id });
    expect(await preflight(laptop.secret, "shop")).toMatchObject({ creating: false });

    // Expired, then revoked: the CI token holds blog against nobody.
    const live = registry();
    writeFileSync(path, JSON.stringify({ ...live, tokens: live.tokens.map((one) => (one.id === ci.token.id ? { ...one, expiresAt: 1_799_999_999_999 } : one)) }), { mode: 0o600 });
    expect(await preflight(sessions.secret, "blog")).toMatchObject({ creating: false });
    writeFileSync(path, JSON.stringify(live), { mode: 0o600 });
    expect(await preflight(sessions.secret, "blog")).toMatchObject({ error: "out-of-scope" });
    expect((await call(s, "POST", "/tokens/revoke", { id: ci.token.id })).status).toBe(200);
    expect(await preflight(sessions.secret, "blog")).toMatchObject({ creating: false });

    // A holder the registry does not know keeps the name closed, and the platform's own stay out of reach.
    hold({ shop: "0123456789ab" });
    expect(await preflight(sessions.secret, "dashboard")).toMatchObject({ error: "reserved" });
    expect(await preflight(sessions.secret, "shop")).toMatchObject({ error: expect.any(String) });
  });

  test("a project named after a property every object inherits is nobody's token's", async () => {
    const s = setup();
    const created = await call(s, "POST", "/tokens/create", { token: UNLOCK, label: "Laptop", holder: "owner", expiresAt: null, scope: { ...NONE, all: true } });
    const { secret } = (await created.json()) as { secret: string };
    deployed(s, "constructor", { publicDir: "public" });
    const who = (await (await call(s, "POST", "/control/authenticate", { bearer: secret })).json()) as { identity: Identity };
    expect(who.identity.scope.slugs).toEqual(["constructor"]);
    expect(await (await call(s, "POST", "/control/preflight", { bearer: secret, slug: "constructor" })).json()).toMatchObject({ creating: false });
  });

  test("a plan judges and writes nothing; --force is carried to the installer for it alone", async () => {
    const s = setup();
    const created = await call(s, "POST", "/tokens/create", { token: UNLOCK, label: "Laptop", holder: "owner", expiresAt: null, scope: { ...NONE, all: true } });
    const { secret } = (await created.json()) as { secret: string };
    deployed(s, "blog", { start: "x", port: 3040, portal: true });
    const manifest = JSON.stringify({ slug: "blog", start: "x" });
    const planned = await call(s, "POST", "/control/plan", { bearer: secret, slug: "blog", manifest });
    expect(planned.status).toBe(200);
    const plan = (await planned.json()) as PlanResponse;
    expect(plan).toMatchObject({ slug: "blog", creating: false, existing: true, portal: true, allocated: [{ service: null, port: 3040 }] });
    expect(JSON.parse(plan.manifest)).toMatchObject({ slug: "blog", port: 3040, portal: true });
    expect(s.calls.filter((line) => line.startsWith("start"))).toEqual([]);

    expect((await call(s, "POST", "/control/deploy", { bearer: secret, deployment: DEPLOYMENT, slug: "blog", manifest, force: true })).status).toBe(202);
    const request = JSON.parse(readFileSync(join(s.root, "state", "installs", "blog.json"), "utf8")) as InstallRequest;
    expect(request.force).toBe(true);

    const other = await call(s, "POST", "/tokens/create", { token: UNLOCK, label: "CI", holder: "owner", expiresAt: null, scope: { ...NONE, slugs: ["blog"] } });
    const { secret: ci } = (await other.json()) as { secret: string };
    expect(await (await call(s, "POST", "/control/plan", { bearer: ci, slug: "blog", manifest, force: true })).json()).toMatchObject({ error: "out-of-scope" });
  });

  test("a plan answers the storage folder's index for a manifest with storage, and nothing of it otherwise", async () => {
    const s = setup();
    const created = await call(s, "POST", "/tokens/create", { token: UNLOCK, label: "Laptop", holder: "owner", expiresAt: null, scope: { ...NONE, all: true } });
    const { secret } = (await created.json()) as { secret: string };
    deployed(s, "library", { publicDir: "public", storage: "files" });
    const manifest = JSON.stringify({ slug: "library", publicDir: "public", storage: "files" });
    const plan = async (text = manifest) => (await (await call(s, "POST", "/control/plan", { bearer: secret, slug: "library", manifest: text })).json()) as PlanResponse;
    // No folder yet, then a folder without an index: nothing held.
    expect((await plan()).storage).toEqual([]);
    const folder = join(s.root, "sites", "library", "public", "files");
    mkdirSync(folder, { recursive: true });
    expect((await plan()).storage).toEqual([]);
    const files = [{ path: "a.pdf", size: 3, sha256: "a".repeat(64) }];
    // An index is the installer's, mode 0600: a file of that name an archive brought, 0644, is none.
    writeFileSync(join(folder, STORAGE_INDEX), JSON.stringify({ version: 1, files }), { mode: 0o644 });
    expect((await plan()).storage).toEqual([]);
    rmSync(join(folder, STORAGE_INDEX));
    writeFileSync(join(folder, STORAGE_INDEX), JSON.stringify({ version: 1, files }), { mode: 0o600 });
    expect((await plan()).storage).toEqual(files);
    expect("storage" in (await plan(JSON.stringify({ slug: "library", publicDir: "public" })))).toBe(false);
    // An index that does not read, or stands behind a link, is no index: everything is sent again.
    writeFileSync(join(folder, STORAGE_INDEX), JSON.stringify({ version: 1, files: [{ path: "../x", size: 1, sha256: "a".repeat(64) }] }), { mode: 0o600 });
    expect((await plan()).storage).toEqual([]);
    rmSync(folder, { recursive: true });
    const elsewhere = join(s.root, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, STORAGE_INDEX), JSON.stringify({ version: 1, files }), { mode: 0o600 });
    symlinkSync(elsewhere, folder);
    expect((await plan()).storage).toEqual([]);
  });
});
