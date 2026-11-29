import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMITS, runRemote, type Output } from "../../bin/cli/remote";
import { STORAGE_INDEX, type StoredFile } from "../borrowed/storage";
import type { InstallRequest } from "../src/control/protocol";
import { createControlSystem } from "../src/control/system";
import { runPipeline } from "../src/installer/pipeline";
import { createBench, hostOf, stageBundle, ZONE, type Bench } from "./installer-bench";

/**
 * A storage folder from one end to the other: the real `sitesolide deploy`
 * of bin/cli/remote.ts, in this process, against a control API reduced to
 * its three routes, behind which stand the real pieces: the steward's
 * reading of the index for the plan, and the installer's pipeline on a
 * throwaway tree, with its real extraction, hashes, hard links and swap.
 *
 * What is checked is the contract between the two ends, which no test of
 * one end sees: the archive the CLI writes is the one the machine accepts,
 * and what the plan answers is what makes the CLI send nothing twice.
 */

const TOKEN = `sst_${"T".repeat(43)}`;
const API = `https://dashboard.${ZONE}`;
const toClean: (() => void)[] = [];
const BUNDLE_BYTES = LIMITS.bundleBytes;
afterEach(() => {
  LIMITS.bundleBytes = BUNDLE_BYTES;
  for (const clean of toClean.splice(0)) clean();
});

type Machine = { bench: Bench; uploads: number[]; fetcher: (input: string, init?: RequestInit) => Promise<Response> };

/** The control API as the CLI reaches it, the installer run when the archive arrives. */
function machine(): Machine {
  const bench = createBench();
  toClean.push(() => bench.cleanup());
  const system = createControlSystem({ sitesDir: bench.sites, stateFolder: join(bench.run, "state") } as Parameters<typeof createControlSystem>[0]);
  const deployments = new Map<string, { manifest: string; creating: boolean; outcome: Awaited<ReturnType<typeof runPipeline>> | null; log: string[] }>();
  const uploads: number[] = [];
  let counter = 0;
  const fetcher = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    if (method === "POST" && url.pathname === "/api/v1/deployments/plan") {
      const { manifest } = JSON.parse(String(init.body)) as { manifest: string };
      const parsed = JSON.parse(manifest) as { slug: string; storage?: string };
      const existing = existsSync(join(bench.sites, parsed.slug));
      return Response.json({
        plan: {
          slug: parsed.slug,
          creating: !existing,
          existing,
          portal: false,
          allocated: [],
          manifest,
          placeholders: { zone: ZONE, contact: "" },
          ...(parsed.storage === undefined ? {} : { storage: await system.readStorageIndex(parsed.slug, parsed.storage) }),
        },
      });
    }
    if (method === "POST" && url.pathname === "/api/v1/deployments") {
      const { manifest } = JSON.parse(String(init.body)) as { manifest: string };
      const id = (++counter).toString(16).padStart(24, "0");
      const slug = (JSON.parse(manifest) as { slug: string }).slug;
      deployments.set(id, { manifest, creating: !existsSync(join(bench.sites, slug)), outcome: null, log: [] });
      return Response.json({ deployment: { id, slug, state: "awaiting", creating: deployments.get(id)!.creating, log: [], next: 0, error: null, url: null, allocated: [], placeholders: { zone: ZONE, contact: "" } } });
    }
    const upload = /^\/api\/v1\/deployments\/([0-9a-f]{24})\/bundle$/.exec(url.pathname);
    if (method === "PUT" && upload !== null) {
      const id = upload[1]!;
      const deployment = deployments.get(id)!;
      const archive = init.body as Uint8Array;
      uploads.push(archive.length);
      stageBundle(bench, id, archive);
      const slug = (JSON.parse(deployment.manifest) as { slug: string }).slug;
      const request: InstallRequest = {
        deployment: id,
        slug,
        requestedAt: Date.now(),
        token: { id: "aaaaaaaaaaaa", email: "ada@test-zone.invalid" },
        scope: { slugs: [], create: true, outbound: false, domain: false, public: true },
        creating: deployment.creating,
        manifest: deployment.manifest,
      };
      deployment.outcome = await runPipeline(hostOf(bench, (line) => deployment.log.push(line)), request, { zone: ZONE, runFolder: bench.run });
      return Response.json({ deployment: { id } });
    }
    const read = /^\/api\/v1\/deployments\/([0-9a-f]{24})$/.exec(url.pathname);
    if (method === "GET" && read !== null) {
      const deployment = deployments.get(read[1]!)!;
      const outcome = deployment.outcome!;
      const after = Number(url.searchParams.get("after") ?? "0");
      return Response.json({
        deployment: {
          id: read[1],
          state: outcome.ok ? "succeeded" : "failed",
          log: deployment.log.slice(after),
          next: deployment.log.length,
          error: outcome.ok ? null : { code: outcome.code, message: outcome.message },
          url: outcome.ok ? outcome.url : null,
          allocated: [],
        },
      });
    }
    return Response.json({ error: "not-found", message: "no such route" }, { status: 404 });
  };
  return { bench, uploads, fetcher };
}

/** A project folder: a page, and a storage folder with what the test lays in it. */
function project(storage: Record<string, string | Uint8Array>): string {
  const folder = mkdtempSync(join(tmpdir(), "storage-deploy-"));
  toClean.push(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, "sitesolide.json"), JSON.stringify({ slug: "library", publicDir: "site", storage: "files" }));
  mkdirSync(join(folder, "site", "files"), { recursive: true });
  writeFileSync(join(folder, "site", "index.html"), "<h1>library</h1>");
  for (const [path, content] of Object.entries(storage)) {
    mkdirSync(join(folder, "site", "files", path, ".."), { recursive: true });
    writeFileSync(join(folder, "site", "files", path), content);
  }
  return folder;
}

type Run = { code: number; lines: string[]; result: Record<string, unknown> | null; failure: { error: string; message: string } | null };

async function deploy(target: Machine, folder: string, ...flags: string[]): Promise<Run> {
  const run: Run = { code: -1, lines: [], result: null, failure: null };
  const output: Output = {
    say: (line) => run.lines.push(line),
    journal: () => {},
    failed: (failure) => {
      run.failure = failure;
    },
    succeeded: (_command, fields) => {
      run.result = fields;
    },
  };
  const home = mkdtempSync(join(tmpdir(), "storage-home-"));
  toClean.push(() => rmSync(home, { recursive: true, force: true }));
  run.code = await runRemote("deploy", ["deploy", ...flags], {
    folder,
    environment: { SITESOLIDE_API: API, SITESOLIDE_TOKEN: TOKEN },
    home,
    fetcher: target.fetcher as never,
    output,
    build: async () => {},
    checkPublic: () => {},
    pause: async () => {},
    probe: async () => 200,
    terminal: () => false,
    outputTerminal: () => false,
  });
  return run;
}

const served = (bench: Bench, ...parts: string[]) => join(bench.sites, "library", "public", ...parts);
const index = (bench: Bench): StoredFile[] => JSON.parse(readFileSync(served(bench, "files", STORAGE_INDEX), "utf8")).files;
/** Bytes that do not compress, so that an archive weighs what its files weigh. */
function noise(bytes: number, seed: number): Uint8Array {
  const out = new Uint8Array(bytes);
  let state = seed;
  for (let i = 0; i < bytes; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out[i] = state >>> 24;
  }
  return out;
}

describe("sitesolide deploy with a storage folder, against the installer", () => {
  test("the first deployment sends the folder, the second nothing of it, and a change sends that file alone", async () => {
    const target = machine();
    const big = noise(300_000, 1);
    const folder = project({ "letter.pdf": big, "site/index.html": "an offline copy", "site/app.js": "console.log(1)" });

    const first = await deploy(target, folder);
    expect(first.failure).toBeNull();
    expect(first.code).toBe(0);
    expect(first.result!.storage).toEqual({ folder: "files", files: 3, bytes: 300_000 + 15 + 14, sent: 3, kept: 0, removed: 0, deployments: 1 });
    expect(new Uint8Array(readFileSync(served(target.bench, "files", "letter.pdf")))).toEqual(big);
    expect(readFileSync(served(target.bench, "files", "site", "index.html"), "utf8")).toBe("an offline copy");
    expect(index(target.bench).map((file) => file.path)).toEqual(["letter.pdf", "site/app.js", "site/index.html"]);
    const inode = lstatSync(served(target.bench, "files", "letter.pdf")).ino;

    // The page changes, the folder does not: the archive carries the page and the listing.
    writeFileSync(join(folder, "site", "index.html"), "<h1>library, second edition</h1>");
    const second = await deploy(target, folder);
    expect(second.code).toBe(0);
    expect(second.result!.storage).toMatchObject({ sent: 0, kept: 3, removed: 0, deployments: 1 });
    expect(target.uploads[1]!).toBeLessThan(2_000);
    expect(target.uploads[0]!).toBeGreaterThan(300_000);
    expect(readFileSync(served(target.bench, "index.html"), "utf8")).toBe("<h1>library, second edition</h1>");
    expect(lstatSync(served(target.bench, "files", "letter.pdf")).ino).toBe(inode);

    // One file changed, one removed, one added.
    writeFileSync(join(folder, "site", "files", "site", "app.js"), "console.log(2)");
    rmSync(join(folder, "site", "files", "site", "index.html"));
    writeFileSync(join(folder, "site", "files", "new.txt"), "new");
    const third = await deploy(target, folder);
    expect(third.code).toBe(0);
    expect(third.result!.storage).toMatchObject({ files: 3, sent: 2, kept: 1, removed: 1 });
    expect(target.uploads[2]!).toBeLessThan(2_000);
    expect(readFileSync(served(target.bench, "files", "site", "app.js"), "utf8")).toBe("console.log(2)");
    expect(existsSync(served(target.bench, "files", "site", "index.html"))).toBe(false);
    expect(lstatSync(served(target.bench, "files", "letter.pdf")).ino).toBe(inode);
    expect(readdirSync(served(target.bench, "files")).sort()).toEqual([STORAGE_INDEX, "letter.pdf", "new.txt", "site"]);
  });

  test("a folder bigger than one archive goes up in several deployments, and is whole at the end", async () => {
    const target = machine();
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 5; i++) files[`part-${i}.bin`] = noise(700_000, i + 1);
    const folder = project(files);
    // An archive of 6 MiB: 2 MiB of it for the storage folder, beside the margin, so two files in each.
    LIMITS.bundleBytes = 6 * 1024 * 1024;

    const run = await deploy(target, folder);
    expect(run.failure).toBeNull();
    expect(run.code).toBe(0);
    expect(run.result!.storage).toMatchObject({ files: 5, sent: 5, kept: 0, deployments: 3 });
    expect(target.uploads).toHaveLength(3);
    for (const size of target.uploads) expect(size).toBeLessThan(LIMITS.bundleBytes);
    expect(run.lines.some((line) => line.includes("sent in 3 deployments"))).toBe(true);
    for (let i = 0; i < 5; i++) expect(new Uint8Array(readFileSync(served(target.bench, "files", `part-${i}.bin`)))).toEqual(files[`part-${i}.bin`]!);
    expect(index(target.bench)).toHaveLength(5);

    // Nothing more to send afterwards.
    const again = await deploy(target, folder);
    expect(again.result!.storage).toMatchObject({ sent: 0, kept: 5, deployments: 1 });
  });

  test("a deployment interrupted between two archives is taken up where it stopped", async () => {
    const target = machine();
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 4; i++) files[`part-${i}.bin`] = noise(700_000, i + 10);
    const folder = project(files);
    LIMITS.bundleBytes = 6 * 1024 * 1024;
    // The second archive never arrives.
    const real = target.fetcher;
    let puts = 0;
    target.fetcher = async (input, init) => {
      if (init?.method === "PUT" && ++puts === 2) return Response.json({ error: "busy", message: "try again" }, { status: 503 });
      return real(input, init);
    };
    const cut = await deploy(target, folder);
    expect(cut.code).not.toBe(0);
    expect(index(target.bench)).toHaveLength(2);

    target.fetcher = real;
    const resumed = await deploy(target, folder);
    expect(resumed.code).toBe(0);
    expect(resumed.result!.storage).toMatchObject({ files: 4, sent: 2, kept: 2, deployments: 1 });
    expect(index(target.bench)).toHaveLength(4);
  });

  test("a dry run says what would leave, and sends nothing", async () => {
    const target = machine();
    const folder = project({ "a.pdf": "a document" });
    const run = await deploy(target, folder, "--dry-run");
    expect(run.code).toBe(0);
    expect(run.lines.some((line) => line.startsWith("[dry-run] storage files: 1 file(s), 10 bytes; 1 to send (10 bytes), 0 the machine already holds"))).toBe(true);
    expect(run.result!.storage).toMatchObject({ sent: 1, deployments: 1 });
    expect(target.uploads).toEqual([]);
    expect(existsSync(join(target.bench.sites, "library"))).toBe(false);
  });

  test("one file bigger than an archive is refused before anything is uploaded", async () => {
    const target = machine();
    LIMITS.bundleBytes = 6 * 1024 * 1024;
    const run = await deploy(target, project({ "huge.bin": noise(3 * 1024 * 1024, 3) }));
    expect(run.code).not.toBe(0);
    expect(run.failure).toMatchObject({ error: "too-large" });
    expect(run.failure!.message).toContain("files/huge.bin is 3145728 bytes: one file must fit one archive");
    expect(target.uploads).toEqual([]);
  });
});
