/**
 * `sitesolide restore`: a lost server put back on a new one, from the bucket
 * and one command; or, with --data-only, the projects' data alone on the
 * server the configuration names.
 *
 *   sitesolide restore root@<new address> [--zone <zone>]
 *   sitesolide restore --dry-run                the plan, read from the bucket, no server needed
 *   sitesolide restore --data-only              the server's code and secrets stay: a hacked server, once its projects are deployed again
 *
 * The order: the bucket read, without writing anything to it; the plan, and
 * the zone typed to accept it; `setup` on the new machine, which moves the
 * DNS records; then the machine's own half, over ssh, which reads the bucket
 * itself and puts everything back (dashboard/src/backup/rebuild.ts). No
 * project's data goes through this workstation.
 *
 * WHAT IT ASKS FOR is what the owner keeps outside the server: the bucket's
 * address, a key that reads it, and the passphrase, in the variables the
 * server's own dashboard-backup.env names, else at prompts that do not echo.
 * Everything else is in the backup, Cloudflare's token included, unless
 * CLOUDFLARE_API_TOKEN gives another. None of it is written on this
 * workstation, nor on a command line.
 *
 * IT RESUMES. setup skips what is done, and the machine records each project
 * it put back: the same command goes on after an interruption.
 */
import { homedir, tmpdir } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { gather, type Gathered } from "../../dashboard/src/backup/gather";
import { bucketRepository, offsiteFrom, OFFSITE_VARIABLES, type Offsite } from "../../dashboard/src/backup/offsite";
import { CODE_FOLDER, isBackupFolder, MACHINE_FOLDER, snapshotName } from "./backups";
import { chooseInstallation, CONFIG_DIR_VARIABLE, ConfigurationProblem, INSTALLATION_VARIABLE, installationSettings, readConfigDocument } from "./config";
import { DEFAULT_TAG } from "./tailscale";
import { isApp, isBackedUp, PORTAL_SLUG, readManifest, withoutCode, withoutCodeNote } from "./manifest";
import { forEachLine } from "./output";
import { promptWithoutEcho } from "./remote";
import { EMAIL, HOST, parseSetupArguments, setupFromWorkstation, setupOutput, SSH_OPTIONS, withoutToken, ZONE, ACCOUNT, type Refusal, type Restoring, type SetupOptions, type SetupOutput } from "./setup";
import { parseEnv, envValue } from "./envfile";

const USAGE = "usage: sitesolide restore <user@host> [--zone <dns.zone>] [--at <date>] [--dry-run]";

/** The dashboard's folder, whose data the plan does not list. */
const DASHBOARD_SLUG = "dashboard";

export type RestoreOptions = {
  /** null with --dry-run or --data-only alone. */
  server: string | null;
  zone: string | null;
  /** The newest snapshot no later than this; null for the last. */
  at: number | null;
  dataOnly: boolean;
  dryRun: boolean;
  yes: boolean;
  json: boolean;
  configDir: string | null;
  /** What goes to setup as it was given, `--ssh-from` and its value for one. */
  setup: string[];
};

const FLAGS = ["--data-only", "--dry-run", "--yes", "--json"];
const VALUED = ["--zone", "--at", "--config-dir"];
/** setup's own, handed on: how the new machine is reached, not what is put back. */
const SETUP_FLAGS = ["--skip-dns", "--ssh-public", "--tailscale", "--tailnet-only"];
const SETUP_VALUED = ["--email", "--contact", "--user", "--acme", "--ssh-from", "--ssh-interface", "--tailscale-tag", "--host-key"];

const usage = (detail: string): Refusal => ({ message: USAGE, details: [detail, "see docs/backups.md, Rebuild a lost server"] });

/** `2026-12-20`, its end, or `2026-12-20T14:00`, that whole minute: snapshots are shown to the minute, in UTC. */
export function parseAt(text: string): number | null {
  const parts = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::(\d{2}))?Z?)?$/.exec(text);
  if (parts === null) return null;
  const at = Date.parse(parts[2] === undefined ? `${parts[1]}T23:59:59Z` : `${parts[1]}T${parts[2]}:${parts[3] ?? "59"}Z`);
  // A day that does not exist rolls over in some engines, and is refused in others.
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== parts[1] ? null : at;
}

export function parseRestoreArguments(arguments_: readonly string[]): RestoreOptions | Refusal {
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  const setup: string[] = [];
  const positional: string[] = [];
  for (let i = 0; i < arguments_.length; i++) {
    const argument = arguments_[i]!;
    const valued = VALUED.includes(argument) || SETUP_VALUED.includes(argument);
    if (valued) {
      const value = arguments_[++i];
      if (value === undefined || value.startsWith("--")) return usage(`${argument} needs a value`);
      if (VALUED.includes(argument)) values[argument] = value;
      else setup.push(argument, value);
    } else if (FLAGS.includes(argument)) flags.add(argument);
    else if (SETUP_FLAGS.includes(argument)) setup.push(argument);
    else if (argument.startsWith("-")) return usage(`unknown option: ${argument}`);
    else positional.push(argument);
  }
  if (positional.length > 1) return usage(`one machine at a time: ${positional.join(" ")}`);
  const server = positional[0] ?? null;
  const dataOnly = flags.has("--data-only");
  const dryRun = flags.has("--dry-run");
  if (dataOnly && server !== null) return usage("--data-only restores on the server the configuration names: leave the machine out, and name the installation with --on <zone> if there are several");
  if (dataOnly && setup.length > 0) return usage(`--data-only installs nothing: ${setup[0]} does not go with it`);
  if (server === null && !dataOnly && !dryRun) return usage("the new machine is missing: user@host; --dry-run alone shows the plan without one");
  if (server !== null) {
    const parts = /^([^@]+)@(.+)$/.exec(server);
    if (parts === null || !ACCOUNT.test(parts[1]!) || !HOST.test(parts[2]!)) return usage(`the machine is given as user@host, root@203.0.113.10 for instance: ${server}`);
  }
  const zone = values["--zone"] ?? null;
  if (zone !== null && !ZONE.test(zone)) return usage(`--zone is not valid: ${zone}`);
  let at: number | null = null;
  if (values["--at"] !== undefined) {
    at = parseAt(values["--at"]);
    if (at === null) return usage(`--at takes a day or a time in UTC, 2026-12-20 or 2026-12-20T14:00: ${values["--at"]}`);
  }
  return { server, zone, at, dataOnly, dryRun, yes: flags.has("--yes"), json: flags.has("--json"), configDir: values["--config-dir"] ?? null, setup };
}

// --- the bucket -----------------------------------------------------------------

export type Snapshot = { id: string; name: string; folder: string; takenAt: number; bytes: number | null };

/**
 * The scheduled snapshots of a listing, newest first: the ones
 * dashboard/src/backup/restic.ts writes, and no other. A `pre-restore` one is
 * the data a restore replaced, never what to come back to unasked.
 */
export function readSnapshots(json: string): Snapshot[] {
  const listed = JSON.parse(json) as unknown;
  if (!Array.isArray(listed)) throw new Error("not a list");
  const found: Snapshot[] = [];
  for (const value of listed as Record<string, unknown>[]) {
    const { id, hostname, paths, tags, time, summary } = value;
    if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id) || hostname !== "sitesolide") continue;
    if (!Array.isArray(paths) || paths.length !== 1 || !Array.isArray(tags) || tags.length !== 1 || tags[0] !== "scheduled") continue;
    const folder = /^\/(.+)\.tar$/.exec(String(paths[0]))?.[1];
    const takenAt = Date.parse(String(time));
    if (!isBackupFolder(folder) || !Number.isFinite(takenAt)) continue;
    const bytes = (summary as { total_bytes_processed?: unknown } | undefined)?.total_bytes_processed;
    found.push({ id, folder, takenAt, name: snapshotName(folder, takenAt, "scheduled"), bytes: typeof bytes === "number" ? bytes : null });
  }
  return found.sort((a, b) => b.takenAt - a.takenAt);
}

/** The newest snapshot of each folder, no later than `at`. */
export function newest(snapshots: readonly Snapshot[], at: number | null): Map<string, Snapshot> {
  const chosen = new Map<string, Snapshot>();
  for (const snapshot of snapshots) if ((at === null || snapshot.takenAt <= at) && !chosen.has(snapshot.folder)) chosen.set(snapshot.folder, snapshot);
  return chosen;
}

/** Nothing was changed, or nothing more will be: what to say. */
export class Stop extends Error {
  constructor(
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

/** The bucket, read by the restic of this workstation. */
export type Bucket = { list(): Promise<string>; read<T>(snapshot: Snapshot, reader: (stream: ReadableStream<Uint8Array>) => Promise<T>): Promise<T> };

export function resticBucket(binary: string, offsite: Offsite, environment: Record<string, string | undefined>): Bucket {
  const repository = bucketRepository(offsite);
  const env: Record<string, string> = {};
  // Another repository's settings, exported for some other work, would win over these.
  for (const [name, value] of Object.entries(environment)) if (value !== undefined && !/^(RESTIC|AWS|BACKUP)_/.test(name)) env[name] = value;
  Object.assign(env, repository.backend, { RESTIC_REPOSITORY: repository.url, RESTIC_PASSWORD: offsite.passphrase, TZ: "UTC" });
  const start = (args: string[], cwd: string) => Bun.spawn([binary, "--no-lock", "--no-cache", ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const failure = (code: number, said: string): Stop => {
    if (code === 10) return new Stop("the bucket holds no backups at this address", [`nothing at ${repository.url}`, "check the endpoint, the bucket and the prefix"]);
    if (code === 12) return new Stop("the passphrase does not open these backups", ["it is the one the lost server encrypted them with, BACKUP_ENCRYPTION_PASSPHRASE; without it nobody can read them"]);
    // restic before 0.17 tells a wrong passphrase or address by no code of its own.
    const version = /^restic (\d+)\.(\d+)/.exec(Bun.spawnSync([binary, "version"], { env, stdin: "ignore" }).stdout.toString());
    const old = version !== null && Number(version[1]) === 0 && Number(version[2]) < 17;
    const lines = said.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("{"));
    return new Stop("the bucket could not be read", [...(old ? [`this restic is ${version[1]}.${version[2]}, too old to say why, or to read these backups: install 0.17 or later, from restic.net`] : []), ...lines.slice(-3).map((line) => redacted(line, offsite)), "check the address, the region, the passphrase, and that the key may read this bucket"]);
  };
  return {
    async list() {
      const child = start(["snapshots", "--json", "-q"], tmpdir());
      const [out, said, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
      if (code !== 0) throw failure(code, said);
      return out;
    },
    async read(snapshot, reader) {
      const child = start(["dump", snapshot.id, `/${snapshot.folder}.tar`], tmpdir());
      const said = child.stderr.text();
      try {
        const value = await reader(child.stdout);
        const code = await child.exited;
        if (code !== 0) throw failure(code, await said);
        return value;
      } catch (error) {
        if (error instanceof Stop) throw error;
        // The reader refused the archive because restic stopped, or by itself.
        const code = await Promise.race([child.exited, Bun.sleep(2000).then(() => null)]);
        if (code !== null && code !== 0) throw failure(code, await said);
        throw new Stop(`the snapshot ${snapshot.name} does not read`, [(error as Error).message]);
      } finally {
        child.kill();
      }
    },
  };
}

function redacted(line: string, offsite: Offsite): string {
  let clean = line;
  for (const secret of [offsite.secretAccessKey, offsite.passphrase, offsite.accessKeyId]) clean = clean.split(secret).join("[redacted]");
  return clean.replace(/\?[^\s"']*/g, "?[redacted]");
}

export type Asking = { visible(question: string): Promise<string>; hidden(question: string): Promise<string | null> };

const QUESTIONS: readonly { name: string; question: string; hidden: boolean; optional?: string }[] = [
  { name: "BACKUP_S3_ENDPOINT", question: "bucket endpoint, https://...", hidden: false },
  { name: "BACKUP_S3_BUCKET", question: "bucket name", hidden: false },
  { name: "BACKUP_S3_REGION", question: "bucket region, empty if it has none", hidden: false, optional: "" },
  { name: "BACKUP_S3_PREFIX", question: "prefix, empty for sitesolide", hidden: false, optional: "" },
  { name: "BACKUP_S3_ACCESS_KEY_ID", question: "key id, of a key that reads the bucket", hidden: false },
  { name: "BACKUP_S3_SECRET_ACCESS_KEY", question: "the key itself, not echoed", hidden: true },
  { name: "BACKUP_ENCRYPTION_PASSPHRASE", question: "encryption passphrase, not echoed", hidden: true },
];

/** The bucket's settings, from the environment, what it lacks asked for at the terminal. */
export async function bucketSettings(environment: Record<string, string | undefined>, asking: Asking | null): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const { name } of QUESTIONS) if ((environment[name] ?? "") !== "") found[name] = environment[name]!.trim();
  const missing = OFFSITE_VARIABLES.filter((name) => found[name] === undefined);
  if (missing.length === 0) return found;
  if (asking === null) throw new Stop("the bucket's settings are missing", [`set ${missing.join(", ")} in the environment, from your password manager`]);
  // An address half in the environment is asked for whole but what it holds.
  for (const { name, question, hidden, optional } of QUESTIONS) {
    if (found[name] !== undefined) continue;
    const typed = hidden ? await asking.hidden(`${question}: `) : await asking.visible(`${question}: `);
    if (typed === null) throw new Stop("nothing was typed", ["nothing was changed"]);
    if (typed.trim() !== "") found[name] = typed.trim();
    else if (optional === undefined) throw new Stop(`the bucket's settings are missing: ${name}`, ["nothing was changed"]);
  }
  return found;
}

// --- the plan ---------------------------------------------------------------------

export type PlannedSite = { slug: string; door: string; data: string | null; dataAt: number | null; bytes: number | null };

export type Plan = {
  zone: string;
  machineAt: number;
  codeAt: number | null;
  sites: PlannedSite[];
  /** What the owner should know before saying yes. */
  warnings: string[];
  /** The snapshots to put back, by folder. */
  snapshots: Record<string, string>;
};

const when = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

function weight(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return bytes < 1024 ** 3 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function age(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 120) return `${Math.max(1, minutes)} minutes`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
}

/** The runs are hourly: past this, something had already stopped them. */
const LATE_MS = 3 * 60 * 60 * 1000;
const CODE_LATE_MS = 26 * 60 * 60 * 1000;

/**
 * What a restore would put back, from the snapshots and the manifests of the
 * deployed code. Pure. `code` null for the data alone.
 */
export function makePlan(input: { zone: string; chosen: Map<string, Snapshot>; last: number; code: Gathered | null; now: number; at: number | null; dataOnly: boolean; tailnetDashboard?: boolean }): Plan {
  const { zone, chosen, code, now } = input;
  const machine = chosen.get(MACHINE_FOLDER)!;
  const codeSnapshot = chosen.get(CODE_FOLDER) ?? null;
  const own = (folder: string) => folder !== MACHINE_FOLDER && folder !== CODE_FOLDER && folder !== DASHBOARD_SLUG && folder !== PORTAL_SLUG;
  const warnings: string[] = [];
  const sites: PlannedSite[] = [];
  const snapshots: Record<string, string> = {};
  const take = (folder: string) => {
    const snapshot = chosen.get(folder);
    if (snapshot !== undefined) snapshots[folder] = snapshot.name;
    return snapshot ?? null;
  };

  if (input.dataOnly) {
    for (const folder of [...chosen.keys()].filter(own).sort()) {
      const data = take(folder)!;
      sites.push({ slug: folder, door: "", data: `data of ${when(data.takenAt)}`, dataAt: data.takenAt, bytes: data.bytes });
    }
  } else {
    for (const folder of [MACHINE_FOLDER, CODE_FOLDER, DASHBOARD_SLUG, PORTAL_SLUG]) take(folder);
    for (const folder of [...new Set([...code!.seen].map((path) => path.split("/")[0]!))].sort()) {
      const file = code!.files.get(`${folder}/sitesolide.json`);
      // As the machine will lay it, see closeCoded in dashboard/src/backup/rebuild.ts.
      const saved = file === undefined ? null : withoutCode(new TextDecoder().decode(file.bytes));
      const manifest = saved === null ? null : (readManifest(saved.text).manifest ?? null);
      if (folder === zone) {
        warnings.push(`the site on ${zone} itself was not deployed by sitesolide: its files are in the backup, and you put them back by hand`);
        continue;
      }
      if (manifest === null || manifest.slug !== folder) {
        warnings.push(`${folder} has no manifest that reads: it is not put back, deploy it from its own folder`);
        continue;
      }
      if (saved !== null && saved.closed !== null) warnings.push(withoutCodeNote(folder, saved.closed));
      const lacking = [...(isApp(manifest) ? ["app"] : []), ...(manifest.publicDir === undefined ? [] : ["public"])].filter((part) => !code!.seen.has(`${folder}/${part}`));
      if (lacking.length > 0) warnings.push(`${folder}'s code is not in this backup, its settings alone: it does not come back; give an earlier date with --at, or deploy it from its own folder afterwards`);
      const data = isApp(manifest) && isBackedUp(manifest) ? take(folder) : null;
      const door = manifest.disabled === true ? "off" : manifest.portal === true ? "Restricted" : "Public";
      const text = data !== null ? `data of ${when(data.takenAt)}` : !isApp(manifest) ? "a static site" : isBackedUp(manifest) ? "NO DATA in the backup: it starts empty" : "data left out of the backups: it starts empty";
      sites.push({ slug: folder, door, data: text, dataAt: data?.takenAt ?? null, bytes: data?.bytes ?? null });
      if (manifest.unsaved === true) warnings.push(`${folder}'s unsaved/ folder is in no backup: it starts empty`);
      if (manifest.domain?.active === true) warnings.push(`${folder} answers on ${manifest.domain.name}: unless that name is in ${zone} on Cloudflare, you point it at the new server yourself`);
    }
  }

  const reference = machine.takenAt;
  if (!input.dataOnly) {
    // Saved last in a run, and once a day when nothing changed: past that, a run could not.
    if (codeSnapshot !== null && reference - codeSnapshot.takenAt > CODE_LATE_MS) {
      warnings.unshift(`the code, and who may open each site, are of ${when(codeSnapshot.takenAt)}, older than the rest: a site closed, turned off or removed since comes back as it was then`);
    }
    const orphans = [...chosen.values()].filter(({ folder, takenAt }) => own(folder) && !sites.some((site) => site.slug === folder) && !code!.files.has(`${folder}/sitesolide.json`) && reference - takenAt < LATE_MS);
    if (orphans.length > 0) warnings.push(`data with no deployed code, of projects removed or deployed just before: ${orphans.map(({ folder }) => folder).join(", ")}. It stays in the bucket: deploy the project, then sitesolide restore --data-only`);
    if (input.tailnetDashboard === true) warnings.push("the dashboard answered on the tailnet alone: it comes back public, until the server joins the tailnet and you run sitesolide upgrade --dashboard-tailnet");
  }
  const late = sites.filter((site) => site.dataAt !== null && reference - site.dataAt > LATE_MS);
  if (late.length > 0) warnings.unshift(`older data than the rest: ${late.map((site) => `${site.slug}, ${when(site.dataAt!)}`).join("; ")}`);
  if (input.at === null) {
    const since = now - input.last;
    if (since < 90 * 60_000 && !input.dataOnly) warnings.unshift(`the last backup is ${age(since)} old: if the lost server still runs, turn it off first, or two servers serve the same sites and write the same backups`);
    else if (since > LATE_MS) warnings.unshift(`the last backup is ${age(since)} old: what changed since then is lost`);
  }
  return { zone, machineAt: machine.takenAt, codeAt: codeSnapshot?.takenAt ?? null, sites, warnings, snapshots };
}

function showPlan(out: SetupOutput, plan: Plan, options: RestoreOptions, target: string | null): void {
  out.say(`-> the backup of ${plan.zone}${options.at === null ? "" : `, no later than ${when(options.at)}`}`);
  if (!options.dataOnly) {
    out.say(`   settings, access and secrets of ${when(plan.machineAt)}`);
    out.say(`   deployed code of ${when(plan.codeAt!)}`);
  }
  const width = Math.max(4, ...plan.sites.map((site) => site.slug.length));
  for (const site of plan.sites) out.say(`   ${site.slug.padEnd(width)}  ${options.dataOnly ? "" : `${site.door.padEnd(20)}  `}${site.data}${site.bytes === null ? "" : `, ${weight(site.bytes)}`}`);
  for (const warning of plan.warnings) out.say(`!! ${warning}`);
  if (target === null) return;
  out.say(
    options.dataOnly
      ? `-> on ${target}: the data of each project above is replaced, the current data saved first as a before-restore snapshot; its code, secrets and access stay as they are`
      : `-> on ${target}: sitesolide is installed, the DNS records of ${plan.zone} move to it, then everything above is put back`,
  );
}

// --- the run ----------------------------------------------------------------------

export type RestoreDependencies = {
  environment: Record<string, string | undefined>;
  output: SetupOutput;
  /** null when there is no terminal to ask at. */
  asking: Asking | null;
  /** The restic of this workstation, or null. */
  restic: string | null;
  now(): number;
  setup(options: SetupOptions, restoring: Restoring): Promise<number>;
  /** The machine's half: the request on its standard input, each of its lines handed over; its exit code and standard error. */
  machine(server: string, request: string, line: (text: string) => void): Promise<{ code: number; error: string }>;
};

/** backup.js in the zone's environment, which names the landing's folder (dashboard/src/config.ts). */
export const REBUILD_COMMAND = "sudo -n bash -c 'set -a && . /etc/caddy/sitesolide.env && set +a && exec /usr/local/bin/bun /usr/local/lib/sitesolide/backup.js rebuild'";

function settingsFile(files: Gathered["files"], path: string): (name: string) => string | null {
  const file = files.get(path);
  const parsed = file === undefined ? null : parseEnv(new TextDecoder().decode(file.bytes));
  return (name) => (parsed === null || !parsed.ok ? null : envValue(parsed.document, name));
}

/** An argon2id hash as it is written, and nothing a script would read otherwise. */
function hashOf(value: string | null): string | null {
  return value !== null && /^\$argon2id\$[A-Za-z0-9$=,+/.-]{20,400}$/.test(value) ? value : null;
}

export async function runRestore(options: RestoreOptions, deps: RestoreDependencies): Promise<number> {
  const out = deps.output;
  try {
    return await restoreOrStop(options, deps);
  } catch (error) {
    if (error instanceof ConfigurationProblem || error instanceof Stop) {
      out.error(error.message, error.details);
      return 1;
    }
    throw error;
  }
}

async function restoreOrStop(options: RestoreOptions, deps: RestoreDependencies): Promise<number> {
  const { environment, output: out } = deps;
  // The server --data-only restores on, before anything is asked for.
  let configured: { server: string; zone: string } | null = null;
  if (options.dataOnly) {
    const chosen = chooseInstallation(readConfigDocument(homedir(), environment), options.zone === null ? environment : { ...environment, [INSTALLATION_VARIABLE]: options.zone });
    const settings = installationSettings(chosen, homedir(), environment);
    if (typeof settings.server === "string" && settings.server !== "" && chosen !== null) configured = { server: settings.server, zone: chosen.name };
    if (configured === null && !options.dryRun) throw new Stop("no server is configured to restore the data on", ["sitesolide setup installs one, and your projects are deployed on it first"]);
  }
  if (deps.restic === null) throw new Stop("restic is not installed on this workstation", ["it reads the backups: brew install restic, or apt install restic, then run the same command again"]);

  // --- The bucket
  const bucketVariables = await bucketSettings(environment, deps.asking);
  // The tests' bucket is a folder, as offsiteFrom allows it to a workstation.
  const testing = environment.BACKUP_ISOLATION === "none" && environment.BACKUP_OFFSITE_REPOSITORY !== undefined ? { BACKUP_ISOLATION: "none", BACKUP_OFFSITE_REPOSITORY: environment.BACKUP_OFFSITE_REPOSITORY } : {};
  const setting = offsiteFrom({ ...bucketVariables, ...testing });
  if (setting === null || "error" in setting) throw new Stop(`the bucket's settings are not valid: ${setting === null ? "none was given" : setting.error}`);
  const bucket = resticBucket(deps.restic, setting, environment);
  // Read: no script that setup runs has any use for them.
  for (const { name } of QUESTIONS) delete environment[name];
  out.say("-> reading the bucket, nothing is written to it");
  let listed: Snapshot[];
  try {
    listed = readSnapshots(await bucket.list());
  } catch (error) {
    if (error instanceof Stop) throw error;
    throw new Stop("the list of the backups does not read", ["update restic on this workstation, then run the same command again"]);
  }
  const chosen = newest(listed, options.at);
  const machine = chosen.get(MACHINE_FOLDER);
  if (machine === undefined) throw new Stop(listed.length === 0 ? "the bucket holds no backup" : "no backup of the server's own settings is that old", ["give a later date with --at, or none for the last backup"]);
  if (!options.dataOnly && !chosen.has(CODE_FOLDER)) {
    throw new Stop("this backup holds no deployed code", ["it is from before a release that saves it: give a later date with --at, or set the server up, deploy each project from its folder, then sitesolide restore --data-only"]);
  }

  const WANTED = ["etc/caddy/sitesolide.env", "etc/caddy/cloudflare.env", "etc/sitesolide/dashboard.env", "etc/sitesolide/portal.env"];
  const settings = await bucket.read(machine, (stream) => gather(stream, (path) => WANTED.includes(path)));
  const caddy = settingsFile(settings.files, WANTED[0]!);
  const zone = caddy("SITESOLIDE_ZONE") ?? "";
  if (!ZONE.test(zone)) throw new Stop("the backup does not say which zone it is of", ["see docs/backups.md, Rebuild a lost server, to do it by hand"]);
  const expected = options.zone ?? configured?.zone ?? zone;
  if (expected !== zone) throw new Stop(`this is the backup of ${zone}, not of ${expected}`, ["a server is put back under its own zone; nothing was changed"]);
  if (!options.dataOnly) out.say(`   reading the deployed code, ${weight(chosen.get(CODE_FOLDER)!.bytes)}`);
  const code = options.dataOnly ? null : await bucket.read(chosen.get(CODE_FOLDER)!, (stream) => gather(stream, (path) => /^[^/]+\/sitesolide\.json$/.test(path), 2));

  // --- The plan
  const plan = makePlan({ zone, chosen, last: Math.max(...listed.map((snapshot) => snapshot.takenAt)), code, now: deps.now(), at: options.at, dataOnly: options.dataOnly, tailnetDashboard: settings.seen.has("etc/caddy/locks/00-dashboard-tailnet.caddy") });
  const target = options.dataOnly ? (configured?.server ?? null) : options.server;
  showPlan(out, plan, options, target);
  const summary = { zone, settingsOf: new Date(plan.machineAt).toISOString(), codeOf: plan.codeAt === null || options.dataOnly ? null : new Date(plan.codeAt).toISOString(), sites: plan.sites.map(({ slug, door, data }) => ({ slug, ...(options.dataOnly ? {} : { access: door }), data })), warnings: plan.warnings };
  if (options.dryRun) {
    out.say("-> dry run: nothing was changed");
    out.result({ dryRun: true, ...summary });
    return 0;
  }
  if (target === null) throw new Stop("no machine to restore on");

  let setup: SetupOptions | null = null;
  if (!options.dataOnly) {
    const email = caddy("SITESOLIDE_ACME_EMAIL");
    const contact = caddy("SITESOLIDE_CONTACT");
    const tailnetOnly = caddy("SITESOLIDE_TAILNET_ONLY") === "1";
    // The tag this workstation recorded for the lost server stays the one setup uses.
    const recorded = readConfigDocument(homedir(), environment).installations[zone] as { tailscale?: unknown } | undefined;
    const given = options.setup;
    const parsed = parseSetupArguments([
      target,
      "--zone", zone,
      "--dns-replace",
      ...(given.includes("--email") || email === null || !EMAIL.test(email) ? [] : ["--email", email]),
      ...(given.includes("--contact") || contact === null || !EMAIL.test(contact) ? [] : ["--contact", contact]),
      // A server that answered its tailnet alone never comes back public.
      ...(tailnetOnly && !given.includes("--tailnet-only") ? ["--tailnet-only"] : []),
      ...(tailnetOnly && !given.includes("--tailscale") && !given.includes("--tailscale-tag") && typeof recorded?.tailscale !== "string" ? ["--tailscale-tag", DEFAULT_TAG] : []),
      ...(options.json ? ["--json"] : []),
      ...given,
    ]);
    if ("message" in parsed) throw new Stop(parsed.message, parsed.details);
    setup = parsed;
  }

  if (!options.yes) {
    if (deps.asking === null) throw new Stop("a restore is confirmed at a terminal, or with --yes", ["read the plan first: --dry-run; nothing was changed"]);
    // The machine is what a slip would get wrong: the zone is the backup's.
    const word = options.dataOnly ? zone : target.slice(target.lastIndexOf("@") + 1);
    const typed = (await deps.asking.visible(`type ${word} to go on, anything else stops here: `)).trim();
    if (typed !== word) throw new Stop("the restore was not confirmed", ["nothing was changed"]);
  }

  // --- The machine
  let server = target;
  if (setup !== null) {
    // The lost server's token, unless the environment names another: setup
    // reads it there, and hands it to no script.
    const token = settingsFile(settings.files, WANTED[1]!)("CLOUDFLARE_API_TOKEN");
    const fromBackup = (environment.CLOUDFLARE_API_TOKEN ?? "") === "" && token !== null;
    if (fromBackup) environment.CLOUDFLARE_API_TOKEN = token;
    const hash = (path: string) => hashOf(settingsFile(settings.files, path)("PASSWORD_HASH"));
    const code = await deps.setup(setup, { dashboardHash: hash(WANTED[2]!), portalHash: hash(WANTED[3]!) });
    if (code !== 0) {
      if (fromBackup) out.say("   the Cloudflare token is the lost server's, read from the backup: if Cloudflare refused it, export CLOUDFLARE_API_TOKEN with a new one, then run the same command again");
      return code;
    }
    server = `${setup.user}@${setup.host}`;
  }
  return putBack(deps, options, server, { bucket: { ...bucketVariables }, mode: options.dataOnly ? "data" : "all", snapshots: plan.snapshots, chosen: options.at !== null }, zone);
}

type Event = { type?: unknown; text?: unknown; message?: unknown; slug?: unknown; ok?: unknown; door?: unknown; detail?: unknown; backups?: unknown };

async function putBack(deps: RestoreDependencies, options: RestoreOptions, server: string, request: { bucket: Record<string, string>; mode: "all" | "data"; snapshots: Record<string, string>; chosen: boolean }, zone: string): Promise<number> {
  const out = deps.output;
  const sites: { slug: string; ok: boolean; access: string | null; detail: string }[] = [];
  const notes: string[] = [];
  let refused: string | null = null;
  let done = false;
  let backups = false;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const { code, error } = await deps.machine(server, JSON.stringify(request), (line) => {
    let event: Event;
    try {
      event = JSON.parse(line) as Event;
    } catch {
      return;
    }
    if (event.type === "phase") out.say(`-> ${text(event.text)}`);
    else if (event.type === "note") notes.push(text(event.text));
    else if (event.type === "refused") refused = text(event.message);
    else if (event.type === "done") {
      done = true;
      backups = event.backups === true;
    }
    else if (event.type === "site") {
      const site = { slug: text(event.slug), ok: event.ok === true, access: typeof event.door === "string" ? event.door : null, detail: text(event.detail) };
      sites.push(site);
      out.check({ step: site.slug, title: site.slug, status: site.ok ? "ok" : "fail", detail: `${site.access === null ? "" : `${site.access}, `}${site.detail}` });
    }
  });
  if (refused !== null) throw new Stop(`the restore stopped on the server: ${refused}`);
  if (!done) {
    const said = error.split("\n").map((line) => line.trim()).filter((line) => line !== "").slice(-3);
    if (/^usage: backup\.js/m.test(error)) throw new Stop("this server's backups are of an older release", ["run sitesolide upgrade, then the same command again"]);
    throw new Stop(`the connection to ${server} ended before the restore did`, [...said, `exit code ${code}`, "it goes on by itself on the server when it can: run the same command again to follow it, or to resume it"]);
  }

  const failed = sites.filter((site) => !site.ok);
  out.say("");
  out.say(failed.length === 0 ? `-> ${zone} is back: ${sites.length} project(s)` : `!! ${sites.length - failed.length} project(s) of ${sites.length} are back, not ${failed.map((site) => site.slug).join(", ")}`);
  if (!options.dataOnly) {
    out.say(`   dashboard  https://dashboard.${zone}, with the password and the passkeys it had`);
    if (backups) out.say("   the hourly backups go on in the bucket, with the key the lost server had: check them in the dashboard within the hour");
  }
  if (notes.length > 0) out.say("left for you:");
  for (const note of notes) out.say(`   ${note}`);
  if (failed.length > 0) {
    out.error(`${failed.length} project(s) could not be put back`, [...failed.map((site) => `${site.slug}: ${site.detail}`), "run the same command again: it tries these again, and leaves the others alone"]);
    return 1;
  }
  out.result({ dryRun: false, server, zone, dataOnly: options.dataOnly, sites, notes });
  return 0;
}

// --- the real dependencies ----------------------------------------------------------

function terminal(): Asking {
  return {
    visible: async (question) => {
      const reader = createInterface({ input: process.stdin, output: process.stderr });
      try {
        return await reader.question(question);
      } finally {
        reader.close();
      }
    },
    hidden: async (question) => {
      const typed = await promptWithoutEcho(question);
      if (typed !== null && typeof typed !== "string") throw new Stop(`what was typed was refused: ${typed.refused}`, ["nothing was changed"]);
      return typed;
    },
  };
}

/** `sitesolide restore ...`, from the command line: the exit code. */
export async function restoreCommand(arguments_: readonly string[]): Promise<number> {
  const options = parseRestoreArguments(arguments_);
  const json = arguments_.includes("--json");
  const output = setupOutput(json, undefined, "restore");
  if ("message" in options) {
    output.error(options.message, options.details);
    return 1;
  }
  if (options.configDir !== null) process.env[CONFIG_DIR_VARIABLE] = resolve(options.configDir.replace(/^~(?=\/|$)/, homedir()));
  return runRestore(options, {
    environment: process.env,
    output,
    asking: json || process.stdin.isTTY !== true ? null : terminal(),
    restic: Bun.which("restic"),
    now: () => Date.now(),
    setup: setupFromWorkstation,
    machine: async (server, request, line) => {
      const child = Bun.spawn(["ssh", ...SSH_OPTIONS, server, REBUILD_COMMAND], { env: withoutToken(process.env, json), stdin: new TextEncoder().encode(request), stdout: "pipe", stderr: "pipe" });
      const [, error, code] = await Promise.all([forEachLine(child.stdout, line), child.stderr.text(), child.exited]);
      return { code, error };
    },
  });
}
