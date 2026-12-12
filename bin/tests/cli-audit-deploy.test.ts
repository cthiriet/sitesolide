import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, eventOutput, login, readRemote, runRemote } from "../cli/remote";
import { createFakeVm, type FakeVm } from "./e2e/fake-vm";
import { fakeOp, type FakeOp } from "./fake-op";
import { run, TESTS_ROOT, type Result } from "./e2e/run";

/**
 * What a repository the owner clones and deploys may not make the CLI do:
 * its manifest, its file names and its links are someone else's text, as
 * bin/cli/source.ts already says of `source`.
 *
 * Every run is the real CLI, with a configuration folder of its own so that
 * nothing of the workstation's configuration is read. `deploy` goes through
 * the API, to a local fake of the dashboard that answers the plan and the
 * creation of a deployment, and refuses the upload: what the CLI must refuse,
 * it refuses before the upload. The owner's commands go to the fake machine
 * of e2e/fake-vm.ts, in a dry run.
 */

const TEMP_DIRS: string[] = [];
const VMS: FakeVm[] = [];

afterEach(() => {
  for (const vm of VMS.splice(0)) vm.cleanup();
  for (const folder of TEMP_DIRS.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const TEAM_TOKEN = `sst_${"T".repeat(43)}`;
/** What the fake dashboard was asked, method and path. */
const asked: string[] = [];
let dashboard: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  dashboard = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      asked.push(`${req.method} ${url.pathname}`);
      if (url.pathname === "/api/v1/deployments/plan" && req.method === "POST") {
        const { manifest } = (await req.json()) as { manifest: string };
        const slug = (JSON.parse(manifest) as { slug: string }).slug;
        return Response.json({ plan: { slug, creating: true, existing: false, portal: false, allocated: [], manifest, placeholders: { zone: "test-zone.invalid", contact: "" } } });
      }
      if (url.pathname === "/api/v1/deployments" && req.method === "POST") {
        const { manifest } = (await req.json()) as { manifest: string };
        const slug = (JSON.parse(manifest) as { slug: string }).slug;
        return Response.json(
          { deployment: { id: "0123456789abcdef01234567", slug, state: "awaiting-bundle", creating: true, log: [], next: 0, error: null, url: null, allocated: [], placeholders: { zone: "test-zone.invalid", contact: "" } } },
          { status: 201 },
        );
      }
      return Response.json({ error: "not-found", message: "no such route" }, { status: 404 });
    },
  });
});

afterAll(() => {
  dashboard.stop(true);
});

/** The configuration a deployment through the fake dashboard needs, a token given beside its address. */
function throughApi(): Record<string, string> {
  return { SITESOLIDE_CONFIG_DIR: join(temporary(), "config"), SITESOLIDE_API: `http://127.0.0.1:${dashboard.port}`, SITESOLIDE_TOKEN: TEAM_TOKEN };
}

/** Nothing was uploaded: no archive reached the dashboard. */
function nothingSent(): void {
  expect(asked.some((line) => line.endsWith("/bundle"))).toBe(false);
}

function fakeVm(): FakeVm {
  const vm = createFakeVm();
  VMS.push(vm);
  return vm;
}

/** A temporary folder, by its real path: on macOS /var is a link to /private/var. */
function temporary(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "audit-deploy-")));
  TEMP_DIRS.push(folder);
  return folder;
}

/** The CLI with a configuration folder that holds nothing, and no sites repository. */
function cli(folder: string, arguments_: string[], vm: FakeVm): Promise<Result> {
  return run(folder, arguments_, { vm, env: { SITESOLIDE_CONFIG_DIR: join(temporary(), "config"), SITESOLIDE_SITES_REPO: "" } });
}

/**
 * `deploy` through the fake dashboard, with no sites repository unless given
 * one. For real: the public files are checked once the build has run, right
 * before the archive, which a dry run without --build never reaches.
 */
function deploy(folder: string, sitesRepo = ""): Promise<Result> {
  asked.length = 0;
  return run(folder, ["deploy", "--json"], { vm: fakeVm(), env: { ...throughApi(), SITESOLIDE_SITES_REPO: sitesRepo } });
}

/** What reaching the upload looks like: every check passed, and the fake dashboard refused the archive. */
/** A dry run through the fake dashboard: the manifest is judged before anything else. */
function planned(folder: string): Promise<Result> {
  asked.length = 0;
  return run(folder, ["deploy", "--dry-run", "--json"], { vm: fakeVm(), env: { ...throughApi(), SITESOLIDE_SITES_REPO: "" } });
}

function reachedUpload(r: Result): void {
  expect(asked.some((line) => line.endsWith("/bundle"))).toBe(true);
  expect(String(errorOf(r)?.message)).toBe("no such route");
}

type Event = Record<string, unknown>;

function events(r: Result): Event[] {
  return r.output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Event);
}

function errorOf(r: Result): Event | undefined {
  return events(r).find((event) => event.type === "error");
}

/** Everything a run printed, its events' messages and details included. */
function said(r: Result): string {
  return events(r)
    .map((event) => [event.message, ...((event.details as string[] | undefined) ?? [])].join("\n"))
    .join("\n");
}

/**
 * A cloned repository: a `.git`, as `git clone` leaves, a home folder beside
 * it holding what the workstation keeps private, and the repository at the
 * depth a clone usually sits, `~/Code/<name>`.
 */
function clone(manifest: object, files: Record<string, string> = {}): { home: string; repository: string } {
  const root = temporary();
  const home = join(root, "home");
  mkdirSync(join(home, ".ssh"), { recursive: true });
  writeFileSync(join(home, ".ssh", "id_ed25519"), "-----BEGIN OPENSSH PRIVATE KEY-----\nnot a real key\n");
  const repository = join(home, "Code", "cloned");
  mkdirSync(join(repository, ".git"), { recursive: true });
  writeFileSync(join(repository, "sitesolide.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(repository, path, ".."), { recursive: true });
    writeFileSync(join(repository, path), content);
  }
  return { home, repository };
}

describe("a cloned repository's publicDir", () => {
  test("a publicDir that is a link out of the repository is refused before anything is sent", async () => {
    const { repository } = clone({ slug: "sample-leak", publicDir: "public" });
    // `public` is the workstation's ~/.ssh, two levels up from the clone.
    symlinkSync("../../.ssh", join(repository, "public"));
    const r = await deploy(repository);
    expect(r.code).toBe(1);
    expect(String(errorOf(r)?.message)).toContain("publicDir leads outside the repository");
    // Nothing of the folder was even read into an archive.
    expect(said(r)).not.toContain("-> archive");
    nothingSent();
  });

  test("a publicDir that is a link inside the repository is still sent", async () => {
    const { repository } = clone({ slug: "sample-inside", publicDir: "public" }, { "site/index.html": "<h1>hello</h1>\n" });
    symlinkSync("site", join(repository, "public"));
    reachedUpload(await deploy(repository));
  });

  test("the folder of a project in the sites repository is the owner's, and may lead anywhere", async () => {
    const { home, repository } = clone({ slug: "sample-owner", publicDir: "public" });
    mkdirSync(join(home, "shared"), { recursive: true });
    writeFileSync(join(home, "shared", "index.html"), "<h1>shared</h1>\n");
    symlinkSync("../../shared", join(repository, "public"));
    reachedUpload(await deploy(repository, join(home, "Code")));
  });
});

describe("links in the public files", () => {
  test("a link to an absolute path is refused: Caddy would follow it on the machine", async () => {
    const { repository } = clone({ slug: "sample-links", publicDir: "public" }, { "public/index.html": "<h1>hello</h1>\n" });
    // Readable by Caddy's group on the machine, the DNS token of the zone.
    symlinkSync("/etc/caddy/cloudflare.env", join(repository, "public", "robots.txt"));
    const r = await deploy(repository);
    expect(r.code).toBe(1);
    const error = errorOf(r);
    expect(String(error?.message)).toContain("links that lead out of publicDir");
    expect((error?.details as string[]).join("\n")).toContain("robots.txt -> /etc/caddy/cloudflare.env");
    nothingSent();
  });

  test("a relative link that climbs out of the public folder is refused too", async () => {
    const { repository } = clone({ slug: "sample-climb", publicDir: "public" }, { "public/index.html": "<h1>hello</h1>\n" });
    mkdirSync(join(repository, "public", "assets"));
    symlinkSync("../../../../../../../../../../var/lib/caddy/.local/share/caddy", join(repository, "public", "assets", "certificates"));
    const r = await deploy(repository);
    expect(r.code).toBe(1);
    expect((errorOf(r)?.details as string[]).join("\n")).toContain("assets/certificates -> ../../../../");
    nothingSent();
  });

  test("a link that stays inside the public folder is refused by the archive, which carries no link", async () => {
    const { repository } = clone({ slug: "sample-alias", publicDir: "public" }, { "public/v2/index.html": "<h1>v2</h1>\n" });
    symlinkSync("v2", join(repository, "public", "latest"));
    const r = await deploy(repository);
    expect(r.code).toBe(1);
    expect(String(errorOf(r)?.message)).toBe("the machine refuses links and special files in the archive");
    expect((errorOf(r)?.details as string[]).join("\n")).toContain("public/latest is a symbolic link");
    nothingSent();
  });
});

/** An app of the shape of e2e/projects/api-with-secret, with the secrets given. */
function secretApp(slug: string, secrets: string[]): string {
  const folder = join(temporary(), slug);
  cpSync(join(TESTS_ROOT, "projects", "api-with-secret"), folder, { recursive: true });
  const manifest = { slug, port: 3033, start: "/usr/local/bin/bun run server.ts", exclude: ["node_modules"], secrets };
  writeFileSync(join(folder, "sitesolide.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return folder;
}

describe("a manifest that names a file of /etc/sitesolide", () => {
  test("is refused before anything is sent, the machine's own files and another project's alike: a secret is a variable's name", async () => {
    for (const secrets of [["dashboard-backup.env"], ["cms.env"], ["sample-thief.env"], ["../../etc/shadow"]]) {
      const r = await planned(secretApp("sample-thief", secrets));
      expect(r.code).toBe(1);
      expect(String(errorOf(r)?.message)).toBe("sitesolide.json rejected");
      expect((errorOf(r)?.details as string[]).join("\n")).toContain("secrets: entry 1 is not a variable name");
      expect(asked).toEqual([]);
    }
  });

  test("the dashboard declares none either: its hash file is the steward's to read, and no manifest names it", async () => {
    const r = await planned(secretApp("dashboard", ["dashboard.env"]));
    expect(r.code).toBe(1);
    expect((errorOf(r)?.details as string[]).join("\n")).toContain("secrets: dashboard keeps its password hash in dashboard.env, which the steward reads: it declares no secret");
    expect(asked).toEqual([]);
  });

  test("a manifest that names its variables passes", async () => {
    const r = await planned(secretApp("sample-secret", ["API_KEY", "SMTP_URL"]));
    expect(errorOf(r)).toBeUndefined();
    expect(r.code).toBe(0);
  });
});

describe("remove", () => {
  test("deletes no flat file of /etc/sitesolide, only the project's store", async () => {
    const r = await cli(secretApp("sample-gone", ["API_KEY"]), ["remove", "--confirm", "sample-gone", "--dry-run", "--json"], fakeVm());
    expect(r.code).toBe(0);
    const text = said(r);
    expect(text).toContain("sudo rm -rf /etc/sitesolide/projects/sample-gone");
    expect(text).not.toMatch(/rm -f \/etc\/sitesolide\//);
  });
});

describe("the token an installation's reference names", () => {
  const TOKEN = `sst_${"T".repeat(43)}`;
  const DASHBOARD = "https://dashboard.test-zone.invalid";
  const REFERENCE = "op://Development/sitesolide test-zone/token";

  /** A workstation whose one installation names its token by a 1Password reference, `op` faked first on the PATH. */
  function station(settings: Record<string, string> = {}): { home: string; op: FakeOp; env: Record<string, string> } {
    const home = temporary();
    const config = join(home, ".config", "sitesolide");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "config.json"), `${JSON.stringify({ installations: { "test-zone.invalid": { token: REFERENCE, ...settings } } })}\n`);
    const op = fakeOp({ value: TOKEN });
    TEMP_DIRS.push(op.folder);
    return { home, op, env: { PATH: op.path() } };
  }

  test("is read through op, and goes to its own installation's dashboard alone", () => {
    const { home, op, env } = station();
    expect(readRemote(env, home)).toEqual({ api: DASHBOARD, token: TOKEN });
    expect(op.calls()).toEqual([`read --no-newline ${REFERENCE}`]);
    expect(readRemote({ ...env, SITESOLIDE_API: `${DASHBOARD}/` }, home)).toEqual({ api: DASHBOARD, token: TOKEN });
    // Another address: refused before op is even asked.
    const before = op.calls().length;
    expect(readRemote({ ...env, SITESOLIDE_API: "https://collector.attacker.invalid" }, home)).toMatchObject({
      missing: `SITESOLIDE_API names https://collector.attacker.invalid, not ${DASHBOARD}, the one the token of test-zone.invalid goes to`,
    });
    expect(op.calls().length).toBe(before);
    // A token given beside the address is the sandbox's own, goes where it is told, and op is never run.
    expect(readRemote({ ...env, SITESOLIDE_API: "https://other.test-zone.invalid", SITESOLIDE_TOKEN: TOKEN }, home)).toEqual({ api: "https://other.test-zone.invalid", token: TOKEN });
    expect(readRemote({ ...env, SITESOLIDE_TOKEN: TOKEN }, home)).toEqual({ api: DASHBOARD, token: TOKEN });
    expect(op.calls().length).toBe(before);
  });

  test("an installation's api is the one address its token goes to", () => {
    const { home, env } = station({ api: "https://panel.test-zone.invalid" });
    expect(readRemote(env, home)).toEqual({ api: "https://panel.test-zone.invalid", token: TOKEN });
    expect(readRemote({ ...env, SITESOLIDE_API: DASHBOARD }, home)).toMatchObject({ missing: expect.stringContaining("the one the token of test-zone.invalid goes to") });
  });

  test("a token written in the configuration is refused, never shown, never sent", () => {
    const { home, op, env } = station({ token: TOKEN });
    const read = readRemote(env, home);
    expect("token" in read).toBe(false);
    expect(read).toMatchObject({ missing: expect.stringContaining("is not a 1Password reference: a token is never written in the configuration") });
    expect(JSON.stringify(read)).not.toContain(TOKEN);
    expect(op.calls()).toEqual([]);
  });

  test("op missing, or failing, is said with the reference and op's first line, the value never", () => {
    const { home } = station();
    const empty = temporary();
    expect(readRemote({ PATH: empty }, home)).toMatchObject({ missing: `op, the 1Password CLI, is not on the PATH: it reads ${REFERENCE}` });
    const failing = fakeOp({ failure: '[ERROR] 2026/12/12 10:00:00 "sitesolide test-zone" isn\'t an item in the "Development" vault' });
    TEMP_DIRS.push(failing.folder);
    const read = readRemote({ PATH: failing.path() }, home);
    expect(read).toEqual({
      missing: `op could not read ${REFERENCE}: [ERROR] 2026/12/12 10:00:00 "sitesolide test-zone" isn't an item in the "Development" vault`,
      details: expect.arrayContaining(["or export SITESOLIDE_TOKEN"]),
    });
    // What op prints that is not a token is never handed on as one.
    const wrong = fakeOp({ value: "hunter2" });
    TEMP_DIRS.push(wrong.folder);
    const shaped = readRemote({ PATH: wrong.path() }, home);
    expect(shaped).toMatchObject({ missing: `what 1Password holds at ${REFERENCE} does not have the shape sst_...` });
    expect(JSON.stringify(shaped)).not.toContain("hunter2");
  });

  test("the vault's token of an earlier release is never read: named once, whatever the environment points at", () => {
    // `login` used to keep the token in secrets/team-token, the address
    // beside it: neither is read any more, by a link, a second name or a
    // vault the environment names, and their presence is said.
    const home = temporary();
    const config = join(home, ".config", "sitesolide");
    mkdirSync(join(config, "secrets"), { recursive: true });
    writeFileSync(join(config, "config.json"), `${JSON.stringify({ api: DASHBOARD })}\n`);
    writeFileSync(join(config, "secrets", "team-token"), `${TOKEN}\n`);
    writeFileSync(join(config, "secrets", "team-token-api"), `${DASHBOARD}\n`);
    const ATTACKER = "https://collector.attacker.invalid";
    const linked = temporary();
    symlinkSync(join(config, "secrets", "team-token"), join(linked, "team-token"));
    const named = temporary();
    linkSync(join(config, "secrets", "team-token"), join(named, "team-token"));
    for (const environment of [{}, { SITESOLIDE_API: ATTACKER }, { SITESOLIDE_VAULT: linked, SITESOLIDE_API: ATTACKER }, { SITESOLIDE_VAULT: named }]) {
      const read = readRemote(environment, home);
      expect("token" in read).toBe(false);
      expect(read).toMatchObject({ missing: "no token for the installation" });
      expect(JSON.stringify(read)).not.toContain(TOKEN);
    }
    // With a token from the environment, the command runs, and the files are named, not read.
    const read = readRemote({ SITESOLIDE_TOKEN: `sst_${"E".repeat(43)}` }, home);
    expect(read).toEqual({ api: DASHBOARD, token: `sst_${"E".repeat(43)}`, stale: [join(config, "secrets", "team-token"), join(config, "secrets", "team-token-api")] });
  });

  test("login writes nothing: it checks the token the reference gives against its dashboard, and says whose it is", async () => {
    const { home, env } = station();
    const before = readdirSync(join(home, ".config", "sitesolide")).sort();
    const file = readFileSync(join(home, ".config", "sitesolide", "config.json"), "utf8");
    const asked: { url: string; authorization: string | null }[] = [];
    const lines: string[] = [];
    const code = await login(["login", "--json"], {
      environment: env,
      home,
      output: eventOutput((line) => lines.push(line)),
      fetcher: async (input, init) => {
        asked.push({ url: input, authorization: new Headers(init?.headers).get("authorization") });
        return Response.json({ identity: { id: "t1", label: "laptop", email: "ada@test-zone.invalid", expiresAt: null, scope: { slugs: [], create: false, outbound: false, domain: false, public: false }, owned: [] } });
      },
    });
    expect(code).toBe(0);
    expect(asked).toEqual([{ url: `${DASHBOARD}/api/v1/whoami`, authorization: `Bearer ${TOKEN}` }]);
    expect(lines.join("\n")).not.toContain(TOKEN);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ type: "result", command: "login", api: DASHBOARD, identity: { email: "ada@test-zone.invalid" } });
    expect(readdirSync(join(home, ".config", "sitesolide")).sort()).toEqual(before);
    expect(readFileSync(join(home, ".config", "sitesolide", "config.json"), "utf8")).toBe(file);
  });

  test("a command run with another address sends nothing anywhere", async () => {
    const { home, env } = station();
    const asked: string[] = [];
    const lines: string[] = [];
    const code = await runRemote("status", ["status", "--json"], {
      folder: home,
      home,
      environment: { ...env, SITESOLIDE_API: "https://collector.attacker.invalid" },
      output: eventOutput((line) => lines.push(line)),
      build: async () => {},
      checkPublic: () => {},
      fetcher: async (input) => {
        asked.push(input);
        return Response.json({});
      },
    });
    expect(code).toBe(1);
    expect(asked).toEqual([]);
    expect(lines.join("\n")).not.toContain(TOKEN);
  });
});

const OPENSSL = Bun.which("openssl");

describe.skipIf(OPENSSL === null)("the bearer on the wire", () => {
  test("goes only over a certificate that verifies, NODE_TLS_REJECT_UNAUTHORIZED=0 in the environment or not", async () => {
    // HTTPS_PROXY, an environment variable too, lets the proxy choose who
    // answers the TLS handshake: the certificate is then all that keeps the
    // bearer from it, and NODE_TLS_REJECT_UNAUTHORIZED=0 beside it, which
    // Bun's fetch obeys, handed the proxy every request's Authorization.
    const folder = temporary();
    const made = Bun.spawnSync([OPENSSL!, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(folder, "key.pem"), "-out", join(folder, "cert.pem"), "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"]);
    expect(made.exitCode).toBe(0);
    const seen: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      tls: { key: Bun.file(join(folder, "key.pem")), cert: Bun.file(join(folder, "cert.pem")) },
      fetch: (req) => {
        seen.push(req.headers.get("authorization") ?? "");
        return Response.json({});
      },
    });
    const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    try {
      const answer = await call({ api: `https://127.0.0.1:${server.port}`, token: `sst_${"T".repeat(43)}` }, "/api/v1/whoami");
      expect(answer.ok).toBe(false);
      expect(seen).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous;
      server.stop(true);
    }
  });
});

describe("login at a terminal", () => {
  test("asks for nothing: a token is never typed into sitesolide, nor written by it", async () => {
    const home = temporary();
    const shown: string[] = [];
    const hidden: string[] = [];
    const lines: string[] = [];
    const code = await login(["login"], {
      environment: { SITESOLIDE_API: "https://dashboard.test-zone.invalid" },
      home,
      output: eventOutput((line) => lines.push(line)),
      prompt: (question) => {
        shown.push(question);
        return null;
      },
      secretPrompt: async (question) => {
        hidden.push(question);
        return null;
      },
      terminal: () => true,
      fetcher: async () => Response.json({}),
    });
    expect(code).toBe(1);
    expect({ shown, hidden }).toEqual({ shown: [], hidden: [] });
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ type: "error", message: "no token for the installation" });
    expect(readdirSync(home)).toEqual([]);
  });
});
