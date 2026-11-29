/**
 * The steward's inputs and outputs for the control API, and nothing else: the
 * team registry, the request it leaves for the installer, the installer's
 * results, the journal of a project, and what a removed project left under
 * its name. An interface, so that the tests mount the steward's control
 * routes on a throwaway tree with a simulated `systemctl`.
 *
 * Kept apart from src/secrets/system.ts, whose interface the secrets routes
 * own; the two careful primitives, the bounded read and the atomic write, are
 * borrowed from there rather than written a second time.
 *
 * Every file here is root's: the registry and the requests live in the
 * steward's own state directory, 0700, and the installer's results in its
 * runtime directory, 0700. Nothing is written where the dashboard could have
 * laid a link. The backups' index is only read, through the reader the
 * steward's pages already use, with its checks, and a project's store of
 * secrets is only looked at: whether its folder is there, never what it
 * holds.
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { MAX_STORAGE_LISTING_BYTES, parseListing, STORAGE_INDEX, STORAGE_INDEX_MODE, type StoredFile } from "../../borrowed/storage";
import { join } from "node:path";
import { readBounded, writeAtomically, type Command, type Examination } from "../secrets/system";
import { DEPLOYMENT_ID_SHAPE, INSTALLER_TEMPLATE, LIFECYCLE_FOLDER, LIFECYCLE_TEMPLATE, lifecycleResultName, RENAME_TEMPLATE, RENAMES_FOLDER, renameResultName } from "./protocol";
import { CLAIMS_NAME } from "./claims";
import type { Leftovers } from "./policy";
import { isStorageName, isValidSlug } from "../../borrowed/manifest";
import { storePaths, STORE_ROOT } from "../../borrowed/store";
import type { BackupReader } from "../backup/reader";

export type ControlSystemConfig = {
  /** /var/lib/sitesolide-steward */
  stateFolder: string;
  /** /srv/sites */
  sitesDir: string;
  /** /etc/systemd/system, where the installer's template must be. */
  unitsFolder: string;
  /** /run/sitesolide-installer */
  installerFolder: string;
  /** /usr/bin/systemctl */
  systemctl: string;
  /** /usr/bin/journalctl */
  journalctl: string;
  /**
   * The backups' index, as the steward reads it for its own pages
   * (dashboard/steward.ts): what a removed project left under its name,
   * which a token may not create (`leftovers`). Null where that component is
   * not part of this steward, the tests that need none; the machine's steward
   * always carries it, read as absent while the component is not installed.
   */
  backups: BackupReader | null;
  /** /etc/sitesolide/projects, the stores of secrets: `STORE_ROOT` when absent. */
  storeRoot?: string;
};

export type ControlSystem = {
  now: () => number;
  /** The registry's text, null when the file does not exist. Throws when it is there but unreadable. */
  readTeam: () => Promise<string | null>;
  writeTeam: (text: string) => Promise<void>;
  /** `installs/<slug>.json`, read by the installer when it starts. */
  writeRequest: (slug: string, text: string) => Promise<void>;
  /** What tokens did to names the machine did not carry (claims.ts), null when there is no file. Throws when it is there but unreadable. */
  readClaims: () => Promise<string | null>;
  writeClaims: (text: string) => Promise<void>;
  /** Does the machine carry `/srv/sites/<slug>`? */
  projectExists: (slug: string) => Promise<boolean>;
  /** The deposited manifest's text, null when there is none. */
  readManifest: (slug: string) => Promise<string | null>;
  /**
   * What the machine keeps under this name whether or not it carries the
   * project: snapshots in the backups' index, and whether its store's folder
   * is there, whoever laid it: the steward clears `store` for the token that
   * holds the name. Throws when the index is there and does not read: what
   * cannot be read is never taken for nothing left (src/control/policy.ts,
   * `leftoversReason`).
   */
  leftovers: (slug: string) => Promise<Leftovers>;
  /** Is `/etc/sitesolide/projects/<slug>` there, a link or anything else included? Never what it holds. Throws when that cannot be told. */
  storeExists: (slug: string) => Promise<boolean>;
  /** Is the installer's template in place? Without it, nothing can start. */
  installerInstalled: () => Promise<boolean>;
  readResult: (deployment: string) => Promise<Examination>;
  /** Every deposited manifest, by folder, those that read. */
  readManifests: () => Promise<Map<string, string>>;
  /**
   * The index of a project's storage folder in service, as the installer
   * wrote it beside the files (borrowed/storage.ts): what a deployment need
   * not send again. Empty when there is none, or none that reads.
   */
  readStorageIndex: (slug: string, name: string) => Promise<StoredFile[]>;
  /** `renames/<slug>.json`, read by the rename run when it starts. */
  writeRenameRequest: (slug: string, text: string) => Promise<void>;
  /** Is the rename's template in place? Before the release that brought it, it is not. */
  renameInstalled: () => Promise<boolean>;
  /** The rename run's result for this slug, `rename-<slug>.json`. */
  readRenameResult: (slug: string) => Promise<Examination>;
  /** `lifecycle/<slug>.json`, read by the run that turns a project off, on, or removes it. */
  writeLifecycleRequest: (slug: string, text: string) => Promise<void>;
  /** Is that run's template in place? */
  lifecycleInstalled: () => Promise<boolean>;
  /** Its result for this slug, `lifecycle-<slug>.json`. */
  readLifecycleResult: (slug: string) => Promise<Examination>;
  systemctl: (arguments_: string[], timeoutMs: number) => Promise<Command>;
  /** `journalctl` for these units, its standard output as it is. */
  journal: (units: string[], lines: number, cursor: string | null, timeoutMs: number) => Promise<Command>;
};

/** A registry, a request, a result: none of them has a reason to be bigger. */
export const MAX_CONTROL_FILE_BYTES = 1024 * 1024;
const MAX_MANIFEST = 256 * 1024;

/** The token registry's file: it keeps the name it has on the machine. */
const TEAM_NAME = "team.json";

const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();
const ROOT_ONLY = { owner: null, mode: 0o600 };

/** Spawns a command with an array of arguments, bounded in time, standard error dropped. */
async function run(command: string[], timeoutMs: number): Promise<Command> {
  const process = Bun.spawn(command, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    env: { PATH: "/usr/bin:/bin", SYSTEMD_COLORS: "0", SYSTEMD_PAGER: "" },
  });
  const [output, code] = await Promise.all([process.stdout.text(), process.exited]);
  return { code, output };
}

export function createControlSystem(config: ControlSystemConfig): ControlSystem {
  const requests = join(config.stateFolder, "installs");
  const storeRoot = config.storeRoot ?? STORE_ROOT;

  /** A file of the steward's state folder, null when there is none; throws when it is there but cannot be read whole. */
  function readState(name: string): string | null {
    const examination = readBounded(join(config.stateFolder, name), MAX_CONTROL_FILE_BYTES);
    if (examination.kind === "absent") return null;
    if (examination.bytes === null) throw new Error(`${name} is not a plain file of a reasonable size`);
    return decoder.decode(examination.bytes);
  }

  function writeState(name: string, text: string): void {
    mkdirSync(config.stateFolder, { recursive: true, mode: 0o700 });
    writeAtomically(config.stateFolder, name, encoder.encode(text), ROOT_ONLY);
  }

  /** Throws on anything but a folder that is there or one that is not: what cannot be read is never taken for nothing. */
  function storeExists(slug: string): boolean {
    if (!isValidSlug(slug)) throw new Error("not a slug");
    try {
      // A link counts as present: it is not a store a token may take.
      lstatSync(storePaths(slug, storeRoot).folder);
      return true;
    } catch (e) {
      if ((e as { code?: unknown } | null)?.code === "ENOENT") return false;
      throw new Error("the stores' folder does not read");
    }
  }

  return {
    now: () => Date.now(),

    readTeam: async () => readState(TEAM_NAME),
    writeTeam: async (text) => writeState(TEAM_NAME, text),
    readClaims: async () => readState(CLAIMS_NAME),
    writeClaims: async (text) => writeState(CLAIMS_NAME, text),

    async writeRequest(slug, text) {
      if (!isValidSlug(slug)) throw new Error("not a slug");
      mkdirSync(requests, { recursive: true, mode: 0o700 });
      writeAtomically(requests, `${slug}.json`, encoder.encode(text), ROOT_ONLY);
    },

    async projectExists(slug) {
      if (!isValidSlug(slug)) return false;
      try {
        // A link in /srv/sites counts as present: it is not a slug a token may take.
        lstatSync(join(config.sitesDir, slug));
        return true;
      } catch {
        return false;
      }
    },

    async readManifest(slug) {
      if (!isValidSlug(slug)) return null;
      const examination = readBounded(join(config.sitesDir, slug, "sitesolide.json"), MAX_MANIFEST);
      if (examination.kind === "absent" || examination.bytes === null) return null;
      try {
        return decoder.decode(examination.bytes);
      } catch {
        return null;
      }
    },

    async leftovers(slug) {
      if (!isValidSlug(slug)) throw new Error("not a slug");
      // The backups' folder is the project's slug, as /srv/sites names it.
      const snapshots = config.backups === null ? 0 : config.backups.held(slug);
      if (snapshots === null) throw new Error("the backups' index does not read");
      return { snapshots, store: storeExists(slug) };
    },

    storeExists: async (slug) => storeExists(slug),

    async installerInstalled() {
      try {
        readFileSync(join(config.unitsFolder, INSTALLER_TEMPLATE));
        return true;
      } catch {
        return false;
      }
    },

    async readManifests() {
      const manifests = new Map<string, string>();
      for (const entry of readdirSync(config.sitesDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !isValidSlug(entry.name)) continue;
        const examination = readBounded(join(config.sitesDir, entry.name, "sitesolide.json"), MAX_MANIFEST);
        if (examination.kind !== "present" || examination.bytes === null) continue;
        try {
          manifests.set(entry.name, decoder.decode(examination.bytes));
        } catch {
          // Not UTF-8: no manifest a rename could read either.
        }
      }
      return manifests;
    },

    async readStorageIndex(slug, name) {
      if (!isValidSlug(slug) || !isStorageName(name)) return [];
      // Each folder on the way a directory itself, the index a plain file
      // read within its bound: a link anywhere reads as no index.
      let path = join(config.sitesDir, slug);
      try {
        for (const part of ["public", name]) {
          path = join(path, part);
          if (!lstatSync(path).isDirectory()) return [];
        }
        const examination = readBounded(join(path, STORAGE_INDEX), MAX_STORAGE_LISTING_BYTES);
        // Mode 0600, as the installer lays it: a file of that name an archive brought is 0644.
        if (examination.kind !== "present" || examination.bytes === null || (examination.info.mode & 0o777) !== STORAGE_INDEX_MODE) return [];
        const parsed = parseListing(decoder.decode(examination.bytes));
        return "error" in parsed ? [] : parsed.files;
      } catch {
        return [];
      }
    },

    async writeRenameRequest(slug, text) {
      if (!isValidSlug(slug)) throw new Error("not a slug");
      const folder = join(config.stateFolder, RENAMES_FOLDER);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeAtomically(folder, `${slug}.json`, encoder.encode(text), ROOT_ONLY);
    },

    async renameInstalled() {
      try {
        readFileSync(join(config.unitsFolder, RENAME_TEMPLATE));
        return true;
      } catch {
        return false;
      }
    },

    async readRenameResult(slug) {
      if (!isValidSlug(slug)) return { kind: "absent" };
      return readBounded(join(config.installerFolder, renameResultName(slug)), MAX_CONTROL_FILE_BYTES);
    },

    async writeLifecycleRequest(slug, text) {
      if (!isValidSlug(slug)) throw new Error("not a slug");
      const folder = join(config.stateFolder, LIFECYCLE_FOLDER);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeAtomically(folder, `${slug}.json`, encoder.encode(text), ROOT_ONLY);
    },

    async lifecycleInstalled() {
      try {
        readFileSync(join(config.unitsFolder, LIFECYCLE_TEMPLATE));
        return true;
      } catch {
        return false;
      }
    },

    async readLifecycleResult(slug) {
      if (!isValidSlug(slug)) return { kind: "absent" };
      return readBounded(join(config.installerFolder, lifecycleResultName(slug)), MAX_CONTROL_FILE_BYTES);
    },

    async readResult(deployment) {
      if (!DEPLOYMENT_ID_SHAPE.test(deployment)) return { kind: "absent" };
      return readBounded(join(config.installerFolder, `${deployment}.json`), MAX_CONTROL_FILE_BYTES);
    },

    systemctl: (arguments_, timeoutMs) => run([config.systemctl, ...arguments_], timeoutMs),

    journal(units, lines, cursor, timeoutMs) {
      const selection = units.flatMap((unit) => ["-u", unit]);
      const after = cursor === null ? [] : [`--after-cursor=${cursor}`];
      return run(
        [config.journalctl, ...selection, "-n", String(lines), "--no-pager", "-o", "short-iso", "--show-cursor", ...after],
        timeoutMs,
      );
    },
  };
}
