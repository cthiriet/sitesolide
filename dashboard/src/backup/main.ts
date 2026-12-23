/**
 * The backup component's modes, one file for all of them, built by
 * bin/deploy-backup.sh into /usr/local/lib/sitesolide/backup.js:
 *
 *   backup.js run                     the timer's run, as root
 *   backup.js restore <unit name>     a restore, as root, from its template unit
 *   backup.js after-restore <unit>    its ExecStopPost: a restore cut short never leaves a site stopped
 *   backup.js copy <data> ...         as a project, the archive on stdout
 *   backup.js extract <folder> ...    as a project, the archive on stdin
 *   backup.js measure <data>          as a project, what its data weighs
 *   backup.js download <folder> <s>   as a dynamic user, a snapshot of the bucket's repository on stdout
 *   backup.js hook <dir> <ms> <cmd>   as a project, a service's backup command
 *   backup.js discard <dir>           as a project, what the backup commands left, removed
 *   backup.js list <folder>           what `sitesolide backups` prints, read-only
 *   backup.js rebuild                 `sitesolide restore` on the machine, as root: its request on stdin, its events on stdout
 *   backup.js features                what this build does that an older one did not
 *
 * `dashboard/backup.ts` does nothing but call `main`: the body lives here, so
 * that typing and the tests cover it.
 *
 * The exit code of `restore` does not carry the verdict, like the gatekeeper's:
 * the result file does, and a refused restore is not a failed unit.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isBackupFolder, type Listing, type ListedSnapshot } from "../../borrowed/backups";
import { BIND_LINES_FEATURE } from "../../borrowed/unit";
import { copyMain, discardMain, downloadMain, extractMain, hookMain, measureMain } from "./child";
import { configFrom, pathsFrom, STATE_FOLDER, type Environment } from "./config";
import { DATABASE_NAME, openForReading, readSnapshots } from "./database";
import { readRestoreLaunch } from "./request";
import { MAX_REBUILD_REQUEST_BYTES, PLACES, readRebuildRequest, rebuild, type RebuildEvent } from "./rebuild";
import { afterRestore, restore, type Command } from "./restore";
import { runBackups } from "./run";
import { readGroup } from "../secrets/system";
import { STATUS_NAME, readStatus, writeStatus } from "./status";

/** systemctl as an array of arguments, never a shell line, and bounded in time. */
function realSystemctl(path: string): (args: string[], timeoutMs: number) => Promise<Command> {
  return async (args, timeoutMs) => {
    const child = Bun.spawn([path, ...args], { stdin: "ignore", stdout: "pipe", stderr: "inherit", timeout: timeoutMs, killSignal: "SIGKILL" });
    const [output, code] = await Promise.all([child.stdout.text(), child.exited]);
    return { code, output };
  };
}

function readOptional(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * A folder's snapshots, in the server's repository and the bucket's as the
 * last run listed them, newest first, and its line of the last run. Reads
 * only: the database is opened read-only, and not created if it is missing;
 * restic is not run, its listing is the index the run wrote.
 */
export function listing(env: Environment, folder: string): Listing {
  const config = configFrom(env, { bun: process.execPath, script: Bun.main });
  const byName = new Map<string, ListedSnapshot>();
  const db = openForReading(join(config.stateFolder, DATABASE_NAME));
  const read = (store: "local" | "offsite") => (db === null ? [] : readSnapshots(db, store, folder));
  try {
    for (const row of read("local")) {
      byName.set(row.name, { name: row.name, takenAt: row.takenAt, kind: row.kind, bytes: row.bytes, added: row.added, local: true, offsite: false });
    }
    for (const row of read("offsite")) {
      const known = byName.get(row.name);
      if (known !== undefined) {
        known.offsite = true;
        continue;
      }
      byName.set(row.name, { name: row.name, takenAt: row.takenAt, kind: row.kind, bytes: row.bytes, added: row.added, local: false, offsite: true });
    }
  } finally {
    db?.close();
  }
  const status = readStatus(readOptional(join(config.stateFolder, STATUS_NAME)));
  const mine = status?.projects[folder];
  const lastRun = status === null || mine === undefined ? null : { startedAt: status.startedAt, finishedAt: status.finishedAt, ...mine };
  return { folder, snapshots: [...byName.values()].sort((a, b) => b.takenAt - a.takenAt), lastRun };
}

/** The variables of a file `KEY=value`, one a line, as the installer's and Caddy's are written. */
function settingsOf(path: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const line of (readOptional(path) ?? "").split("\n")) {
    const parts = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (parts !== null) found[parts[1]!] = parts[2]!.replace(/^(['"])(.*)\1$/, "$2");
  }
  return found;
}

/**
 * Run over the owner's SSH, with sudo, not by a unit: it installs accounts,
 * secrets and services, which no unit of the backups may. The ssh connection
 * may drop: it goes on, and the same command takes over from what it did.
 */
async function rebuildMain(env: Environment): Promise<number> {
  const emit = (event: RebuildEvent) => {
    try {
      process.stdout.write(`${JSON.stringify(event)}\n`);
    } catch {
      // Nobody listens any more.
    }
  };
  process.on("SIGHUP", () => undefined);
  process.stdout.on("error", () => undefined);
  if (process.getuid?.() !== 0) {
    emit({ type: "refused", message: "it needs root: sudo" });
    return 2;
  }
  const text = await Bun.stdin.text();
  const request = text.length > MAX_REBUILD_REQUEST_BYTES ? null : readRebuildRequest(text);
  if (request === null) {
    emit({ type: "refused", message: "the request does not read: the CLI and this server are not of the same release, run sitesolide upgrade" });
    return 2;
  }
  const machine = { ...settingsOf("/etc/caddy/sitesolide.env"), ...settingsOf("/etc/sitesolide-installer.env") };
  // Neither the machine's own bucket nor any variable of the caller's: root's paths are the production ones.
  const config = configFrom({ SITESOLIDE_ZONE: machine.SITESOLIDE_ZONE, SITESOLIDE_CONTACT: machine.SITESOLIDE_CONTACT }, { bun: process.execPath, script: Bun.main });
  const deployAccount = machine.DEPLOY_ACCOUNT ?? "";
  if (deployAccount === "") {
    emit({ type: "refused", message: "/etc/sitesolide-installer.env names no deployment account: run sitesolide setup first" });
    return 2;
  }
  const caddyGroup = readGroup(readFileSync("/etc/group", "utf8"), "caddy");
  if (caddyGroup === null) {
    emit({ type: "refused", message: "the group caddy is missing: run sitesolide setup first" });
    return 2;
  }
  process.umask(0o077);
  const run = async (command: string[]): Promise<Command> => {
    const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 120_000 });
    const [out, error, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
    return { code, output: `${out}${error}` };
  };
  const ok = await rebuild(
    {
      config,
      places: PLACES,
      deployAccount,
      caddyGroup,
      now: Date.now,
      // Said on standard error, for whoever looks into a failure: the events are for the CLI.
      log: (line) => console.error(line),
      emit,
      systemctl: realSystemctl(config.systemctl),
      sync: () => run(["/usr/bin/sync"]),
      useradd: (account) => run(["/usr/sbin/useradd", "--system", "--no-create-home", "--shell", "/usr/sbin/nologin", account]),
    },
    request,
  );
  return ok ? 0 : 1;
}

export async function main(argv: string[], env: Environment): Promise<number> {
  const [mode, ...args] = argv;
  const log = (line: string) => console.log(line);
  switch (mode) {
    case "copy":
      return copyMain(args, env);
    case "extract":
      return extractMain(args, env);
    case "measure":
      return measureMain(args, env);
    case "download":
      return downloadMain(args, env);
    case "hook":
      return hookMain(args, env);
    case "discard":
      return discardMain(args, env);
    case "features":
      // What a machine is searched for before it opens the second block of
      // the services' ports (secondBlockStateCommand in bin/cli/services.ts).
      console.log(BIND_LINES_FEATURE);
      return 0;
    case "list": {
      const folder = args[0];
      if (args.length !== 1 || !isBackupFolder(folder)) {
        console.error("usage: backup.js list <folder>");
        return 2;
      }
      console.log(JSON.stringify(listing(env, folder)));
      return 0;
    }
    case "run": {
      let config;
      try {
        config = configFrom(env, { bun: process.execPath, script: Bun.main });
      } catch (error) {
        // A setting at fault, from the file the dashboard edits for one: the
        // run says so where the monitor looks, rather than dying in silence.
        const at = new Date().toISOString();
        const reason = (error as Error).message;
        console.error(`backup: the run did not start: ${reason}`);
        try {
          // The contract's shape and nothing more: the reason is in the journal.
          // In the component's own folder under systemd, never one that file names.
          writeStatus(pathsFrom(env).BACKUP_STATE_FOLDER ?? STATE_FOLDER, { startedAt: at, finishedAt: at, ok: false, projects: {} });
        } catch (failure) {
          console.error(`backup: the status file could not be written: ${(failure as Error).message}`);
        }
        return 1;
      }
      const status = await runBackups({ config, now: Date.now, log });
      return status.ok ? 0 : 1;
    }
    case "restore": {
      const launch = readRestoreLaunch(args);
      if (!launch.ok) {
        console.error(`restore: refused to start: ${launch.reason} (got ${JSON.stringify((args[0] ?? "").slice(0, 80))})`);
        return 2;
      }
      const config = configFrom(env, { bun: process.execPath, script: Bun.main });
      await restore({ config, now: Date.now, log, systemctl: realSystemctl(config.systemctl) }, launch.folder);
      return 0;
    }
    case "rebuild":
      return rebuildMain(env);
    case "after-restore": {
      const launch = readRestoreLaunch(args);
      if (!launch.ok) {
        console.error(`after-restore: refused: ${launch.reason}`);
        return 2;
      }
      const config = configFrom(env, { bun: process.execPath, script: Bun.main });
      await afterRestore({ config, now: Date.now, log, systemctl: realSystemctl(config.systemctl) }, launch.folder);
      return 0;
    }
    default:
      console.error("usage: backup.js run | restore <unit> | after-restore <unit> | rebuild | list <folder> | features | copy | extract | measure | download | hook | discard");
      return 2;
  }
}
