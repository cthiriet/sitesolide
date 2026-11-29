/**
 * A simulated VM, on the workstation: a folder that stands in for /srv/sites,
 * /etc/caddy and /run/sitesolide-gatekeeper, and a PATH whose `ssh` and
 * `rsync` are fakes.
 *
 * `ssh` is fake-ssh.ts, which only answers the commands it recognises and
 * refuses all the rest; `rsync` always refuses. Both record what they were
 * asked in `logs`, which the tests read back: a write that was merely
 * attempted would show up there. `acceptWrites` lifts that refusal for
 * the tests that must let a gesture go further, without anything being
 * executed for all that.
 *
 * `SITESOLIDE_SERVER` is a name that does not resolve, and the fake ssh only accepts
 * that one: the two barriers hold together, as in run.ts.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOLDER_NAME, LOCK_NAME } from "../../cli/caddy-lock";
import { controlOptions } from "../../cli/ssh";
import { addAccount, DEFAULT_ACCESS, DEFAULT_STORE, readAccounts, SWITCHES, TEST_HOST, type AccessRegistry, type ClaimsState, type Standing, type StoreState } from "./fake-ssh";

export type FakeVm = {
  /** The folder that stands in for the machine. */
  root: string;
  /** What the launched process must receive in its environment. */
  env: Record<string, string>;
  /** Deposits a manifest, like `deploy` or the dashboard's gatekeeper. */
  writeManifest(slug: string, content: string): void;
  /** Lays a block in service, like deploy-caddy.sh or the gatekeeper. */
  writeBlock(slug: string, content: string): void;
  /** Lays any file, `path` being absolute on the VM: `/etc/caddy/Caddyfile`. */
  writeFile(path: string, content: string): void;
  /** What the machine will answer to the reading of the manifests, in place of the script. */
  forceAnswer(output: string): void;
  /**
   * Lays the shared lock, as somebody else would have taken it: `holder`
   * null for a folder without a holder, `ageMs` to age it.
   */
  setLock(holder: string | null, ageMs?: number): void;
  /** The holder of the lock in place, `""` without a holder, null without a lock. */
  lock(): string | null;
  /** The writes succeed without executing anything, except those that contain a refused pattern. */
  acceptWrites(refused?: string[]): void;
  /** An accepted write of a systemd unit lays its text in the tree, where the next reading finds it. */
  keepUnits(): void;
  /** The command recorded by this line will wait for `resume()`. */
  pause(line: string): void;
  resume(): void;
  /** Writes this file on the VM at the first accepted write: the gatekeeper acting in the meantime. */
  onFirstAccepted(path: string, content: string): void;
  /** An accepted command that contains `pattern` prints `output`. */
  answer(pattern: string, output: string): void;
  /** A unit systemd reads from `file`, a package's own: `caddy`, `/lib/systemd/system/caddy.service`. */
  systemUnit(unit: string, file: string, content?: string): void;
  /**
   * Lays the steward's access registry `share` finds on the owner socket,
   * over the default: kanban deployed and restricted, nobody on it.
   */
  setAccess(state: Partial<AccessRegistry>): void;
  /** The access registry as it stands, after the writes accepted. */
  access(): AccessRegistry;
  /** The steward's token ownership, `{ slug: tokenId }`, as a removal finds and leaves it. */
  setOwners(owners: Record<string, string>): void;
  /** What the steward answers a change of general access, in place of the simulated gatekeeper. */
  setGeneral(status: number, body: object): void;
  owners(): Record<string, string>;
  /** Lays a static account the machine already carries, with a system uid unless one is given. */
  addAccount(name: string, uid?: number): void;
  /** How the services stand at each reading after the restart, in order; see Standing. */
  setStandings(readings: Record<string, Standing>[]): void;
  /** What the reading of the zone's TLS policy answers, one of TLS_ZONE_STATES in bin/cli/tls.ts. */
  setTlsZoneState(state: string): void;
  /** The stores of secrets the steward's owner socket lists, by name only, over the default: current, every store empty. */
  setStore(state: Partial<StoreState>): void;
  /** The stores as they stand, after the writes accepted. */
  store(): StoreState;
  /** The command that lays a store's folders finds a link or a file in their place. */
  refuseStorePrepare(): void;
  /** The names tokens hold ahead of the machine carrying their project; by default none, on the store's steward. */
  setClaims(state: ClaimsState): void;
  /** The claims as they stand, after the names taken back. */
  claims(): ClaimsState | null;
  /** The static accounts as /etc/passwd lines: those laid, and those an accepted useradd made. */
  accounts(): string[];
  /** The commands received, one per line: CONNECT, READ <pattern>, REFUSED <command>... */
  logs(): string[];
  cleanup(): void;
};

export function createFakeVm(): FakeVm {
  const root = mkdtempSync(join(tmpdir(), "fake-vm-"));
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const logs = join(root, "logs");
  const lockDir = join(root, "run", "sitesolide-gatekeeper", LOCK_NAME);
  // The session's runtime directory, where the control sockets' folder goes:
  // this machine's root, or a folder of /tmp by name where the root is too
  // long a path for a socket, as a temporary directory of macOS is, which
  // would leave the connection unshared and untested.
  const runtime = controlOptions(join(root, "sitesolide-ssh")).length > 0 ? root : mkdtempSync("/tmp/fake-run-");

  const ssh = join(bin, "ssh");
  // The Bun running the tests, by its path: a test may hand the CLI a PATH
  // without Bun on it, as a compiled binary meets on a workstation.
  writeFileSync(ssh, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fake-ssh.ts")}" "$@"\n`);
  const rsync = join(bin, "rsync");
  writeFileSync(
    rsync,
    [
      "#!/bin/sh",
      // The ssh rsync starts shares the commands' connection, bin/cli/ssh.ts,
      // wherever the run was given this machine's runtime directory.
      `if [ "$XDG_RUNTIME_DIR" = "${runtime}" ] && [ "$RSYNC_RSH" != "ssh -o ControlMaster=auto -o ControlPersist=60 -o ControlPath=${runtime}/sitesolide-ssh/%C" ]; then echo "REFUSED rsync $*" >> "${logs}"; echo "fake rsync: the connection is not shared (RSYNC_RSH=$RSYNC_RSH)" >&2; exit 1; fi`,
      `if [ -e "${join(root, SWITCHES.accept)}" ]; then echo "ACCEPTED rsync $*" >> "${logs}"; exit 0; fi`,
      `echo "REFUSED rsync $*" >> "${logs}"`,
      'echo "fake rsync: refused" >&2',
      "exit 1",
      "",
    ].join("\n"),
  );
  chmodSync(ssh, 0o755);
  chmodSync(rsync, 0o755);

  const put = (path: string, content: string): void => {
    const full = join(root, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  };

  return {
    root,
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      SITESOLIDE_SERVER: TEST_HOST,
      FAKE_VM: root,
      XDG_RUNTIME_DIR: runtime,
    },
    writeManifest(slug, content) {
      put(join("srv", "sites", slug, "sitesolide.json"), content);
    },
    writeBlock(slug, content) {
      put(join("etc", "caddy", "sites", `${slug}.caddy`), content);
    },
    writeFile(path, content) {
      put(path, content);
    },
    forceAnswer(output) {
      writeFileSync(join(root, SWITCHES.forcedAnswer), output);
    },
    setLock(holder, ageMs = 0) {
      mkdirSync(lockDir, { recursive: true });
      if (holder !== null) writeFileSync(join(lockDir, HOLDER_NAME), `${holder}\n`);
      const when = new Date(Date.now() - ageMs);
      utimesSync(lockDir, when, when);
    },
    lock() {
      if (!existsSync(lockDir)) return null;
      const holder = join(lockDir, HOLDER_NAME);
      return existsSync(holder) ? readFileSync(holder, "utf8").trim() : "";
    },
    acceptWrites(refused = []) {
      writeFileSync(join(root, SWITCHES.accept), "");
      writeFileSync(join(root, SWITCHES.refuse), refused.map((pattern) => `${pattern}\n`).join(""));
    },
    keepUnits() {
      writeFileSync(join(root, SWITCHES.keepUnits), "");
    },
    pause(line) {
      writeFileSync(join(root, SWITCHES.pause), line);
    },
    resume() {
      rmSync(join(root, SWITCHES.pause), { force: true });
    },
    onFirstAccepted(path, content) {
      writeFileSync(join(root, SWITCHES.onFirstAccepted), JSON.stringify({ path, content }));
    },
    answer(pattern, output) {
      const file = join(root, SWITCHES.answers);
      const pairs = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Array<[string, string]>) : [];
      writeFileSync(file, JSON.stringify([...pairs, [pattern, output]]));
    },
    systemUnit(unit, file, content = "[Service]\nExecStart=/usr/bin/true\n") {
      const switchFile = join(root, SWITCHES.systemUnits);
      const laid = existsSync(switchFile) ? (JSON.parse(readFileSync(switchFile, "utf8")) as Record<string, string>) : {};
      writeFileSync(switchFile, JSON.stringify({ ...laid, [unit]: file }));
      put(file, content);
    },
    setAccess(state) {
      writeFileSync(join(root, SWITCHES.access), JSON.stringify({ ...DEFAULT_ACCESS, ...state }));
    },
    access() {
      const file = join(root, SWITCHES.access);
      return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as AccessRegistry) : structuredClone(DEFAULT_ACCESS);
    },
    setOwners(owners) {
      writeFileSync(join(root, SWITCHES.owners), JSON.stringify(owners));
    },
    setGeneral(status, body) {
      writeFileSync(join(root, SWITCHES.general), JSON.stringify({ status, body }));
    },
    owners() {
      const file = join(root, SWITCHES.owners);
      return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {};
    },
    addAccount(name, uid) {
      addAccount(root, name, uid);
    },
    setStandings(readings) {
      writeFileSync(join(root, SWITCHES.standings), JSON.stringify(readings));
    },
    setStore(state) {
      writeFileSync(join(root, SWITCHES.store), JSON.stringify({ ...DEFAULT_STORE, ...state }));
    },
    store() {
      const file = join(root, SWITCHES.store);
      return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as StoreState) : structuredClone(DEFAULT_STORE);
    },
    refuseStorePrepare() {
      writeFileSync(join(root, SWITCHES.storePrepare), "refused");
    },
    setClaims(state) {
      writeFileSync(join(root, SWITCHES.claims), JSON.stringify(state));
    },
    claims() {
      const file = join(root, SWITCHES.claims);
      return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as ClaimsState) : null;
    },
    setTlsZoneState(state) {
      writeFileSync(join(root, SWITCHES.tlsZoneState), state);
    },
    accounts() {
      return readAccounts(root);
    },
    logs() {
      return existsSync(logs) ? readFileSync(logs, "utf8").split("\n").filter((line) => line !== "") : [];
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
      if (runtime !== root) rmSync(runtime, { recursive: true, force: true });
    },
  };
}
