import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listingText, MAX_STORAGE_BYTES, STORAGE_INDEX, STORAGE_LISTING, type StoredFile } from "../borrowed/storage";
import type { BundleEntry } from "../borrowed/bundle";
import type { InstallRequest, Scope } from "../src/control/protocol";
import { runPipeline, type Outcome } from "../src/installer/pipeline";
import { createBench as newBench, file, hostOf, stageBundle, ZONE, type Bench } from "./installer-bench";

/**
 * A project's storage folder through the installer's pipeline, on a throwaway
 * tree with the real host: a real archive, extracted by `installer.ts
 * --extract` in a child process, real hashes, real hard links and the real
 * swap of `public/`.
 */

const SCOPE: Scope = { slugs: [], create: true, outbound: false, domain: false, public: true };
const MANIFEST = { slug: "library", publicDir: "public", storage: "files" };

const benches: Bench[] = [];
afterEach(() => {
  for (const bench of benches.splice(0)) bench.cleanup();
});

function createBench(): Bench {
  const bench = newBench();
  benches.push(bench);
  return bench;
}

const sha256 = (content: string) => new Bun.CryptoHasher("sha256").update(content).digest("hex");
const stored = (path: string, content: string): StoredFile => ({ path, size: new TextEncoder().encode(content).length, sha256: sha256(content) });
const listing = (files: StoredFile[]): BundleEntry => file(STORAGE_LISTING, listingText(files));

let counter = 0;
/** One deployment: the archive staged under a fresh id, then the pipeline. */
async function deploy(bench: Bench, entries: BundleEntry[], manifest: object = MANIFEST): Promise<Outcome> {
  const deployment = (++counter).toString(16).padStart(24, "0");
  stageBundle(bench, deployment, entries);
  const request: InstallRequest = {
    deployment,
    slug: "library",
    requestedAt: Date.now(),
    token: { id: "aaaaaaaaaaaa", email: "ada@test-zone.invalid" },
    scope: SCOPE,
    creating: !existsSync(join(bench.sites, "library")),
    manifest: JSON.stringify(manifest),
  };
  return runPipeline(hostOf(bench), request, { zone: ZONE, runFolder: bench.run });
}

const served = (bench: Bench, ...parts: string[]) => join(bench.sites, "library", "public", ...parts);
const index = (bench: Bench): StoredFile[] => JSON.parse(readFileSync(served(bench, "files", STORAGE_INDEX), "utf8")).files;

const PAGE = file("public/index.html", "<h1>library</h1>");
const A = "the first document";
const B = "the second document, in a folder";

describe("a storage folder, from one deployment to the next", () => {
  test("the first deployment lays the files the archive brings and writes the index beside them", async () => {
    const bench = createBench();
    const outcome = await deploy(bench, [PAGE, file("public/files/a.pdf", A), file("public/files/deep/b.pdf", B), listing([stored("a.pdf", A), stored("deep/b.pdf", B)])]);
    expect(outcome.ok).toBe(true);
    expect(readFileSync(served(bench, "files", "a.pdf"), "utf8")).toBe(A);
    expect(readFileSync(served(bench, "files", "deep", "b.pdf"), "utf8")).toBe(B);
    expect(index(bench)).toEqual([stored("a.pdf", A), stored("deep/b.pdf", B)]);
    // Not for Caddy to serve: the owner's alone.
    expect(lstatSync(served(bench, "files", STORAGE_INDEX)).mode & 0o777).toBe(0o600);
    expect(lstatSync(served(bench, "files", "a.pdf")).mode & 0o777).toBe(0o644);
    expect(bench.events.some((line) => line.includes("2 from the archive, 0 kept from the machine"))).toBe(true);
    // The listing itself is never served, nor left behind.
    expect(existsSync(served(bench, STORAGE_LISTING))).toBe(false);
    expect(readdirSync(join(bench.sites, "library")).sort()).toEqual(["public", "sitesolide.json"]);
  });

  test("a redeployment that sends nothing of the folder keeps every file, the same file on disk, and replaces the rest of public/", async () => {
    const bench = createBench();
    const files = [stored("a.pdf", A), stored("deep/b.pdf", B)];
    expect((await deploy(bench, [PAGE, file("public/files/a.pdf", A), file("public/files/deep/b.pdf", B), listing(files)])).ok).toBe(true);
    const before = lstatSync(served(bench, "files", "a.pdf"));

    const outcome = await deploy(bench, [file("public/index.html", "<h1>second</h1>"), listing(files)]);
    expect(outcome.ok).toBe(true);
    expect(readFileSync(served(bench, "index.html"), "utf8")).toBe("<h1>second</h1>");
    const after = lstatSync(served(bench, "files", "a.pdf"));
    // A hard link, not a copy: the same inode, its date kept, and one name
    // again once the tree set aside is gone.
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.nlink).toBe(1);
    expect(readFileSync(served(bench, "files", "deep", "b.pdf"), "utf8")).toBe(B);
    expect(index(bench)).toEqual(files);
    expect(bench.events.some((line) => line.includes("0 from the archive, 2 kept from the machine"))).toBe(true);
  });

  test("a file added, one changed and one dropped: only what the listing names is there afterwards", async () => {
    const bench = createBench();
    expect((await deploy(bench, [PAGE, file("public/files/a.pdf", A), file("public/files/deep/b.pdf", B), listing([stored("a.pdf", A), stored("deep/b.pdf", B)])])).ok).toBe(true);
    const changed = "the first document, corrected";
    const next = [stored("a.pdf", changed), stored("c.pdf", "a third")];
    const outcome = await deploy(bench, [PAGE, file("public/files/a.pdf", changed), file("public/files/c.pdf", "a third"), listing(next)]);
    expect(outcome.ok).toBe(true);
    expect(readFileSync(served(bench, "files", "a.pdf"), "utf8")).toBe(changed);
    expect(readdirSync(served(bench, "files")).sort()).toEqual([STORAGE_INDEX, "a.pdf", "c.pdf"]);
    expect(index(bench)).toEqual(next);
  });

  test("an empty listing empties the folder, and leaves its index", async () => {
    const bench = createBench();
    expect((await deploy(bench, [PAGE, file("public/files/a.pdf", A), listing([stored("a.pdf", A)])])).ok).toBe(true);
    expect((await deploy(bench, [PAGE, listing([])])).ok).toBe(true);
    expect(readdirSync(served(bench, "files"))).toEqual([STORAGE_INDEX]);
  });

  test("a publicDir that is its storage folder alone redeploys with nothing to send; one with nothing at all is refused", async () => {
    const bench = createBench();
    const files = [stored("index.html", "<h1>stored</h1>")];
    expect((await deploy(bench, [file("public/files/index.html", "<h1>stored</h1>"), listing(files)])).ok).toBe(true);
    const inode = lstatSync(served(bench, "files", "index.html")).ino;
    expect((await deploy(bench, [listing(files)])).ok).toBe(true);
    expect(lstatSync(served(bench, "files", "index.html")).ino).toBe(inode);
    const empty = await deploy(bench, [listing([])]);
    expect(empty).toMatchObject({ ok: false, code: "public-empty" });
    expect(index(bench)).toEqual(files);
  });

  test("a file of the index's name that an archive brought earlier, without storage, is no index", async () => {
    const bench = createBench();
    const forged = listingText([stored("a.pdf", A)]);
    expect((await deploy(bench, [PAGE, file("public/files/a.pdf", A), file(`public/files/${STORAGE_INDEX}`, forged)], { slug: "library", publicDir: "public" })).ok).toBe(true);
    const outcome = await deploy(bench, [PAGE, listing([stored("a.pdf", A)])]);
    expect(outcome).toMatchObject({ ok: false, code: "storage-refused" });
    expect(outcome.ok ? "" : outcome.message).toContain("neither in the archive nor on the machine (a.pdf)");
  });

  test("a manifest that stops declaring storage serves public/ as it is sent, the index gone with the folder", async () => {
    const bench = createBench();
    expect((await deploy(bench, [PAGE, file("public/files/a.pdf", A), listing([stored("a.pdf", A)])])).ok).toBe(true);
    expect((await deploy(bench, [PAGE], { slug: "library", publicDir: "public" })).ok).toBe(true);
    expect(readdirSync(served(bench))).toEqual(["index.html"]);
  });
});

describe("what the machine refuses, nothing served changed", () => {
  async function refused(bench: Bench, entries: BundleEntry[]): Promise<string> {
    const outcome = await deploy(bench, entries);
    if (outcome.ok) throw new Error("expected a refusal");
    expect(outcome.code).toBe("storage-refused");
    expect(outcome.message).toContain("nothing served was changed");
    return outcome.message;
  }

  async function withFirst(): Promise<Bench> {
    const bench = createBench();
    expect((await deploy(bench, [PAGE, file("public/files/a.pdf", A), listing([stored("a.pdf", A)])])).ok).toBe(true);
    return bench;
  }

  const untouched = (bench: Bench) => {
    expect(readFileSync(served(bench, "index.html"), "utf8")).toBe("<h1>library</h1>");
    expect(index(bench)).toEqual([stored("a.pdf", A)]);
    expect(existsSync(join(bench.sites, "library", ".incoming"))).toBe(false);
  };

  test("an archive without storage.json: a client from before the storage folder, or deploy.sh", async () => {
    const bench = await withFirst();
    expect(await refused(bench, [file("public/index.html", "new"), file("public/files/a.pdf", A)])).toContain("carries no storage.json");
    untouched(bench);
  });

  test("a file whose content is not the one the listing gives", async () => {
    const bench = await withFirst();
    expect(await refused(bench, [file("public/index.html", "new"), file("public/files/c.pdf", "tampered"), listing([stored("a.pdf", A), stored("c.pdf", "announced")])])).toContain("files/c.pdf arrived with another content");
    // The same size, another content; and a longer file than announced, never read past what the listing gives.
    expect(await refused(bench, [file("public/index.html", "new"), file("public/files/c.pdf", "tampered!"), listing([stored("a.pdf", A), stored("c.pdf", "announced")])])).toContain("files/c.pdf arrived with another content");
    expect(await refused(bench, [file("public/index.html", "new"), file("public/files/c.pdf", "announced and more"), listing([stored("a.pdf", A), stored("c.pdf", "announced")])])).toContain("files/c.pdf arrived with another content");
    untouched(bench);
  });

  test("a file in the folder that the listing does not name", async () => {
    const bench = await withFirst();
    expect(await refused(bench, [file("public/index.html", "new"), file("public/files/extra.pdf", "x"), listing([stored("a.pdf", A)])])).toContain("files/extra.pdf is in the archive and not in storage.json");
    untouched(bench);
  });

  test("a file listed that neither the archive nor the machine holds, or that the machine holds with another content", async () => {
    const bench = await withFirst();
    expect(await refused(bench, [file("public/index.html", "new"), listing([stored("a.pdf", A), stored("ghost.pdf", "never sent")])])).toContain("1 file(s) of storage.json are neither in the archive nor on the machine (ghost.pdf)");
    expect(await refused(bench, [file("public/index.html", "new"), listing([stored("a.pdf", "another content")])])).toContain("(a.pdf)");
    untouched(bench);
  });

  test("an index the archive brings itself: the machine alone writes it", async () => {
    const bench = await withFirst();
    const forged = listingText([stored("a.pdf", A), stored("../../../etc/passwd", "x")]);
    expect(await refused(bench, [file("public/index.html", "new"), file(`public/files/${STORAGE_INDEX}`, forged), listing([stored("a.pdf", A)])])).toContain("the machine's own index");
    untouched(bench);
  });

  test("a listing that is not one: not JSON, a path climbing out, a path twice, a folder past its bound", async () => {
    const bench = await withFirst();
    const raw = (text: string) => [file("public/index.html", "new"), file(STORAGE_LISTING, text)];
    expect(await refused(bench, raw("not json"))).toContain("storage.json: not JSON");
    const entry = (path: string, size = 1) => ({ path, size, sha256: "0".repeat(64) });
    expect(await refused(bench, raw(JSON.stringify({ version: 1, files: [entry("../a.pdf")] })))).toContain("a path refused");
    expect(await refused(bench, raw(JSON.stringify({ version: 1, files: [entry("/etc/passwd")] })))).toContain("a path refused");
    expect(await refused(bench, raw(JSON.stringify({ version: 1, files: [entry("a.pdf"), entry("a.pdf")] })))).toContain("listed twice");
    expect(await refused(bench, raw(JSON.stringify({ version: 1, files: [entry("a.pdf"), entry("a.pdf/b")] })))).toContain("sits under a file");
    expect(await refused(bench, raw(JSON.stringify({ version: 1, files: [entry("big", MAX_STORAGE_BYTES + 1)] })))).toContain("over the");
    expect(await refused(bench, raw(JSON.stringify({ version: 2, files: [] })))).toContain("version 1");
    untouched(bench);
  });

  test("a served folder whose index names a link is not followed: the file reads as missing", async () => {
    const bench = await withFirst();
    // Laid by hand over SSH, say: a link in the served folder where the index names a file.
    const secret = join(bench.sites, "secret.txt");
    writeFileSync(secret, A);
    const folder = served(bench, "files");
    writeFileSync(join(folder, STORAGE_INDEX), listingText([stored("a.pdf", A), stored("link.pdf", A), stored("inside/a.pdf", A)]));
    expect(lstatSync(join(folder, STORAGE_INDEX)).mode & 0o777).toBe(0o600);
    symlinkSync(secret, join(folder, "link.pdf"));
    mkdirSync(join(bench.sites, "elsewhere"));
    writeFileSync(join(bench.sites, "elsewhere", "a.pdf"), A);
    symlinkSync(join(bench.sites, "elsewhere"), join(folder, "inside"));
    const message = await refused(bench, [file("public/index.html", "new"), listing([stored("a.pdf", A), stored("link.pdf", A), stored("inside/a.pdf", A)])]);
    expect(message).toContain("2 file(s)");
    expect(message).toContain("link.pdf");
    expect(message).toContain("inside/a.pdf");
  });
});
