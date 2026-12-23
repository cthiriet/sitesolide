/**
 * The deployed code of every project, snapshotted under the folder
 * `machine-code` (CODE_FOLDER): for each site, what a deployment sent, its
 * `app/` and `public/`, and the manifest in force on the machine.
 *
 * **Why, when each project has its repository.** A lost machine is rebuilt by
 * deploying every project again, and two things were then missing. The code
 * itself, for a site whose folder on the workstation is gone, renamed or
 * ahead of what was deployed. And its general access: Restricted and Anyone
 * with the code are set from the dashboard and kept in the machine's manifest
 * alone, so a site deployed again from its repository came back Public, and
 * nothing said so (measured on 23 December 2026, on a rebuilt machine).
 *
 * **The machinery of the machine's own state** (machine.ts): a dynamic user
 * with one capability, no network, each folder bound read-only into its empty
 * /srv, every file archived as it is. No project's `data/` is bound: it is not
 * there to be read.
 *
 * **What `install` makes is left out.** `node_modules` and a virtualenv are
 * made on the machine by the manifest's `install`, at every deployment, which
 * a restore goes through. They are most of the weight, and hold symbolic
 * links, which no archive of this component carries. A project with no
 * `install` sent them itself: they are kept.
 *
 * **Not every hour.** Code changes when it is deployed: the run compares what
 * the file system says of each site with the last snapshot's (codeFingerprint)
 * and takes a new one when that differs, or once a day whatever it says. It
 * comes last, after every project's data, which it can therefore not delay.
 *
 * The dashboard and the portal are left out: `setup` lays them, from the
 * release. **Never restored by a page**, like `machine` (request.ts):
 * `sitesolide restore` alone puts it back, on a new machine (rebuild.ts).
 */
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CODE_FOLDER } from "../../borrowed/backups";
import { PORTAL_SLUG, readManifest } from "../../borrowed/manifest";
import { DASHBOARD_SLUG } from "../gatekeeper/rules";
import type { BackupConfig } from "./config";
import type { MachineSource } from "./machine";
import { projectFolders, type Project } from "./projects";

/** Where the copy's unit sees the code, inside its empty /srv. */
export const CODE_VIEW = "/srv/machine-code";

/** What a deployment lays in a site's folder. Never `data`. */
const PARTS = ["app", "public", "sitesolide.json"] as const;

/** What the usual `install` commands make in `app/`: bun, npm and pnpm, then uv and venv. */
const INSTALLED = ["node_modules", ".venv", "venv"] as const;

/** At least one snapshot a day, for a change the fingerprint does not see. */
export const CODE_MAX_AGE_MS = 23 * 60 * 60 * 1000;

/** A manifest has no reason to be bigger. */
const MAX_MANIFEST_BYTES = 256 * 1024;

function statOrNull(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** Does this site's manifest declare an `install`? An unreadable one does not: everything is then kept. */
function installs(path: string): boolean {
  const stat = statOrNull(path);
  if (stat === null || !stat.isFile() || stat.size > MAX_MANIFEST_BYTES) return false;
  try {
    return (readManifest(readFileSync(path, "utf8")).manifest?.install ?? "") !== "";
  } catch {
    return false;
  }
}

/** The deployed code as the run snapshots it, or null when there is none to take. */
export function codeProject(config: BackupConfig): { project: Project; fingerprint: string } | null {
  if (config.code === null) return null;
  const sources: MachineSource[] = [];
  const leaveOut: string[] = [];
  const seen: string[] = [];
  for (const folder of projectFolders(config.sitesDir)) {
    if (folder === DASHBOARD_SLUG || folder === PORTAL_SLUG) continue;
    for (const part of PARTS) {
      const source = join(config.sitesDir, folder, part);
      const stat = statOrNull(source);
      // A link where a folder or the manifest goes would have the copy read elsewhere.
      if (stat === null || !(part === "sitesolide.json" ? stat.isFile() : stat.isDirectory())) continue;
      sources.push({ source, place: `${folder}/${part}` });
      seen.push(`${folder}/${part} ${stat.ino} ${stat.mtimeMs} ${stat.ctimeMs}`);
    }
    if (installs(join(config.sitesDir, folder, "sitesolide.json"))) leaveOut.push(...INSTALLED.map((name) => `${folder}/app/${name}`));
  }
  if (sources.length === 0) return null;
  return {
    project: { folder: CODE_FOLDER, account: "nobody", owner: null, dataDir: config.code.dataDir, manifest: null, sources, leaveOut },
    fingerprint: codeFingerprint(seen),
  };
}

/** What the file system says of every part, as one digest: a deployment and a change of access both alter it. */
function codeFingerprint(seen: readonly string[]): string {
  return new Bun.CryptoHasher("sha256").update(seen.join("\n")).digest("hex");
}
