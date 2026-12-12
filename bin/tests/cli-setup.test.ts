import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_HINT, hintFor } from "../cli/hints";
import { MANUAL_REMOVED } from "../cli/dns/registry";
import { CLOUDFLARE } from "../cli/dns/cloudflare";
import {
  accountRun,
  closeSsh,
  directoriesRun,
  fail2banRelease,
  fail2banRun,
  firewallRun,
  packagesRun,
  RESOLVED_DROP_IN,
  RESOLVED_SETTINGS,
  resolverCheck,
  resolverRun,
  sshDisarm,
  sshRun,
  updatesRun,
  type HardenContext,
} from "../cli/harden";
import {
  caddyUnitRun,
  chooseAddresses,
  configGuard,
  judgeFacts,
  machineAddresses,
  MARKER_NAME,
  parseSetupArguments,
  portalPasswordRun,
  preflightAccounts,
  preflightScript,
  readFacts,
  REFUSALS,
  runSetup,
  setupOutput,
  caddyEnvironmentText,
  dnsCredentialsCheck,
  expectedVariables,
  dnsCredentialsRun,
  dnsLeftoversRun,
  CADDY_BUILD,
  type Facts,
  type SetupOptions,
} from "../cli/setup";
import { composeConfig, ConfigurationProblem } from "../cli/config";
import { scriptLabels } from "../cli/steps";
import { tailnetAddresses } from "../cli/tailnet-only";
import { startCloudflareMock, type CloudflareMock } from "./cloudflare-mock";
import { bench, EMAIL, HOST, IPV6, PORTAL_HASH, PORTAL_PASSWORD, printed, TOKEN, ZONE, type Bench } from "./setup-fakes";
import { configFile } from "./config-file";

/**
 * `sitesolide setup`, the whole sequence, against a model of the machine: see
 * setup-fakes.ts. Nothing here opens a connection. The machine is a set of
 * labels its checks report, the kit's scripts are recorded, Cloudflare is a
 * mock on the loopback and the resolver reads that mock's records.
 *
 * What has to hold: the order docs/install.md verified; a second run that
 * changes nothing; a failure that names its step and a run that resumes there;
 * ssh closed to root only once a login as the deploy account is proven; a
 * configuration that names another machine stopping everything before the
 * first connection; and the token and the passwords out of every output.
 */

const HOMES: string[] = [];
let mock: CloudflareMock | null = null;

afterEach(async () => {
  await mock?.stop();
  mock = null;
  for (const home of HOMES.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(): string {
  const folder = mkdtempSync(join(tmpdir(), "setup-home-"));
  HOMES.push(folder);
  return folder;
}

function options(...extra: string[]): SetupOptions {
  const parsed = parseSetupArguments([`root@${HOST}`, "--zone", ZONE, "--email", EMAIL, ...extra]);
  if ("message" in parsed) throw new Error(parsed.message);
  return parsed;
}

function world(machine: Parameters<typeof bench>[2] = {}, mockOptions: Partial<Parameters<typeof startCloudflareMock>[0]> = {}): { b: Bench; home: string; mock: CloudflareMock } {
  mock = startCloudflareMock({ token: TOKEN, zones: [{ id: "zone-1", name: ZONE }], ...mockOptions });
  const folder = home();
  return { b: bench(mock, folder, machine), home: folder, mock };
}

async function setup(b: Bench, given: SetupOptions = options(), print = printed()) {
  const code = await runSetup(given, b.deps(print));
  return { code, print, statuses: print.checks.map((report) => `${report.step}:${report.status}`) };
}

const ORDER = [
  "preflight",
  "configuration",
  "dns",
  "packages",
  "account",
  "firewall",
  "updates",
  "resolver",
  "directories",
  "ssh",
  "fail2ban",
  "caddy",
  "bun",
  "dns-credentials",
  "tls-zone",
  "dns-leftovers",
  "resolution",
  "caddy-zone",
  "caddy-unit",
  "caddy-config",
  "api",
  "gatekeeper",
  "dashboard-password",
  "dashboard",
  "steward",
  "collector",
  "portal-password",
  "portal",
  "loopback",
  "monitor",
  "backups",
  "installer",
  "egress",
];

describe("a blank machine", () => {
  test("every step, in the order docs/install.md verified, then the summary", async () => {
    const { b, home: folder, mock: m } = world();
    const r = await setup(b);
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    // The records made at the start had the whole install to propagate: by
    // the time Caddy needs them, the resolver already sees them.
    expect(r.statuses).toEqual(ORDER.map((step) => `${step}:${step === "resolution" ? "done" : "ok"}`));

    // The kit's scripts, in the brief's order, Caddy's drop-in between the two
    // runs of deploy-caddy.sh.
    const kit = b.timeline.filter((line) => line.startsWith("kit ") || line.endsWith("setup:caddy-unit:run"));
    expect(kit).toEqual([
      "kit deploy-caddy.sh",
      "deploy setup:caddy-unit:run",
      "kit deploy-caddy.sh",
      "kit deploy-api.sh",
      "kit deploy-gatekeeper.sh",
      "kit dashboard-password.sh",
      "kit deploy dashboard",
      "kit deploy-steward.sh",
      "kit deploy-collector.sh",
      "kit deploy portal",
      "kit deploy-loopback.sh close",
      "kit deploy-monitor.sh",
      "kit deploy-backup.sh install",
      "kit deploy-steward.sh",
      "kit deploy-backup.sh enable",
      "kit deploy-installer.sh",
      "kit deploy-egress.sh",
    ]);

    // The loopback rule's conditions.
    expect(b.machine.known.get("loopback")).toEqual(["loopback-table", "loopback-unit"]);

    // The portal's hash went before the portal's deploy, its account first.
    const portalRun = b.machine.calls.find((call) => call.tag === "setup:portal-password:run")!;
    expect(portalRun.input).toContain(`PASSWORD_HASH=${PORTAL_HASH}`);
    expect(portalRun.input.indexOf("useradd --system --no-create-home --shell /usr/sbin/nologin site-portal")).toBeLessThan(portalRun.input.indexOf("PASSWORD_HASH"));
    expect(portalRun.input).toContain("install -m 600 -o site-portal -g site-portal /dev/stdin /etc/sitesolide/portal.env");

    // The records, at the start, and the configuration as init writes it.
    expect(m.records.map((record) => `${record.name} ${record.type} ${record.content}`).sort()).toEqual([
      `*.${ZONE} A ${HOST}`,
      `*.${ZONE} AAAA ${IPV6}`,
      `${ZONE} A ${HOST}`,
      `${ZONE} AAAA ${IPV6}`,
    ]);
    // Its installation's entry, under its zone, which the key says.
    const config = JSON.parse(readFileSync(join(folder, ".config", "sitesolide", "config.json"), "utf8"));
    expect(config).toEqual({ installations: { [ZONE]: { server: `deploy@${HOST}`, email: EMAIL } } });
    const marker = JSON.parse(readFileSync(join(folder, ".config", "sitesolide", MARKER_NAME), "utf8"));
    expect(marker.installations[ZONE].server).toBe(`deploy@${HOST}`);

    // Every script ran with the settings of the machine being installed, and
    // the installation named, so that bin/config.sh reads its entry.
    for (const task of b.kit.tasks) {
      expect(task.environment.SITESOLIDE_SERVER).toBe(`deploy@${HOST}`);
      expect(task.environment.SITESOLIDE_ZONE).toBe(ZONE);
      expect(task.environment.SITESOLIDE_EMAIL).toBe(EMAIL);
      expect(task.environment.SITESOLIDE_ON).toBe(ZONE);
    }

    const result = r.print.results[0]!;
    expect(result.dashboard).toBe(`https://dashboard.${ZONE}`);
    expect(result.portal).toBe(`https://portal.${ZONE}`);
    expect(result.already).toEqual(["resolution"]);
    expect(r.print.lines).toContain(`-> sitesolide is installed on deploy@${HOST}`);
    expect(r.print.lines.join("\n")).toContain("sitesolide deploy");
    expect(r.print.lines.join("\n")).toContain("monitor/README.md");
  });

  test("the same command again reads everything and changes nothing", async () => {
    const { b, mock: m } = world();
    expect((await setup(b)).code).toBe(0);
    const runs = b.machine.runs().length;
    const tasks = b.kit.tasks.length;
    const writes = m.writes().length;
    const drawn = b.drawn.count;

    const again = await setup(b);
    expect(again.code).toBe(0);
    // root may no longer log in: setup's marker says so, and the second run
    // goes through the deploy account without knocking as root first.
    expect(again.print.lines).toContain("   root may no longer log in: going on as deploy");
    expect(again.print.errors).toEqual([]);
    expect(b.machine.refusedLogins).toEqual([]);
    expect(again.statuses).toEqual(["preflight:ok", ...ORDER.slice(1).map((step) => `${step}:done`)]);
    expect(b.machine.runs().length).toBe(runs);
    expect(b.kit.tasks.length).toBe(tasks);
    expect(m.writes().length).toBe(writes);
    expect(b.drawn.count).toBe(drawn);
    expect(again.print.secrets).toEqual([]);
    expect(again.print.lines).toContain(`-> deploy@${HOST} was already installed: nothing was changed`);
    expect(again.print.results[0]!.ran).toEqual([]);
  });
});

describe("a failure, then the same command again", () => {
  test("stops at the step, says what to inspect and how to resume; the next run starts there", async () => {
    const { b } = world();
    b.kit.failing.add("deploy-api.sh");
    const first = await setup(b);
    expect(first.code).toBe(1);
    expect(first.statuses.at(-1)).toBe("api:fail");
    expect(first.statuses).not.toContain("gatekeeper:ok");
    const error = first.print.errors[0]!;
    expect(error.message).toBe("setup stopped at api: bin/deploy-api.sh failed (exit code 1)");
    expect(error.details).toContain(`inspect: ssh deploy@${HOST} 'sudo journalctl -u sitesolide-api -n 50'`);
    expect(error.details).toContain("run the same command again to resume: the steps already done are skipped");
    expect(hintFor(error.message)).toContain("resumes at that step");

    const before = b.machine.runs().length;
    const second = await setup(b);
    expect(second.code).toBe(0);
    const index = ORDER.indexOf("api");
    expect(second.statuses.slice(1, index)).toEqual(ORDER.slice(1, index).map((step) => `${step}:done`));
    expect(second.statuses[index]).toBe("api:ok");
    // Nothing done before the failure ran again: no run on the machine for
    // the hardening or Caddy, and no second dashboard password.
    const rerun = b.machine.runs().slice(before);
    expect(rerun).toEqual(["setup:portal-password:run"]);
    expect(b.kit.tasks.filter((task) => task.name === "dashboard-password.sh")).toHaveLength(1);
  });

  test("a run on the machine that fails stops there too, with the end of what it said", async () => {
    const { b } = world();
    b.machine.failing.add("setup:caddy:run");
    const r = await setup(b);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe("setup stopped at caddy: Caddy could not be installed (exit code 1)");
    expect(r.print.errors[0]!.details).toContain("E: the run of caddy broke");
  });

  test("Caddy is built on the machine from the kit's pinned build, never by Caddy's build service, and the script parses", async () => {
    const { b } = world();
    expect((await setup(b)).code).toBe(0);
    const script = b.machine.calls.find((call) => call.tag === "setup:caddy:run")!.input;
    const commands = script.split("\n").filter((line) => !line.trimStart().startsWith("#"));
    expect(commands.filter((line) => line.includes("add-package") || line.includes("caddyserver.com"))).toEqual([]);
    // The build travels whole inside the script, then runs with the module.
    expect(script).toContain(readFileSync(join(import.meta.dir, "..", "..", CADDY_BUILD), "utf8"));
    expect(script).toContain('sh "$caddy_build/build.sh" github.com/caddy-dns/cloudflare dns.providers.cloudflare "$caddy_build/caddy"');
    expect(script).toContain('install -m 0755 "$caddy_build/caddy" /usr/bin/caddy');
    // The package held, so that no apt upgrade puts back a binary without the module.
    expect(script).toContain("apt-mark hold caddy");
    expect(Bun.spawnSync(["sh", "-n"], { stdin: new TextEncoder().encode(script) }).exitCode).toBe(0);
  });

  test("the portal's password drawn before a failure is still shown, once", async () => {
    const { b } = world();
    b.kit.failing.add("deploy portal");
    const r = await setup(b);
    expect(r.code).toBe(1);
    expect(r.print.secrets).toHaveLength(1);
    expect(r.print.secrets[0]!.join("\n")).toContain(PORTAL_PASSWORD);
  });
});

describe("closing ssh to root", () => {
  test("the proof comes first, and every command after the change goes through the deploy account", async () => {
    const { b } = world();
    expect((await setup(b)).code).toBe(0);
    const tags = b.machine.calls.map((call) => `${call.account} ${call.tag}`);
    const proof = tags.indexOf("deploy sudo -n true");
    const change = tags.indexOf("root setup:ssh:run");
    expect(proof).toBeGreaterThan(tags.indexOf("root setup:account:run"));
    expect(proof).toBeLessThan(change);
    // After the change: a second login reads the settings in effect, then disarms.
    expect(tags.slice(change + 1, change + 3)).toEqual(["deploy setup:ssh:check", "deploy setup:ssh:disarm"]);
    expect(b.machine.calls.slice(change + 1).every((call) => call.account === "deploy")).toBe(true);
    expect(b.machine.logins.has("root")).toBe(false);
  });

  test("a login as the deploy account that cannot be proven leaves sshd exactly as it was", async () => {
    const { b } = world();
    b.machine.breakProof = true;
    const r = await setup(b);
    expect(r.code).toBe(1);
    expect(r.statuses.at(-1)).toBe("ssh:fail");
    expect(r.print.errors[0]!.message).toBe(`setup stopped at ssh: no login as deploy@${HOST} could be proven: sshd was left exactly as it was`);
    expect(b.machine.runs()).not.toContain("setup:ssh:run");
    expect(b.machine.logins.has("root")).toBe(true);
    expect(hintFor(r.print.errors[0]!.message)).toContain("never edit sshd's configuration by hand");
  });

  test("the change: sshd -t before the reload, a safety net armed before it, the drop-in read first", () => {
    const script = sshRun("deploy");
    const lines = script.split("\n");
    const check = lines.findIndex((line) => line.includes("sshd -t"));
    const arm = lines.findIndex((line) => line.startsWith("systemd-run") && line.includes("sitesolide-ssh-rollback"));
    const reload = lines.findIndex((line) => line.startsWith("systemctl reload ssh"));
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(arm);
    expect(arm).toBeLessThan(reload);
    expect(script).toContain("--on-active=120");
    expect(script).toContain("/etc/ssh/sshd_config.d/00-sitesolide.conf");
    // A refused drop-in is withdrawn, and the previous one put back.
    expect(script).toContain('if [ -f "$drop_in.before" ]; then mv "$drop_in.before" "$drop_in"; else rm -f "$drop_in"; fi');
    for (const setting of ["PermitRootLogin no", "PasswordAuthentication no", "KbdInteractiveAuthentication no"]) expect(script).toContain(setting);
    expect(sshDisarm()).toContain("systemctl stop sitesolide-ssh-rollback.timer");
  });

  test("a change sshd refuses stops the step, and nothing runs as the deploy account after it", async () => {
    const calls: string[] = [];
    const context: HardenContext = {
      host: HOST,
      operator: "root",
      deployUser: "deploy",
      sshPort: 22,
      accountReady: true,
      clientAddress: null,
      ignoredAddress: null,
      machine: {
        exec: async (account, command, given = {}) => {
          calls.push(`${account} ${command}`);
          if (command.includes("setup:ssh:run")) return { code: 1, output: "", error: "sshd -t refused the configuration: the drop-in was withdrawn, nothing was reloaded" };
          return { code: 0, output: given.input?.includes("check") ? "check: done\n" : "", error: "" };
        },
      },
    };
    await expect(closeSsh(context)).rejects.toThrow("sshd refused the change");
    expect(calls).toEqual(["deploy sudo -n true", "root sh -s setup:ssh:run"]);
    expect(context.operator).toBe("root");
  });

  test("connected as a sudoer, the hardening goes through sudo -n, and that account deploys", async () => {
    const { b } = world({ sudoer: { name: "admin", sudo: true }, deployUser: "admin" });
    const given = parseSetupArguments([`admin@${HOST}`, "--zone", ZONE, "--email", EMAIL]);
    if ("message" in given) throw new Error(given.message);
    expect(given.user).toBe("admin");
    const r = await setup(b, given);
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    const scripts = b.machine.calls.filter((call) => call.tag.startsWith("setup:") && call.tag !== "setup:preflight:read");
    expect(scripts.every((call) => call.account === "admin" && call.command.startsWith("sudo -n sh -s "))).toBe(true);
    // No keys to copy from oneself.
    expect(b.machine.calls.find((call) => call.tag === "setup:account:check")!.input).not.toContain("ssh-keys");
  });

  test("the firewall keeps the port ssh answered on, opened before the default turns to deny", () => {
    const script = firewallRun(2222);
    expect(script).toContain("for port in 80 443; do");
    // Opened to all only when no rule lets ssh in: a restriction an earlier run laid stays.
    expect(script).toContain("|| ufw allow 2222/tcp");
    expect(script.indexOf("ufw allow")).toBeLessThan(script.indexOf("ufw default deny incoming"));
    expect(script.indexOf("ufw default deny incoming")).toBeLessThan(script.indexOf("ufw --force enable"));
  });
});

describe("the configuration already on the workstation", () => {
  function configure(folder: string, contents: string, marker?: Record<string, string>): void {
    const dir = join(folder, ".config", "sitesolide");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "config.json"), contents);
    if (marker !== undefined) writeFileSync(join(dir, MARKER_NAME), JSON.stringify(marker));
  }

  test("another server: refused before the first connection, and the file left as it was", async () => {
    const { b, home: folder } = world();
    const config = configFile({ server: "deploy@198.51.100.7", zone: ZONE, email: EMAIL });
    configure(folder, config);
    const r = await setup(b);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe("the configuration names another server: deploy@198.51.100.7");
    expect(r.print.errors[0]!.details.join("\n")).toContain("--on <zone> names it on every command");
    expect(hintFor(r.print.errors[0]!.message)).toContain("do not edit, move or delete that configuration");
    expect(b.machine.calls).toEqual([]);
    expect(readFileSync(join(folder, ".config", "sitesolide", "config.json"), "utf8")).toBe(config);
    expect(existsSync(join(folder, ".config", "sitesolide", MARKER_NAME))).toBe(false);
  });

  test("another zone is another installation: its entry kept as it was, this zone's added beside it", async () => {
    const { b, home: folder } = world();
    configure(folder, configFile({ server: "deploy@198.51.100.7", zone: "other-zone.invalid", email: EMAIL, vault: "~/other" }));
    const r = await setup(b);
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    // The other installation untouched, and this one beside it.
    expect(JSON.parse(readFileSync(join(folder, ".config", "sitesolide", "config.json"), "utf8"))).toEqual({
      installations: {
        "other-zone.invalid": { server: "deploy@198.51.100.7", email: EMAIL, vault: "~/other" },
        [ZONE]: { server: `deploy@${HOST}`, email: EMAIL },
      },
    });
    // With two installations, the next commands name this one.
    expect(r.print.lines.join("\n")).toContain(`sitesolide deploy --on ${ZONE}`);
  });

  test("an entry of this zone naming another server is refused, the other installations untouched; a name for another zone too", async () => {
    const { b, home: folder } = world();
    const config = { installations: { "other-zone.invalid": { server: `deploy@${HOST}`, email: EMAIL }, [ZONE]: { server: "deploy@198.51.100.7", email: EMAIL } } };
    configure(folder, JSON.stringify(config));
    const r = await setup(b);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe("the configuration names another server: deploy@198.51.100.7");
    expect(JSON.parse(readFileSync(join(folder, ".config", "sitesolide", "config.json"), "utf8"))).toEqual(config);
    expect(b.machine.calls).toEqual([]);
    const print = printed();
    expect(await runSetup(options(), b.deps(print, { environment: { SITESOLIDE_ON: "other-zone.invalid" } }))).toBe(1);
    expect(print.errors[0]!.message).toBe(`--on or SITESOLIDE_ON names other-zone.invalid, and setup was asked for the zone ${ZONE}`);
    expect(b.machine.calls).toEqual([]);
  });

  test("setup's marker is kept per zone: installing a second installation leaves the first one's", async () => {
    const { b, home: folder } = world();
    const dir = join(folder, ".config", "sitesolide");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, MARKER_NAME), JSON.stringify({ server: "deploy@198.51.100.7", zone: "first.invalid", startedAt: "2026-01-01T00:00:00.000Z", rootClosed: true }));
    expect((await setup(b)).code).toBe(0);
    const markers = JSON.parse(readFileSync(join(dir, MARKER_NAME), "utf8")).installations;
    expect(markers["first.invalid"]).toEqual({ server: "deploy@198.51.100.7", startedAt: "2026-01-01T00:00:00.000Z", rootClosed: true });
    expect(markers[ZONE]).toMatchObject({ server: `deploy@${HOST}` });
  });

  test("SITESOLIDE_ZONE naming another zone, or another account: refused the same way", async () => {
    const zone = world();
    const print = printed();
    expect(await runSetup(options(), zone.b.deps(print, { environment: { SITESOLIDE_ZONE: "other-zone.invalid" } }))).toBe(1);
    expect(print.errors[0]!.message).toBe("the configuration names another zone: other-zone.invalid");
    expect(zone.b.machine.calls).toEqual([]);
    await mock?.stop();

    const account = world();
    configure(account.home, configFile({ server: `clement@${HOST}`, zone: ZONE, email: EMAIL }));
    const s = await setup(account.b);
    expect(s.print.errors[0]!.message).toBe(`the configuration names another account on this server: clement@${HOST}`);
    expect(s.print.errors[0]!.details).toContain("pass --user clement to keep it");
    expect(account.b.machine.calls).toEqual([]);
  });

  test("SITESOLIDE_SERVER in the environment counts as the configuration does", async () => {
    const { b } = world();
    const print = printed();
    const code = await runSetup(options(), b.deps(print, { environment: { SITESOLIDE_SERVER: "deploy@198.51.100.7" } }));
    expect(code).toBe(1);
    expect(print.errors[0]!.message).toBe("the configuration names another server: deploy@198.51.100.7");
  });

  test("this very machine, installed without setup: only read, and refused while a step is not done", async () => {
    const { b, home: folder, mock: m } = world();
    configure(folder, configFile({ server: `deploy@${HOST}`, zone: ZONE, email: EMAIL }));
    const r = await setup(b);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe(`${HOST} is the configured server, installed without setup, and setup would change it`);
    expect(r.print.errors[0]!.details[0]).toStartWith("not done: dns");
    expect(b.machine.runs()).toEqual([]);
    expect(b.kit.tasks).toEqual([]);
    expect(m.requests).toEqual([]);
  });

  test("this very machine, installed without setup, every step done: a report, and nothing changed", async () => {
    const { b, home: folder, mock: m } = world();
    expect((await setup(b)).code).toBe(0);
    rmSync(join(folder, ".config", "sitesolide", MARKER_NAME));
    const runs = b.machine.runs().length;
    const writes = m.writes().length;
    const r = await setup(b);
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.print.lines).toContain("-> every step is done: nothing to do");
    expect(r.statuses.slice(1).every((status) => status.endsWith(":done"))).toBe(true);
    expect(b.machine.runs().length).toBe(runs);
    expect(m.writes().length).toBe(writes);
  });

  test("setup's own install, stopped half way: resumed, and said so", async () => {
    const { b, home: folder } = world();
    b.kit.failing.add("deploy-api.sh");
    expect((await setup(b)).code).toBe(1);
    const r = await setup(b);
    expect(r.code).toBe(0);
    expect(r.print.lines).toContain(`   resuming the install ${join(folder, ".config", "sitesolide", "config.json")} records`);
  });

  test("a marker left by an install whose configuration is gone is replaced, not trusted", async () => {
    const { b, home: folder } = world();
    const dir = join(folder, ".config", "sitesolide");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, MARKER_NAME), JSON.stringify({ server: "deploy@198.51.100.7", zone: "old.invalid", startedAt: "" }));
    expect((await setup(b)).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, MARKER_NAME), "utf8")).installations[ZONE]).toMatchObject({ server: `deploy@${HOST}` });
  });

  test("a team member's configuration, with an address and no server, is completed and kept", async () => {
    const { b, home: folder } = world();
    configure(folder, configFile({ zone: ZONE, api: `https://dashboard.${ZONE}`, vault: "~/vault" }));
    expect((await setup(b)).code).toBe(0);
    const config = JSON.parse(readFileSync(join(folder, ".config", "sitesolide", "config.json"), "utf8"));
    expect(config).toEqual({ installations: { [ZONE]: { server: `deploy@${HOST}`, email: EMAIL, vault: "~/vault", api: `https://dashboard.${ZONE}` } } });
  });

  test("the guard compares machines, not spellings", async () => {
    const machines = { "web.example.invalid": [HOST], [HOST]: [HOST] } as Record<string, string[]>;
    const same = async (a: string, b: string) => (machines[a] ?? [a]).some((address) => (machines[b] ?? [b]).includes(address));
    const wanted = { host: HOST, user: "deploy", zone: ZONE };
    expect((await configGuard("c", { server: "deploy@web.example.invalid", zone: ZONE }, null, wanted, same)).kind).toBe("installed");
    expect((await configGuard("c", { server: "deploy@web.example.invalid", zone: ZONE }, { server: `deploy@${HOST}`, zone: ZONE, startedAt: "" }, wanted, same)).kind).toBe("ours");
    expect((await configGuard("c", {}, null, wanted, same)).kind).toBe("fresh");
    expect((await configGuard("c", { zone: ZONE }, null, wanted, same)).kind).toBe("fresh");
    // A marker for another zone is not this install's.
    expect((await configGuard("c", { server: `deploy@${HOST}`, zone: ZONE }, { server: `deploy@${HOST}`, zone: "x.invalid", startedAt: "" }, wanted, same)).kind).toBe("installed");
  });

  test("SITESOLIDE_CONFIG_DIR: a configuration folder elsewhere, which every script receives", async () => {
    const { b, home: folder } = world();
    configure(folder, configFile({ server: "deploy@198.51.100.7", zone: "production.invalid", email: EMAIL }));
    const second = join(folder, "second");
    const print = printed();
    const code = await runSetup(options(), b.deps(print, { environment: { SITESOLIDE_CONFIG_DIR: second } }));
    expect(print.errors).toEqual([]);
    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(join(second, "config.json"), "utf8")).installations[ZONE].server).toBe(`deploy@${HOST}`);
    expect(JSON.parse(readFileSync(join(folder, ".config", "sitesolide", "config.json"), "utf8")).installations["production.invalid"].server).toBe("deploy@198.51.100.7");
    for (const task of b.kit.tasks) expect(task.environment.SITESOLIDE_CONFIG_DIR).toBe(second);
    expect(print.lines.join("\n")).toContain(`SITESOLIDE_CONFIG_DIR=${second} sitesolide deploy`);
  });
});

describe("the preflight", () => {
  test("a system other than Debian 13 is refused after one read, unless --any-os", async () => {
    const { b } = world({ facts: { os: "ubuntu", version: "24.04", system: "Ubuntu 24.04.1 LTS" } });
    const r = await setup(b);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe(`${HOST} runs Ubuntu 24.04.1 LTS, not Debian 13`);
    expect(hintFor(r.print.errors[0]!.message)).toContain("--any-os is the owner's decision alone");
    expect(b.machine.calls.map((call) => call.tag)).toEqual(["setup:preflight:read"]);

    const anyway = await setup(b, options("--any-os"));
    expect(anyway.code).toBe(0);
  });

  test("an account without passwordless sudo, too little disk, another zone: refused before any step", () => {
    const facts: Facts = { os: "debian", version: "13", system: "Debian", architecture: "amd64", uid: 1000, freeKb: 40 * 1024 * 1024, sshPort: 22, clientAddress: null, connection: { client: null, local: null, port: null, device: null }, sudo: "yes", zone: null, tailnetOnly: false, ipv4: HOST, ipv6: null, tailnet: { ipv4: null, ipv6: null } };
    const given = { host: HOST, zone: ZONE, anyOs: false };
    expect(judgeFacts(facts, given, "admin")).toBeNull();
    expect(judgeFacts({ ...facts, sudo: "no" }, given, "admin")?.message).toBe(`admin@${HOST} has no sudo without a password`);
    expect(judgeFacts({ ...facts, freeKb: 1024 * 1024 }, given, "admin")?.message).toBe(`only 1.0 GB free on / of ${HOST}, setup needs 2 GB`);
    expect(judgeFacts({ ...facts, zone: "production.invalid" }, given, "admin")?.message).toBe(`${HOST} already serves the zone production.invalid`);
    expect(judgeFacts({ ...facts, architecture: "riscv64" }, given, "admin")?.message).toBe(`unsupported architecture on ${HOST}: riscv64`);
  });

  test("a machine nobody can log into: unreachable, nothing else tried", async () => {
    const { b } = world();
    b.machine.logins.clear();
    const r = await setup(b);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe(`cannot reach root@${HOST} over SSH`);
    expect(r.print.errors[0]!.details[0]).toContain("Permission denied (publickey)");
    // A fresh install knows no other account: it never tries one that may not exist.
    expect(b.machine.calls.map((call) => `${call.account} ${call.tag}`)).toEqual(["root setup:preflight:read"]);
  });

  test("the machine's addresses: the default route's interface, public, stable", () => {
    const route4 = JSON.stringify([{ dst: "default", dev: "eth0" }]);
    const route6 = JSON.stringify([{ dst: "default", dev: "eth0" }]);
    const addresses = JSON.stringify([
      { ifname: "docker0", addr_info: [{ family: "inet", local: "172.17.0.1", scope: "global" }] },
      {
        ifname: "eth0",
        addr_info: [
          { family: "inet", local: HOST, scope: "global" },
          { family: "inet6", local: "2001:db8::99", scope: "global", temporary: true },
          { family: "inet6", local: "fd00::1", scope: "global" },
          { family: "inet6", local: IPV6, scope: "global" },
        ],
      },
    ]);
    expect(machineAddresses(route4, route6, addresses)).toEqual({ ipv4: HOST, ipv6: IPV6 });
    expect(machineAddresses(route4, "", addresses)).toEqual({ ipv4: HOST, ipv6: null });
  });

  test("the address the records point at: the host given, else the machine's own, never a private one", () => {
    expect(chooseAddresses(HOST, { ipv4: "10.0.0.5", ipv6: null })).toEqual({ ipv4: HOST, ipv6: null });
    expect(chooseAddresses("web.example.invalid", { ipv4: HOST, ipv6: IPV6 })).toEqual({ ipv4: HOST, ipv6: IPV6 });
    const refused = chooseAddresses("web.example.invalid", { ipv4: "10.0.0.5", ipv6: null });
    expect("message" in refused && refused.message).toBe("the machine's IPv4 is private, 10.0.0.5: it is behind a NAT");
  });

  test("an answer that is not the preflight's is not read as one", () => {
    expect(readFacts('Please login as the user "debian" rather than the user "root".\n')).toBeNull();
    const facts = readFacts(`os=debian\nversion=13\nssh=198.51.100.2 50000 ${HOST} 2222\nsudo=root\nfree=100\nend=preflight\n`);
    expect(facts?.sshPort).toBe(2222);
    expect(facts?.zone).toBeNull();
  });
});

describe("the DNS credentials, Cloudflare's token by default", () => {
  test("never printed, never in a command line nor a script's environment: only in the script that writes it", async () => {
    const { b, mock: m } = world();
    const r = await setup(b);
    expect(r.code).toBe(0);
    expect(r.print.everything()).not.toContain(TOKEN);
    expect(r.print.secrets.join("\n")).not.toContain(TOKEN);
    for (const call of b.machine.calls) expect(call.command).not.toContain(TOKEN);
    for (const task of b.kit.tasks) expect(JSON.stringify(task.environment)).not.toContain(TOKEN);
    const carrying = b.machine.calls.filter((call) => call.input.includes(TOKEN)).map((call) => call.tag);
    expect(carrying).toEqual(["setup:dns-credentials:run"]);
    // The check compares fingerprints: the machine computes the file's.
    const fingerprint = new Bun.CryptoHasher("sha256").update(TOKEN).digest("hex");
    expect(b.machine.calls.filter((call) => call.tag === "setup:dns-credentials:check").at(-1)!.input).toContain(fingerprint);
    for (const request of m.requests) {
      expect(request.url).not.toContain(TOKEN);
      expect(request.authorization).toBe(`Bearer ${TOKEN}`);
    }
  });

  test("the file is written root:caddy 0640 from standard input, exactly as setup has always written Cloudflare's", () => {
    const text = caddyEnvironmentText(CLOUDFLARE, { CLOUDFLARE_API_TOKEN: TOKEN });
    expect(text).toBe(`CLOUDFLARE_API_TOKEN=${TOKEN}\n`);
    const script = dnsCredentialsRun(text);
    expect(script).toContain(`cat > "$next" <<'VARIABLES'\nCLOUDFLARE_API_TOKEN=${TOKEN}\nVARIABLES`);
    expect(script).toContain(`install -m 0640 -o root -g caddy "$next" /etc/caddy/cloudflare.env`);
    expect(dnsCredentialsCheck(null)).not.toContain("env-same");
  });

  test("a value a single quote cannot hold is refused; any other that a shell would read otherwise is quoted", () => {
    for (const value of [`${TOKEN}'`, `${TOKEN}\\`, `${TOKEN}\nX=1`, `${TOKEN}\u00e9`]) {
      expect(() => caddyEnvironmentText(CLOUDFLARE, { CLOUDFLARE_API_TOKEN: value })).toThrow("cannot be written");
    }
    expect(caddyEnvironmentText(CLOUDFLARE, { CLOUDFLARE_API_TOKEN: "abcdefgh;touch>X" })).toBe("CLOUDFLARE_API_TOKEN='abcdefgh;touch>X'\n");
  });

  test("the check reads each value as systemd would, so that a hand-written file holding the right token is the right file", () => {
    const check = dnsCredentialsCheck(expectedVariables(CLOUDFLARE, { CLOUDFLARE_API_TOKEN: TOKEN }));
    const folder = mkdtempSync(join(tmpdir(), "envcheck-"));
    HOMES.push(folder);
    const file = join(folder, "env");
    const verdict = (text: string): string => {
      writeFileSync(file, text);
      return Bun.spawnSync(["bash", "-c", check.replaceAll("/etc/caddy/cloudflare.env", file)], { stdout: "pipe" }).stdout.toString();
    };
    for (const text of [`CLOUDFLARE_API_TOKEN=${TOKEN}\n`, `# by hand\nCLOUDFLARE_API_TOKEN=${TOKEN}\r\n`, `CLOUDFLARE_API_TOKEN=${TOKEN}`, `  CLOUDFLARE_API_TOKEN='${TOKEN}'\n`]) {
      expect({ text, verdict: verdict(text) }).toEqual({ text, verdict: expect.not.stringContaining("env-same") });
    }
    expect(verdict(`CLOUDFLARE_API_TOKEN=${TOKEN}x\n`)).toContain("env-same");
  });

  test("taking the previous provider's credentials out keeps the file's time: Caddy, started before, needs no restart over it", () => {
    const folder = mkdtempSync(join(tmpdir(), "leftovers-"));
    HOMES.push(folder);
    const file = join(folder, "cloudflare.env");
    writeFileSync(file, `SITESOLIDE_DNS_ROUTE53_ACCESS_KEY_ID=AKIAEXAMPLE\nCLOUDFLARE_API_TOKEN=${TOKEN}\n`);
    const then = new Date("2026-10-22T10:00:00Z");
    utimesSync(file, then, then);
    // install as GNU's: -p keeps the source's times; the owner, root:caddy, is not ours to give here.
    const stubs = join(folder, "stubs");
    mkdirSync(stubs);
    writeFileSync(join(stubs, "install"), '#!/bin/sh\nkeep=""\nwhile [ "$#" -gt 2 ]; do case "$1" in -p) keep=yes; shift ;; -m|-o|-g) shift 2 ;; *) shift ;; esac; done\ncat "$1" > "$2"\n[ -z "$keep" ] || touch -r "$1" "$2"\n');
    chmodSync(join(stubs, "install"), 0o755);
    const script = dnsLeftoversRun(caddyEnvironmentText(CLOUDFLARE, { CLOUDFLARE_API_TOKEN: TOKEN }))
      .replace(/^export PATH=.*$/m, `export PATH=${stubs}:/usr/bin:/bin`)
      .replaceAll("/etc/caddy/cloudflare.env", file);
    const run = Bun.spawnSync(["sh", "-s"], { stdin: new TextEncoder().encode(script), stdout: "pipe", stderr: "pipe" });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(`CLOUDFLARE_API_TOKEN=${TOKEN}\n`);
    expect(statSync(file).mtime.getTime()).toBe(then.getTime());
  });

  test("the file means to bash, which sources it as root, exactly what it means to systemd", () => {
    const values = ["abcdefgh;touch>PWNED", "abcdefgh&touch>PWNED", "abc|tee>PWNED", "a:~root", "rg(prod)", "with space", 'with"double', "dollar$HOME", "back`tick`"];
    for (const value of values) {
      const text = caddyEnvironmentText(CLOUDFLARE, { CLOUDFLARE_API_TOKEN: value });
      const folder = mkdtempSync(join(tmpdir(), "envfile-"));
      HOMES.push(folder);
      writeFileSync(join(folder, "env"), text);
      const shell = Bun.spawnSync(["bash", "-c", `set -a; . ./env; set +a; printf %s "$CLOUDFLARE_API_TOKEN"`], { cwd: folder, stdout: "pipe", stderr: "pipe" });
      expect({ value, read: shell.stdout.toString() }).toEqual({ value, read: value });
      expect(existsSync(join(folder, "PWNED"))).toBe(false);
    }
  });

  test("no token anywhere: the DNS step stops and says where to put one", async () => {
    mock = startCloudflareMock({ token: TOKEN, zones: [{ id: "zone-1", name: ZONE }] });
    const b = bench(mock, home(), { token: null });
    const r = await setup(b);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe("setup stopped at dns: no Cloudflare credentials");
    expect(hintFor(r.print.errors[0]!.message)).toContain("never pass it as an argument");
    expect(mock.requests).toEqual([]);
  });

  test("with the records resolving and the file on the machine, no token is needed", async () => {
    const { b } = world();
    expect((await setup(b)).code).toBe(0);
    const print = printed();
    const code = await runSetup(options(), b.deps(print, { dnsCredentials: async () => null }));
    expect(code).toBe(0);
    expect(print.checks.find((report) => report.step === "dns-credentials")!.status).toBe("done");
  });

  test("a machine holding another token gets the one given, and Caddy is restarted to read it", async () => {
    const { b } = world();
    expect((await setup(b)).code).toBe(0);
    b.machine.labels.delete("env-same");
    const r = await setup(b);
    expect(r.code).toBe(0);
    expect(r.print.checks.find((report) => report.step === "dns-credentials")!.detail).toBe("/etc/caddy/cloudflare.env held other values, now Cloudflare's");
    expect(b.machine.runs().filter((tag) => tag === "setup:dns-credentials:run")).toHaveLength(2);
    // The policy file already right, the restart is this step's: once, after the write.
    expect(b.machine.runs().filter((tag) => tag === "setup:caddy-restart:run")).toHaveLength(1);
    expect(b.machine.runs().indexOf("setup:caddy-restart:run")).toBeGreaterThan(b.machine.runs().lastIndexOf("setup:dns-credentials:run"));
  });
});

describe("switching the zone's DNS on an installed machine", () => {
  /**
   * A machine set up through Cloudflare, its configuration then given
   * `configured`, the machine reporting the labels of `stale` missing, and
   * setup run again with `given`.
   */
  async function switched(given: SetupOptions, stale: string[], configured: Record<string, string> = {}, failTlsZone = false) {
    const { b, home: folder, mock: m } = world();
    expect((await setup(b)).code).toBe(0);
    const configFile = join(folder, ".config", "sitesolide", "config.json");
    const written = JSON.parse(readFileSync(configFile, "utf8")) as { installations: Record<string, Record<string, string>> };
    writeFileSync(configFile, JSON.stringify({ installations: { [ZONE]: { ...written.installations[ZONE], ...configured } } }));
    for (const label of stale) b.machine.labels.delete(label);
    if (failTlsZone) b.machine.failing.add("setup:tls-zone:run");
    const calls = b.machine.calls.length;
    const requests = m.requests.length;
    const r = await setup(b, given);
    return {
      ...r,
      b,
      configFile,
      runs: () => b.machine.calls.slice(calls).filter((call) => call.tag.endsWith(":run")).map((call) => call.tag),
      calls: () => b.machine.calls.slice(calls),
      requests: () => m.requests.slice(requests),
    };
  }

  /** What a machine set up with a provider since removed reports to a run for Cloudflare: neither its module, nor its token, nor its policy, and the old provider's lines. */
  const REMOVED_PROVIDER = ["dns-module", "env-same", "tls-zone-same", "env-own-only"];

  test("a tls-zone step that fails leaves the previous provider's credentials in place for the policy still in service", async () => {
    const r = await switched(options("--dns", "cloudflare"), REMOVED_PROVIDER, { dns: "route53" }, true);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toStartWith("setup stopped at tls-zone");
    expect(r.runs()).not.toContain("setup:dns-leftovers:run");
  });

  test("a configuration naming a provider since removed: refused before anything reaches the machine, the way out said", async () => {
    const r = await switched(options(), REMOVED_PROVIDER, { dns: "route53" });
    expect(r.code).toBe(1);
    const error = r.print.errors[0]!;
    expect(error.message).toBe("setup: dns in the configuration is not valid: route53");
    const details = error.details.join("\n");
    expect(details).toContain("the other DNS providers were removed: a machine set up with one goes on serving as it is");
    expect(details).toContain("setup --dns cloudflare, once the zone's DNS is at Cloudflare; see docs/upgrading.md");
    expect(hintFor(error.message)).toContain("docs/upgrading.md");
    expect(r.calls()).toEqual([]);
    expect(r.requests()).toEqual([]);
    expect(JSON.parse(readFileSync(r.configFile, "utf8")).installations[ZONE].dns).toBe("route53");
  });

  test("that machine moved with --dns cloudflare: the token joins the old lines, Caddy restarts once with Cloudflare's policy, and only then do the old lines go", async () => {
    const r = await switched(options("--dns", "cloudflare"), REMOVED_PROVIDER, { dns: "route53" });
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    const runs = r.runs();
    expect(r.b.machine.calls.find((call) => call.tag === "setup:caddy:run")!.input).toContain('sh "$caddy_build/build.sh" github.com/caddy-dns/cloudflare dns.providers.cloudflare');
    // Every credential line but Cloudflare's is kept: the old provider's, for the policy still in service.
    expect(r.b.machine.calls.filter((call) => call.tag === "setup:dns-credentials:run").at(-1)!.input).toContain("grep -Ev '^[[:space:]]*(CLOUDFLARE_API_TOKEN)='");
    expect(r.b.machine.calls.filter((call) => call.tag === "setup:tls-zone:run").at(-1)!.input).toContain("dns cloudflare {env.CLOUDFLARE_API_TOKEN}");
    const order = ["setup:dns-credentials:run", "setup:tls-zone:run", "setup:dns-leftovers:run"].map((tag) => runs.lastIndexOf(tag));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    // No restart of its own before the policy changes: the tls-zone step's is the one.
    expect(runs.filter((tag) => tag === "setup:caddy-restart:run")).toEqual([]);
    expect(JSON.parse(readFileSync(r.configFile, "utf8")).installations[ZONE].dns).toBeUndefined();
  });

  /** What a machine set up with manual DNS reports to a run for Cloudflare: the stock Caddy, no token, the on-demand policy. */
  const MANUAL_MACHINE = ["dns-module", "caddy-held", "env-same", "tls-zone-same"];

  test("a configuration recording manual DNS, removed: refused before anything reaches the machine, the way out said, nothing rewritten", async () => {
    const r = await switched(options(), MANUAL_MACHINE, { dns: "manual" });
    expect(r.code).toBe(1);
    const error = r.print.errors[0]!;
    expect(error.message).toBe("setup: dns in the configuration is not valid: manual");
    expect(error.details).toEqual([...MANUAL_REMOVED]);
    const details = error.details.join("\n");
    expect(details).toContain("manual DNS, a certificate per name on demand, was removed");
    expect(details).toContain("nothing was changed");
    expect(details).toContain("move the zone's DNS to Cloudflare, then: sitesolide setup <user@host> --zone <zone> --email <address> --dns cloudflare");
    expect(details).toContain("the previous release's binary");
    expect(details).toContain("docs/upgrading.md");
    expect(hintFor(error.message)).toContain("manual DNS was removed");
    expect(hintFor(error.message)).toContain("never edit dns in the configuration");
    expect(r.calls()).toEqual([]);
    expect(r.requests()).toEqual([]);
    expect(JSON.parse(readFileSync(r.configFile, "utf8")).installations[ZONE].dns).toBe("manual");
  });

  test("that machine moved with --dns cloudflare: the module built, the token laid, Cloudflare's policy in place of the on-demand one, and the configuration no longer manual", async () => {
    const r = await switched(options("--dns", "cloudflare"), MANUAL_MACHINE, { dns: "manual" });
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    const runs = r.runs();
    expect(r.b.machine.calls.filter((call) => call.tag === "setup:caddy:run").at(-1)!.input).toContain('sh "$caddy_build/build.sh" github.com/caddy-dns/cloudflare dns.providers.cloudflare');
    const policy = r.b.machine.calls.filter((call) => call.tag === "setup:tls-zone:run").at(-1)!.input;
    expect(policy).toContain("dns cloudflare {env.CLOUDFLARE_API_TOKEN}");
    expect(policy).not.toContain("on_demand");
    const order = ["setup:caddy:run", "setup:dns-credentials:run", "setup:tls-zone:run"].map((tag) => runs.lastIndexOf(tag));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect(JSON.parse(readFileSync(r.configFile, "utf8")).installations[ZONE].dns).toBeUndefined();
  });

  test("init refuses a removed provider's name too, and manual, the way out said, and writes nothing", () => {
    const folder = home();
    const environment: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith("SITESOLIDE_")) environment[key] = value;
    const run = Bun.spawnSync(["bun", join(import.meta.dir, "..", "sitesolide.ts"), "init", "--server", `deploy@${HOST}`, "--zone", ZONE, "--email", EMAIL, "--dns", "route53"], {
      env: { ...environment, HOME: folder },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr.toString()).toContain("!! dns is not valid: route53");
    expect(run.stderr.toString()).toContain("the other DNS providers were removed");
    expect(hintFor("dns is not valid: route53")).toContain("pass --dns cloudflare, or leave it out");
    expect(existsSync(join(folder, ".config", "sitesolide", "config.json"))).toBe(false);
    const manual = Bun.spawnSync(["bun", join(import.meta.dir, "..", "sitesolide.ts"), "init", "--server", `deploy@${HOST}`, "--zone", ZONE, "--email", EMAIL, "--dns", "manual"], {
      env: { ...environment, HOME: folder },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(manual.exitCode).toBe(1);
    expect(manual.stderr.toString()).toContain("!! dns is not valid: manual");
    expect(manual.stderr.toString()).toContain("manual DNS, a certificate per name on demand, was removed");
    expect(hintFor("dns is not valid: manual")).toContain("manual DNS was removed");
    expect(existsSync(join(folder, ".config", "sitesolide", "config.json"))).toBe(false);
  });

  test("the leftovers step takes a removed provider's variables out of the file, Cloudflare's token kept", () => {
    const folder = mkdtempSync(join(tmpdir(), "leftovers-"));
    HOMES.push(folder);
    const file = join(folder, "cloudflare.env");
    writeFileSync(file, `SITESOLIDE_DNS_ROUTE53_ACCESS_KEY_ID=AKIAEXAMPLE\nSITESOLIDE_DNS_ROUTE53_SECRET_ACCESS_KEY='a/secret+value'\nCLOUDFLARE_API_TOKEN=${TOKEN}\n`);
    const stubs = join(folder, "stubs");
    mkdirSync(stubs);
    writeFileSync(join(stubs, "install"), '#!/bin/sh\nwhile [ "$#" -gt 2 ]; do case "$1" in -p) shift ;; -m|-o|-g) shift 2 ;; *) shift ;; esac; done\ncat "$1" > "$2"\n');
    chmodSync(join(stubs, "install"), 0o755);
    const script = dnsLeftoversRun(caddyEnvironmentText(CLOUDFLARE, { CLOUDFLARE_API_TOKEN: TOKEN }))
      .replace(/^export PATH=.*$/m, `export PATH=${stubs}:/usr/bin:/bin`)
      .replaceAll("/etc/caddy/cloudflare.env", file);
    const run = Bun.spawnSync(["sh", "-s"], { stdin: new TextEncoder().encode(script), stdout: "pipe", stderr: "pipe" });
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(`CLOUDFLARE_API_TOKEN=${TOKEN}\n`);
  });
});

describe("--dns", () => {
  test("--acme staging: the policy names Let's Encrypt's staging, the configuration records it, the next run keeps it, and the children are told", async () => {
    const { b, home: folder } = world();
    const r = await setup(b, options("--acme", "staging"));
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(b.machine.calls.find((call) => call.tag === "setup:tls-zone:run")!.input).toContain("ca https://acme-staging-v02.api.letsencrypt.org/directory");
    const configFile = join(folder, ".config", "sitesolide", "config.json");
    expect(JSON.parse(readFileSync(configFile, "utf8")).installations[ZONE].acme).toBe("staging");
    expect(b.kit.tasks.length).toBeGreaterThan(0);
    expect(b.kit.tasks.every((task) => task.environment.SITESOLIDE_ACME === "staging")).toBe(true);
    const again = await setup(b);
    expect(again.code).toBe(0);
    expect(again.statuses).toContain("configuration:done");
    expect(JSON.parse(readFileSync(configFile, "utf8")).installations[ZONE].acme).toBe("staging");
    expect(parseSetupArguments([`root@${HOST}`, "--zone", ZONE, "--email", EMAIL, "--acme", "letsencrypt"])).toMatchObject({ message: expect.stringContaining("--acme is not valid") });
  });

  test("the default stays Cloudflare, and the configuration records nothing for it", async () => {
    const { b, home: folder } = world();
    expect((await setup(b)).code).toBe(0);
    expect(JSON.parse(readFileSync(join(folder, ".config", "sitesolide", "config.json"), "utf8")).dns).toBeUndefined();
    expect(b.machine.calls.find((call) => call.tag === "setup:tls-zone:run")!.input).toContain("dns cloudflare {env.CLOUDFLARE_API_TOKEN}");
  });

  test("a DNS other than Cloudflare, a provider since removed and manual among them, is refused before anything", () => {
    const refusal = (...extra: string[]) => {
      const parsed = parseSetupArguments([`root@${HOST}`, "--zone", ZONE, "--email", EMAIL, ...extra]);
      return "message" in parsed ? `${parsed.message} ${parsed.details.join(" ")}` : "accepted";
    };
    expect(refusal("--dns", "bind9")).toContain("--dns is not valid: bind9");
    expect(refusal("--dns", "route53")).toContain("--dns is not valid: route53 cloudflare, the default, is the one name --dns takes");
    expect(refusal("--dns", "route53")).toContain("the other DNS providers were removed");
    expect(refusal("--dns", `cf_${TOKEN}`)).not.toContain(TOKEN);
    // The flag that read another provider's credentials went with them.
    expect(refusal("--dns-credentials-stdin")).toContain("unknown option: --dns-credentials-stdin");
    // Manual DNS went too, and says its own way out, not a removed provider's.
    expect(refusal("--dns", "manual")).toBe(`setup: --dns is not valid: manual ${MANUAL_REMOVED.join(" ")}`);
    expect(refusal("--dns", "manual")).not.toContain("the other DNS providers were removed");
    expect(refusal("--dns", "manual", "--tailnet-only")).toContain("--dns is not valid: manual");
    expect(refusal("--dns", "cloudflare", "--cloudflare-token-stdin")).toBe("accepted");
  });
});

describe("DNS", () => {
  test("records that point elsewhere: refused before the machine is touched, --dns-replace left to the owner", async () => {
    const { b, mock: m } = world({}, { records: [{ name: `*.${ZONE}`, type: "A", content: "198.51.100.7", proxied: false, ttl: 1 }] });
    const r = await setup(b);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe("setup stopped at dns: records that point elsewhere");
    expect(r.print.errors[0]!.details[0]).toBe(`*.${ZONE} A 198.51.100.7: points at 198.51.100.7, not at the machine`);
    expect(hintFor(r.print.errors[0]!.message)).toContain("do not re-run with --dns-replace on your own");
    expect(b.machine.runs()).toEqual([]);
    expect(m.writes()).toEqual([]);

    const replaced = await setup(b, options("--dns-replace"));
    expect(replaced.code).toBe(0);
    expect(m.records.filter((record) => record.name === `*.${ZONE}` && record.type === "A").map((record) => record.content)).toEqual([HOST]);
  });

  test("records that take a while: the wait before Caddy, bounded, saying where it stands", async () => {
    const { b } = world({ lag: 25 });
    const r = await setup(b);
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.statuses).toContain("resolution:ok");
    expect(r.print.lines.some((line) => line.startsWith("   waiting until this workstation resolves"))).toBe(true);
    expect(r.print.lines.some((line) => line.startsWith("   still waiting: "))).toBe(true);
  });

  test("records that never come: the wait ends, and the run says it resumes there", async () => {
    const { b } = world({ lag: 1_000_000 });
    const start = b.clock.now;
    const r = await setup(b);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe(`setup stopped at resolution: ${ZONE} does not resolve to ${HOST} from this workstation yet`);
    expect(b.clock.now - start).toBeGreaterThanOrEqual(10 * 60_000);
    expect(b.kit.tasks).toEqual([]);
    expect(hintFor(r.print.errors[0]!.message)).toContain("it resumes there");
  });

  test("--skip-dns: the records listed, Cloudflare never called, the run waits for them", async () => {
    const { b, mock: m } = world();
    const start = b.clock.now;
    // The records someone creates by hand, at the provider, while setup waits.
    const resolve = async (name: string) => {
      if (b.clock.now > start + 5 * 60_000 && m.records.length === 0) {
        m.records.push({ id: "hand-1", name: ZONE, type: "A", content: HOST, proxied: false, ttl: 1 }, { id: "hand-2", name: `*.${ZONE}`, type: "A", content: HOST, proxied: false, ttl: 1 });
      }
      return b.resolver.resolve(name);
    };
    const print = printed();
    const code = await runSetup(options("--skip-dns"), b.deps(print, { resolve }));
    expect(print.errors).toEqual([]);
    expect(code).toBe(0);
    expect(m.requests).toEqual([]);
    expect(print.lines).toContain(`   ${ZONE}    A     ${HOST}   DNS only, TTL auto`);
    expect(print.lines).toContain(`   *.${ZONE}  AAAA  ${IPV6}   DNS only, TTL auto`);
    expect(print.checks.find((report) => report.step === "dns")!.status).toBe("skip");
    expect(print.checks.find((report) => report.step === "resolution")!.status).toBe("ok");
  });

  test("the bare zone is only asked once the wildcard answers: its absence would be cached for half an hour", async () => {
    const { b } = world();
    expect((await setup(b)).code).toBe(0);
    // The first question of the run, before any record existed.
    expect(b.resolver.asked[0]).toMatch(/^xr1\./);
    expect(b.resolver.asked.indexOf(ZONE)).toBeGreaterThan(0);
    expect(b.resolver.asked.slice(0, 1)).not.toContain(ZONE);
  });
});

describe("the passwords", () => {
  test("the portal's: drawn once, shown once at the end on the secret channel, never in an event", async () => {
    const { b } = world();
    const r = await setup(b);
    expect(b.drawn.count).toBe(1);
    expect(r.print.secrets).toHaveLength(1);
    expect(r.print.secrets[0]!.join("\n")).toContain(PORTAL_PASSWORD);
    expect(r.print.everything()).not.toContain(PORTAL_PASSWORD);
    expect(r.print.results[0]!.passwords).toBe("shown once on standard error, never in an event");
    for (const call of b.machine.calls) expect(call.input).not.toContain(PORTAL_PASSWORD);
  });

  test("the dashboard's: drawn by its script alone, its standard error kept for the terminal", async () => {
    const { b } = world();
    let task: unknown = null;
    const kit = b.kit.run;
    const print = printed();
    await runSetup(
      options(),
      b.deps(print, {
        kit: async (given, environment) => {
          if (given.kind === "script" && given.name === "dashboard-password.sh") task = given;
          return kit(given, environment);
        },
      }),
    );
    expect(task).toEqual({ kind: "script", name: "dashboard-password.sh", args: [], passwordOnStderr: true });
    expect(print.lines).toContain("-> the dashboard's password is drawn now and shown ONCE, on standard error: store it in a password manager");
  });
});

describe("what setup runs", () => {
  test("--minimal leaves out backups and the egress proxy, never the installer every deployment goes through", async () => {
    const { b } = world();
    const r = await setup(b, options("--minimal"));
    expect(r.code).toBe(0);
    expect(r.statuses.filter((status) => status.endsWith(":skip"))).toEqual(["backups:skip", "egress:skip"]);
    expect(b.kit.tasks.map((task) => task.name)).not.toContain("deploy-egress.sh");
    expect(b.kit.tasks.map((task) => task.name)).toContain("deploy-installer.sh");
    expect(r.print.lines.join("\n")).toContain("run setup again without --minimal");
  });

  test("--dry-run reads every step and changes nothing", async () => {
    const { b, home: folder, mock: m } = world();
    const r = await setup(b, options("--dry-run"));
    expect(r.code).toBe(0);
    expect(b.machine.runs()).toEqual([]);
    expect(b.kit.tasks).toEqual([]);
    expect(m.requests).toEqual([]);
    expect(existsSync(join(folder, ".config", "sitesolide", "config.json"))).toBe(false);
    expect(r.statuses.slice(1).every((status) => status.endsWith(":todo"))).toBe(true);
    expect(r.print.lines.at(-1)).toBe(`-> dry run: ${ORDER.length - 1} step(s) to do, nothing was changed`);
  });

  test("no script ever runs caddy stop, caddy start, or touches Caddy but through systemctl", async () => {
    const { b } = world();
    await setup(b);
    const scripts = [
      ...b.machine.calls.map((call) => call.input),
      packagesRun(),
      accountRun("deploy", "root"),
      firewallRun(22),
      fail2banRun("198.51.100.2"),
      fail2banRun(null),
      fail2banRelease("198.51.100.2"),
      updatesRun(),
      directoriesRun(),
      sshRun("deploy"),
      sshDisarm(),
      caddyUnitRun(readFileSync(join(import.meta.dir, "..", "..", "infra", "caddy", "caddy.service.d", "override.conf"), "utf8")),
      portalPasswordRun(PORTAL_HASH),
      preflightScript(),
    ];
    const caddy = /^\s*(sudo\s+)?caddy\s+(stop|start|run|reload)\b/m;
    for (const script of scripts) expect(caddy.test(script)).toBe(false);
  });

  test("every script parses as a POSIX shell script", () => {
    const scripts = [
      packagesRun(),
      accountRun("deploy", "root"),
      accountRun("admin", "admin"),
      firewallRun(22),
      fail2banRun("198.51.100.2"),
      fail2banRun(null),
      fail2banRelease("198.51.100.2"),
      updatesRun(),
      directoriesRun(),
      sshRun("deploy"),
      sshDisarm(),
      portalPasswordRun(PORTAL_HASH),
      preflightScript(),
      dnsCredentialsRun(caddyEnvironmentText(CLOUDFLARE, { CLOUDFLARE_API_TOKEN: TOKEN })),
      dnsCredentialsCheck([{ name: "CLOUDFLARE_API_TOKEN", fingerprint: "0".repeat(64) }]),
    ];
    for (const script of scripts) {
      const parsed = Bun.spawnSync(["sh", "-n"], { stdin: new TextEncoder().encode(script), stderr: "pipe" });
      expect({ script: script.split("\n")[0], error: parsed.stderr.toString() }).toEqual({ script: script.split("\n")[0], error: "" });
    }
  });
});

describe("the command line", () => {
  test("--json: the checklist as check events, an error with its hint, and never a password", () => {
    const lines: string[] = [];
    const output = setupOutput(true, (line) => lines.push(line));
    output.say("-> caddy");
    output.check({ step: "caddy", title: "Caddy", status: "ok", detail: null });
    output.relay("stderr", "apt says something");
    output.error("setup stopped at caddy: Caddy could not be installed (exit code 1)", ["E: broke"]);
    const written = process.stderr.write;
    let stderr = "";
    process.stderr.write = ((chunk: string) => ((stderr += chunk), true)) as typeof process.stderr.write;
    try {
      output.secret(["  portal password   secret-value"]);
    } finally {
      process.stderr.write = written;
    }
    expect(lines.map((line) => JSON.parse(line).type)).toEqual(["step", "check", "output", "error"]);
    expect(JSON.parse(lines[1]!)).toEqual({ type: "check", step: "caddy", title: "Caddy", status: "ok", detail: null });
    expect(JSON.parse(lines[3]!).hint).toContain("resumes at that step");
    expect(lines.join("\n")).not.toContain("secret-value");
    expect(stderr).toContain("secret-value");
  });

  test("the deploy account is deploy as root, the login itself otherwise", () => {
    expect(options().user).toBe("deploy");
    expect(options("--user", "ops").user).toBe("ops");
    const sudoer = parseSetupArguments(["admin@web.example.invalid", "--zone", ZONE, "--email", EMAIL]);
    expect("message" in sudoer ? null : sudoer.user).toBe("admin");
  });

  test("refusals: no machine, no zone, a bad zone, root as the deploy account, an unknown option", () => {
    const refusal = (...given: string[]) => {
      const parsed = parseSetupArguments(given);
      return "message" in parsed ? `${parsed.message} | ${parsed.details[0]}` : null;
    };
    expect(refusal("--zone", ZONE, "--email", EMAIL)).toContain("the machine is missing");
    expect(refusal(HOST, "--zone", ZONE, "--email", EMAIL)).toContain("user@host");
    expect(refusal(`root@${HOST}`, "--email", EMAIL)).toContain("--zone is missing");
    expect(refusal(`root@${HOST}`, "--zone", "Example", "--email", EMAIL)).toBe("setup: --zone is not valid: Example | a lowercase DNS name with at least two labels, example.com");
    expect(refusal(`root@${HOST}`, "--zone", ZONE, "--email", EMAIL, "--user", "root")).toStartWith("setup: --user is not valid");
    expect(refusal(`root@${HOST}`, "--zone", ZONE, "--email", EMAIL, "--force")).toContain("unknown option: --force");
    // The token is never an argument: no option takes one.
    expect(refusal(`root@${HOST}`, "--zone", ZONE, "--email", EMAIL, "--cloudflare-token", TOKEN)).toContain("unknown option: --cloudflare-token");
  });

  test("an email or a contact address a shell would run is refused: both end in a file bash sources as root", () => {
    for (const hostile of ["a@b.c;reboot", "x@$(reboot).y", "x@`reboot`.y", "a'b@c.d", "a@b.c&reboot", "a@b.c|x", "a\\b@c.d", "a@b.c>x", "a@b..c", "a@-b.c"]) {
      expect(parseSetupArguments([`root@${HOST}`, "--zone", ZONE, "--email", hostile])).toMatchObject({ message: expect.stringContaining("--email is not valid") });
      expect(parseSetupArguments([`root@${HOST}`, "--zone", ZONE, "--email", EMAIL, "--contact", hostile])).toMatchObject({ message: expect.stringContaining("--contact is not valid") });
    }
    for (const fine of ["me@example.com", "first.last+tag@sub.example.co.uk", "o_o-1%x@a-b.example"]) {
      expect(parseSetupArguments([`root@${HOST}`, "--zone", ZONE, "--email", fine, "--contact", fine])).toMatchObject({ email: fine, contact: fine });
    }
  });

  test("the preflight reads the served zone from a zone file written bare or single-quoted", () => {
    const line = preflightScript().split("\n").find((one) => one.startsWith('echo "zone='))!;
    const folder = mkdtempSync(join(tmpdir(), "zone-line-"));
    try {
      for (const text of [`SITESOLIDE_ZONE=${ZONE}\n`, `# comment\nSITESOLIDE_ZONE='${ZONE}'\nSITESOLIDE_ACME_EMAIL='${EMAIL}'\n`]) {
        writeFileSync(join(folder, "sitesolide.env"), text);
        const read = Bun.spawnSync(["sh", "-c", line.replace("/etc/caddy/sitesolide.env", join(folder, "sitesolide.env"))]);
        expect(read.stdout.toString()).toBe(`zone=${ZONE}\n`);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("every refusal setup can print has a hint of its own", () => {
    const samples = [
      REFUSALS.usage("x"),
      REFUSALS.invalid("--zone", "X", "y"),
      REFUSALS.dns("--dns", "route53"),
      REFUSALS.otherServer("p", "a@b", "c@d"),
      REFUSALS.otherZone("p", "a.invalid", "b.invalid"),
      REFUSALS.otherAccount("p", "a@b", "c@b"),
      REFUSALS.otherInstallation("a.invalid", "b.invalid"),
      REFUSALS.configuration(new ConfigurationProblem("the installation a.invalid in p names another zone: b.invalid", [])),
      REFUSALS.installed(HOST, []),
      REFUSALS.unreachable(`root@${HOST}`, "x"),
      REFUSALS.unreadable(`root@${HOST}`, "x"),
      REFUSALS.notDebian(HOST, "Ubuntu 24.04"),
      REFUSALS.noSudo(`admin@${HOST}`),
      REFUSALS.architecture(HOST, "riscv64"),
      REFUSALS.disk(HOST, "1.0 GB"),
      REFUSALS.servesOtherZone(HOST, "x.invalid"),
      REFUSALS.privateAddress("10.0.0.5"),
      REFUSALS.sshAccess("--ssh-from x: not an IPv4 or IPv6 address"),
      REFUSALS.tailscaleKey("given"),
      REFUSALS.notInTailnet(HOST),
      REFUSALS.hostKeyMismatch(HOST, `SHA256:${"A".repeat(43)}`, []),
      REFUSALS.hostKeyRecordedMismatch(HOST, `SHA256:${"A".repeat(43)}`, []),
    ];
    expect(samples).toHaveLength(Object.keys(REFUSALS).length);
    const failures = [
      "setup stopped at dns: no Cloudflare token",
      "setup stopped at dns: the Cloudflare token is not valid",
      "setup stopped at dns: no Cloudflare zone the token can read holds x.invalid",
      "setup stopped at dns: records that point elsewhere",
      `setup stopped at resolution: ${ZONE} does not resolve to ${HOST} from this workstation yet`,
      "setup stopped at ssh: sshd refused the change",
      "setup stopped at caddy: Caddy could not be installed (exit code 1)",
      `setup stopped at firewall: public ssh stays open: this connection comes from 198.51.100.2 on eth0, which ssh on tailscale0 only would refuse`,
      "upgrade stopped at ssh-firewall: public ssh stays open: this connection comes from 198.51.100.2 on eth0, which ssh on tailscale0 only would refuse",
      "setup stopped at tailscale: no Tailscale auth key: the machine has not joined a tailnet",
      "setup stopped at tailscale: the machine did not join the tailnet (exit code 1)",
    ];
    for (const message of [...samples.map((sample) => sample.message), ...failures]) {
      expect({ message, covered: hintFor(message) !== DEFAULT_HINT }).toEqual({ message, covered: true });
    }
    // The resolution's own hint, not the one of a project's domain.
    expect(hintFor(failures[4]!)).not.toContain("--force");
  });
});

/**
 * What a first run on a real Debian 13 machine taught: twenty logins as a
 * deploy account that did not exist yet, a fail2ban started by its package
 * that read them, and the workstation banned in the middle of the install.
 */
describe("the logins fail2ban counts", () => {
  test("no login as the deploy account before the account step made it, and not one refused in a whole run", async () => {
    const { b } = world();
    expect((await setup(b)).code).toBe(0);
    const tags = b.machine.calls.map((call) => `${call.account} ${call.tag}`);
    const firstAsDeploy = b.machine.calls.findIndex((call) => call.account === "deploy");
    expect(firstAsDeploy).toBeGreaterThan(tags.indexOf("root setup:account:run"));
    expect(tags[firstAsDeploy]).toBe("deploy sudo -n true");
    expect(b.machine.refusedLogins).toEqual([]);
  });

  test("a dry run on a fresh machine reads every step through root: everything to do, nothing unreadable, no login refused", async () => {
    const { b } = world();
    const r = await setup(b, options("--dry-run"));
    expect(r.code).toBe(0);
    expect(r.print.checks.filter((report) => report.detail?.startsWith("unreadable"))).toEqual([]);
    expect(r.statuses.slice(1).every((status) => status.endsWith(":todo"))).toBe(true);
    expect(b.machine.calls.every((call) => call.account === "root")).toBe(true);
    expect(b.machine.refusedLogins).toEqual([]);
  });

  test("fail2ban is installed stopped, and started only once ssh is closed, the workstation spared until the end of the run", async () => {
    const { b } = world();
    expect((await setup(b)).code).toBe(0);
    const tags = b.machine.calls.map((call) => call.tag);
    expect(tags.indexOf("setup:fail2ban:run")).toBeGreaterThan(tags.indexOf("setup:ssh:disarm"));
    expect(tags.at(-1)).toBe("setup:fail2ban:release");

    const packages = b.machine.calls.find((call) => call.tag === "setup:packages:run")!.input;
    const policy = packages.indexOf("printf '#!/bin/sh\\nexit 101\\n' > \"$policy\"");
    expect(policy).toBeGreaterThan(0);
    expect(packages.indexOf("install -y -q fail2ban")).toBeGreaterThan(policy);
    expect(packages).toContain("systemctl disable --now fail2ban");
    // Everything else is installed before, its services free to start.
    expect(packages.indexOf("install -y -q sudo ufw unattended-upgrades rsync git curl unzip")).toBeLessThan(policy);

    const start = b.machine.calls.find((call) => call.tag === "setup:fail2ban:run")!.input;
    expect(start).toContain("ignoreip = 127.0.0.1/8 ::1 198.51.100.2");
    // The address is spared before the start, and the file gone once the jail answers.
    expect(start.indexOf("ignoreip")).toBeLessThan(start.indexOf("systemctl restart fail2ban"));
    expect(start.indexOf("rm -f /etc/fail2ban/jail.d/00-sitesolide-setup.conf")).toBeGreaterThan(start.indexOf("fail2ban-client status sshd"));
    expect(b.machine.calls.at(-1)!.input).toContain("fail2ban-client set sshd delignoreip '198.51.100.2'");
    // Never an unban.
    expect(b.machine.calls.map((call) => call.input).join("\n")).not.toContain("unbanip");
  });

  test("a run that fails after fail2ban started still withdraws the spared address", async () => {
    const { b } = world();
    b.kit.failing.add("deploy-api.sh");
    expect((await setup(b)).code).toBe(1);
    const tags = b.machine.calls.map((call) => call.tag);
    expect(tags.lastIndexOf("setup:fail2ban:release")).toBeGreaterThan(tags.lastIndexOf("setup:api:check"));
  });

  test("a machine that starts refusing connections mid-run: the report says fail2ban, how long, and how to check", async () => {
    const { b } = world();
    b.machine.banAfter = "setup:packages:run";
    const r = await setup(b);
    expect(r.code).toBe(1);
    const error = r.print.errors[0]!;
    expect(error.message).toBe("setup stopped at packages: the connection to the machine was refused or dropped");
    expect(error.details[0]).toBe(`ran, but could not be checked afterwards: ssh: connect to host ${HOST} port 22: Connection refused`);
    expect(error.details.join("\n")).toContain("10 minutes by default");
    expect(error.details.join("\n")).toContain("sudo fail2ban-client status sshd");
    expect(hintFor(error.message)).toContain("fail2ban");
    expect(hintFor(error.message)).toContain("never retry in a loop");
  });

  test("a script that fails because the machine stopped answering is recognised by asking once more", async () => {
    const { b } = world();
    b.kit.failing.add("deploy-api.sh");
    b.machine.banAfter = "setup:api:check";
    const r = await setup(b);
    expect(r.print.errors[0]!.message).toBe("setup stopped at api: the connection to the machine was refused or dropped");
    expect(r.print.errors[0]!.details[0]).toBe("bin/deploy-api.sh failed (exit code 1)");
    expect(b.machine.calls.some((call) => call.command === "true")).toBe(true);
  });

  test("a machine refusing the very first connection: the same advice", async () => {
    const refusal = REFUSALS.unreachable(`root@${HOST}`, `ssh: connect to host ${HOST} port 22: Connection refused`);
    expect(refusal.details.join("\n")).toContain("sudo fail2ban-client status sshd");
    expect(REFUSALS.unreachable(`root@${HOST}`, "root@host: Permission denied (publickey).").details.join("\n")).not.toContain("fail2ban");
  });

  test("a new machine on an address an old one had: the old host key is named, with the command that removes it", () => {
    // A destroyed VM's IPv4 often goes to the next one created: ssh then
    // refuses the new host key, and only a generic "cannot reach" said so.
    const refusal = REFUSALS.unreachable(`root@${HOST}`, "Host key verification failed.");
    expect(refusal.details.join("\n")).toContain(`ssh-keygen -R ${HOST}`);
    expect(refusal.details.join("\n")).not.toContain("fail2ban");
    expect(REFUSALS.unreachable(`root@${HOST}`, "ssh: connect to host x port 22: Connection refused").details.join("\n")).not.toContain("ssh-keygen -R");
  });

  test("the preflight tries a second account only when it exists, and only after the machine refused the first", () => {
    const marker = { server: `deploy@${HOST}`, zone: ZONE, startedAt: "" };
    expect(preflightAccounts("root", "deploy", { kind: "fresh" }, null)).toEqual({ first: "root", then: null });
    expect(preflightAccounts("root", "deploy", { kind: "ours", server: `deploy@${HOST}` }, marker)).toEqual({ first: "root", then: "deploy" });
    expect(preflightAccounts("root", "deploy", { kind: "ours", server: `deploy@${HOST}` }, { ...marker, rootClosed: true })).toEqual({ first: "deploy", then: null });
    expect(preflightAccounts("root", "deploy", { kind: "installed", server: `ops@${HOST}` }, null)).toEqual({ first: "root", then: "ops" });
  });

  test("setup's marker records that root is closed, once the ssh step is done", async () => {
    const { b, home: folder } = world();
    b.kit.failing.add("deploy-api.sh");
    await setup(b);
    expect(JSON.parse(readFileSync(join(folder, ".config", "sitesolide", MARKER_NAME), "utf8")).installations[ZONE].rootClosed).toBe(true);
  });
});

describe("--tailnet-only", () => {
  const TAILNET4 = "100.101.102.103";
  const TAILNET6 = "fd7a:115c:a1e0::1234";
  /** A machine behind a NAT, in the tailnet already, reached over it. */
  const inTailnet = {
    facts: {
      ssh: `100.64.0.9 50000 ${TAILNET4} 22`,
      sshdev: "tailscale0",
      route4: JSON.stringify([{ dst: "default", gateway: "192.168.122.1", dev: "enp1s0" }]),
      route6: "",
      addresses: JSON.stringify([
        { ifname: "enp1s0", addr_info: [{ family: "inet", local: "192.168.122.50", scope: "global" }] },
        { ifname: "tailscale0", addr_info: [{ family: "inet", local: TAILNET4, scope: "global" }, { family: "inet6", local: TAILNET6, scope: "global" }] },
      ]),
      tailnet4: TAILNET4,
      tailnet6: TAILNET6,
    },
  };
  const configOf = (folder: string) => (JSON.parse(readFileSync(join(folder, ".config", "sitesolide", "config.json"), "utf8")) as { installations: Record<string, Record<string, unknown>> }).installations[ZONE];
  const firewallRunOf = (b: Bench) => b.machine.calls.find((call) => call.tag === "setup:firewall:run");

  test("the option read", () => {
    expect(options().tailnetOnly).toBe(false);
    expect(options("--tailnet-only").tailnetOnly).toBe(true);
  });

  test("the tailnet's addresses: Tailscale's ranges alone", () => {
    expect(tailnetAddresses(TAILNET4, TAILNET6)).toEqual({ ipv4: TAILNET4, ipv6: TAILNET6 });
    expect(tailnetAddresses("", "")).toEqual({ ipv4: null, ipv6: null });
    expect(tailnetAddresses("192.168.1.4", "fd00::1")).toEqual({ ipv4: null, ipv6: null });
    expect(tailnetAddresses("100.128.0.1", "fd7a:115c:a1e1::1")).toEqual({ ipv4: null, ipv6: null });
    expect(preflightScript()).toContain("tailscale ip -4");
    const facts = readFacts(`os=debian\nversion=13\ntailnet4=${TAILNET4}\ntailnet6=\nend=preflight\n`);
    expect(facts?.tailnet).toEqual({ ipv4: TAILNET4, ipv6: null });
  });

  test("the address the records point at: the tailnet's, whatever the host and the default route say", () => {
    const tailnet = { ipv4: TAILNET4, ipv6: TAILNET6 };
    expect(chooseAddresses(HOST, { ipv4: HOST, ipv6: IPV6, tailnet }, true)).toEqual(tailnet);
    expect(chooseAddresses(TAILNET4, { ipv4: "192.168.122.50", ipv6: null, tailnet: { ipv4: TAILNET4, ipv6: null } }, true)).toEqual({ ipv4: TAILNET4, ipv6: null });
    const refused = chooseAddresses(HOST, { ipv4: HOST, ipv6: null, tailnet: { ipv4: null, ipv6: null } }, true);
    expect("message" in refused && refused.message).toBe(`${HOST} has no tailnet address: tailscale ip -4 gives none in 100.64.0.0/10`);
    // Without the mode, the tailnet's address is the private one it always was.
    const publicMode = chooseAddresses(TAILNET4, { ipv4: "192.168.122.50", ipv6: null, tailnet });
    expect("message" in publicMode && publicMode.message).toBe("the machine's IPv4 is private, 192.168.122.50: it is behind a NAT");
  });

  test("a machine in no tailnet: refused after the preflight, nothing written", async () => {
    const { b, home: folder, mock: m } = world();
    const r = await setup(b, options("--tailnet-only"));
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe(`${HOST} has no tailnet address: tailscale ip -4 gives none in 100.64.0.0/10`);
    expect(hintFor(r.print.errors[0]!.message)).toContain("never drop --tailnet-only");
    expect(b.machine.calls.map((call) => call.tag)).toEqual(["setup:preflight:read"]);
    expect(m.writes()).toEqual([]);
    expect(existsSync(join(folder, ".config", "sitesolide", "config.json"))).toBe(false);
  });

  test("a whole run: the records at the tailnet's addresses, 80 and 443 on tailscale0 alone, the mode recorded", async () => {
    const { b, home: folder, mock: m } = world(inTailnet);
    const r = await setup(b, options("--tailnet-only", "--ssh-interface", "tailscale0"));
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    const contents = (name: string, type: string) => m.records.filter((record) => record.name === name && record.type === type).map((record) => record.content);
    expect(contents(ZONE, "A")).toEqual([TAILNET4]);
    expect(contents(`*.${ZONE}`, "A")).toEqual([TAILNET4]);
    expect(contents(`*.${ZONE}`, "AAAA")).toEqual([TAILNET6]);
    expect(m.records.every((record) => record.proxied === false)).toBe(true);

    const run = firewallRunOf(b)!.input;
    for (const port of [80, 443]) {
      expect(run).toContain(`ufw allow in on tailscale0 to any port ${port} proto tcp`);
      expect(run).toContain(`ufw delete allow ${port}/tcp`);
    }
    expect(run).not.toContain("for port in");
    expect(run).not.toMatch(/ufw allow (80|443)\/tcp/);
    expect(b.machine.known.get("firewall")).toEqual(expect.arrayContaining(["ufw-80-on-tailscale0", "ufw-80-public-closed", "ufw-443-on-tailscale0", "ufw-443-nothing-else"]));
    expect(r.print.checks.find((report) => report.step === "firewall")!.detail).toBe("ufw: 80, 443 on tailscale0 alone, 22 on tailscale0 only, the rest refused; tailscale0 itself filtered by the tailnet's policy, not ufw");
    expect(configOf(folder)).toMatchObject({ tailnetOnly: "true", sshInterface: "tailscale0" });
    expect(b.kit.tasks.find((task) => task.name === "deploy-caddy.sh")).toBeDefined();
  });

  test("a later run without the option keeps the mode: nothing to do, nothing widened", async () => {
    const { b, home: folder } = world(inTailnet);
    expect((await setup(b, options("--tailnet-only", "--ssh-interface", "tailscale0"))).code).toBe(0);
    const runs = b.machine.runs().length;
    const again = await setup(b, options());
    expect(again.print.errors).toEqual([]);
    expect(again.code).toBe(0);
    expect(again.statuses).toContain("configuration:done");
    expect(again.statuses).toContain("firewall:done");
    expect(b.machine.runs()).toHaveLength(runs);
    expect(b.machine.known.get("firewall")).toContain("ufw-443-public-closed");
    expect(configOf(folder)).toMatchObject({ tailnetOnly: "true" });
  });

  test("a configuration that records the mode and manual DNS, removed: refused before the machine is touched", async () => {
    const { b, home: folder } = world(inTailnet);
    mkdirSync(join(folder, ".config", "sitesolide"), { recursive: true });
    writeFileSync(join(folder, ".config", "sitesolide", "config.json"), configFile({ server: `deploy@${HOST}`, zone: ZONE, email: EMAIL, dns: "manual", tailnetOnly: "true" }));
    writeFileSync(join(folder, ".config", "sitesolide", MARKER_NAME), JSON.stringify({ server: `deploy@${HOST}`, zone: ZONE, startedAt: "2026-01-01T00:00:00.000Z" }));
    const r = await setup(b, options());
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe("setup: dns in the configuration is not valid: manual");
    expect(r.print.errors[0]!.details).toEqual([...MANUAL_REMOVED]);
    expect(b.machine.calls).toEqual([]);
  });

  test("a machine that says tailnet-only and a configuration that does not: refused after the preflight, nothing written", async () => {
    const { b, home: folder, mock: m } = world({ facts: { ...inTailnet.facts, mode: "tailnet-only" } });
    const r = await setup(b, options());
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe(`root@${HOST} is a tailnet-only installation, and ${join(folder, ".config", "sitesolide", "config.json")} does not say so`);
    expect(r.print.errors[0]!.details.join("\n")).toContain('add "tailnetOnly": "true" to');
    expect(hintFor(r.print.errors[0]!.message)).toContain("never empty SITESOLIDE_TAILNET_ONLY on the machine");
    expect(b.machine.calls.map((call) => call.tag)).toEqual(["setup:preflight:read"]);
    expect(m.writes()).toEqual([]);
    expect(existsSync(join(folder, ".config", "sitesolide", "config.json"))).toBe(false);
    // The preflight reads the mode, and only that line of the zone file.
    expect(preflightScript()).toContain("grep -qx SITESOLIDE_TAILNET_ONLY=1 /etc/caddy/sitesolide.env");
    expect(readFacts("mode=tailnet-only\nend=preflight\n")?.tailnetOnly).toBe(true);
    expect(readFacts("mode=public\nend=preflight\n")?.tailnetOnly).toBe(false);
  });

  test("the same machine with --tailnet-only goes on", async () => {
    const { b } = world({ facts: { ...inTailnet.facts, mode: "tailnet-only" } });
    const r = await setup(b, options("--tailnet-only", "--ssh-interface", "tailscale0"));
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
  });

  test("init, run again, keeps the mode", () => {
    const written = composeConfig({ server: `deploy@${HOST}`, zone: ZONE, email: EMAIL }, {}, { server: "x", tailnetOnly: "true", sshInterface: "tailscale0" });
    expect(written).toMatchObject({ tailnetOnly: "true", sshInterface: "tailscale0" });
  });
});

describe("the resolver: no LLMNR", () => {
  test("the check: the drop-in as written and no LLMNR listener of systemd-resolved, both holding without systemd-resolved", () => {
    const check = resolverCheck("setup:resolver:check");
    expect(scriptLabels(check)).toEqual(["resolved-drop-in", "llmnr-closed"]);
    expect(check).toContain(`! systemctl cat systemd-resolved.service >/dev/null 2>&1 || printf`);
    expect(check).toContain(`cmp -s - ${RESOLVED_DROP_IN}`);
    expect(check).toContain("ss -lnpH 'sport = :5355'");
  });

  test("the run: written only when it differs, systemd-resolved restarted only if it runs, nothing without it", () => {
    const run = resolverRun("setup:resolver:run");
    expect(run.split("\n")[0]).toBe("# sitesolide setup:resolver:run");
    expect(run).toMatch(/^if systemctl cat systemd-resolved\.service >\/dev\/null 2>&1; then$/m);
    expect(run).toMatch(/^  if ! printf '.*' \| cmp -s - \/etc\/systemd\/resolved\.conf\.d\/no-llmnr\.conf; then$/m);
    expect(run).toContain(`install -m 644 -o root -g root /dev/stdin ${RESOLVED_DROP_IN}`);
    expect(run).toContain("systemctl try-restart systemd-resolved");
    expect(run).not.toMatch(/systemctl (restart|reload) /);
  });

  test("what printf writes is the drop-in, byte for byte", () => {
    expect(RESOLVED_SETTINGS).toBe("[Resolve]\nLLMNR=no\nMulticastDNS=no\n");
    const format = /printf '([^']*)'/.exec(resolverRun("setup:resolver:run"))![1]!;
    const written = Bun.spawnSync(["sh", "-c", `printf '${format}'`]).stdout.toString();
    expect(written).toBe(RESOLVED_SETTINGS);
  });
});
