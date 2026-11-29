import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isStorageName, validate, type Manifest } from "../cli/manifest";
import { planStorage, projectEntries, readRemoteProject, scanStorage, type RemoteProject } from "../cli/remote";
import { checkFiles, isStoragePath, listingText, MAX_STORAGE_FILES, parseListing, roundListing, STORAGE_INDEX, storageDiff, storageRounds, type StoredFile } from "../cli/storage";

const toClean: string[] = [];
afterEach(() => {
  for (const folder of toClean.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const sha = (seed: string) => new Bun.CryptoHasher("sha256").update(seed).digest("hex");
const stored = (path: string, content = path): StoredFile => ({ path, size: content.length, sha256: sha(content) });

describe("the manifest's storage", () => {
  const errors = (manifest: object) => validate(manifest as Manifest).filter((error) => error.startsWith("storage"));

  test("names one folder of publicDir", () => {
    expect(errors({ slug: "library", publicDir: "public", storage: "files" })).toEqual([]);
    expect(errors({ slug: "library", start: "bun server.ts", port: 3000, publicDir: "public", storage: "sources.2026" })).toEqual([]);
  });

  test("a path, a pattern, a hidden name or anything but a name is refused", () => {
    for (const name of ["a/b", "../files", "/files", "*", ".files", "", "files/", "a b", "x".repeat(65), 3, true]) {
      expect(isStorageName(name)).toBe(false);
      expect(errors({ slug: "library", publicDir: "public", storage: name })).toHaveLength(1);
    }
  });

  test("needs publicDir, and does not go with fingerprint", () => {
    expect(errors({ slug: "library", start: "bun server.ts", port: 3000, storage: "files" })[0]).toContain("publicDir");
    expect(errors({ slug: "library", publicDir: "public", fingerprint: true, storage: "files" })[0]).toContain("fingerprint");
  });
});

describe("a listing", () => {
  test("is written sorted, and read back as it was", () => {
    const files = [stored("b.pdf"), stored("a/c.pdf"), stored("a.pdf")];
    const text = listingText(files);
    expect(text).toBe(listingText([...files].reverse()));
    const read = parseListing(text);
    expect("files" in read && read.files.map((file) => file.path)).toEqual(["a.pdf", "a/c.pdf", "b.pdf"]);
  });

  test("refuses the paths the archive's reader refuses, and the index's own name", () => {
    for (const path of ["../a", "a/../b", "/a", "a//b", "./a", "a/.", "a\\b", "", "a\0b", STORAGE_INDEX, "x".repeat(300)]) expect(isStoragePath(path)).toBe(false);
    for (const path of ["a.pdf", "site/index.html", `site/${STORAGE_INDEX}`, ".hidden", "é.pdf"]) expect(isStoragePath(path)).toBe(true);
  });

  test("refuses a size or a hash of the wrong shape, a path twice, a file under a file, too many files", () => {
    const error = (files: unknown) => {
      const read = checkFiles(files);
      return "error" in read ? read.error : "";
    };
    expect(error("x")).toContain("must be a list");
    expect(error([{ path: "a", size: -1, sha256: sha("a") }])).toContain("size");
    expect(error([{ path: "a", size: 1.5, sha256: sha("a") }])).toContain("size");
    expect(error([{ path: "a", size: 1, sha256: "abc" }])).toContain("sha256");
    expect(error([{ path: "a", size: 1, sha256: sha("a").toUpperCase() }])).toContain("sha256");
    expect(error([stored("a"), stored("a")])).toContain("twice");
    expect(error([stored("a/b"), stored("a")])).toContain("sits under a file");
    expect(error(Array.from({ length: MAX_STORAGE_FILES + 1 }, (_, i) => stored(`f${i}`)))).toContain("more than");
    expect(error([stored("a"), stored("b/c")])).toBe("");
  });
});

describe("what a deployment sends", () => {
  test("only what the machine does not hold with the same content", () => {
    const local = [stored("same"), stored("changed", "new"), stored("added")];
    const remote = [stored("same"), stored("changed", "old"), stored("gone")];
    const { send, kept, removed } = storageDiff(local, remote);
    expect(send.map((file) => file.path)).toEqual(["changed", "added"]);
    expect(kept.map((file) => file.path)).toEqual(["same"]);
    expect(removed.map((file) => file.path)).toEqual(["gone"]);
  });

  test("in one batch when it fits, in several otherwise, and a file over the budget fits none", () => {
    const file = (path: string, size: number): StoredFile => ({ path, size, sha256: sha(path) });
    expect(storageRounds([], 10_000)).toEqual({ rounds: [[]] });
    const fits = storageRounds([file("a", 1000), file("b", 1000)], 10_000);
    expect("rounds" in fits && fits.rounds.map((round) => round.map((entry) => entry.path))).toEqual([["a", "b"]]);
    const split = storageRounds([file("a", 5000), file("b", 5000), file("c", 100)], 10_000);
    expect("rounds" in split && split.rounds.map((round) => round.map((entry) => entry.path))).toEqual([["a"], ["b", "c"]]);
    expect(storageRounds([file("a", 100), file("huge", 20_000)], 10_000)).toEqual({ tooLarge: file("huge", 20_000) });
    // Many small files: an archive holds a bounded number of entries too.
    const many = storageRounds([file("a", 1), file("b", 1), file("c", 1)], 1_000_000, 2);
    expect("rounds" in many && many.rounds.map((round) => round.length)).toEqual([2, 1]);
  });

  test("a round that is not the last keeps what the machine holds, but what a batch lays a folder or a file over", () => {
    const remote = [stored("kept"), stored("changed", "old"), stored("was-file"), stored("was-folder/x")];
    const sent = [stored("changed", "new"), stored("was-file/inside"), stored("was-folder")];
    const listing = roundListing(remote, sent);
    expect(listing.map((file) => file.path).sort()).toEqual(["changed", "kept", "was-file/inside", "was-folder"]);
    expect(listing.find((file) => file.path === "changed")).toEqual(stored("changed", "new"));
    expect("files" in checkFiles(listing)).toBe(true);
  });
});

describe("the folder on the workstation", () => {
  function project(): { folder: string; project: RemoteProject } {
    const folder = mkdtempSync(join(tmpdir(), "cli-storage-"));
    toClean.push(folder);
    writeFileSync(join(folder, "sitesolide.json"), JSON.stringify({ slug: "library", publicDir: "public", storage: "files" }));
    mkdirSync(join(folder, "public", "files", "deep"), { recursive: true });
    mkdirSync(join(folder, "public", "pages", "files"), { recursive: true });
    writeFileSync(join(folder, "public", "index.html"), "<h1>library</h1>");
    writeFileSync(join(folder, "public", "pages", "files", "kept.html"), "a folder of the same name, deeper");
    writeFileSync(join(folder, "public", "files", "a.pdf"), "a document");
    writeFileSync(join(folder, "public", "files", "deep", "b.pdf"), "another");
    const read = readRemoteProject(folder);
    if ("errors" in read) throw new Error(read.errors.join("; "));
    return { folder, project: read };
  }

  test("is hashed file by file, and stays out of the rest of the archive, a deeper folder of the same name included in it", () => {
    const { folder, project: read } = project();
    expect(scanStorage(join(folder, "public", "files"), "files")).toEqual({ files: [stored("a.pdf", "a document"), stored("deep/b.pdf", "another")], refused: [] });
    expect(projectEntries(read).entries.map((entry) => entry.path)).toEqual(["public", "public/index.html", "public/pages", "public/pages/files", "public/pages/files/kept.html"]);
  });

  test(".git and .env stay behind; a link, and a file named as the machine's index, are refused", () => {
    const { folder, project: read } = project();
    const storage = join(folder, "public", "files");
    mkdirSync(join(storage, ".git"));
    writeFileSync(join(storage, ".git", "config"), "x");
    writeFileSync(join(storage, ".env"), "SECRET=bench-fake-value");
    expect(scanStorage(storage, "files").files.map((file) => file.path)).toEqual(["a.pdf", "deep/b.pdf"]);
    symlinkSync("/etc/passwd", join(storage, "link"));
    writeFileSync(join(storage, STORAGE_INDEX), "{}");
    expect(scanStorage(storage, "files").refused).toEqual([`files/${STORAGE_INDEX} is the name of the machine's own index`, "files/link is a symbolic link"]);
    expect(planStorage(read, [], 1_000_000)).toMatchObject({ error: "invalid" });
  });

  test("a folder that does not exist holds nothing, and a manifest without storage plans nothing", () => {
    const { folder, project: read } = project();
    rmSync(join(folder, "public", "files"), { recursive: true });
    expect(planStorage(read, [stored("a.pdf")], 1_000_000)).toMatchObject({ files: 0, kept: 0, removed: 1, rounds: [{ send: [], listing: [] }] });
    const { storage: _dropped, ...manifest } = read.manifest;
    expect(planStorage({ ...read, manifest }, [], 1_000_000)).toBeNull();
  });

  test("the last round's listing is the folder itself, the ones before it what the machine holds so far", () => {
    const { project: read } = project();
    const remote = [stored("old.pdf")];
    const planned = planStorage(read, remote, 2_060);
    if (planned === null || "error" in planned) throw new Error("expected a plan");
    expect(planned.rounds).toHaveLength(2);
    expect(planned.rounds[0]!.listing.map((file) => file.path).sort()).toEqual(["a.pdf", "old.pdf"]);
    expect(planned.rounds[1]!.listing.map((file) => file.path)).toEqual(["a.pdf", "deep/b.pdf"]);
    expect(planned).toMatchObject({ files: 2, kept: 0, removed: 1 });
  });
});
