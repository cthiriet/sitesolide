/**
 * The machine's half of `sitesolide restore` (bin/cli/restore.ts): a lost
 * server put back from the bucket, on a machine `setup` has just installed,
 * or, with `--data-only`, the projects' data alone on one that serves them.
 *
 *   sudo bun /usr/local/lib/sitesolide/backup.js rebuild    a RebuildRequest on
 *                                                           standard input,
 *                                                           a RebuildEvent per line on standard output
 *
 * The bucket's settings arrive on standard input and are written nowhere:
 * what the machine keeps is the lost server's own dashboard-backup.env, from
 * its snapshot. Nothing is written to the bucket, not even a lock.
 *
 * **The order is the point.**
 *
 *   1. refuse a server that has projects of its own, unless an earlier rebuild
 *      put them there (rebuild.json): it goes on where it stopped
 *   2. the deployed code, extracted aside, in RESTORED_NAME, and every
 *      project's manifest in its place. The manifest first is what keeps a
 *      Restricted site closed: the installer reads the door from the machine,
 *      and lays the restriction before the files. All of them before the
 *      steward starts: it takes back the name of a project the machine does
 *      not carry from the token that holds it (settleNames)
 *   3. who may enter: the steward's registries, the two passwords, the
 *      preview codes, the projects' own secrets
 *   4. project by project: its account, its data, and only then the
 *      installer, as for any deployment. The data before the first start, so
 *      that no app ever creates an empty database beside it
 *   5. the bucket's settings and the heartbeats last, so that no run copies a
 *      machine half put back; then a backup
 *
 * A project that fails does not stop the others: it is reported, and tried
 * again by the same command. What the owner did between the two runs is never
 * undone: a project deployed since, removed since, a setting changed since.
 */
import { chmodSync, chownSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CODE_FOLDER, MACHINE_FOLDER, readSnapshotName } from "../../borrowed/backups";
import { buildFragment, DOOR_PAGES_DIR, encodeCodes, FRAGMENT_NAME, generateCode, isValidCode, previewHost, readCodes } from "../../borrowed/locks";
import { domainHosts, isApp, isBackedUp, isValidSlug, PORTAL_SLUG, readManifest, servicesOf, type Manifest } from "../../borrowed/manifest";
import { doorPage } from "../../borrowed/page";
import { ACCESS_LOG_NAME } from "../secrets/log";
import { REGISTRY_NAME as ACCESS_NAME } from "../access/protocol";
import { CLAIMS_NAME } from "../control/claims";
import { readTeam } from "../control/tokens";
import { INSTALLER_PREFIX, INSTALLER_RUN_FOLDER, RESTORED_NAME, type InstallerResult, type InstallRequest } from "../control/protocol";
import { DASHBOARD_SLUG } from "../gatekeeper/rules";
import { REGISTRY_NAME as PASSKEYS_NAME } from "../passkeys/registry";
import { siteAccount } from "../secrets/scope";
import { readAccount, writeAtomically } from "../secrets/system";
import type { BackupConfig } from "./config";
import { extractData } from "./extract";
import { gather, type Gathered } from "./gather";
import { takeLock, waitForLock } from "./lock";
import { bucketRepository, offsiteFrom, type Repository } from "./offsite";
import { freeBytes, projectFolders, readProject, type Project } from "./projects";
import { DATA, INCOMING, PREVIOUS } from "./recovery";
import { REQUESTS_NAME, encodeRequest } from "./request";
import { bucketFailure, runRestic, readListing, snapshotPath, startRestic, type Stored } from "./restic";
import { afterRestore, downloadTimeout, extract, restore, DOWNLOAD_TIMEOUT_MS, RESTORE_LOCK_WAIT_MS, type Command } from "./restore";
import { writeFileAtomically } from "./status";

/** What `sitesolide restore` sends: the bucket's variables, and the snapshots its plan named, by folder. */
export type RebuildRequest = {
  bucket: Record<string, string>;
  mode: "all" | "data";
  snapshots: Record<string, string>;
  /** The owner chose the moment, `--at`: another restore under way from other snapshots is not what they confirmed. */
  chosen: boolean;
};

export type SiteOutcome = {
  slug: string;
  ok: boolean;
  /** `Public`, `Restricted`, `Anyone with the code`, `off`: who opens it now, as before. */
  door: string | null;
  /** What was done, or why not. */
  detail: string;
};

export type RebuildEvent =
  | { type: "phase"; text: string }
  | { type: "note"; text: string }
  | ({ type: "site" } & SiteOutcome)
  | { type: "refused"; message: string }
  /** `backups`: whether this server now has the bucket's settings. */
  | { type: "done"; ok: boolean; sites: SiteOutcome[]; notes: string[]; backups: boolean };

/** The machine's folders outside the backup's own, which the tests move. */
export type RebuildPlaces = { secrets: string; steward: string; caddy: string; doorPages: string; installerRun: string };

export const PLACES: RebuildPlaces = { secrets: "/etc/sitesolide", steward: "/var/lib/sitesolide-steward", caddy: "/etc/caddy", doorPages: DOOR_PAGES_DIR, installerRun: INSTALLER_RUN_FOLDER };

export type RebuildDependencies = {
  config: BackupConfig;
  places: RebuildPlaces;
  /** The account that owns the served files; null when owners are not checked. */
  deployAccount: string | null;
  /** The group Caddy reads the preview codes through; null when owners are not checked. */
  caddyGroup: number | null;
  now: () => number;
  log: (line: string) => void;
  emit: (event: RebuildEvent) => void;
  systemctl: (args: string[], timeoutMs: number) => Promise<Command>;
  /** Makes a project's account, as the installer does. */
  useradd: (account: string) => Promise<Command>;
  /** Every write so far on the disk itself. */
  sync: () => Promise<Command>;
  /** For --data-only, the restore's own pauses. */
  observationMs?: number;
  stepMs?: number;
};

/** What was already done, so that the same command goes on after an interruption. */
type State = {
  startedAt: string;
  snapshots: Record<string, string>;
  /** Who may enter is back, and every manifest laid. Never twice: what the owner changed since is theirs. */
  access: boolean;
  /** The bucket's settings and the heartbeats, once too. */
  settings: boolean;
  data: string[];
  deployed: string[];
  /** What an installation that failed here left served, by project: anything else found there is a deployment made since. */
  tried: Record<string, string>;
  /** Said again by each run: the one that wrote them may have had nobody listening. */
  outcomes: Record<string, SiteOutcome>;
  notes: string[];
  finished: boolean;
};

export const REBUILD_STATE_NAME = "rebuild.json";
/** A data-only run that did not put every project back: the ones it did. */
export const DATA_STATE_NAME = "rebuild-data.json";
/** Past this, the same command is a new restore, not the end of that one. */
const DATA_STATE_MS = 24 * 60 * 60 * 1000;

/** The installer's unit is stopped after 25 minutes (sitesolide-installer@.service). */
const INSTALLER_TIMEOUT_MS = 27 * 60 * 1000;
const SYSTEMCTL_TIMEOUT_MS = 90_000;
const LISTING_TIMEOUT_MS = 5 * 60 * 1000;
/** The deployed code and the machine's state: the size of a data snapshot at most. */
const TREE_TIMEOUT_MS = 2 * DOWNLOAD_TIMEOUT_MS;
export const MAX_REBUILD_REQUEST_BYTES = 1024 * 1024;

const PLATFORM = [DASHBOARD_SLUG, PORTAL_SLUG];

/** The steward's files put back: who may enter, and its journals. Its requests, limits and results are the lost machine's own business. */
const STEWARD_FILES = new Set([ACCESS_NAME, "team.json", CLAIMS_NAME, PASSKEYS_NAME, ACCESS_LOG_NAME, "journal.jsonl"]);
const STEWARD_FOLDERS = ["precedents/"];
/** Caddy's files that hold a choice of the owner: the codes, whose locks are made again, the clients' domains. The rest is the release's, or this machine's. */
const CADDY_FILES = ["locks-codes.json", "domaines.map"];
const TAILNET_LOCK = "locks/00-dashboard-tailnet.caddy";

/** Nothing can go on; the message says what to do. */
class Refused extends Error {
  override name = "Refused";
}

function errorText(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : error instanceof Error ? error.message : String(error);
}

function isRecordOfText(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((item) => typeof item === "string");
}

/** The request as the CLI sent it, or null. Its values are secrets: nothing of it is ever quoted. */
export function readRebuildRequest(text: string): RebuildRequest | null {
  try {
    const { bucket, mode, snapshots, chosen } = JSON.parse(text) as Record<string, unknown>;
    if (!isRecordOfText(bucket) || (mode !== "all" && mode !== "data") || !isRecordOfText(snapshots)) return null;
    for (const [folder, name] of Object.entries(snapshots)) if (readSnapshotName(folder, name) === null) return null;
    return { bucket, mode, snapshots, chosen: chosen === true };
  } catch {
    return null;
  }
}

/** Who opens a site, in the dashboard's words. */
export function doorOf(manifest: Manifest): string {
  if (manifest.disabled === true) return "off";
  if (manifest.portal === true) return "Restricted";
  return manifest.lock === true ? "Anyone with the code" : "Public";
}

function readState(config: BackupConfig): State | null {
  try {
    return JSON.parse(readFileSync(join(config.stateFolder, REBUILD_STATE_NAME), "utf8")) as State;
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw new Refused(`${join(config.stateFolder, REBUILD_STATE_NAME)} does not read: what an earlier restore did here is unknown`);
  }
}

export async function rebuild(deps: RebuildDependencies, request: RebuildRequest): Promise<boolean> {
  const notes: string[] = [];
  const sites: SiteOutcome[] = [];
  const note = (text: string) => {
    notes.push(text);
    deps.emit({ type: "note", text });
  };
  const site = (outcome: SiteOutcome) => {
    sites.push(outcome);
    deps.emit({ type: "site", ...outcome });
  };
  try {
    // The CLI judged them already, on the same rules.
    const setting = offsiteFrom(request.bucket);
    if (setting === null || "error" in setting) throw new Refused(setting === null ? "no bucket was given" : setting.error);
    const repository = bucketRepository(setting);
    if (request.mode === "data") await dataOnly(deps, request, repository, site, note);
    else await everything(deps, request, repository, site, note);
  } catch (error) {
    deps.emit({ type: "refused", message: error instanceof Refused ? error.message : `the restore stopped on an unexpected error: ${errorText(error)}` });
    return false;
  }
  const ok = sites.every((outcome) => outcome.ok);
  const settings = join(deps.places.secrets, "dashboard-backup.env");
  deps.emit({ type: "done", ok, sites, notes, backups: existsSync(settings) && lstatSync(settings).size > 0 });
  return ok;
}

/**
 * The snapshots asked for, found again in the bucket: the plan is minutes old
 * on a first run, days old on a resumed one, and names are not ids. One that
 * is gone gives way to the plan just made (`instead`), or stays missing.
 */
async function snapshotsOf(deps: RebuildDependencies, repository: Repository, wanted: Record<string, string>, instead: Record<string, string> = {}): Promise<Map<string, Stored>> {
  const listed = await runRestic(deps.config, repository, ["--no-lock", "snapshots", "--json", "-q"], Date.now() + LISTING_TIMEOUT_MS);
  if (listed.code !== 0) throw new Refused(`this server could not read the bucket: ${bucketFailure(listed)}`);
  const found = new Map<string, Stored>();
  const stored = readListing(listed.stdout);
  for (const names of [instead, wanted]) for (const one of stored) if (Object.hasOwn(wanted, one.folder) && names[one.folder] === one.name) found.set(one.folder, one);
  return found;
}

function refuseMissing(wanted: Record<string, string>, folders: string[], found: Map<string, Stored>): void {
  const missing = folders.filter((folder) => !found.has(folder));
  if (missing.length > 0) throw new Refused(`the bucket no longer holds ${missing.map((folder) => wanted[folder]).join(", ")}: run the same command again, for a new plan`);
}

/** A snapshot's archive, read by `read` as it comes; it counts only if restic ended well too. */
async function fromSnapshot<T>(deps: RebuildDependencies, repository: Repository, stored: Stored, read: (stream: ReadableStream<Uint8Array>) => Promise<T>): Promise<T> {
  const dump = startRestic(deps.config, repository, ["--no-lock", "dump", stored.id, snapshotPath(stored.folder)], { stdout: "stream" });
  const timer = setTimeout(dump.stop, Math.max(TREE_TIMEOUT_MS, downloadTimeout(stored.bytes)));
  try {
    let value: T;
    try {
      value = await read(dump.stdout!);
    } catch (error) {
      dump.stop();
      const ended = await dump.result;
      // A restic that failed ends the archive early: its reason is the one to show.
      if (ended.code !== 0 && ended.code !== null) throw new Refused(`${stored.name} could not be read from the bucket: ${bucketFailure(ended)}`);
      throw new Refused(`${stored.name} could not be read from the bucket: ${errorText(error)}`);
    }
    const ended = await dump.result;
    if (ended.code !== 0) throw new Refused(`${stored.name} could not be read from the bucket: ${bucketFailure(ended)}`);
    return value;
  } finally {
    clearTimeout(timer);
  }
}

// --- A lost server -------------------------------------------------------------

async function everything(deps: RebuildDependencies, request: RebuildRequest, repository: Repository, site: (outcome: SiteOutcome) => void, say: (text: string) => void): Promise<void> {
  const { config, places } = deps;
  // On disk before it is said done: after a power cut, a secret whose bytes
  // never left the memory is a file of zeros, which the next run would trust.
  // The first save flushes what setup has just laid too.
  const save = async (state: State) => {
    const flushed = await deps.sync();
    if (flushed.code !== 0) throw new Refused(`the disk could not be flushed: ${flushed.output.trim().slice(0, 200)}`);
    writeFileAtomically(config.stateFolder, REBUILD_STATE_NAME, `${JSON.stringify(state, null, 2)}\n`, 0o600);
  };

  const lock = await lockOrSay(deps);
  const aside = join(config.sitesDir, RESTORED_NAME);
  try {
    // --- 1. A server of its own, or ours
    let state = readState(config);
    const present = projectFolders(config.sitesDir).filter((folder) => !PLATFORM.includes(folder));
    if (state?.finished === true) {
      const day = state.startedAt.slice(0, 10);
      if (request.chosen) throw new Refused(`this server was already restored on ${day}: nothing was changed. To put back the data alone: sitesolide restore --data-only`);
      // The answer the run that did it may have had nobody to give to.
      deps.emit({ type: "phase", text: `This server was already restored on ${day}: nothing is changed` });
      for (const outcome of Object.values(state.outcomes)) site(outcome);
      state.notes.forEach(say);
      return;
    }
    if (state === null && present.length > 0) {
      throw new Refused(`this server already serves ${present.join(", ")}: nothing was changed. A restore is for a new server; to put back the data alone: sitesolide restore --data-only`);
    }
    if (request.snapshots[MACHINE_FOLDER] === undefined || request.snapshots[CODE_FOLDER] === undefined) throw new Refused("the plan names no snapshot of the machine, or none of its code");
    if (state === null || !state.access) {
      // Nothing answers yet: the plan just confirmed is the one, and the
      // manifests an earlier run laid go with its own.
      if (state !== null) for (const folder of present) if (readdirSync(join(config.sitesDir, folder)).every((name) => name === "sitesolide.json")) rmSync(join(config.sitesDir, folder), { recursive: true });
      state = { startedAt: new Date(deps.now()).toISOString(), snapshots: request.snapshots, access: false, settings: false, data: [], deployed: [], tried: {}, outcomes: {}, notes: [], finished: false };
    } else {
      if (request.chosen && Object.entries(request.snapshots).some(([folder, name]) => state!.snapshots[folder] !== name)) {
        throw new Refused(`the restore begun here on ${state.startedAt.slice(0, 16).replace("T", " ")} UTC is not finished, and is of other snapshots than --at asks for: nothing was changed. Run the same command without --at to finish it, then sitesolide restore --data-only --at for older data`);
      }
      deps.emit({ type: "phase", text: `Going on with the restore of ${state.startedAt.slice(0, 16).replace("T", " ")} UTC, from the snapshots it began with` });
    }
    const going = state;
    going.notes.forEach(say);
    const note = (text: string) => {
      if (going.notes.includes(text)) return;
      going.notes.push(text);
      say(text);
    };
    const wanted = Object.fromEntries(Object.entries(going.snapshots).filter(([folder]) => !going.deployed.includes(folder) && !going.data.includes(folder) && !(going.access && PLATFORM.includes(folder))));
    const snapshots = await snapshotsOf(deps, repository, wanted, going.access ? request.snapshots : {});
    refuseMissing(wanted, going.access ? [MACHINE_FOLDER, CODE_FOLDER] : Object.keys(wanted), snapshots);
    for (const [folder, stored] of snapshots) going.snapshots[folder] = stored.name;
    await save(going);

    // --- 2. The code, aside, and every manifest
    deps.emit({ type: "phase", text: "Reading the deployed code" });
    rmSync(aside, { recursive: true, force: true });
    mkdirSync(aside, { mode: 0o700 });
    const code = snapshots.get(CODE_FOLDER)!;
    const room = freeBytes(config.sitesDir) - config.reserveBytes;
    await fromSnapshot(deps, repository, code, (stream) => extractData(stream, aside, { maxBytes: Math.max(0, room), maxEntries: 5_000_000 }, { folder: CODE_FOLDER, takenAt: code.takenAt }));
    const folders = projectFolders(aside).filter((folder) => folder !== config.zone);
    if (existsSync(join(aside, config.zone))) note(`the site on ${config.zone} itself is not deployed by sitesolide: put its files back by hand, they are in the snapshot of the deployed code`);

    // --- 3. Who may enter
    deps.emit({ type: "phase", text: "Reading the server's settings and secrets" });
    const machine = await fromSnapshot(deps, repository, snapshots.get(MACHINE_FOLDER)!, (stream) => gather(stream, isMachineFile));
    if (!going.access) {
      for (const folder of folders) layManifest(deps, aside, folder);
      deps.emit({ type: "phase", text: "Putting back who may enter: passwords, passkeys, guests, tokens, codes" });
      await putAccessBack(deps, machine, repository, snapshots, note);
      going.access = true;
      await save(going);
    }

    // --- 4. Each project. Every account first: the installer reads those of
    // all the projects that reach their own ports, for the loopback's rules.
    for (const folder of folders) {
      const manifest = going.deployed.includes(folder) ? null : manifestAt(join(config.sitesDir, folder));
      if (manifest !== null && isApp(manifest)) await makeAccount(deps, folder);
    }
    let allThere = true;
    for (const folder of folders) {
      let outcome: SiteOutcome;
      try {
        outcome = await putProjectBack(deps, { folder, aside, repository, stored: snapshots.get(folder) ?? null, state: going, save, note });
      } catch (error) {
        outcome = { slug: folder, ok: false, door: null, detail: errorText(error) };
      }
      if (!outcome.ok) allThere = false;
      site(outcome);
    }

    // --- 5. The heartbeats and the bucket
    if (!going.settings) {
      const holds = (name: string): boolean => existsSync(join(places.secrets, name)) && lstatSync(join(places.secrets, name)).size > 0;
      for (const name of ["dashboard-monitor.env", "dashboard-backup.env"]) {
        const file = machine.files.get(`etc/sitesolide/${name}`);
        // A value that is here already was set by the owner after an interrupted run: it is the newer one.
        if (file !== undefined && !holds(name)) writeFileAtomically(places.secrets, name, new TextDecoder().decode(file.bytes), 0o600);
      }
      if (!holds("dashboard-backup.env")) note("the lost server had no settings for the bucket in its snapshot: set them in the dashboard's Secrets, or nothing leaves this server");
      if (machine.seen.has(`etc/caddy/${TAILNET_LOCK}`)) note("the dashboard answered on the tailnet alone: it is public here until the server joins the tailnet, then run sitesolide upgrade --dashboard-tailnet");
      going.settings = true;
    }
    going.finished = allThere;
    await save(going);
  } finally {
    rmSync(aside, { recursive: true, force: true });
    lock.release();
  }
  await deps.systemctl(["start", "--no-block", "sitesolide-backup.service"], SYSTEMCTL_TIMEOUT_MS);
}

/** The backups' lock, waited for aloud: a rerun after a cut connection finds the first run still at work. */
async function lockOrSay(deps: RebuildDependencies): Promise<{ release: () => void }> {
  const { runFolder } = deps.config;
  let taken = takeLock(runFolder, "rebuild");
  if (!taken.ok) {
    deps.emit({ type: "phase", text: `Waiting for ${taken.holder?.who === "rebuild" ? "the restore already going on here" : "a backup run or a restore going on here"}, ${RESTORE_LOCK_WAIT_MS / 60_000} minutes at most` });
    taken = await waitForLock(runFolder, "rebuild", RESTORE_LOCK_WAIT_MS);
  }
  if (!taken.ok) throw new Refused("a backup run or another restore is still going on here: try again in a few minutes");
  return taken;
}

/** The machine's files a rebuild reads: the secrets, the registries, Caddy's choices. */
function isMachineFile(path: string): boolean {
  if (path.startsWith("etc/sitesolide/")) return true;
  if (path.startsWith("etc/caddy/")) return CADDY_FILES.includes(path.slice("etc/caddy/".length));
  if (!path.startsWith("var/lib/sitesolide-steward/")) return false;
  const own = path.slice("var/lib/sitesolide-steward/".length);
  return STEWARD_FILES.has(own) || STEWARD_FOLDERS.some((folder) => own.startsWith(folder));
}

async function unit(deps: RebuildDependencies, verb: string, ...units: string[]): Promise<void> {
  const done = await deps.systemctl([verb, ...units], SYSTEMCTL_TIMEOUT_MS);
  if (done.code !== 0) throw new Refused(`systemctl ${verb} ${units.join(" ")} failed: read journalctl -u ${units[0]}`);
}

/** A file of the snapshot at its place, its folders root's alone. */
function layFile(root: string, relative: string, file: { bytes: Uint8Array }, owner: { uid: number; gid: number } | null = null): void {
  mkdirSync(join(root, dirname(relative)), { recursive: true, mode: 0o700 });
  const path = join(root, relative);
  const temporary = `${path}.restoring`;
  rmSync(temporary, { force: true });
  writeFileSync(temporary, file.bytes, { mode: 0o600, flag: "wx" });
  if (owner !== null) chownSync(temporary, owner.uid, owner.gid);
  renameSync(temporary, path);
}

async function putAccessBack(deps: RebuildDependencies, machine: Gathered, repository: Repository, snapshots: Map<string, Stored>, note: (text: string) => void): Promise<void> {
  const { places, config } = deps;
  const under = (prefix: string) => [...machine.files].filter(([path]) => path.startsWith(prefix)).map(([path, file]) => [path.slice(prefix.length), file] as const);

  // The steward holds its registries in memory, and would write its own over them.
  await unit(deps, "stop", "sitesolide-steward.service");
  try {
    for (const [name, file] of under("var/lib/sitesolide-steward/")) layFile(places.steward, name, file);
    // Every project's store, before its first start.
    for (const [name, file] of under("etc/sitesolide/projects/")) layFile(join(places.secrets, "projects"), name, file);
    const flat = under("etc/sitesolide/").filter(([name]) => !name.includes("/"));
    for (const [name, file] of flat) {
      if (name === "dashboard.env") layFile(places.secrets, name, file);
      else if (name === "portal.env") layFile(places.secrets, name, file, accountIds(config, siteAccount(PORTAL_SLUG)));
      else if (name !== "dashboard-monitor.env" && name !== "dashboard-backup.env") note(`/etc/sitesolide/${name} is not a file this release reads: it stays in the snapshot`);
    }
  } finally {
    await unit(deps, "start", "sitesolide-steward.service");
  }

  // The codes and the clients' domains, all of them or none: Caddy refuses a
  // configuration whole, and goes on with the one it has.
  const locks = locksOf(deps, machine, snapshots, note);
  const domains = machine.files.get("etc/caddy/domaines.map");
  const before = new Map<string, Uint8Array | null>();
  const keep = (path: string) => before.set(path, existsSync(path) ? new Uint8Array(readFileSync(path)) : null);
  // In place: the file keeps the owner and the mode this release gave it.
  const codesPath = join(places.caddy, "locks-codes.json");
  keep(codesPath);
  writeFileSync(codesPath, locks.codes, { mode: 0o600 });
  if (domains !== undefined) {
    const path = join(places.caddy, "domaines.map");
    keep(path);
    writeFileSync(path, domains.bytes);
    // Made here: Caddy reads the table as its own account.
    if (before.get(path) === null) chmodSync(path, 0o644);
  }
  // As the gatekeeper writes it (writeLocksFragment): it holds every code in
  // the clear, and the projects' services read /etc/caddy.
  keep(join(places.caddy, "locks", FRAGMENT_NAME));
  mkdirSync(join(places.caddy, "locks"), { recursive: true });
  writeAtomically(join(places.caddy, "locks"), FRAGMENT_NAME, new TextEncoder().encode(locks.fragment), { owner: deps.caddyGroup === null ? null : { uid: 0, gid: deps.caddyGroup }, mode: 0o640 });
  if ((await deps.systemctl(["reload", "caddy.service"], SYSTEMCTL_TIMEOUT_MS)).code !== 0) {
    for (const [path, bytes] of before) {
      if (bytes === null) unlinkSync(path);
      else writeFileSync(path, bytes);
    }
    await unit(deps, "reload", "caddy.service");
    throw new Refused("Caddy refused the preview codes of the lost server: its own are back, and no site was put back, for one that opened with a code would be Public. Read journalctl -u caddy");
  }

  // The platform's own data, its audits and the key the portal signs its
  // sessions with: a loss worth saying, never one worth stopping for.
  for (const folder of PLATFORM) {
    const stored = snapshots.get(folder);
    const service = `${folder}.service`;
    try {
      if (stored === undefined) {
        await unit(deps, "restart", service);
        continue;
      }
      const project = projectAt(deps, folder);
      await layData(deps, project, repository, stored, async (swap) => {
        await unit(deps, "stop", service);
        try {
          swap();
        } finally {
          await unit(deps, "start", service);
        }
      });
    } catch (error) {
      note(`the ${folder}'s own history could not be put back, it starts empty: ${errorText(error)}`);
    }
  }
}

/**
 * The preview codes and the stanzas that close their sites, made again from
 * the manifests laid, never copied. A manifest comes from one snapshot and its
 * code from another: a site whose manifest asks for a code the other lacks
 * would be served open, and said to be closed. It gets a new code. The other
 * way around, the later of the two snapshots says what the owner last chose.
 */
function locksOf(deps: RebuildDependencies, machine: Gathered, snapshots: Map<string, Stored>, note: (text: string) => void): { codes: string; fragment: string } {
  const { config, places } = deps;
  const saved = machine.files.get("etc/caddy/locks-codes.json");
  let codes: Record<string, unknown>;
  try {
    codes = readCodes(saved === undefined ? null : new TextDecoder().decode(saved.bytes));
  } catch {
    codes = {};
  }
  const machineIsLater = snapshots.get(MACHINE_FOLDER)!.takenAt > snapshots.get(CODE_FOLDER)!.takenAt;
  const kept: Record<string, unknown> = {};
  const sites = [];
  for (const slug of projectFolders(config.sitesDir)) {
    if (PLATFORM.includes(slug)) continue;
    const manifest = manifestAt(join(config.sitesDir, slug));
    if (manifest === null) continue;
    let lock = manifest.lock === true;
    if (!lock && machineIsLater && isValidCode(codes[slug]) && manifest.portal !== true) {
      const path = join(config.sitesDir, slug, "sitesolide.json");
      // In place: the file keeps its owner.
      writeFileSync(path, `${JSON.stringify({ ...(JSON.parse(readFileSync(path, "utf8")) as object), lock: true }, null, 2)}\n`);
      note(`${slug} opens with its code, set after the saved copy of its code was taken: check its Access in the dashboard`);
      lock = true;
    }
    if (lock) {
      kept[slug] = isValidCode(codes[slug]) ? codes[slug] : generateCode();
      if (!isValidCode(codes[slug])) note(`${slug}'s code was not in the backup: a new one closes it, which its Access in the dashboard gives`);
    }
    sites.push({ slug, host: previewHost(slug, config.zone), lock, code: kept[slug] });
  }
  return { codes: encodeCodes(kept), fragment: buildFragment(sites, { doorPagesDir: places.doorPages }) };
}

function accountIds(config: BackupConfig, account: string): { uid: number; gid: number } | null {
  if (!config.checkOwners) return null;
  const found = readAccount(readFileSync(config.accountsFile, "utf8"), account);
  if (found === null) throw new Error(`account ${account} does not exist`);
  return found;
}

function projectAt(deps: RebuildDependencies, folder: string): Project {
  const { config } = deps;
  const found = readProject(config.sitesDir, folder, config.accountsFile, config.checkOwners);
  if ("error" in found) throw new Error(found.error);
  return found.project;
}

/** The manifest in a project's folder, null when it is missing, does not read, or is another project's. */
function manifestAt(folder: string): Manifest | null {
  const path = join(folder, "sitesolide.json");
  const manifest = existsSync(path) ? (readManifest(readFileSync(path, "utf8")).manifest ?? null) : null;
  return manifest !== null && isValidSlug(basename(folder)) && manifest.slug === basename(folder) ? manifest : null;
}

/** A project's account, as the installer makes it: null, or why not. */
async function makeAccount(deps: RebuildDependencies, folder: string): Promise<string | null> {
  const { config } = deps;
  const account = siteAccount(folder);
  if (readAccount(readFileSync(config.accountsFile, "utf8"), account) !== null) return null;
  const made = await deps.useradd(account);
  return made.code === 0 ? null : `its account ${account} could not be created: ${made.output.trim().slice(0, 200)}`;
}

/**
 * What a project serves, by the folders a deployment moves into place whole:
 * another deployment gives others. Empty when nothing was ever deployed.
 */
function servedMark(base: string): string {
  return ["app", "public"]
    .filter((part) => existsSync(join(base, part)))
    .map((part) => {
      const stat = lstatSync(join(base, part));
      return `${part} ${stat.ino} ${Math.round(stat.birthtimeMs)}`;
    })
    .join(", ");
}

/** A project's manifest in its place, for whoever reads the machine to know the project. */
function layManifest(deps: RebuildDependencies, aside: string, folder: string): void {
  const { config } = deps;
  const saved = join(aside, folder, "sitesolide.json");
  const base = join(config.sitesDir, folder);
  if (!isValidSlug(folder) || !existsSync(saved)) return;
  if (manifestAt(join(aside, folder)) === null) return;
  const deploy = deps.deployAccount === null ? null : accountIds(config, deps.deployAccount);
  mkdirSync(base, { recursive: true, mode: 0o755 });
  chmodSync(base, 0o755);
  if (deploy !== null) chownSync(base, deploy.uid, deploy.gid);
  writeFileAtomically(base, "sitesolide.json", readFileSync(saved, "utf8"), 0o644);
  if (deploy !== null) chownSync(join(base, "sitesolide.json"), deploy.uid, deploy.gid);
}

/** A data snapshot extracted beside the project's data, as the project, then in its place; `around` stops what reads it. */
async function layData(deps: RebuildDependencies, project: Project, repository: Repository, stored: Stored, around: (swap: () => void) => Promise<void>): Promise<void> {
  const root = join(deps.config.sitesDir, project.folder);
  const incoming = join(root, INCOMING);
  rmSync(incoming, { recursive: true, force: true });
  mkdirSync(incoming, { mode: 0o750 });
  if (project.owner !== null) chownSync(incoming, project.owner.uid, project.owner.gid);
  try {
    const room = Math.max(0, freeBytes(root) - deps.config.reserveBytes);
    await extract({ config: deps.config, log: deps.log, from: { repository, stored } }, project, { incoming, room, takenAt: stored.takenAt, name: stored.name, stored: null });
    await around(() => {
      const data = join(root, DATA);
      const previous = join(root, PREVIOUS);
      rmSync(previous, { recursive: true, force: true });
      if (existsSync(data)) renameSync(data, previous);
      renameSync(incoming, data);
    });
    rmSync(join(root, PREVIOUS), { recursive: true, force: true });
  } finally {
    rmSync(incoming, { recursive: true, force: true });
  }
}

type ProjectPlan = {
  folder: string;
  aside: string;
  repository: Repository;
  stored: Stored | null;
  state: State;
  save: (state: State) => Promise<void>;
  note: (text: string) => void;
};

async function putProjectBack(deps: RebuildDependencies, plan: ProjectPlan): Promise<SiteOutcome> {
  const { config } = deps;
  const { folder, state } = plan;
  const base = join(config.sitesDir, folder);
  const manifest = manifestAt(base);
  const earlier = state.outcomes[folder];
  if (state.deployed.includes(folder) && earlier !== undefined) {
    return manifest === null ? { ...earlier, door: null, detail: "removed from this server since the earlier run: left so" } : { ...earlier, detail: `${earlier.detail}, put back by the earlier run` };
  }
  if (manifest === null) {
    if (manifestAt(join(plan.aside, folder)) === null) return { slug: folder, ok: false, door: null, detail: "its sitesolide.json does not read in the snapshot: deploy it from its own folder" };
    return { slug: folder, ok: true, door: null, detail: "removed from this server since the earlier run: left so" };
  }
  const door = doorOf(manifest);
  const outcome = (ok: boolean, detail: string): SiteOutcome => ({ slug: folder, ok, door, detail });
  const done = async (detail: string): Promise<SiteOutcome> => {
    const now = outcome(true, detail);
    state.outcomes[folder] = now;
    state.deployed.push(folder);
    await plan.save(state);
    return now;
  };
  const application = isApp(manifest);
  const stored = application && isBackedUp(manifest) ? plan.stored : null;
  const mark = servedMark(base);
  // Something is served that no attempt of ours left: the owner deployed it
  // meanwhile, and it has lived since. Its code and its data are the newer ones.
  if (mark !== "" && mark !== state.tried[folder] && state.tried[folder] !== STARTED) {
    if (stored !== null && !state.data.includes(folder)) plan.note(`${folder} was deployed here since: its data was not put back over what it holds now; its snapshots are in the dashboard's Backups`);
    return done("deployed here since the earlier run: left as it is");
  }
  const lost = application && isBackedUp(manifest) && plan.stored === null && state.snapshots[folder] !== undefined && !state.data.includes(folder);
  if (lost) return outcome(false, "not started: its data snapshot is no longer in the bucket. Deploy it from its own folder to start it empty");
  const said = !application ? "a static site" : !isBackedUp(manifest) ? "its data is not backed up: it starts empty" : state.snapshots[folder] === undefined ? "no data snapshot: it starts empty" : `data of ${savedAt(folder, state.snapshots[folder])}`;
  deps.emit({ type: "phase", text: `${folder}: ${stored === null ? "code" : "data, then code"}` });

  if (application) {
    const refused = await makeAccount(deps, folder);
    if (refused !== null) return outcome(false, refused);
  }
  const deploy = deps.deployAccount === null ? null : accountIds(config, deps.deployAccount);
  if (manifest.lock === true) {
    // The page that asks for the code, which the gatekeeper writes when it
    // sets one: without it the site is closed, and nobody can open it.
    const page = join(deps.places.doorPages, folder);
    mkdirSync(page, { recursive: true });
    chmodSync(page, 0o755);
    if (deploy !== null) chownSync(page, deploy.uid, deploy.gid);
    writeAtomically(page, "index.html", new TextEncoder().encode(doorPage(config.contact)), { owner: deploy, mode: 0o644 });
  }

  if (stored !== null && !state.data.includes(folder)) {
    // A failure here leaves the project unstarted: on an empty folder, it
    // would make itself a new database.
    try {
      await layData(deps, projectAt(deps, folder), plan.repository, stored, async (swap) => swap());
    } catch (error) {
      return outcome(false, `not started, its data did not come back: ${errorText(error).replace(", nothing was changed", "")}`);
    }
    state.data.push(folder);
    await plan.save(state);
  }

  // Said before it begins: cut short, what it laid is ours to lay again.
  state.tried[folder] = STARTED;
  await plan.save(state);
  const failure = await install(deps, folder, readFileSync(join(base, "sitesolide.json"), "utf8"));
  if (failure !== null) {
    state.tried[folder] = servedMark(base);
    await plan.save(state);
    return outcome(false, failure);
  }
  if (servicesOf(manifest).some((service) => (service.publicPorts ?? []).length > 0) || (manifest.publicPorts ?? []).length > 0) {
    plan.note(`${folder} listens on a public port: open it in the firewall by hand, as on the lost server`);
  }
  if (manifest.domain?.active === true) plan.note(`${folder}: point ${domainHosts(manifest.domain).join(", ")} at this server, at the DNS provider`);
  return done(said);
}

const STARTED = "started";

function savedAt(folder: string, name: string): string {
  return `${new Date(readSnapshotName(folder, name)!.takenAt).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * May the project's `install` reach outside? As its last deployment could: a
 * token refused the outside network gets its shell run without it here too.
 */
function mayReachOutside(places: RebuildPlaces, slug: string): boolean {
  try {
    const team = readTeam(readFileSync(join(places.steward, "team.json"), "utf8"));
    if ("unreadable" in team) return false;
    const owner = Object.hasOwn(team.owners, slug) ? team.tokens.find((token) => token.id === team.owners[slug]) : undefined;
    return owner === undefined || owner.scope.outbound === true;
  } catch {
    return true;
  }
}

/** One project through the installer, as the steward would ask for it: null, or why it failed. */
async function install(deps: RebuildDependencies, slug: string, manifest: string): Promise<string | null> {
  const { places } = deps;
  const deployment = Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString("hex");
  const request: InstallRequest = {
    deployment,
    slug,
    requestedAt: deps.now(),
    token: { id: "restore", email: "owner" },
    scope: { slugs: [slug], create: true, outbound: mayReachOutside(places, slug), domain: true, public: true, secrets: true, all: true },
    creating: false,
    manifest,
    restored: true,
  };
  const folder = join(places.steward, "installs");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileAtomically(folder, `${slug}.json`, `${JSON.stringify(request)}\n`, 0o600);
  await deps.systemctl(["start", `${INSTALLER_PREFIX}@${slug}.service`], INSTALLER_TIMEOUT_MS);
  rmSync(join(folder, `${slug}.json`), { force: true });
  let result: InstallerResult;
  try {
    const path = join(places.installerRun, `${deployment}.json`);
    if (!lstatSync(path).isFile()) throw new Error("not a file");
    result = JSON.parse(readFileSync(path, "utf8")) as InstallerResult;
  } catch {
    return `the installer left no result: read journalctl -u ${INSTALLER_PREFIX}@${slug}`;
  }
  if (result.state === "succeeded") return null;
  return result.error?.message ?? `the installer was cut short: read journalctl -u ${INSTALLER_PREFIX}@${slug}`;
}

// --- The data alone --------------------------------------------------------------

/**
 * Each project the machine serves, its data replaced through the restore the
 * dashboard starts (restore.ts): the current data is snapshotted first, and
 * comes back if the service does not start.
 */
async function dataOnly(deps: RebuildDependencies, request: RebuildRequest, repository: Repository, site: (outcome: SiteOutcome) => void, note: (text: string) => void): Promise<void> {
  // One at a time: the earlier run may still be at work, its connection cut,
  // and the repair of its leftovers below would start what it has stopped.
  const alone = takeLock(deps.config.runFolder, "rebuild", undefined, undefined, "rebuild.lock");
  if (!alone.ok) throw new Refused("an earlier run of this command is still going on here: try again in a few minutes");
  try {
    await eachData(deps, request, repository, site, note);
  } finally {
    alone.release();
  }
}

async function eachData(deps: RebuildDependencies, request: RebuildRequest, repository: Repository, site: (outcome: SiteOutcome) => void, note: (text: string) => void): Promise<void> {
  const { config } = deps;
  // A restore from the dashboard, or a backup run: over before anything is judged.
  (await lockOrSay(deps)).release();
  const progress = join(config.stateFolder, DATA_STATE_NAME);
  let state: { startedAt: number; snapshots: Record<string, string>; done: string[] } = { startedAt: deps.now(), snapshots: request.snapshots, done: [] };
  try {
    const kept = JSON.parse(readFileSync(progress, "utf8")) as typeof state;
    const same = Object.entries(request.snapshots).every(([folder, name]) => kept.snapshots[folder] === name);
    // The end of a run that failed for some: the others have lived since.
    if (deps.now() - kept.startedAt < DATA_STATE_MS && (same || !request.chosen)) {
      state = kept;
      deps.emit({ type: "phase", text: `Going on with the restore of ${new Date(kept.startedAt).toISOString().slice(0, 16).replace("T", " ")} UTC: the projects it put back are left alone` });
    }
  } catch {
    // None, or one that does not read: a restore of its own.
  }
  const snapshots = await snapshotsOf(deps, repository, state.snapshots, request.snapshots);
  refuseMissing(state.snapshots, Object.keys(state.snapshots).filter((folder) => !state.done.includes(folder)), snapshots);
  const served = projectFolders(config.sitesDir).filter((folder) => !PLATFORM.includes(folder));
  const folders = Object.keys(state.snapshots).filter((folder) => !PLATFORM.includes(folder) && folder !== MACHINE_FOLDER && folder !== CODE_FOLDER).sort();
  if (!folders.some((folder) => served.includes(folder))) throw new Refused("this server serves none of the projects of this backup: deploy them first, then run the same command again. Nothing was changed");
  for (const folder of served) {
    const manifest = manifestAt(join(config.sitesDir, folder));
    if (!folders.includes(folder) && manifest !== null && isApp(manifest)) note(`${folder} has no data in this backup: its data here was left as it is`);
  }
  const requests = join(config.stateFolder, REQUESTS_NAME);
  mkdirSync(requests, { recursive: true, mode: 0o700 });
  let failed = false;
  for (const folder of folders) {
    if (!served.includes(folder)) {
      site({ slug: folder, ok: true, door: null, detail: "not deployed here: left in the bucket" });
      continue;
    }
    if (state.done.includes(folder)) {
      site({ slug: folder, ok: true, door: null, detail: "put back by the earlier run" });
      continue;
    }
    deps.emit({ type: "phase", text: `${folder}: its data` });
    const stored = snapshots.get(folder)!;
    const dependencies = {
      config: deps.config,
      now: deps.now,
      log: deps.log,
      systemctl: deps.systemctl,
      from: { repository, stored },
      ...(deps.observationMs === undefined ? {} : { observationMs: deps.observationMs }),
      ...(deps.stepMs === undefined ? {} : { stepMs: deps.stepMs }),
    };
    // An earlier run cut short here left the project stopped: started again first.
    await afterRestore(dependencies, folder);
    const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString("hex");
    writeFileAtomically(requests, `${folder}.json`, encodeRequest({ nonce, snapshot: stored.name, actor: "owner", requestedAt: deps.now() }), 0o600);
    const result = await restore(dependencies, folder);
    if (result.state === "ok") state.done.push(folder);
    else failed = true;
    writeFileAtomically(config.stateFolder, DATA_STATE_NAME, `${JSON.stringify(state)}\n`, 0o600);
    site({ slug: folder, ok: result.state === "ok", door: null, detail: result.message });
  }
  if (!failed) rmSync(progress, { force: true });
}
