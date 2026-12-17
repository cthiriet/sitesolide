/**
 * When the collector measures a project's folder again, and how it reads the
 * machine's memory: the two decisions of the pass that need no machine.
 *
 * `du` over every folder was most of what a pass cost, every minute, for a
 * figure that moves at a deployment and little between two. A size is
 * therefore kept from the previous snapshot, and measured again when the
 * manifest's date moved, a deployment having replaced the folder, or when the
 * project's quarter of an hour turned. What a project writes into its own
 * folder between two deployments shows at that turn: a size displayed is up
 * to SIZE_MAX_AGE_MS and one pass old, and nothing reads it but the
 * dashboard's pages. The disk itself is read whole at every pass, and by the
 * monitor on its own.
 *
 * The snapshot carries no date of measure: the previous one's `generated`
 * says in which window each of its sizes was current, and that is enough.
 */

/** How old a size may be before it is measured again. */
export const SIZE_MAX_AGE_MS = 15 * 60 * 1000;

/**
 * The window `at` falls in for this project. Each project's windows turn at
 * a moment of the quarter of an hour drawn from its name, so that the measures
 * spread over the passes instead of all landing on the same one.
 */
export function sizeWindow(slug: string, at: number): number {
  // FNV-1a: two names a letter apart land far from each other.
  let hash = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) hash = Math.imul(hash ^ slug.charCodeAt(i), 0x01000193) >>> 0;
  return Math.floor((at + (hash % SIZE_MAX_AGE_MS)) / SIZE_MAX_AGE_MS);
}

/** What the previous snapshot said of one folder, as it was read: nothing in it is trusted. */
export type EarlierSize = { bytes?: unknown; deployed?: unknown };

/**
 * The size to carry over from the previous snapshot, or null when the folder
 * must be measured: no previous reading of it, a size that was unknown, a
 * manifest whose date moved, or a window that turned since. A clock that went
 * backwards turns the window too.
 */
export function keptSize(slug: string, earlier: EarlierSize | undefined, earlierGenerated: number | null, deployed: number | null, now: number): number | null {
  if (earlier === undefined || earlierGenerated === null) return null;
  const { bytes } = earlier;
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
  if ((earlier.deployed ?? null) !== deployed) return null;
  if (sizeWindow(slug, earlierGenerated) !== sizeWindow(slug, now)) return null;
  return bytes;
}

/**
 * `MemTotal` and `MemAvailable` of /proc/meminfo, in bytes: what `free -b`
 * prints as "total" and "available", the kernel's kilobytes times 1024. A
 * line that is missing or does not read is null, never zero.
 */
export function readMeminfo(text: string): { total: number | null; available: number | null } {
  const field = (name: string): number | null => {
    const match = text.match(new RegExp(`^${name}:\\s+(\\d+) kB$`, "m"));
    return match === null ? null : Number(match[1]) * 1024;
  };
  return { total: field("MemTotal"), available: field("MemAvailable") };
}

/**
 * The `inactive_file` line of a cgroup v2 `memory.stat`, in bytes, as the
 * kernel wrote it: the digits alone, or null when the line is missing or does
 * not read. Passed on as it stands; src/state.ts subtracts it.
 */
export function readInactiveFile(text: string): string | null {
  const match = /^inactive_file (\d+)$/m.exec(text);
  return match === null ? null : match[1]!;
}

/**
 * Where a unit's `memory.stat` lies, from the `ControlGroup` systemd gave and
 * the root the cgroup v2 hierarchy is mounted on; null for a unit with no
 * control group, which systemd writes as an empty value, and for anything that
 * is not an absolute path of plain segments: the collector reads it as root.
 */
export function memoryStatPath(root: string, controlGroup: string | undefined): string | null {
  if (controlGroup === undefined || !controlGroup.startsWith("/")) return null;
  const segments = controlGroup.split("/").slice(1);
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return null;
  return `${root}${controlGroup}/memory.stat`;
}

/**
 * The blocks `systemctl show` prints for several units, one per unit in the
 * order asked, a blank line between two; each as its `Key=Value` lines.
 */
export function readShowBlocks(output: string): Record<string, string>[] {
  const blocks: Record<string, string>[] = [];
  for (const block of output.replace(/\n+$/, "").split("\n\n")) {
    const properties: Record<string, string> = {};
    for (const line of block.split("\n")) {
      const separator = line.indexOf("=");
      if (separator !== -1) properties[line.slice(0, separator)] = line.slice(separator + 1);
    }
    blocks.push(properties);
  }
  return blocks;
}
