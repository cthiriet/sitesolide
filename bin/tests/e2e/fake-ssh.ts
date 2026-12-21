/**
 * A fake ssh, laid at the head of the PATH by fake-vm.ts: what the tests
 * put in place of the machine that serves the clients.
 *
 * It only answers the tests' host, `sample@host.invalid`, and only the
 * commands it recognises word for word: the empty connection of
 * bin/deploy-caddy.sh, the reading of the deposited manifests, the lock shared
 * with the gatekeeper, the fingerprints, the list of the blocks in service,
 * a deposited manifest or a unit, read as `deploy --compare` reads them, the
 * listing of a project's units, and the schedules and the services' standing
 * a deployment asks systemd for.
 * It refuses a command that does not carry the options that share one
 * connection (bin/cli/ssh.ts), and the fake rsync beside it one whose
 * RSYNC_RSH does not: a call that forgot them fails here.
 * **All the rest is refused**, writes included, and recorded: a code path that
 * forgot the dry run mode fails loudly instead of speaking to anything at all,
 * and the test reads the log back to make sure that not a single write was
 * even attempted.
 *
 * The reading of the manifests, the listing of the units and the lock are not
 * imitated: the script that the CLI would send really runs, on the simulated
 * VM's tree. It is that script, and not a copy of its output, that the tests
 * put to the test.
 *
 * The settings a test lays in the VM's folder are named by `SWITCHES`:
 *
 * - `accept`: the writes are recorded as `ACCEPTED <command>` and succeed
 *   without executing anything, except those that contain a line from
 *   `refuse`. That is what lets a real deployment go as far as the lock;
 * - `pause`: the command whose log line is this content waits for the file to
 *   disappear, after having recorded `PAUSE <line>`. `<line>#2` only aims at
 *   its second occurrence. That is what makes it possible to interrupt a
 *   gesture at a chosen place;
 * - `on-first-accepted.json`: `{ path, content }`, written into the VM at
 *   the first accepted write, then forgotten. It is the gatekeeper acting
 *   while a deployment is running;
 * - `answers.json`: pairs of `[pattern, output]`; an accepted command that
 *   contains the pattern prints the output, like a unit of the gatekeeper in
 *   progress;
 * - `system-units.json`: `{ <unit>: <file> }`, the units systemd knows from
 *   elsewhere than /etc/systemd/system, as a package's own;
 * - `access.json`: the steward's access registry, which `share` asks on the
 *   steward's owner socket, see `AccessRegistry`: answered from
 *   there, and changed there by an accepted write, judged by the steward's
 *   rules as far as the tests need them;
 * - `accounts`: the static accounts the machine carries, one passwd line each,
 *   which the reading of an account answers from; an accepted `useradd` adds
 *   its account there, so that the next reading finds it;
 * - `refused-schedules`: the calendar expressions systemd does not read, one
 *   per line, which the check of a deployment's schedules answers BAD;
 * - `standings.json`: how the services stand when `deploy` reads them after
 *   its restart, see `Standing`. Every one active and never restarted
 *   otherwise;
 * - `keep-units`: an accepted write of a systemd unit, `sudo install ...
 *   /dev/stdin /etc/systemd/system/<unit>`, lays what came on standard input
 *   in the VM's tree, as the machine would, so that the next reading of that
 *   unit finds it. Every other accepted write still runs nothing;
 * - `tls-zone-state`: what the reading of the zone's TLS policy answers, one
 *   of TLS_ZONE_STATES in bin/cli/tls.ts. A machine that carries a provider's
 *   policy unless the test lays it;
 * - `bare-state` and `bare-served`: what bin/deploy-caddy.sh reads of the bare
 *   domain, whether an old landing's folder serves it with no line of the
 *   table, and whether the table routes it to a folder that serves. Neither,
 *   unless the test lays them: a machine whose bare domain no project serves;
 * - `store.json`: the projects' stores of secrets the steward's owner socket
 *   lists, see `StoreState`: their variable names and files, never a value.
 *   A listing is always answered; a change is a write, refused unless the
 *   test accepts writes, then applied by name, and recorded with the names
 *   that came on standard input, never a value nor a file's content;
 * - `store-prepare`: `refused` makes the command that lays a store's folders
 *   answer as it does for a link or a file in their place. Otherwise, once
 *   writes are accepted, it lays the folders in the VM's tree and says
 *   whether it made the project's, as the machine would.
 *
 * `sitesolide setup`'s scripts, `sh -s <tag>` with the script on standard
 * input, are writes like any other: refused, or accepted and answered from
 * `answers.json`, their input read and never recorded.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { controlFolder, controlOptions } from "../../cli/ssh";
import { readManifestsCommand, readManifestsScript } from "../../cli/portal-vm";
import {
  lockCommand,
  RUN_DIR,
  takeScript,
  releaseScript,
  takeoverScript,
  checkScript,
  type Who,
} from "../../cli/caddy-lock";
import { MARKER_ABSENT, MARKER_PRESENT, unitFileName } from "../../cli/unit";
import { GENERATOR_MARK, listUnitsCommand, loopbackStateCommand, MARKER_DONE, secondBlockStateCommand, stabilityCommand, unitOriginsCommand } from "../../cli/services";
import { loopbackRule } from "../../cli/loopback";
import { ownerGeneralCommand, ownerReadCommand, ownerWriteCommand, type AgentView, type EntryView } from "../../cli/access";
import { ownershipReleaseCommand } from "../../cli/removal";
import { STORE_READY, STORE_REFUSED, storePaths, storePrepareCommand } from "../../cli/store";
import { TLS_ZONE_STATE_COMMAND, TLS_ZONE_STATES } from "../../cli/tls";
import { MACHINE_MODE_COMMAND } from "../../cli/tailnet-only";

export const TEST_HOST = "sample@host.invalid";

/** The files a test lays in the VM's folder to steer this fake ssh. */
export const SWITCHES = {
  accept: "accept",
  refuse: "refuse",
  pause: "pause",
  forcedAnswer: "forced-answer",
  onFirstAccepted: "on-first-accepted.json",
  answers: "answers.json",
  unitWithoutZone: "unit-without-zone",
  loopbackState: "loopback-state",
  /** The whole answer to secondBlockStateCommand, in place of the one read from the VM's units. */
  secondBlock: "second-block",
  firstInstall: "first-install",
  systemUnits: "system-units.json",
  access: "access.json",
  /** The steward's token ownership, `{ slug: tokenId }`, which a removal releases. */
  owners: "owners.json",
  /** What the steward answers a change of general access, in place of the gatekeeper's work: `{ status, body }`. */
  general: "general.json",
  accounts: "accounts",
  standings: "standings.json",
  keepUnits: "keep-units",
  tlsZoneState: "tls-zone-state",
  /** What bin/deploy-caddy.sh's reading of the bare domain answers: none, declared or stranded. none unless laid. */
  bareState: "bare-state",
  /** Present, the table routes the bare domain to a folder that serves, and deploy-caddy.sh probes it with its www. */
  bareServed: "bare-served",
  store: "store.json",
  storePrepare: "store-prepare",
  /** The names tokens hold ahead of the machine carrying their project: see ClaimsState. */
  claims: "claims.json",
} as const;

/**
 * The stores of secrets the steward's owner socket answers for: as this
 * release's steward does, one from before the store (`old`, a 404 `no such
 * route`), or with no owner socket at all (`down`, curl's 7). Per project,
 * the names of the variables its store holds and of its files. Never a value.
 */
export type StoreState = {
  state: "current" | "old" | "down";
  variables: Record<string, string[]>;
  files: Record<string, string[]>;
};

export const DEFAULT_STORE: StoreState = { state: "current", variables: {}, files: {} };

/**
 * The names tokens hold while the machine does not carry their project, as
 * the steward keeps them: a store a token's write made ahead is moved aside
 * by the owner's first write to it, `sitesolide secrets set` over SSH.
 */
export type ClaimsState = {
  state: "current";
  /** Per name: the token that holds it, null for none; whether its write made the store. */
  claims: Record<string, { token: { id: string; label: string; email: string } | null; store: boolean }>;
};

/**
 * How a unit stands when `deploy` reads it after its restart, as `systemctl
 * show` would say it; null for a unit systemd leaves out of its answer, which
 * makes the reading unreadable. `standings.json` lays one map per reading, in
 * order, the last one answering every reading past it; a unit a map does not
 * name is active, running, and never restarted.
 */
export type Standing = { active: string; sub: string; restarts: number; status?: number } | null;

/**
 * An account as /etc/passwd carries it, made the way the deploy scripts make
 * theirs: a system uid, its own group, no home, no login shell.
 */
function passwdLine(name: string, uid: number): string {
  return `${name}:x:${uid}:${uid}::/nonexistent:/usr/sbin/nologin`;
}

/** The accounts laid in the VM's folder, one passwd line each. */
export function readAccounts(vm: string): string[] {
  const file = join(vm, SWITCHES.accounts);
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line !== "") : [];
}

/** Adds an account to the VM, with the next system uid down from 999 unless one is given. */
export function addAccount(vm: string, name: string, uid?: number): void {
  const accounts = readAccounts(vm);
  if (accounts.some((line) => line.startsWith(`${name}:`))) return;
  appendFileSync(join(vm, SWITCHES.accounts), `${passwdLine(name, uid ?? 999 - accounts.length)}\n`);
}

/**
 * The steward's access registry as `share` finds it on the owner socket:
 * answering with this release's routes, from before the registry (`old`, a
 * 404 `no such route`), or with no owner socket at all (`down`, curl's 7).
 * Per project, its general access as the machine carries it, null when it is
 * not deployed, and its guests, as the steward shows them.
 */
export type AccessRegistry = {
  state: "current" | "old" | "down";
  zone: string;
  portal: { reading: "steward" | "unreadable" | "unknown"; writtenAt: number | null };
  projects: Record<string, { general: "public" | "restricted" | "code" | null; entries: EntryView[]; agents?: AgentView[] }>;
};

/** What every change is dated, and the password a password access is given: the tests read both back. */
export const FAKE_NOW = 1_791_000_000_000;
export const FAKE_PASSWORD = "fake-password-for-tests-only";
/** The agent key an agent is given: `sak_` and 43 characters, clearly fake. */
export const FAKE_AGENT_KEY = "sak_bench-fake-agent-key-for-tests-only-xxxxxxx";
/** The codes the simulated gatekeeper draws: the first, then a new one. */
export const FAKE_CODE = "K7M2PQ";
export const FAKE_NEW_CODE = "W4XN8R";

/** kanban deployed and restricted, nobody on it. */
export const DEFAULT_ACCESS: AccessRegistry = {
  state: "current",
  zone: "test-zone.invalid",
  portal: { reading: "steward", writtenAt: FAKE_NOW },
  projects: { kanban: { general: "restricted", entries: [] } },
};

/** The steward's answer to `GET /access?slug=`, from the registry. */
function accessAnswer(registry: AccessRegistry, slug: string): object {
  const project = registry.projects[slug]!;
  const host = `${slug}.${registry.zone}`;
  return {
    slug,
    host,
    url: `https://${host}/`,
    general: project.general === null ? null : { access: project.general, modifiable: project.general !== "code", reason: null },
    entries: project.entries,
    ...(project.agents === undefined ? {} : { agents: project.agents }),
    portal: registry.portal,
  };
}

/**
 * The commands the simulated VM accepts, besides the reading of the manifests.
 * The blocks in service whose site the machine no longer carries, word for word
 * as bin/deploy-caddy.sh sends it.
 */
const LIST_BLOCKS =
  'for block in /etc/caddy/sites/*.caddy; do [ -e "$block" ] || continue; slug=$(basename "$block" .caddy); [ -d "/srv/sites/$slug" ] || echo "$slug.caddy"; done';
/** A block in service, read as `sitesolide deploy` reads it before anything leaves. */
const READ_BLOCK = new RegExp(
  `^if sudo test -f (/etc/caddy/sites/([a-z0-9-]+)\\.caddy); then echo ${MARKER_PRESENT}; sudo cat \\1; else echo ${MARKER_ABSENT}; fi$`,
);
/**
 * A deposited manifest or a unit, read the same way by `deploy --dry-run
 * --compare`, which measures what a deployment would change; the Caddyfile
 * and the preview locks, which `sitesolide domain --activate` reads of a
 * closed site.
 */
const READ_FILE = new RegExp(
  `^if sudo test -f (/srv/sites/[a-z0-9-]+/sitesolide\\.json|/etc/systemd/system/[a-z0-9.-]+\\.(?:service|timer)|/etc/caddy/Caddyfile|/etc/caddy/locks/verrous\\.caddy); then echo ${MARKER_PRESENT}; sudo cat \\1; else echo ${MARKER_ABSENT}; fi$`,
);
/** How the services stand after the restart, the units last, see stabilityCommand. */
const STABILITY = new RegExp(`^systemctl show -p Id -p ActiveState -p SubState -p NRestarts -p ExecMainStatus ([a-z0-9. -]+) && echo ${MARKER_DONE}$`);
/** What tells bin/deploy-caddy.sh's two readings of the bare domain, the state before anything leaves and the probe's. */
const BARE_STATE_MARK = "then echo declared";
const BARE_SERVED_MARK = "{ print $2; exit }";
/** What bin/deploy-caddy.sh reads to tell a first install, before its guard. */
const FIRST_INSTALL_FILES = "test -f /etc/caddy/sitesolide.env && test -f /etc/caddy/domaines.map";
/** The guard of bin/deploy-caddy.sh, which checks that the unit loads the zone variables. */
const CADDY_ENV_UNIT = "systemctl show caddy --property=EnvironmentFiles --value";
const FINGERPRINT = /^sudo shasum -a 256 (\/etc\/caddy\/[A-Za-z0-9._\/-]+) 2>\/dev\/null$/;
// `caddy-lock` and its four verbs are what bin/cli/caddy-lock.ts writes into
// the remote script: they are read here, never chosen here.
const LOCK = /^sudo sh -c ': caddy-lock (take|retake|release|verify) ([^;']*);/;
/**
 * Whether a static account exists, word for word as bin/deploy-monitor.sh asks
 * it: dynamic accounts left out, the passwd line or `missing`.
 */
const ACCOUNT_READING = /^SYSTEMD_NSS_DYNAMIC_BYPASS=1 getent passwd ([a-z][a-z0-9-]*) \|\| echo missing$/;
/** An account made, its name last on the line, as every deploy script writes useradd. */
const USERADD = /\buseradd .* ([a-z][a-z0-9-]*)$/;
/** A script of `sitesolide setup` or `upgrade`, on standard input, named by its tag: see bin/cli/harden.ts. */
const SETUP_SCRIPT = /^(sudo -n )?sh -s (setup|upgrade):[a-z0-9-]+:[a-z]+$/;
/** A unit written as deploy and refresh write one, its text on standard input: see depositText in bin/sitesolide.ts. */
const UNIT_WRITE = /^sudo install -m 644 -o root -g root \/dev\/stdin (\/etc\/systemd\/system\/[a-z0-9.-]+\.(?:service|timer))$/;

if (import.meta.main) {
  const vm = process.env.FAKE_VM ?? "";
  const arguments_ = process.argv.slice(2);
  let i = 0;
  while (i < arguments_.length && arguments_[i]!.startsWith("-")) {
    i += arguments_[i] === "-o" ? 2 : 1;
  }
  const host = arguments_[i] ?? "";
  const command = arguments_.slice(i + 1).join(" ");
  const options = arguments_.slice(0, i);

  const record = (line: string): void => {
    if (vm !== "") appendFileSync(join(vm, "logs"), `${line}\n`);
  };
  const refuse = (reason: string): never => {
    record(`REFUSED ${command}`);
    console.error(`fake ssh: ${reason}: ${command}`);
    process.exit(255);
  };
  /** Records, then waits if the test asked for a pause on this line. */
  const receive = async (line: string): Promise<void> => {
    record(line);
    const pause = join(vm, SWITCHES.pause);
    if (!existsSync(pause)) return;
    const asked = readFileSync(pause, "utf8").trim();
    const [, target = asked, rank = "1"] = /^(.*)#([0-9]+)$/.exec(asked) ?? [];
    if (target !== line) return;
    const seen = readFileSync(join(vm, "logs"), "utf8").split("\n").filter((past) => past === line).length;
    if (seen !== Number(rank)) return;
    record(`PAUSE ${line}`);
    const deadline = Date.now() + 20_000;
    while (existsSync(pause) && Date.now() < deadline) await Bun.sleep(25);
  };

  if (vm === "" || !existsSync(vm)) refuse("FAKE_VM is not a directory");
  if (host !== TEST_HOST) refuse(`${host} is not the test host`);

  // Every ssh of the CLI and of the scripts shares one connection: the
  // options of bin/cli/ssh.ts come first, naming a socket in a folder that
  // exists and is its account's alone. A command that connects on its own is
  // one that forgot them. But a command that bounds its connection with
  // ConnectTimeout, which bounds nothing on a shared one: the Caddy lock's,
  // released from an exit trap, and setup's and upgrade's own machine,
  // SSH_OPTIONS of bin/cli/setup.ts, which connects anew at every command to
  // prove the access it changes. Those name no socket.
  const bounded = options.some((word) => word.startsWith("ConnectTimeout="));
  if (bounded && options.some((word) => word.startsWith("Control"))) refuse(`a bounded command shares a connection (${options.join(" ")})`);
  if (!bounded) {
    const shared = controlOptions(controlFolder(process.env, homedir()));
    const folder = (shared.at(-1) ?? "").replace(/^ControlPath=/, "").replace(/\/%C$/, "");
    // No option to expect where no socket fits, a test's workstation whose
    // every path is long: the command then connects on its own, as designed.
    if (!shared.every((word, at) => options[at] === word)) refuse(`the connection is not shared (${options.join(" ") || "no option"})`);
    if (shared.length > 0 && (!existsSync(folder) || (statSync(folder).mode & 0o777) !== 0o700)) refuse(`the control sockets' folder ${folder} is not a folder of mode 0700`);
    if (shared.length === 0 && options.some((word) => word.startsWith("Control"))) refuse(`a socket named where none fits (${options.join(" ")})`);
  }

  const pattern = /^sudo sh -c 'for f in \/srv\/sites\/([a-z0-9*-]+)\/sitesolide\.json;/.exec(command)?.[1];
  let expected = "";
  try {
    expected = pattern === undefined ? "" : readManifestsCommand(pattern);
  } catch {
    refuse("unexpected reading pattern");
  }
  if (pattern !== undefined && command === expected) {
    await receive(`READ ${pattern}`);
    // An answer imposed by the test: the one of a refused sudo or of a cut
    // connection, which the real script would never produce here.
    const forced = join(vm, SWITCHES.forcedAnswer);
    if (existsSync(forced)) {
      process.stdout.write(readFileSync(forced, "utf8"));
      process.exit(0);
    }
    const script = readManifestsScript(pattern, join(vm, "srv", "sites"));
    const reading = Bun.spawnSync(["sh", "-c", script], { stdout: "inherit", stderr: "inherit" });
    process.exit(reading.exitCode ?? 1);
  }

  const lock = LOCK.exec(command);
  if (lock !== null) {
    const [, action = "", parameters = ""] = lock;
    const [who = "", pid = "", ...rest] = parameters.split(" ");
    const build = (root: string): string => {
      switch (action) {
        case "take":
          return takeScript(who as Who, Number(pid), root);
        case "retake":
          return takeoverScript(who as Who, Number(pid), rest.join(" ") === "-" ? null : rest.join(" "), root);
        case "release":
          return releaseScript(parameters, root);
        default:
          return checkScript(parameters, root);
      }
    };
    let recognised = false;
    try {
      recognised = command === lockCommand(build(RUN_DIR));
    } catch {
      recognised = false;
    }
    if (!recognised) refuse("unexpected lock command");
    await receive(`LOCK ${action} ${who}`);
    const execution = Bun.spawnSync(["sh", "-c", build(join(vm, "run", "sitesolide-gatekeeper"))], {
      stdout: "inherit",
      stderr: "inherit",
    });
    process.exit(execution.exitCode ?? 1);
  }

  if (command === "true") {
    record("CONNECT");
    process.exit(0);
  }
  // Whether the account a unit names exists, read before a deploy script
  // makes it. A reading, hence always answered: from the accounts the test
  // lays and those an accepted useradd made, none otherwise.
  const accountName = ACCOUNT_READING.exec(command)?.[1];
  if (accountName !== undefined) {
    record(`ACCOUNT ${accountName}`);
    const line = readAccounts(vm).find((entry) => entry.startsWith(`${accountName}:`));
    process.stdout.write(`${line ?? "missing"}\n`);
    process.exit(0);
  }
  // Where the loopback rule stands, read before a project with several
  // services pushes anything. A reading, hence always answered: the rule this
  // repository lays, unless the test lays the state it wants.
  if (command === loopbackStateCommand()) {
    record("LOOPBACK");
    const laid = join(vm, SWITCHES.loopbackState);
    const state = existsSync(laid) ? readFileSync(laid, "utf8").trim() : "set";
    process.stdout.write(`${state}\n${MARKER_DONE}\n`);
    process.exit(0);
  }
  // What a deployment of an app reads before a port of the second block, and
  // after it: this repository's rule in close, the VM's service units as
  // systemctl show prints them, current components, nothing listening on
  // the second block, Debian's ephemeral ports; unless the test lays the
  // answer it wants.
  if (command === secondBlockStateCommand()) {
    record("SECOND-BLOCK");
    const laid = join(vm, SWITCHES.secondBlock);
    if (existsSync(laid)) {
      process.stdout.write(readFileSync(laid, "utf8"));
      process.exit(0);
    }
    const folder = join(vm, "etc", "systemd", "system");
    const names = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".service") && !name.endsWith("@.service")).sort() : [];
    const units = names.map((name) => {
      const lines = readFileSync(join(folder, name), "utf8").split("\n");
      const user = lines.findLast((line) => line.startsWith("User="))?.slice("User=".length) ?? "";
      const denied = lines.filter((line) => line.startsWith("SocketBindDeny=") && line !== "SocketBindDeny=");
      return [`Id=${name}`, `User=${user}`, ...denied, "NeedDaemonReload=no", ""].join("\n");
    });
    process.stdout.write(
      [
        "== rule",
        loopbackRule(997, "close", 1022),
        "== units",
        `files ${names.length}`,
        ...units,
        "== components",
        "backup current",
        "installer current",
        "== listeners",
        "== accounts",
        "root:0",
        "== ports",
        "32768\t60999",
        "",
        MARKER_DONE,
        "",
      ].join("\n"),
    );
    process.exit(0);
  }
  // What systemd knows of the units a deployment is about to lay, read before
  // anything is written. A unit the simulated VM carries under
  // /etc/systemd/system is read from there; any other is unknown to systemd,
  // unless the test lays it in SWITCHES.systemUnits, as a package's own unit.
  const origins = /^sudo sh -c 'for u in ([a-z0-9. -]+); do .*\/srv\/sites\/([a-z0-9-]+)\//.exec(command);
  if (origins !== null) {
    const units = origins[1]!.split(" ");
    let recognised = false;
    try {
      recognised = command === unitOriginsCommand(origins[2]!, units);
    } catch {
      recognised = false;
    }
    if (!recognised) refuse("unexpected reading of the units");
    record(`UNITS ${units[0]}`);
    const laidFile = join(vm, SWITCHES.systemUnits);
    const laid = existsSync(laidFile) ? (JSON.parse(readFileSync(laidFile, "utf8")) as Record<string, string>) : {};
    for (const unit of units) {
      const own = `/etc/systemd/system/${unitFileName(unit)}`;
      const fragment = laid[unit] ?? (existsSync(join(vm, own)) ? own : "");
      const text = fragment !== "" && existsSync(join(vm, fragment)) ? readFileSync(join(vm, fragment), "utf8") : "";
      const generated = text.includes(GENERATOR_MARK) ? "yes" : "no";
      const project = text.includes(`/srv/sites/${origins[2]}/`) ? "yes" : "no";
      process.stdout.write(`UNIT ${unit} ${fragment === "" ? "not-found" : "loaded"} ${generated} ${project} ${fragment === "" ? "-" : fragment}\n`);
    }
    process.stdout.write(`${MARKER_DONE}\n`);
    process.exit(0);
  }
  // The secondary units and timers deploy laid for a project, which a
  // deployment compares with its manifest: the very script the CLI sends,
  // run on the simulated VM's tree. A reading, hence always answered.
  const listed = /^sudo sh -c 'for f in \/etc\/systemd\/system\/([a-z0-9-]+)\.\*\.service /.exec(command)?.[1];
  if (listed !== undefined) {
    let recognised = false;
    try {
      recognised = command === listUnitsCommand(listed);
    } catch {
      recognised = false;
    }
    if (!recognised) refuse("unexpected listing of the units");
    record(`LIST-UNITS ${listed}`);
    const script = command.replace(/^sudo sh -c '/, "").replace(/'$/, "").replaceAll("/etc/systemd/system", join(vm, "etc", "systemd", "system"));
    const listing = Bun.spawnSync(["sh", "-c", script], { stdout: "inherit", stderr: "inherit" });
    process.exit(listing.exitCode ?? 1);
  }
  // How the services stand, read right after their restart and again a few
  // seconds later. A reading, hence always answered: from what the test lays
  // for this reading, every unit active and never restarted otherwise.
  const stability = STABILITY.exec(command);
  if (stability !== null) {
    const units = stability[1]!.split(" ").map((argument) => argument.replace(/\.service$/, ""));
    let recognised = false;
    try {
      recognised = command === stabilityCommand(units);
    } catch {
      recognised = false;
    }
    if (!recognised) refuse("unexpected reading of the services' standing");
    const log = join(vm, "logs");
    const rank = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("STABILITY ")).length : 0;
    record(`STABILITY ${units.join(" ")}`);
    const laid = join(vm, SWITCHES.standings);
    const readings = existsSync(laid) ? (JSON.parse(readFileSync(laid, "utf8")) as Record<string, Standing>[]) : [];
    const reading = readings[Math.min(rank, readings.length - 1)] ?? {};
    for (const unit of units) {
      const standing = Object.hasOwn(reading, unit) ? reading[unit]! : { active: "active", sub: "running", restarts: 0 };
      if (standing === null) continue;
      process.stdout.write(`Id=${unitFileName(unit)}\nActiveState=${standing.active}\nSubState=${standing.sub}\nNRestarts=${standing.restarts}\nExecMainStatus=${standing.status ?? 0}\n\n`);
    }
    process.stdout.write(`${MARKER_DONE}\n`);
    process.exit(0);
  }
  const fingerprint = FINGERPRINT.exec(command);
  if (fingerprint !== null) {
    // The fingerprint of the simulated VM's file if it exists, nothing
    // otherwise: a missing file looks like one to deposit, as on the real
    // machine.
    record("FINGERPRINT");
    const file = join(vm, fingerprint[1]!);
    if (existsSync(file)) {
      const digest = new Bun.CryptoHasher("sha256").update(readFileSync(file)).digest("hex");
      process.stdout.write(`${digest}  ${fingerprint[1]}\n`);
    }
    process.exit(0);
  }
  // Whether the zone file and the domain table are laid, which bin/deploy-caddy.sh
  // reads before its guard to tell a first install. A reading, hence always
  // answered: a machine already installed, unless the test lays the switch.
  if (command === FIRST_INSTALL_FILES) {
    record("FIRST_INSTALL");
    process.exit(existsSync(join(vm, SWITCHES.firstInstall)) ? 1 : 0);
  }
  // The mode the machine records, read by bin/deploy-caddy.sh before
  // anything else: a reading, hence always answered, from the simulated zone
  // file, public when there is none.
  if (command === MACHINE_MODE_COMMAND) {
    record("MACHINE_MODE");
    const file = join(vm, "etc", "caddy", "sitesolide.env");
    const tailnetOnly = existsSync(file) && readFileSync(file, "utf8").split("\n").includes("SITESOLIDE_TAILNET_ONLY=1");
    process.stdout.write(`${tailnetOnly ? "tailnet-only" : "public"}\n`);
    process.exit(0);
  }
  // The guard of bin/deploy-caddy.sh: does Caddy's unit load the zone
  // variables? A reading, hence always accepted. The simulated VM answers like
  // a correctly laid machine; a test that wants to see the guard refuse lays
  // the file named by SWITCHES.unitWithoutZone.
  if (command === CADDY_ENV_UNIT) {
    record("UNIT_ENV");
    if (!existsSync(join(vm, SWITCHES.unitWithoutZone))) {
      process.stdout.write("/etc/caddy/cloudflare.env /etc/caddy/sitesolide.env\n");
    }
    process.exit(0);
  }
  // The zone's TLS policy, which bin/deploy-caddy.sh reads before anything
  // leaves: a reading, hence always answered, from the switch the test lays.
  if (command === TLS_ZONE_STATE_COMMAND) {
    record("TLS_ZONE");
    const laid = join(vm, SWITCHES.tlsZoneState);
    process.stdout.write(`${existsSync(laid) ? readFileSync(laid, "utf8").trim() : TLS_ZONE_STATES.dns}\n`);
    process.exit(0);
  }
  // What serves the bare domain, read by bin/deploy-caddy.sh before anything
  // leaves, then before its probes: readings, hence always answered, from the
  // switches the test lays.
  if (command.includes(BARE_STATE_MARK)) {
    record("BARE");
    const laid = join(vm, SWITCHES.bareState);
    process.stdout.write(`${existsSync(laid) ? readFileSync(laid, "utf8").trim() : "none"}\n`);
    process.exit(0);
  }
  if (command.includes(BARE_SERVED_MARK)) {
    record("BARE_SERVED");
    process.exit(existsSync(join(vm, SWITCHES.bareServed)) ? 0 : 1);
  }
  if (command === LIST_BLOCKS) {
    record("BLOCKS");
    const folder = join(vm, "etc", "caddy", "sites");
    const names = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".caddy")) : [];
    const orphans = names.filter((name) => !existsSync(join(vm, "srv", "sites", name.slice(0, -".caddy".length))));
    process.stdout.write(orphans.map((name) => `${name}\n`).join(""));
    process.exit(0);
  }
  // The steward's access registry, asked as root on its owner socket. A
  // reading is always answered, from the registry the test lays; a change is
  // a write, refused unless the test accepts writes, then judged and applied
  // as the steward would, and recorded with the body that came on standard
  // input, never in the arguments.
  const accessFile = join(vm, SWITCHES.access);
  const registry = (): AccessRegistry => (existsSync(accessFile) ? (JSON.parse(readFileSync(accessFile, "utf8")) as AccessRegistry) : structuredClone(DEFAULT_ACCESS));
  const answerOwner = (state: AccessRegistry["state"]): void => {
    if (state === "down") {
      console.error("curl: (7) Failed to connect to steward port 80 after 0 ms: Couldn't connect to server");
      process.exit(7);
    }
    if (state === "old") {
      process.stdout.write(`${JSON.stringify({ error: "not-found", message: "no such route" })}\n404\n`);
      process.exit(0);
    }
  };
  const answer = (status: number, body: object): never => {
    process.stdout.write(`${JSON.stringify(body)}\n${status}\n`);
    process.exit(0);
  };
  const refusal = (status: number, error: string, message: string): never => answer(status, { error, message });

  const readSlug = /^sudo curl .*http:\/\/steward\/access\?slug=([a-z0-9.-]+)'$/.exec(command)?.[1];
  if (readSlug !== undefined && command === ownerReadCommand(`/access?slug=${readSlug}`)) {
    record(`ACCESS GET ${readSlug}`);
    const current = registry();
    answerOwner(current.state);
    if (!Object.hasOwn(current.projects, readSlug)) refusal(404, "not-found", `${readSlug} is not deployed on this machine`);
    answer(200, accessAnswer(current, readSlug));
  }
  if (command === ownerWriteCommand("PUT", "/access/entry") || command === ownerWriteCommand("DELETE", "/access/entry")) {
    if (!existsSync(join(vm, SWITCHES.accept))) refuse("command refused by the simulated server");
    const method = command === ownerWriteCommand("PUT", "/access/entry") ? "PUT" : "DELETE";
    const body = await Bun.stdin.text();
    record(`ACCESS ${method} ${body}`);
    const current = registry();
    answerOwner(current.state);
    const asked = JSON.parse(body) as { slug: string; who: string; expiresInS?: number | null };
    const project = current.projects[asked.slug];
    if (project === undefined) refusal(404, "not-found", `${asked.slug} is not deployed on this machine`);
    const existing = project!.entries.find((entry) => entry.who === asked.who) ?? null;
    const save = (): void => writeFileSync(accessFile, JSON.stringify(current));
    if (method === "DELETE") {
      if (existing === null) refusal(404, "not-found", `${asked.who} has no access to ${asked.slug}`);
      project!.entries = project!.entries.filter((entry) => entry.who !== asked.who);
      save();
      answer(200, { slug: asked.slug, entry: existing!, change: "remove" });
    }
    if (asked.who.startsWith("@")) refusal(400, "invalid", `${asked.who}: a whole domain is given access no more, name its people one by one`);
    if (existing !== null) answer(200, { slug: asked.slug, entry: existing, change: "none" });
    const expiresInS = asked.expiresInS === undefined ? 7 * 24 * 3600 : asked.expiresInS;
    const expiresAt = expiresInS === null ? null : FAKE_NOW + expiresInS * 1000;
    const entry: EntryView = { who: asked.who, by: "owner", createdAt: FAKE_NOW, updatedAt: FAKE_NOW, expiresAt, expired: false };
    project!.entries = [...project!.entries, entry];
    save();
    answer(201, { slug: asked.slug, entry, change: "add", password: FAKE_PASSWORD });
  }
  // Agent keys, the same way: a change is a write, judged and applied as the
  // steward would, a name given again replacing its key.
  if (command === ownerWriteCommand("PUT", "/access/agent") || command === ownerWriteCommand("DELETE", "/access/agent")) {
    if (!existsSync(join(vm, SWITCHES.accept))) refuse("command refused by the simulated server");
    const method = command === ownerWriteCommand("PUT", "/access/agent") ? "PUT" : "DELETE";
    const body = await Bun.stdin.text();
    record(`AGENT ${method} ${body}`);
    const current = registry();
    answerOwner(current.state);
    const asked = JSON.parse(body) as { slug: string; name: string; expiresInS?: number | null };
    const project = current.projects[asked.slug];
    if (project === undefined) refusal(404, "not-found", `${asked.slug} is not deployed on this machine`);
    const agents = project!.agents ?? [];
    const existing = agents.find((agent) => agent.name === asked.name) ?? null;
    const save = (): void => writeFileSync(accessFile, JSON.stringify(current));
    if (method === "DELETE") {
      if (existing === null) refusal(404, "not-found", `${asked.slug} has no agent key named ${asked.name}`);
      project!.agents = agents.filter((agent) => agent.name !== asked.name);
      save();
      answer(200, { slug: asked.slug, agent: existing!, change: "remove" });
    }
    const expiresInS = asked.expiresInS === undefined ? 7 * 24 * 3600 : asked.expiresInS;
    const agent: AgentView = { name: asked.name, by: "owner", createdAt: FAKE_NOW, expiresAt: expiresInS === null ? null : FAKE_NOW + expiresInS * 1000, expired: false };
    project!.agents = [...agents.filter((one) => one.name !== asked.name), agent];
    save();
    answer(201, { slug: asked.slug, agent, change: existing === null ? "add" : "replace", key: FAKE_AGENT_KEY });
  }
  // The steward's owner socket again: a site's general access, the
  // gatekeeper's work simulated on the VM's own manifest, the body recorded as
  // it came on standard input. A test lays the answer instead to see a
  // refusal through.
  if (command === ownerGeneralCommand()) {
    if (!existsSync(join(vm, SWITCHES.accept))) refuse("command refused by the simulated server");
    const body = await Bun.stdin.text();
    record(`GENERAL ${body}`);
    const forced = join(vm, SWITCHES.general);
    if (existsSync(forced)) {
      const { status, body: laid } = JSON.parse(readFileSync(forced, "utf8")) as { status: number; body: object };
      answer(status, laid);
    }
    const asked = JSON.parse(body) as { slug: string; access: "public" | "restricted" | "code"; renew?: boolean };
    const path = join(vm, "srv", "sites", asked.slug, "sitesolide.json");
    if (!existsSync(path)) refusal(403, "out-of-scope", `${asked.slug} is not a site of this server`);
    const { portal: _portal, lock: _lock, ...rest } = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const general = { ...rest, ...(asked.access === "restricted" ? { portal: true } : {}), ...(asked.access === "code" ? { lock: true } : {}) };
    writeFileSync(path, `${JSON.stringify(general, null, 2)}\n`);
    const code = asked.access === "code" ? (asked.renew === true ? FAKE_NEW_CODE : FAKE_CODE) : null;
    answer(200, {
      portal: { requested: asked.access === "restricted", installed: asked.access === "restricted", modifiable: true, reason: null },
      general: { access: asked.access, modifiable: true, reason: null },
      detail: `${asked.access}: validated, reloaded`,
      code: code === null ? null : { code, url: null },
    });
  }
  // The steward's owner socket again: a removed project's token ownership
  // released and its guests dropped, the slug on standard input,
  // recorded with it.
  if (command === ownershipReleaseCommand()) {
    if (!existsSync(join(vm, SWITCHES.accept))) refuse("command refused by the simulated server");
    const body = await Bun.stdin.text();
    record(`OWNERSHIP DELETE ${body}`);
    const ownersFile = join(vm, SWITCHES.owners);
    const owners = existsSync(ownersFile) ? (JSON.parse(readFileSync(ownersFile, "utf8")) as Record<string, string>) : {};
    const { slug } = JSON.parse(body) as { slug: string };
    const forgotten = Object.hasOwn(owners, slug) ? owners[slug]! : null;
    delete owners[slug];
    writeFileSync(ownersFile, JSON.stringify(owners));
    const current = registry();
    const access = Object.hasOwn(current.projects, slug) ? current.projects[slug]!.entries.length : 0;
    if (access > 0) {
      delete current.projects[slug];
      writeFileSync(accessFile, JSON.stringify(current));
    }
    process.stdout.write(`${JSON.stringify({ slug, forgotten, access })}\n200\n`);
    process.exit(0);
  }

  // The store of secrets, on the steward's owner socket. A listing is a
  // reading, always answered from what the test lays; a change is a write,
  // refused unless the test accepts writes, then applied by name and recorded
  // with the names alone: the value came on standard input, and stays there.
  const storeFile = join(vm, SWITCHES.store);
  const stores = (): StoreState => (existsSync(storeFile) ? (JSON.parse(readFileSync(storeFile, "utf8")) as StoreState) : structuredClone(DEFAULT_STORE));
  const storeView = (current: StoreState, slug: string): object => ({
    slug,
    exists: Object.hasOwn(current.variables, slug) || Object.hasOwn(current.files, slug),
    state: "managed",
    reason: null,
    variables: (current.variables[slug] ?? []).map((name) => ({ name, source: "store", declared: false })),
    missing: [],
    files: (current.files[slug] ?? []).map((name) => ({ name, state: "set", declared: false, reason: null, bytes: null, modifiedAt: null, restartPending: false })),
    build: [],
    public: [],
    unitReadsStore: true,
    modifiedAt: null,
    restartPending: false,
    previous: false,
    may: { write: true, reveal: false, restore: true },
  });
  const storeSlug = /^sudo curl .*http:\/\/steward\/store\?slug=([a-z0-9-]+)'$/.exec(command)?.[1];
  if (storeSlug !== undefined && command === ownerReadCommand(`/store?slug=${storeSlug}`)) {
    record(`STORE GET ${storeSlug}`);
    const current = stores();
    answerOwner(current.state);
    answer(200, { store: storeView(current, storeSlug) });
  }
  const claimsFile = join(vm, SWITCHES.claims);

  const storeWrites = [
    ["PUT", "/store/variable"],
    ["DELETE", "/store/variable"],
    ["PATCH", "/store"],
    ["POST", "/store/generate"],
    ["PUT", "/store/file"],
    ["DELETE", "/store/file"],
    ["POST", "/restart"],
  ] as const;
  const storeWrite = storeWrites.find(([method, path]) => command === ownerWriteCommand(method, path));
  if (storeWrite !== undefined) {
    if (!existsSync(join(vm, SWITCHES.accept))) refuse("command refused by the simulated server");
    const [method, path] = storeWrite;
    const asked = JSON.parse(await Bun.stdin.text()) as { slug: string; name?: string; names?: string[]; set?: Record<string, string>; remove?: string[] };
    const current = stores();
    answerOwner(current.state);
    const slug = asked.slug;
    if (path === "/restart") {
      record(`STORE POST /restart ${slug}`);
      answer(200, { verdict: { kind: "active", state: "active", subState: "running", restarts: 0 } });
    }
    // A store a token's write made ahead, on a name the machine does not
    // carry: moved aside before the owner's write, the claim dropped, the
    // answer naming what it held.
    let takenBack: { slug: string; variables: string[]; files: string[] } | null = null;
    const claimed = existsSync(claimsFile) ? (JSON.parse(readFileSync(claimsFile, "utf8")) as ClaimsState) : null;
    const tokenStore = claimed?.claims[slug];
    if (claimed !== null && tokenStore?.store === true && !existsSync(join(vm, "srv", "sites", slug, "sitesolide.json"))) {
      takenBack = { slug, variables: current.variables[slug] ?? [], files: current.files[slug] ?? [] };
      current.variables[slug] = [];
      current.files[slug] = [];
      delete claimed.claims[slug];
      writeFileSync(claimsFile, JSON.stringify(claimed));
    }
    const set = path === "/store" ? Object.keys(asked.set ?? {}) : path === "/store/variable" && method === "PUT" ? [asked.name!] : [];
    const removed = path === "/store" ? (asked.remove ?? []) : path === "/store/variable" && method === "DELETE" ? (asked.names ?? []) : [];
    const generated = path === "/store/generate" ? [asked.name!] : [];
    const file = path === "/store/file" ? asked.name! : null;
    record(`STORE ${method} ${path} ${slug} ${[...set, ...removed, ...generated, ...(file === null ? [] : [file])].join(" ")}`.trimEnd());
    const created = !Object.hasOwn(current.variables, slug) && !Object.hasOwn(current.files, slug);
    const names = new Set([...(current.variables[slug] ?? []), ...set, ...generated]);
    for (const name of removed) names.delete(name);
    current.variables[slug] = [...names];
    const files = new Set(current.files[slug] ?? []);
    if (file !== null && method === "PUT") files.add(file);
    if (file !== null && method === "DELETE") files.delete(file);
    current.files[slug] = [...files];
    writeFileSync(storeFile, JSON.stringify(current));
    // As the steward: 201 when this request made the store.
    answer(created ? 201 : 200, {
      store: storeView(current, slug),
      created,
      set,
      generated,
      removed,
      absent: [],
      files: { set: file !== null && method === "PUT" ? [file] : [], removed: file !== null && method === "DELETE" ? [file] : [] },
      ...(takenBack === null ? {} : { takenBack }),
    });
  }
  // The store's folders, laid before a project's units, as root: a write,
  // refused unless the test accepts writes, then laid in the VM's tree.
  const preparing = /^sudo sh -c ': store-prepare ([a-z0-9-]+);/.exec(command)?.[1];
  if (preparing !== undefined && command === storePrepareCommand(preparing)) {
    if (!existsSync(join(vm, SWITCHES.accept))) refuse("command refused by the simulated server");
    record(`STORE-PREPARE ${preparing}`);
    const { folder, files } = storePaths(preparing);
    if (existsSync(join(vm, SWITCHES.storePrepare)) && readFileSync(join(vm, SWITCHES.storePrepare), "utf8").trim() === "refused") {
      process.stdout.write(`${STORE_REFUSED} ${folder}\n`);
      process.exit(3);
    }
    const made = !existsSync(join(vm, folder));
    mkdirSync(join(vm, files), { recursive: true });
    process.stdout.write(`${STORE_READY} ${made ? "created" : "present"}\n`);
    process.exit(0);
  }

  const block = READ_BLOCK.exec(command);
  if (block !== null) {
    record(`BLOCK ${block[2]}`);
    const file = join(vm, block[1]!);
    process.stdout.write(existsSync(file) ? `${MARKER_PRESENT}\n${readFileSync(file, "utf8")}` : `${MARKER_ABSENT}\n`);
    process.exit(0);
  }
  const file = READ_FILE.exec(command);
  if (file !== null) {
    record(`FILE ${file[1]}`);
    const path = join(vm, file[1]!);
    process.stdout.write(existsSync(path) ? `${MARKER_PRESENT}\n${readFileSync(path, "utf8")}` : `${MARKER_ABSENT}\n`);
    process.exit(0);
  }

  if (existsSync(join(vm, SWITCHES.accept))) {
    const refused = existsSync(join(vm, SWITCHES.refuse))
      ? readFileSync(join(vm, SWITCHES.refuse), "utf8").split("\n").filter((line) => line !== "")
      : [];
    if (!refused.some((refusedPattern) => command.includes(refusedPattern))) {
      await receive(`ACCEPTED ${command}`);
      // An account made is there for the next reading, as on a machine.
      const made = USERADD.exec(command)?.[1];
      if (made !== undefined) addAccount(vm, made);
      // `sitesolide setup` sends its scripts on standard input to `sh -s
      // <tag>`: read and dropped, never recorded, since one of them carries
      // the Cloudflare token. The tag on the command line says which it was.
      const unitWritten = UNIT_WRITE.exec(command)?.[1];
      if (unitWritten !== undefined && existsSync(join(vm, SWITCHES.keepUnits))) {
        mkdirSync(dirname(join(vm, unitWritten)), { recursive: true });
        writeFileSync(join(vm, unitWritten), await Bun.stdin.text());
      } else if (command.includes("/dev/stdin") || SETUP_SCRIPT.test(command)) await Bun.stdin.text();
      // A script handed to `sh -s` on standard input, an install's: recorded,
      // so that a test sees it travelled there and not in the arguments.
      if (command.includes('"/bin/sh" "-s"')) record(`STDIN ${(await Bun.stdin.text()).trimEnd()}`);
      const answers = join(vm, SWITCHES.answers);
      if (existsSync(answers)) {
        const pairs = JSON.parse(readFileSync(answers, "utf8")) as Array<[string, string]>;
        for (const [answerPattern, output] of pairs) {
          if (command.includes(answerPattern)) process.stdout.write(output);
        }
      }
      const action = join(vm, SWITCHES.onFirstAccepted);
      if (existsSync(action)) {
        const { path, content } = JSON.parse(readFileSync(action, "utf8")) as { path: string; content: string };
        rmSync(action);
        mkdirSync(dirname(join(vm, path)), { recursive: true });
        writeFileSync(join(vm, path), content);
      }
      process.exit(0);
    }
  }
  refuse("command refused by the simulated server");
}
