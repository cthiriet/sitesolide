/**
 * The snapshots a bucket already held when this server first wrote there:
 * another server's, the lost one this machine replaces for one.
 *
 * **They must outlive the first runs.** Retention keeps the newest snapshot of
 * each hour, day and week. A rebuilt machine reconnected to its bucket before
 * its data is back snapshots empty databases, which are newer: judged
 * together, the lost server's last good snapshot was forgotten within the
 * run, measured on 23 December 2026 on a rebuilt machine. So this server's
 * retention judges its own snapshots alone, and what it found is left as it
 * is for INHERITED_KEPT_MS. After that the two are judged together, and the
 * old ones go as any old snapshot does.
 *
 * What is found is recorded once per bucket, in the component's database, at
 * the first run that lists it. A snapshot this server knows, in its own
 * repository or in what it last recorded of the bucket, is its own: a server
 * brought to this release inherits nothing from itself.
 *
 * Pure: the clock and the listings are parameters.
 */
import type { Stored } from "./restic";

/** The setting of the component's database that holds the record. */
export const INHERITED = "offsite-inherited";

/** Time enough to notice and restore; the weekly snapshots alone span as much. */
export const INHERITED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** `repository`: the bucket's address, never a credential. `ids`: restic's ids there. */
export type Inherited = { repository: string; since: number; ids: string[] };

/** The record as the database gives it back, or null when there is none for this bucket. */
export function readInherited(value: unknown, repository: string): Inherited | null {
  if (typeof value !== "object" || value === null) return null;
  const { repository: recorded, since, ids } = value as Record<string, unknown>;
  if (recorded !== repository || typeof since !== "number" || !Array.isArray(ids)) return null;
  return { repository, since, ids: ids.filter((id): id is string => typeof id === "string") };
}

/** What a bucket seen for the first time holds that this server did not put there. `known`: the names it knows. */
export function inherit(repository: string, remote: readonly Stored[], known: ReadonlySet<string>, now: number): Inherited {
  return { repository, since: now, ids: remote.filter((snapshot) => !known.has(snapshot.name)).map((snapshot) => snapshot.id) };
}

/** The ids retention must not judge now. */
export function protectedIds(inherited: Inherited, now: number): ReadonlySet<string> {
  return new Set(now - inherited.since < INHERITED_KEPT_MS ? inherited.ids : []);
}
