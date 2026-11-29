/**
 * A project's storage: one folder of its `publicDir`, named by the manifest's
 * `storage`, whose files stay on the machine from one deployment to the next.
 *
 * A deployment replaces `public/` whole, from an archive capped at 100 MiB.
 * Documents that never change, PDFs, an offline copy of a site, would
 * travel again at every deployment, and stop fitting at all past the cap. The
 * storage folder is the answer, and it adds no folder, no route and no Caddy
 * line to the machine: it is still `public/<storage>/`, served like the rest.
 * What changes is how it gets there:
 *
 *   - the client hashes the folder, asks the machine's plan which files it
 *     already holds, and puts in the archive only the others, with a listing
 *     of the whole folder as it must be, `storage.json` at the archive's top;
 *   - the installer, once the staged `public/` is no longer the project's
 *     account's to change, checks each file the archive brought against the
 *     listing, and links the others from the served folder into the staged
 *     one: a hard link, so nothing is copied, and the swap of `public/` stays
 *     one rename;
 *   - it then writes the index, the listing as the machine verified it, into
 *     the staged folder: the index and the files it describes are swapped in
 *     together, and anything that replaces `public/` otherwise, rsync over
 *     SSH for one, removes the index with the files, so that it never
 *     describes files that are not there.
 *
 * A folder bigger than one archive goes up in several deployments, each one
 * carrying a batch: see `storageRounds`.
 *
 * The index is the deployment account's alone, mode 0600: root reads it, and
 * Caddy answers 403 for it, so that a folder's files are not listed to
 * whoever asks for the index by name.
 *
 * Pure: shapes, bounds and decisions. The client's reading of the disk is in
 * bin/cli/remote.ts, the machine's in dashboard/src/installer/real.ts.
 */

/** The listing's name in the archive, beside `app/` and `public/`. */
export const STORAGE_LISTING = "storage.json";
/** The index's name in the storage folder, written by the machine alone. */
export const STORAGE_INDEX = ".sitesolide-storage.json";

/** What a storage folder may hold in all. */
export const MAX_STORAGE_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_STORAGE_FILES = 20_000;
/** A listing or an index of twenty thousand long paths stays under it. */
export const MAX_STORAGE_LISTING_BYTES = 4 * 1024 * 1024;
const MAX_PATH_BYTES = 1024;

/** One file of the folder: its path inside it, its size, and the SHA-256 of its content in hexadecimal. */
export type StoredFile = { path: string; size: number; sha256: string };

const encoder = new TextEncoder();

/**
 * A path inside the storage folder, as the archive's reader takes one: relative,
 * no `..`, no `.`, no empty component, no backslash; and never the index itself.
 */
export function isStoragePath(path: unknown): path is string {
  if (typeof path !== "string" || path === "" || path.includes("\0") || path.includes("\\") || path.startsWith("/")) return false;
  if (encoder.encode(path).length > MAX_PATH_BYTES) return false;
  if (path === STORAGE_INDEX) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && encoder.encode(part).length <= 255);
}

/** The text of a listing or of an index, sorted by path so that two of the same folder are the same bytes. */
export function listingText(files: readonly StoredFile[]): string {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return `${JSON.stringify({ version: 1, files: sorted.map(({ path, size, sha256 }) => ({ path, size, sha256 })) })}\n`;
}

/**
 * A listing read strictly: the project's account wrote it, or a client did.
 * A path given twice, a file under another file, a size or a hash of the
 * wrong shape, a folder past its bounds: refused whole, with the reason.
 */
export function parseListing(text: string): { files: StoredFile[] } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: "not JSON" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { error: "not an object" };
  const { version, files } = parsed as { version?: unknown; files?: unknown };
  if (version !== 1) return { error: "not a listing this release reads (version 1)" };
  return checkFiles(files);
}

/** The files of a listing, or of a plan's answer, judged as `parseListing` judges them. */
export function checkFiles(files: unknown): { files: StoredFile[] } | { error: string } {
  if (!Array.isArray(files)) return { error: "files must be a list" };
  if (files.length > MAX_STORAGE_FILES) return { error: `more than ${MAX_STORAGE_FILES} files` };
  const seen = new Set<string>();
  const read: StoredFile[] = [];
  let total = 0;
  for (const entry of files) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return { error: "a file that is not an object" };
    const { path, size, sha256 } = entry as { path?: unknown; size?: unknown; sha256?: unknown };
    if (!isStoragePath(path)) return { error: `a path refused: ${JSON.stringify(String(path).slice(0, 80))}` };
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return { error: `${path}: a size that is not a whole number` };
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return { error: `${path}: a sha256 that is not 64 hexadecimal digits` };
    if (seen.has(path)) return { error: `${path} is listed twice` };
    seen.add(path);
    total += size;
    read.push({ path, size, sha256 });
  }
  for (const { path } of read) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      if (seen.has(parts.slice(0, i).join("/"))) return { error: `${path} sits under a file` };
    }
  }
  if (total > MAX_STORAGE_BYTES) return { error: `${total} bytes, over the ${MAX_STORAGE_BYTES} a storage folder may hold` };
  return { files: read };
}

/**
 * What a deployment has to send: the local files the machine does not hold
 * with the same content. `kept` are the ones it links from what it serves,
 * `removed` those it holds and the folder no longer has.
 */
export function storageDiff(local: readonly StoredFile[], remote: readonly StoredFile[]): { send: StoredFile[]; kept: StoredFile[]; removed: StoredFile[] } {
  const held = new Map(remote.map((file) => [file.path, file]));
  const send: StoredFile[] = [];
  const kept: StoredFile[] = [];
  for (const file of local) {
    const there = held.get(file.path);
    if (there !== undefined && there.size === file.size && there.sha256 === file.sha256) kept.push(file);
    else send.push(file);
  }
  const wanted = new Set(local.map((file) => file.path));
  return { send, kept, removed: remote.filter((file) => !wanted.has(file.path)) };
}

/** The files one archive carries of a storage folder at most: with their folders, well under the entries an archive may hold. */
export const MAX_ROUND_FILES = 5_000;

/**
 * The files to send, in batches of at most `budget` bytes and `maxFiles`
 * files each: one archive carries one batch. A single batch, possibly empty,
 * when everything fits. A file bigger than the budget fits no archive: it is
 * returned as `tooLarge`.
 */
export function storageRounds(send: readonly StoredFile[], budget: number, maxFiles = MAX_ROUND_FILES): { rounds: StoredFile[][] } | { tooLarge: StoredFile } {
  const rounds: StoredFile[][] = [[]];
  let used = 0;
  for (const file of [...send].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    // A tar header per file, and room for a long path's record.
    const cost = file.size + 2048;
    if (cost > budget) return { tooLarge: file };
    if (used + cost > budget || rounds[rounds.length - 1]!.length >= maxFiles) {
      rounds.push([]);
      used = 0;
    }
    rounds[rounds.length - 1]!.push(file);
    used += cost;
  }
  return { rounds };
}

/**
 * The listing of a round that is not the last: what the machine holds, with
 * the batches sent so far laid over it. Nothing is removed before the last
 * round, whose listing is the folder itself.
 */
export function roundListing(remote: readonly StoredFile[], sent: readonly StoredFile[]): StoredFile[] {
  const paths = new Set(sent.map((file) => file.path));
  const folders = new Set<string>();
  const ancestors = (path: string): string[] => {
    const parts = path.split("/");
    return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("/"));
  };
  for (const path of paths) for (const folder of ancestors(path)) folders.add(folder);
  // A file the machine holds where a batch now lays a folder, or under what
  // a batch now lays as a file, goes at once: both cannot be listed.
  const held = remote.filter((file) => !paths.has(file.path) && !folders.has(file.path) && !ancestors(file.path).some((folder) => paths.has(folder)));
  return [...held, ...sent];
}
