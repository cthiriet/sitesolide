/**
 * The installer's real host: the disk, `useradd`, `systemctl`, `systemd-run`
 * and `nft`, every path and every command from `HostConfig`, so that the tests
 * mount it as it stands on a throwaway tree with the commands replaced.
 *
 * It decides nothing: pipeline.ts does, with the modules borrowed from
 * bin/cli/. What lives here is the care each write needs.
 *
 * **What the project's account does, and what root does.** The archive is
 * read by the project's account alone, inside a transient unit started with
 * `systemd-run`, which sees nothing of /srv but the staging directory, has no
 * network and a memory ceiling; root hands it the archive on its standard
 * input, through a descriptor opened with `O_NOFOLLOW` on a file it checked
 * belongs to the dashboard. `install` runs the same way, with the network (a
 * package manager fetches), but not the loopback, and with the staged `app/`
 * mounted at the project's final path, so that what it writes in absolute
 * paths (a Python virtualenv) is right once in place. Root only moves the
 * staged trees into place, after handing them to the deployment account: the
 * code stays out of the service's reach, as over SSH.
 *
 * **A project's store of secrets** is root's: its folders are laid here as
 * the SSH path lays them (bin/cli/store.ts, `storePrepareCommand`), each one
 * opened without following a link and changed through its descriptor, and
 * its names read back for the log. Never a value: the env file is parsed
 * for its names alone, and a file's content is never opened.
 */
import {
  chmodSync,
  chownSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fchmodSync,
  fchownSync,
  fstatSync,
  lchownSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import type { Machine } from "../gatekeeper/machine";
import { readAccount, readBounded, writeAtomically } from "../secrets/system";
import { autobindReachesBlocks, LOOPBACK_TABLE, PROJECT_PORTS_SET, reservesEveryBlock } from "../../borrowed/loopback";
import { isStorageName, isValidFileName, isValidSchedule, isValidSlug } from "../../borrowed/manifest";
import { listingText, MAX_STORAGE_LISTING_BYTES, parseListing, STORAGE_INDEX, STORAGE_INDEX_MODE, STORAGE_LISTING, type StoredFile } from "../../borrowed/storage";
import { keys, parseEnvBytes } from "../../borrowed/envfile";
import { MAX_STORE_ENV_BYTES, STORE_FOLDER_MODE, STORE_PREVIOUS_ROOT, storePaths } from "../../borrowed/store";
import { COMPONENTS_FOLDER, GENERATOR_MARK, MARKER_DONE, readAccounts, readCurrentPairs, readListeners, readStability, type ComponentState, type Listener } from "../../borrowed/services";
import { BIND_LINES_FEATURE, BIND_PROPERTIES, isTimerUnit, readBindStates, systemdRunArguments, systemUser, unitArgument, unitFileName, type BindState, type ProjectRun } from "../../borrowed/unit";
import { INSTALL_MARKER, INSTALL_MARKER_MAX_MS, installMarkerText, unreachableResolvers } from "../../borrowed/egress";
import { BUNDLE_NAME, DEPLOYMENT_ID_SHAPE, MAX_BUNDLE_BYTES, RESTORED_NAME } from "../control/protocol";
import type { ExtractOutcome } from "./extract";
import type { FingerprintOutcome } from "./fingerprint";
import type { Execution, Host, InstallNetwork, Part, Standing, StorageOutcome } from "./host";

/**
 * One program run as the project's account, and the `systemd-run` line that
 * confines it: in bin/cli/unit.ts, which `sitesolide deploy` runs its
 * `install` with over SSH too, so that both paths build the same walls.
 */
export { systemdRunArguments, type ProjectRun };

export type Commands = {
  systemctl: (arguments_: string[], timeoutMs: number) => Promise<Execution>;
  useradd: (account: string) => Promise<Execution>;
  userdel: (account: string) => Promise<Execution>;
  asProject: (run: ProjectRun) => Promise<Execution>;
  nft: (arguments_: string[], timeoutMs: number) => Promise<Execution>;
  /** `systemd-analyze`, for `calendar` alone: a reading of a schedule, which needs no manager. */
  systemdAnalyze: (arguments_: string[], timeoutMs: number) => Promise<Execution>;
};

export type HostConfig = {
  /** /srv/sites */
  sitesDir: string;
  /** /etc/systemd/system */
  unitsFolder: string;
  /** /etc/sitesolide, whose files are checked present, never read; the stores are under its `projects/`. */
  secretsFolder: string;
  /**
   * /var/lib/sitesolide-steward/precedents/projects, the previous versions
   * of each store the steward keeps: `STORE_PREVIOUS_ROOT` when absent.
   */
  storePreviousFolder?: string;
  /** /var/lib/sitesolide-steward/claims.json, the tokens' claims the steward writes; read alone. */
  claimsFile?: string;
  /** /srv/sites/dashboard/data/control */
  spoolFolder: string;
  /** /etc/passwd */
  accountsFile: string;
  /** /etc/sitesolide-loopback-projects.nft */
  projectPortsFile: string;
  /** /usr/local/lib/sitesolide/backup.js, searched for this release's bind lines; absent, no backup runs. */
  backupScript?: string;
  /** /proc/sys/net/ipv4, where the kernel's ephemeral range and reserved ports are read. */
  procNetFolder?: string;
  /** /proc/net/tcp and tcp6, the kernel's listening sockets and the uid of each. */
  procNetTcp?: string[];
  /**
   * The account that owns the served trees and the manifest, as the SSH path
   * leaves them: the one `sitesolide init` names in `server`. null on the
   * workstation, where nothing is handed over.
   */
  deployAccount: string | null;
  /** The account the staged archives must belong to, `site-dashboard`. null: unchecked. */
  dashboardAccount: string | null;
  /** The program that extracts, `--extract <dir>` appended: bun and installer.js. */
  extractor: string[];
  machine: Machine;
  commands: Commands;
  log: (line: string) => void;
  /** /etc/resolv.conf, read before an install with the outside network to warn of a resolver it cannot reach. */
  resolvConf?: string;
  /** Told when this deployment made the project's folder, and when it took it away again. */
  laid?: (laid: boolean) => void;
  now?: () => number;
};

/** Entries a staged tree may hold once `install` has run: node_modules counts tens of thousands. */
const MAX_TREE_ENTRIES = 500_000;

const STAGING = ".incoming";
const ASIDE = ".previous-";
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function code(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

/** A manifest or a unit file, read without following a link and within 256 KiB; null when missing or not a plain file. */
function readText(path: string): string | null {
  const examination = readBounded(path, 256 * 1024);
  return examination.kind === "present" && examination.bytes !== null ? decoder.decode(examination.bytes) : null;
}

/** Runs a command bounded in time, standard error folded into the output, never throwing. */
export async function spawn(command: string[], timeoutMs: number, options: { stdin?: number | Uint8Array | null; cwd?: string } = {}): Promise<Execution> {
  try {
    const process = Bun.spawn(command, {
      stdin: options.stdin ?? "ignore",
      stdout: "pipe",
      stderr: "pipe",
      cwd: options.cwd,
      env: { PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C.UTF-8", SYSTEMD_COLORS: "0" },
      timeout: timeoutMs,
      killSignal: "SIGKILL",
    });
    const [stdout, stderr, exit] = await Promise.all([process.stdout.text(), process.stderr.text(), process.exited]);
    return { code: exit, output: `${stdout}${stderr === "" ? "" : `\n${stderr}`}` };
  } catch (error) {
    return { code: 127, output: `cannot run ${command[0]}: ${(error as Error).message}` };
  }
}

export function realCommands(paths: { systemctl: string; useradd: string; userdel: string; systemdRun: string; nft: string; systemdAnalyze: string }): Commands {
  return {
    systemctl: (arguments_, timeoutMs) => spawn([paths.systemctl, ...arguments_], timeoutMs),
    useradd: (account) => spawn([paths.useradd, "--system", "--no-create-home", "--shell", "/usr/sbin/nologin", account], 30_000),
    // No --remove: the account has no home, and its files go with the tree
    // before it, as `sitesolide remove` orders it (bin/cli/removal.ts).
    userdel: (account) => spawn([paths.userdel, account], 30_000),
    asProject: (run) => spawn(systemdRunArguments(run, paths.systemdRun), (run.timeoutS + 30) * 1000, { stdin: run.stdin }),
    nft: (arguments_, timeoutMs) => spawn([paths.nft, ...arguments_], timeoutMs),
    systemdAnalyze: (arguments_, timeoutMs) => spawn([paths.systemdAnalyze, ...arguments_], timeoutMs),
  };
}

/** Every entry under a directory, depth first, without following a link. */
function walk(root: string, visit: (path: string) => void, max = MAX_TREE_ENTRIES): void {
  let count = 0;
  const pending = [root];
  while (pending.length > 0) {
    const folder = pending.pop()!;
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      count++;
      if (count > max) throw new Error(`more than ${max} entries in the staged tree`);
      visit(path);
      if (lstatSync(path).isDirectory()) pending.push(path);
    }
  }
}

/** Whether a path is a directory itself, a link to one refused. */
function isPlainDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Hands a tree the project's account wrote to another account, from the top
 * down, so that nothing is read while that account can still change it.
 *
 * The project's running service shares the account the extraction and
 * `install` ran as: through `/proc/<pid>/root` of either it reaches the
 * staging directory its own unit hides, and a descriptor it kept there
 * outlives them. A walk that reads a directory the account still owns can be
 * shown a link in place of a folder between two calls, and root would then
 * change the owner of another project's files.
 *
 * Hence the order: a directory is taken from the account, and closed to its
 * group and to others, before its entries are listed. From then on the
 * account cannot add, remove or swap a name in it, so the entry judged a
 * directory is the one entered. `root` itself must sit in a directory the
 * account cannot write, and be a directory: the caller checks both.
 *
 * `linked: "leave"` is for a tree about to be removed: a file with a second
 * name is left to its owner. The storage folder's files are hard links of
 * the ones in service, and taking them here would take the served files too.
 */
function handOver(root: string, uid: number, gid: number, linked: "take" | "leave" = "take", max = MAX_TREE_ENTRIES): void {
  let count = 0;
  lchownSync(root, uid, gid);
  chmodSync(root, lstatSync(root).mode & 0o755);
  const pending = [root];
  while (pending.length > 0) {
    const folder = pending.pop()!;
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      count++;
      if (count > max) throw new Error(`more than ${max} entries in the staged tree`);
      const stat = lstatSync(path);
      if (linked === "leave" && !stat.isDirectory() && stat.nlink > 1) continue;
      lchownSync(path, uid, gid);
      if (!stat.isDirectory()) continue;
      chmodSync(path, stat.mode & 0o755);
      pending.push(path);
    }
  }
}

/** Why a storage folder is refused, said to whoever deploys. */
class StorageRefusal extends Error {}

/**
 * A storage folder's index, read without following a link and within its
 * bound: null when missing, not a plain file, not a listing, or not laid as
 * the installer lays it, mode 0600. An archive's files arrive 0644 or 0755:
 * one of that name sent in a deployment without `storage` is no index.
 */
function readIndex(path: string): StoredFile[] | null {
  const examination = readBounded(path, MAX_STORAGE_LISTING_BYTES);
  if (examination.kind !== "present" || examination.bytes === null || (examination.info.mode & 0o777) !== STORAGE_INDEX_MODE) return null;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(examination.bytes);
  } catch {
    return null;
  }
  const parsed = parseListing(text);
  return "error" in parsed ? null : parsed.files;
}

/**
 * The SHA-256 of a regular file of exactly `size` bytes, opened without
 * following a link; null for anything else. Never read past `size`: a file
 * its writer still holds open may have grown since, to any length.
 */
function digest(path: string, size: number): string | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== size) return null;
    const hasher = new Bun.CryptoHasher("sha256");
    const buffer = new Uint8Array(1024 * 1024);
    let left = size;
    while (left > 0) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, left), null);
      if (read === 0) return null;
      hasher.update(buffer.subarray(0, read));
      left -= read;
    }
    return hasher.digest("hex");
  } finally {
    closeSync(fd);
  }
}

/**
 * A file of a served storage folder, reached one component at a time: every
 * folder on the way a directory itself, the file a regular one of the size
 * expected. null otherwise, a link anywhere included.
 */
function servedFile(folder: string, relative: string, size: number): string | null {
  const parts = relative.split("/");
  let path = folder;
  try {
    for (let i = 0; i < parts.length; i++) {
      path = join(path, parts[i]!);
      const stat = lstatSync(path);
      if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.size !== size) return null;
    }
  } catch {
    return null;
  }
  return path;
}

/**
 * The exit status of each unit's main process, from a `systemctl show` that
 * asked for `ExecMainStatus`, by unit as named; a unit systemd says nothing
 * of is left out.
 */
function exitStatuses(output: string, units: string[]): Map<string, number> {
  const byId = new Map(units.map((unit) => [unitFileName(unit), unit]));
  const statuses = new Map<string, number>();
  for (const block of output.split(/\n\s*\n/)) {
    const fields = new Map<string, string>();
    for (const line of block.split("\n")) {
      const equal = line.indexOf("=");
      if (equal > 0) fields.set(line.slice(0, equal).trim(), line.slice(equal + 1).trim());
    }
    const unit = byId.get(fields.get("Id") ?? "");
    const status = Number(fields.get("ExecMainStatus"));
    if (unit !== undefined && fields.has("ExecMainStatus") && Number.isInteger(status)) statuses.set(unit, status);
  }
  return statuses;
}

export function createHost(config: HostConfig): Host {
  const now = config.now ?? Date.now;
  const storeRoot = join(config.secretsFolder, "projects");
  const claimsFile = config.claimsFile ?? "/var/lib/sitesolide-steward/claims.json";
  const storePrevious = config.storePreviousFolder ?? STORE_PREVIOUS_ROOT;
  const root = (slug: string) => {
    if (!isValidSlug(slug)) throw new Error("invalid slug");
    return join(config.sitesDir, slug);
  };

  function account(name: string): { uid: number; gid: number } | null {
    return readAccount(readFileSync(config.accountsFile, "utf8"), name);
  }

  /** The deployment account's ids, or null on the workstation. Missing when it should be there: an error. */
  function deployIds(): { uid: number; gid: number } | null {
    if (config.deployAccount === null) return null;
    const ids = account(config.deployAccount);
    if (ids === null) throw new Error(`the deployment account ${config.deployAccount} does not exist`);
    return ids;
  }

  function projectIds(slug: string): { uid: number; gid: number } | null {
    if (config.deployAccount === null) return null;
    const ids = account(systemUser(slug));
    if (ids === null) throw new Error(`${systemUser(slug)} does not exist`);
    return ids;
  }

  /**
   * Removes a staging directory, whoever owns what is in it. One a
   * deployment left half way still holds trees of the project's account,
   * which a recursive removal would follow into a folder swapped for a link
   * between two of its calls: root takes the tree first (see handOver), and
   * removes what nobody else can change any more.
   */
  function removeStaged(staging: string): void {
    if (isPlainDirectory(staging) && process.getuid!() === 0) handOver(staging, 0, 0, "leave");
    rmSync(staging, { recursive: true, force: true });
  }

  return {
    now,
    log: config.log,
    laid: config.laid ?? (() => undefined),
    machine: config.machine,

    async readManifests() {
      const manifests = new Map<string, string>();
      for (const entry of readdirSync(config.sitesDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const text = readText(join(config.sitesDir, entry.name, "sitesolide.json"));
        if (text !== null) manifests.set(entry.name, text);
      }
      return manifests;
    },

    async readUnit(unit) {
      return readText(join(config.unitsFolder, unitFileName(unit)));
    },

    async generatedUnits(slug) {
      if (!isValidSlug(slug)) throw new Error("invalid slug");
      const units: string[] = [];
      for (const name of readdirSync(config.unitsFolder)) {
        if (!name.startsWith(`${slug}.`) || !(name.endsWith(".service") || name.endsWith(".timer"))) continue;
        // A service by its name without `.service`, a timer by its own, as
        // listUnitsCommand of bin/cli/services.ts prints them.
        const unit = isTimerUnit(name) ? name : name.slice(0, -".service".length);
        if (!/^[a-z0-9.-]+$/.test(unit) || unit === slug) continue;
        const text = readText(join(config.unitsFolder, name));
        if (text === null) continue;
        // The same test as listUnitsCommand of bin/cli/services.ts: a unit
        // the generator wrote, hanging on the project's main one.
        if (text.split("\n").includes(`PartOf=${slug}.service`) && text.includes("generated by bin/sitesolide.ts")) units.push(unit);
      }
      return units.sort();
    },

    unitsFolder: config.unitsFolder,

    async secondBlockState() {
      const table = await config.commands.nft(["list", "table", "inet", LOOPBACK_TABLE], 10_000);
      if (table.code === 127) return null;
      // Every service unit file, followed as systemd follows it: a dangling
      // link or /dev/null, a masked unit, is no file and runs nothing, and a
      // template runs nothing by itself. As secondBlockStateCommand skips them.
      let names: string[];
      try {
        names = readdirSync(config.unitsFolder)
          .filter((name) => name.endsWith(".service") && !name.endsWith("@.service"))
          .filter((name) => {
            try {
              return statSync(join(config.unitsFolder, name)).isFile();
            } catch (error) {
              if (code(error) === "ENOENT" || code(error) === "ELOOP") return false;
              throw error;
            }
          })
          .sort();
      } catch {
        return null;
      }
      let units: BindState[] = [];
      if (names.length > 0) {
        // One block per file, from a systemctl that succeeded: a failure, a
        // timeout or an answer cut off is no answer, never a machine with no
        // unit at fault.
        const shown = await config.commands.systemctl(["show", ...BIND_PROPERTIES.flatMap((property) => ["-p", property]), "--", ...names], 10_000);
        if (shown.code !== 0) return null;
        const read = readBindStates(shown.output);
        if (read === null || read.length !== names.length) return null;
        units = read;
      }
      // What already listens on a port of a later block, and as whom.
      let listeners: Listener[] | null;
      try {
        const accounts = readAccounts(readFileSync(config.accountsFile, "utf8"));
        const lines: string[] = [];
        for (const [i, file] of (config.procNetTcp ?? ["/proc/net/tcp", "/proc/net/tcp6"]).entries()) {
          try {
            lines.push(...readFileSync(file, "utf8").split("\n").slice(1));
          } catch (error) {
            // tcp6 is absent from a kernel booted without IPv6; tcp never is.
            if (i === 0 || code(error) !== "ENOENT") throw error;
          }
        }
        listeners = accounts === null ? null : readListeners(lines, accounts);
      } catch {
        return null;
      }
      if (listeners === null) return null;
      // This installer is the current one, by being the one that runs.
      let backup: ComponentState;
      try {
        backup = readFileSync(config.backupScript ?? `${COMPONENTS_FOLDER}/backup.js`, "utf8").includes(BIND_LINES_FEATURE) ? "current" : "outdated";
      } catch (error) {
        if (code(error) !== "ENOENT") return null;
        backup = "absent";
      }
      const proc = config.procNetFolder ?? "/proc/sys/net/ipv4";
      let autobind: boolean | null;
      try {
        // readFileSync: procfs announces a size of zero bytes.
        autobind = autobindReachesBlocks(readFileSync(join(proc, "ip_local_port_range"), "utf8"), readFileSync(join(proc, "ip_local_reserved_ports"), "utf8"));
      } catch {
        return null;
      }
      if (autobind === null) return null;
      return { reserved: table.code === 0 && reservesEveryBlock(table.output), units, components: { backup, installer: "current" }, listeners, autobind };
    },

    async unitFacts(slug, unit) {
      if (!isValidSlug(slug) || (unit !== slug && !(unit.startsWith(`${slug}.`) && /^[a-z0-9.-]+$/.test(unit)))) throw new Error("invalid unit");
      const shown = await config.commands.systemctl(["show", "-p", "LoadState", "-p", "FragmentPath", unitFileName(unit)], 10_000);
      if (shown.code !== 0) return null;
      const fields = new Map(shown.output.split("\n").flatMap((line) => (line.includes("=") ? [[line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()] as const] : [])));
      const loadState = fields.get("LoadState");
      const fragmentPath = fields.get("FragmentPath") ?? "";
      if (loadState === undefined || loadState === "") return null;
      // The file is read, bounded, without following a link: what it says is
      // only whether the generator wrote it, or whether it serves this project.
      let text = "";
      try {
        text = (fragmentPath === "" ? null : readText(fragmentPath)) ?? "";
      } catch {
        // Unreadable: neither mark nor project, so foreign unless absent.
      }
      return { loadState, fragmentPath, generated: text.includes(GENERATOR_MARK), project: text.includes(`/srv/sites/${slug}/`) };
    },

    async refusedSchedules(schedules) {
      const refused: string[] = [];
      for (const schedule of schedules) {
        // validate() has judged it already; the second barrier: nothing it
        // refuses reaches a command.
        if (!isValidSchedule(schedule)) throw new Error(`invalid schedule: ${schedule}`);
        // One argument, never a shell: the expression reaches systemd as written.
        // It exits 1 on an expression it cannot parse; any other failure, a
        // program missing or stopped for its time, says nothing of the schedule.
        const read = await config.commands.systemdAnalyze(["calendar", schedule], 10_000);
        if (read.code === 1) refused.push(schedule);
        else if (read.code !== 0) return null;
      }
      return refused;
    },

    async standing(units) {
      for (const unit of units) {
        if (!/^[a-z0-9][a-z0-9.-]*$/.test(unit)) throw new Error("invalid unit");
      }
      const shown = await config.commands.systemctl(
        ["show", "-p", "Id", "-p", "ActiveState", "-p", "SubState", "-p", "NRestarts", "-p", "ExecMainStatus", ...units.map(unitArgument)],
        10_000,
      );
      if (shown.code !== 0) return null;
      // The marker readStability expects after a complete answer, which a
      // command that exited 0 has given.
      const read = readStability(`${shown.output}\n${MARKER_DONE}\n`, units);
      if (read === null) return null;
      const statuses = exitStatuses(shown.output, units);
      return new Map<string, Standing>([...read].map(([unit, standing]) => [unit, { ...standing, status: statuses.get(unit) ?? null }]));
    },

    async storeNames(slug) {
      const { env, files } = storePaths(slug, storeRoot);
      try {
        let variables: string[] = [];
        const examination = readBounded(env, MAX_STORE_ENV_BYTES);
        if (examination.kind === "present") {
          if (examination.bytes === null) return null;
          const parsed = parseEnvBytes(examination.bytes);
          if (!parsed.ok) {
            // The reason names a line and what is wrong with it, never its content.
            config.log(`   !! the store's env does not read back (line ${parsed.line}: ${parsed.reason}): systemd may ignore all of it`);
            return null;
          }
          variables = keys(parsed.document);
        }
        const present: string[] = [];
        let entries: string[];
        try {
          entries = readdirSync(files);
        } catch (error) {
          if (code(error) !== "ENOENT") throw error;
          entries = [];
        }
        for (const name of entries) {
          // What LoadCredential= loads: a regular file, never a link, a dot
          // file or a name the store refuses.
          if (!isValidFileName(name)) continue;
          const stat = lstatSync(join(files, name));
          if (stat.isFile() && stat.size > 0) present.push(name);
        }
        return { variables, files: present.sort() };
      } catch {
        return null;
      }
    },

    async ensureAccount(slug) {
      const name = systemUser(slug);
      if (account(name) !== null) return "present";
      const created = await config.commands.useradd(name);
      if (created.code !== 0 || account(name) === null) throw new Error(`useradd ${name} failed: ${created.output.trim().slice(0, 200)}`);
      return "created";
    },

    async prepareTree(slug, application, unsaved = false) {
      const base = root(slug);
      const existed = existsSync(base);
      const folders = application ? [base, join(base, "app"), join(base, "public")] : [base, join(base, "public")];
      for (const folder of folders) mkdirSync(folder, { recursive: true, mode: 0o755 });
      const deploy = deployIds();
      for (const folder of folders) {
        if (deploy !== null) chownSync(folder, deploy.uid, deploy.gid);
        chmodSync(folder, 0o755);
      }
      if (!application) return existed ? "present" : "created";
      // The data folder is the service's own, and the only one it writes. Its
      // content is never walked: a link the service laid there must not lead
      // root's chown elsewhere.
      // The unsaved folder, alike, when the manifest asks for it: the unit binds
      // it, and a missing one would fail every start. Never removed here when the
      // manifest stops asking: its files are the project's, `remove` takes them.
      const owner = projectIds(slug);
      for (const name of unsaved ? ["data", "unsaved"] : ["data"]) {
        const folder = join(base, name);
        const created = !existsSync(folder);
        mkdirSync(folder, { recursive: true, mode: 0o750 });
        if (owner !== null && (created || lstatSync(folder).uid === 0)) chownSync(folder, owner.uid, owner.gid);
        chmodSync(folder, 0o750);
      }
      return existed ? "present" : "created";
    },

    async readClaims() {
      const examination = readBounded(claimsFile, 1024 * 1024);
      if (examination.kind === "absent") return null;
      if (examination.bytes === null) throw new Error("claims.json is not a plain file of a reasonable size");
      return decoder.decode(examination.bytes);
    },

    async prepareStore(slug) {
      // storePaths throws on a slug that is not valid: no path is built from one.
      const { folder, files } = storePaths(slug, storeRoot);
      const previous = join(storePrevious, slug);
      let created = false;
      for (const path of [storeRoot, folder, files]) {
        let stat: Stats | null = null;
        try {
          stat = lstatSync(path);
        } catch (error) {
          if (code(error) !== "ENOENT") throw error;
        }
        if (stat !== null && (stat.isSymbolicLink() || !stat.isDirectory())) return { kind: "refused", path };
        if (stat === null) {
          // A slug removed and created again must not find its predecessor's
          // previous versions to restore.
          if (path === folder) {
            rmSync(previous, { recursive: true, force: true });
            created = true;
          }
          mkdirSync(path, { mode: STORE_FOLDER_MODE });
        }
        // Changed through a descriptor opened without following a link: a
        // link laid between the reading above and here is never followed.
        let fd: number;
        try {
          fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        } catch (error) {
          if (code(error) === "ELOOP" || code(error) === "ENOTDIR") return { kind: "refused", path };
          throw error;
        }
        try {
          if (!fstatSync(fd).isDirectory()) return { kind: "refused", path };
          // Root's on the machine; on the workstation, nothing is handed over.
          if (config.deployAccount !== null) fchownSync(fd, 0, 0);
          fchmodSync(fd, STORE_FOLDER_MODE);
        } finally {
          closeSync(fd);
        }
      }
      return { kind: "ready", created };
    },

    async removeStore(slug) {
      const { folder, files } = storePaths(slug, storeRoot);
      // rmdir alone: a folder that holds anything, a file the steward wrote
      // since, stays.
      for (const path of [files, folder]) {
        try {
          rmdirSync(path);
        } catch (error) {
          if (code(error) === "ENOTEMPTY" || code(error) === "EEXIST") return false;
          if (code(error) !== "ENOENT") throw error;
        }
      }
      return true;
    },

    async stage(slug) {
      const staging = join(root(slug), STAGING);
      removeStaged(staging);
      mkdirSync(staging, { mode: 0o755 });
      const owner = projectIds(slug);
      if (owner !== null) chownSync(staging, owner.uid, owner.gid);
      return staging;
    },

    async extract(slug, deployment, staging) {
      if (!DEPLOYMENT_ID_SHAPE.test(deployment)) return { ok: false, reason: "not a deployment id" };
      const folder = join(config.spoolFolder, deployment);
      try {
        const stat = lstatSync(folder);
        if (stat.isSymbolicLink() || !stat.isDirectory()) return { ok: false, reason: "the staged archive's folder is not a plain directory" };
      } catch {
        return { ok: false, reason: "the archive is not in the dashboard's spool any more: deploy again" };
      }
      let fd: number;
      try {
        fd = openSync(join(folder, BUNDLE_NAME), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      } catch {
        return { ok: false, reason: "the archive is not in the dashboard's spool any more: deploy again" };
      }
      try {
        // Whatever path led here, the file read is the dashboard's own: a
        // regular file, one link, of the dashboard's account. Nothing root
        // alone could read passes to the project's account.
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BUNDLE_BYTES) return { ok: false, reason: "the staged archive is not a plain file of a reasonable size" };
        if (config.dashboardAccount !== null) {
          const dashboard = account(config.dashboardAccount);
          if (dashboard === null || stat.uid !== dashboard.uid) return { ok: false, reason: "the staged archive does not belong to the dashboard" };
        }
        const ran = await config.commands.asProject({
          slug,
          purpose: "extract",
          command: [...config.extractor, "--extract", staging],
          stdin: fd,
          binds: [{ source: staging, target: staging }],
          workingDirectory: null,
          network: "none",
          timeoutS: 300,
          memory: "256M",
        });
        // The extraction is over and its unit collected: the staging
        // directory goes back to root, so that the names in it, `app` and
        // `public`, are no longer the project's account's to swap for a link
        // before `install` binds one and `place` moves both (see handOver).
        if (projectIds(slug) !== null) {
          lchownSync(staging, process.getuid!(), process.getgid!());
          chmodSync(staging, 0o755);
        }
        const last = ran.output.trim().split("\n").filter((line) => line.startsWith("{")).pop();
        let outcome: ExtractOutcome | null = null;
        try {
          outcome = last === undefined ? null : (JSON.parse(last) as ExtractOutcome);
        } catch {
          outcome = null;
        }
        if (outcome === null || typeof outcome.ok !== "boolean") {
          return { ok: false, reason: `the extraction gave no verdict (exit ${ran.code}): the owner must read journalctl -u sitesolide-installer@${slug}` };
        }
        if (outcome.ok && ran.code !== 0) return { ok: false, reason: `the extraction exited ${ran.code}` };
        return outcome;
      } finally {
        closeSync(fd);
      }
    },

    async restored(slug, staging) {
      // Root's from the restore that laid it, and the staging directory root's
      // again before anything enters it: no name in either is the project's to swap.
      lchownSync(staging, process.getuid!(), process.getgid!());
      chmodSync(staging, 0o755);
      const source = join(config.sitesDir, RESTORED_NAME, slug);
      const found: Part[] = [];
      for (const part of ["app", "public"] as const) {
        if (!isPlainDirectory(join(source, part))) continue;
        renameSync(join(source, part), join(staging, part));
        found.push(part);
      }
      const owner = projectIds(slug);
      if (owner !== null && found.includes("app")) handOver(join(staging, "app"), owner.uid, owner.gid);
      return found;
    },

    async hasFiles(staging, part) {
      const folder = join(staging, part);
      if (!isPlainDirectory(folder)) return false;
      let found = false;
      try {
        walk(folder, (path) => {
          if (!found && lstatSync(path).isFile()) found = true;
        });
      } catch {
        // Past MAX_TREE_ENTRIES, or a name gone meanwhile: what was found stands.
      }
      return found;
    },

    async fingerprint(slug, staging, origins) {
      const folder = join(staging, "public");
      // The project's account renames there: a link would send it elsewhere,
      // the extraction never lays one and this refuses one all the same.
      if (!isPlainDirectory(folder)) return { ok: false, reason: "the staged public/ is not a plain directory" };
      // The project's account owns public/ and what the extraction wrote in
      // it, which is all it renames and rewrites; the staging directory
      // itself stays root's, so that the names `app` and `public` are never
      // its to swap for a link before `place` moves them.
      const ran = await config.commands.asProject({
        slug,
        purpose: "fingerprint",
        command: [...config.extractor, "--fingerprint", folder],
        stdin: new TextEncoder().encode(JSON.stringify({ origins })),
        binds: [{ source: staging, target: staging }],
        workingDirectory: null,
        network: "none",
        timeoutS: 300,
        memory: "256M",
      });
      const last = ran.output.trim().split("\n").filter((line) => line.startsWith("{")).pop();
      let outcome: FingerprintOutcome | null = null;
      try {
        outcome = last === undefined ? null : (JSON.parse(last) as FingerprintOutcome);
      } catch {
        outcome = null;
      }
      if (outcome === null || typeof outcome.ok !== "boolean") {
        return { ok: false, reason: `the fingerprinting gave no verdict (exit ${ran.code}): the owner must read journalctl -u sitesolide-installer@${slug}` };
      }
      if (outcome.ok && ran.code !== 0) return { ok: false, reason: `the fingerprinting exited ${ran.code}` };
      return outcome;
    },

    async storage(slug, staging, name): Promise<StorageOutcome> {
      if (!isStorageName(name)) return { ok: false, reason: "not a storage folder's name" };
      // The listing is the project's account's file: read once, within a
      // bound, without following a link, and judged whole before anything.
      const listing = join(staging, STORAGE_LISTING);
      if (!existsSync(listing)) {
        return { ok: false, reason: `the archive carries no ${STORAGE_LISTING}, the listing of the storage folder: deploy with the sitesolide CLI of this release, which writes it` };
      }
      const examination = readBounded(listing, MAX_STORAGE_LISTING_BYTES);
      if (examination.kind !== "present" || examination.bytes === null) return { ok: false, reason: `${STORAGE_LISTING} is not a plain file of a reasonable size` };
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(examination.bytes);
      } catch {
        return { ok: false, reason: `${STORAGE_LISTING} is not UTF-8` };
      }
      const parsed = parseListing(text);
      if ("error" in parsed) return { ok: false, reason: `${STORAGE_LISTING}: ${parsed.error}` };
      const files = parsed.files;

      const staged = join(staging, "public");
      // An archive that brings nothing but the listing has no public/: made
      // here, in the staging directory, which is root's, as `place` does.
      if (!existsSync(staged)) mkdirSync(staged, { mode: 0o755 });
      if (!isPlainDirectory(staged)) return { ok: false, reason: "the staged public/ is not a plain directory" };
      // From here on the staged public/ is the deployment account's: the
      // project's account can no longer add, swap or rename anything in the
      // tree root is about to read and link into. `place` hands it over
      // again, which then changes nothing.
      const deploy = deployIds();
      const own = (path: string) => {
        if (deploy !== null) lchownSync(path, deploy.uid, deploy.gid);
      };
      if (deploy !== null) handOver(staged, deploy.uid, deploy.gid);
      const folder = join(staged, name);
      if (!existsSync(folder)) {
        mkdirSync(folder, { mode: 0o755 });
        own(folder);
      }
      if (!isPlainDirectory(folder)) return { ok: false, reason: `the staged public/${name} is not a plain directory` };

      try {
        // What the archive brought: every file listed, of the size and the
        // content the listing gives.
        const wanted = new Map(files.map((file) => [file.path, file]));
        const brought = new Set<string>();
        walk(folder, (path) => {
          const stat = lstatSync(path);
          if (stat.isDirectory()) return;
          const relative = path.slice(folder.length + 1);
          if (!stat.isFile()) throw new StorageRefusal(`${name}/${relative} is not a regular file`);
          if (relative === STORAGE_INDEX) throw new StorageRefusal(`${name}/${STORAGE_INDEX} is the machine's own index: remove it from the folder`);
          if (!wanted.has(relative)) throw new StorageRefusal(`${name}/${relative} is in the archive and not in ${STORAGE_LISTING}`);
          brought.add(relative);
        });
        for (const relative of brought) {
          const file = wanted.get(relative)!;
          if (digest(join(folder, relative), file.size) !== file.sha256) {
            throw new StorageRefusal(`${name}/${relative} arrived with another content than ${STORAGE_LISTING} gives: deploy again`);
          }
        }

        // The others: linked from the folder in service, when its index,
        // written by an earlier deployment, gives them the same content.
        const served = join(root(slug), "public", name);
        const held = new Map<string, StoredFile>();
        if (isPlainDirectory(join(root(slug), "public")) && isPlainDirectory(served)) {
          for (const file of readIndex(join(served, STORAGE_INDEX)) ?? []) held.set(file.path, file);
        }
        const missing: string[] = [];
        let kept = 0;
        for (const file of files) {
          if (brought.has(file.path)) continue;
          const there = held.get(file.path);
          const source = there !== undefined && there.size === file.size && there.sha256 === file.sha256 ? servedFile(served, file.path, file.size) : null;
          if (source === null) {
            missing.push(file.path);
            continue;
          }
          const parts = file.path.split("/");
          let parent = folder;
          for (const part of parts.slice(0, -1)) {
            parent = join(parent, part);
            if (!existsSync(parent)) {
              mkdirSync(parent, { mode: 0o755 });
              own(parent);
            } else if (!isPlainDirectory(parent)) throw new StorageRefusal(`${name}/${file.path} sits under a file`);
          }
          const destination = join(folder, file.path);
          try {
            // A second name for the same file: nothing is copied, and the
            // folder in service keeps its own until it is set aside.
            linkSync(source, destination);
          } catch (error) {
            if (!["EXDEV", "EPERM", "EMLINK", "ENOTSUP"].includes(code(error) ?? "")) throw error;
            copyFileSync(source, destination, constants.COPYFILE_EXCL);
            const stat = lstatSync(source);
            utimesSync(destination, stat.atime, stat.mtime);
            chmodSync(destination, 0o644);
            own(destination);
          }
          kept++;
        }
        if (missing.length > 0) {
          const shown = missing.slice(0, 5).join(", ");
          return {
            ok: false,
            reason: `${missing.length} file(s) of ${STORAGE_LISTING} are neither in the archive nor on the machine (${shown}${missing.length > 5 ? ", ..." : ""}): deploy again, the CLI sends what the machine lacks`,
          };
        }

        // The index, beside the files it describes: swapped in with them.
        // The deployment account's alone, 0600: root reads it, for the next
        // plan and the next deployment, and Caddy, which runs as neither,
        // answers 403 for it rather than listing a folder's every file.
        const fd = openSync(join(folder, STORAGE_INDEX), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, STORAGE_INDEX_MODE);
        try {
          writeFileSync(fd, listingText(files));
          fchmodSync(fd, STORAGE_INDEX_MODE);
          if (deploy !== null) fchownSync(fd, deploy.uid, deploy.gid);
        } finally {
          closeSync(fd);
        }
        return { ok: true, files: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0), sent: brought.size, kept };
      } catch (error) {
        if (error instanceof StorageRefusal) return { ok: false, reason: error.message };
        throw error;
      }
    },

    async install(slug, staging, command, network: InstallNetwork) {
      const app = join(staging, "app");
      if (!existsSync(app)) mkdirSync(app, { mode: 0o755 });
      // Bound into the unit below: a link there would mount whatever it
      // names, another project's folder for one, where the install reads it.
      if (!isPlainDirectory(app)) throw new Error("the staged app/ is not a plain directory");
      const target = join(root(slug), "app");
      const timeoutS = 900;
      if (network === "public") {
        // A resolver the deny lines cut off fails every name, with a message
        // that sends one hunting a DNS outage: said before, not after.
        const resolvers = readText(config.resolvConf ?? "/etc/resolv.conf");
        const unreachable = resolvers === null ? [] : unreachableResolvers(resolvers);
        if (unreachable.length > 0) {
          config.log(`   warning: /etc/resolv.conf names ${unreachable.join(", ")}, which an install cannot reach: see docs/upgrading.md`);
        }
      }
      // Through the proxy, the registries open for the account while the
      // marker is there: root's, 0644, in the project's folder, which neither
      // the install nor the service can write. Its deadline closes it should
      // this process die before taking it away.
      const marker = join(root(slug), INSTALL_MARKER);
      if (network === "proxy") {
        // Created afresh, never through a link: a name left there is removed
        // first, and O_EXCL refuses whatever takes its place meanwhile.
        rmSync(marker, { force: true });
        const fd = openSync(marker, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
        try {
          fchmodSync(fd, 0o644);
          writeFileSync(fd, installMarkerText(now() + Math.min((timeoutS + 60) * 1000, INSTALL_MARKER_MAX_MS)));
        } finally {
          closeSync(fd);
        }
      }
      try {
        // The command on the shell's standard input, never in its arguments:
        // systemd expands `$VAR` and `%` specifiers in a unit's command line, and
        // the manifest's text must reach `sh` exactly as it was written.
        return await config.commands.asProject({
          slug,
          purpose: "install",
          command: ["/bin/sh", "-s"],
          stdin: encoder.encode(`${command}\n`),
          binds: [{ source: app, target }],
          workingDirectory: target,
          network,
          timeoutS,
          memory: "1G",
        });
      } finally {
        if (network === "proxy") rmSync(marker, { force: true });
      }
    },

    async place(slug, staging, parts) {
      const base = root(slug);
      const deploy = deployIds();
      for (const part of parts) {
        const staged = join(staging, part);
        if (!existsSync(staged)) mkdirSync(staged, { mode: 0o755 });
        // Moved into place below under the name Caddy serves and the unit
        // binds: a link here would serve, and hand over, what it points at.
        if (!isPlainDirectory(staged)) throw new Error(`the staged ${part}/ is not a plain directory`);
        // Handed to the deployment account, links included and never
        // followed: the service must not be able to rewrite its own code.
        if (deploy !== null) handOver(staged, deploy.uid, deploy.gid);
        chmodSync(staged, 0o755);
      }
      for (const part of parts) {
        const final = join(base, part);
        const aside = join(base, `${ASIDE}${part}`);
        rmSync(aside, { recursive: true, force: true });
        // A rename each way: Caddy serves the new public/ from one instant to
        // the next, and the running service keeps the app/ it was started on
        // until its restart, its bind mount following the directory.
        if (existsSync(final)) renameSync(final, aside);
        renameSync(join(staging, part), final);
      }
    },

    async cleanUp(slug) {
      const base = root(slug);
      removeStaged(join(base, STAGING));
      for (const name of [`${ASIDE}app`, `${ASIDE}public`]) rmSync(join(base, name), { recursive: true, force: true });
    },

    async removeTree(slug) {
      const base = root(slug);
      // A manifest is the one thing this deployment never laid before it
      // stopped: one there was deposited by somebody else since.
      if (existsSync(join(base, "sitesolide.json"))) return false;
      // Links inside are removed, never followed.
      rmSync(base, { recursive: true, force: true });
      return true;
    },

    async removeAccount(slug) {
      if (!isValidSlug(slug)) throw new Error("invalid slug");
      return config.commands.userdel(systemUser(slug));
    },

    async depositManifest(slug, text) {
      const deploy = deployIds();
      const ids = deploy ?? { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
      await config.machine.writeManifest(slug, text, { uid: ids.uid, gid: ids.gid, mode: 0o644 });
      // The leftovers bin/sitesolide.ts removes on every deposit, for the
      // reasons depositManifest gives there.
      for (const leftover of [join(root(slug), "site.json"), join(root(slug), "app", "sitesolide.json")]) {
        try {
          unlinkSync(leftover);
        } catch (error) {
          if (code(error) !== "ENOENT") throw error;
        }
      }
    },

    async installUnit(unit, text) {
      writeAtomically(config.unitsFolder, unitFileName(unit), encoder.encode(text), { owner: null, mode: 0o644 });
    },

    async removeUnits(units) {
      // The timers first, as removeUnitsCommand of bin/cli/services.ts
      // orders them: none starts its service between that service's stop and
      // its removal.
      const ordered = [...units.filter(isTimerUnit), ...units.filter((unit) => !isTimerUnit(unit))];
      await config.commands.systemctl(["disable", "--now", ...ordered.map(unitArgument)], 60_000);
      for (const unit of ordered) rmSync(join(config.unitsFolder, unitFileName(unit)), { force: true });
      await config.commands.systemctl(["daemon-reload"], 60_000);
      // A failed unit stays in systemd's memory once its file is gone, a
      // scheduled service after a run that failed among them: cleared, as
      // removeUnitsCommand clears it.
      await config.commands.systemctl(["reset-failed", ...ordered.map(unitArgument)], 60_000);
    },

    async enable(slug) {
      const reload = await config.commands.systemctl(["daemon-reload"], 60_000);
      if (reload.code !== 0) throw new Error("systemctl daemon-reload failed");
      const enabled = await config.commands.systemctl(["enable", slug], 60_000);
      if (enabled.code !== 0) throw new Error(`systemctl enable ${slug} failed`);
    },

    async restart(units) {
      // A release that crash-looped past the start limit leaves its unit
      // refusing any start, this restart included, until it is reset. A unit
      // that is not failed is left as it is, so the answer does not matter.
      await config.commands.systemctl(["reset-failed", ...units], 10_000);
      const restarted = await config.commands.systemctl(["restart", ...units], 120_000);
      if (restarted.code !== 0) return restarted;
      return config.commands.systemctl(["is-active", ...units], 10_000);
    },

    loopback: {
      async state() {
        const table = await config.commands.nft(["list", "table", "inet", LOOPBACK_TABLE], 10_000);
        if (table.code === 127) return "unreadable";
        if (table.code !== 0) return "none";
        const set = await config.commands.nft(["list", "set", "inet", LOOPBACK_TABLE, PROJECT_PORTS_SET], 10_000);
        return set.code === 0 ? "set" : "table";
      },
      async pairs() {
        const listed = await config.commands.nft(["list", "set", "inet", LOOPBACK_TABLE, PROJECT_PORTS_SET], 10_000);
        return listed.code === 0 ? readCurrentPairs(`${listed.output}\n${MARKER_DONE}\n`) : null;
      },
      async filePresent() {
        return existsSync(config.projectPortsFile);
      },
      async uids(slugs) {
        const uids = new Map<string, number>();
        for (const slug of slugs) {
          const ids = account(systemUser(slug));
          if (ids === null) return null;
          uids.set(slug, ids.uid);
        }
        return uids;
      },
      async write(content, apply) {
        const staging = `${config.projectPortsFile}.new`;
        writeFileSync(staging, content, { mode: 0o644 });
        if (apply) {
          for (const arguments_ of [["-c", "-f", staging], ["-f", staging]]) {
            const ran = await config.commands.nft(arguments_, 10_000);
            if (ran.code !== 0) {
              rmSync(staging, { force: true });
              return ran;
            }
          }
        }
        renameSync(staging, config.projectPortsFile);
        return { code: 0, output: "" };
      },
    },
  };
}
