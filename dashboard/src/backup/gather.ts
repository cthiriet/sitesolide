/**
 * Some files of a snapshot of the machine, read into memory: what `sitesolide
 * restore` plans from on the workstation, the manifests and the zone's
 * settings, and what the rebuild puts back on the machine (rebuild.ts). The
 * rest of the archive is read past and forgotten.
 *
 * It imports the tar reader alone, so that the CLI bundles it as it is.
 */
import { readTar, type Limits } from "./tar";

export type Gathered = {
  /** By path, its `data/` taken off. */
  files: Map<string, { bytes: Uint8Array; mode: number }>;
  /** Every folder and file named, its path cut to `depth` parts: which parts of a site are there. */
  seen: Set<string>;
};

/** What the files asked for may weigh together: secrets, registries and journals, not data. */
const MAX_GATHERED_BYTES = 256 * 1024 * 1024;

/** An archive of the machine, or of its code, is large, and its size is not what is judged here. */
export const GATHER_LIMITS: Limits = { maxBytes: 1024 ** 4, maxEntries: 5_000_000 };

export async function gather(stream: ReadableStream<Uint8Array>, wanted: (path: string) => boolean, depth = 4): Promise<Gathered> {
  const files: Gathered["files"] = new Map();
  const seen = new Set<string>();
  let total = 0;
  await readTar(stream, GATHER_LIMITS, async (entry, data) => {
    if (!entry.path.startsWith("data/")) return;
    const path = entry.path.slice("data/".length);
    seen.add(path.split("/").slice(0, depth).join("/"));
    if (entry.type !== "file" || !wanted(path)) return;
    total += entry.size;
    if (total > MAX_GATHERED_BYTES) throw new Error("the snapshot's files are larger than expected");
    const chunks: Uint8Array[] = [];
    for await (const chunk of data) chunks.push(chunk.slice());
    files.set(path, { bytes: new Uint8Array(Bun.concatArrayBuffers(chunks)), mode: entry.mode & 0o777 });
  });
  return { files, seen };
}
