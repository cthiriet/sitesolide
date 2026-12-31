import { REACH_FILE, reachConditions, reachFragment, reachRun } from "../cli/dashboard-reach";
import { IMPORT_LOCKS } from "../cli/fragment";
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countItemized } from "../cli/comparison";
import { hintFor } from "../cli/hints";
import type { KitRunner, KitTask } from "../cli/setup";
import { COMPONENT_CONDITIONS } from "../cli/setup";
import { sshdSettings } from "../cli/harden";
import {
  API_LEFT_OUT,
  labelFor,
  lastEvent,
  NOT_INSTALLED,
  parseUpgradeArguments,
  readFingerprints,
  resticCondition,
  runUpgrade,
  sameFile,
  stateOf,
  STEWARD_WRITES_BACKUPS,
  surveyScript,
  treeDigest,
  treeDigestCommand,
  treeListing,
  upgradeComponents,
  upgradeOutput,
  withPlan,
  type UpgradeOptions,
} from "../cli/upgrade";
import { zoneFileMode } from "../cli/tailnet-only";
import { scriptLabels } from "../cli/steps";
import { EMAIL, FakeMachine, fakeKit, HOST, printed, ZONE, type Printed } from "./setup-fakes";
import { configFile } from "./config-file";

/**
 * `sitesolide upgrade`: what decides, and the whole sequence against the model
 * machine and kit of setup-fakes.ts, the ones setup's tests use. Nothing here
 * opens a connection. The machine is the set of labels its checks report; a
 * component is out of date when one of its fingerprints' labels is missing,
 * and a run of its script sets them again, as a real run makes its check pass.
 *
 * What has to hold: the order of docs/upgrading.md; only what differs runs; a
 * component the machine does not carry is never installed, and setup named
 * for it; a dry run runs nothing; a failure names its component and the next
 * run resumes there; a second run changes nothing; no secret is ever read.
 */

/**
 * The installation's settings in the configuration file, its zone included,
 * whichever shape the file has: flat as the tests write it, or the
 * `installations` an upgrade that records something rewrites it as.
 */
function installationOf(path: string): Record<string, unknown> {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> & { installations?: Record<string, Record<string, unknown>> };
  return raw.installations === undefined ? raw : { zone: ZONE, ...raw.installations[ZONE] };
}

const REPO = join(import.meta.dir, "..", "..");
const SERVER = `deploy@${HOST}`;
const FOLDERS: string[] = [];

afterEach(() => {
  for (const folder of FOLDERS.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(prefix = "upgrade-"): string {
  const made = mkdtempSync(join(tmpdir(), prefix));
  FOLDERS.push(made);
  return made;
}

/** The order the components are brought up to date in, as docs/upgrading.md gives it. */
const ORDER = ["caddy-unit", "backups", "steward", "api", "dashboard", "collector", "gatekeeper", "installer", "caddy-config", "portal", "monitor", "resolver", "ssh", "tailscale", "ssh-firewall", "web-firewall", "dashboard-reach"];

/** What each script's --fingerprint prints, as the real scripts word it: checked against them below. */
const FINGERPRINTED: Record<string, string[]> = {
  "deploy-backup.sh": [
    "/usr/local/lib/sitesolide/backup.js",
    "/etc/systemd/system/sitesolide-backup.service",
    "/etc/systemd/system/sitesolide-backup.timer",
    "/etc/systemd/system/sitesolide-restore@.service",
  ],
  "deploy-steward.sh": [
    "/usr/local/lib/sitesolide/steward.js",
    "/etc/systemd/system/sitesolide-steward.service",
    "/etc/systemd/system/sitesolide-portal-relay.socket",
    "/etc/systemd/system/sitesolide-portal-relay.service",
  ],
  "deploy-gatekeeper.sh": [
    "/usr/local/lib/sitesolide/gatekeeper.js",
    "/etc/systemd/system/sitesolide-gatekeeper-on@.service",
    "/etc/systemd/system/sitesolide-gatekeeper-off@.service",
  ],
  "deploy-installer.sh": ["/usr/local/lib/sitesolide/installer.js", "/etc/systemd/system/sitesolide-installer@.service", "/etc/systemd/system/sitesolide-rename@.service", "/etc/systemd/system/sitesolide-lifecycle@.service", "/etc/sitesolide-installer.env", "/etc/tmpfiles.d/sitesolide-installer.conf"],
  "deploy-monitor.sh": ["/usr/local/lib/sitesolide/monitor.js", "/etc/systemd/system/sitesolide-monitor.service", "/etc/systemd/system/sitesolide-monitor.timer"],
  "deploy-collector.sh": ["/usr/local/lib/sitesolide/collector.js", "/etc/systemd/system/sitesolide-collector.service", "/etc/systemd/system/sitesolide-collector.timer"],
};

/** What a run sets on the model machine beyond setup's labels: the fingerprints its check compares. */
const RUN_LABELS: Record<string, string[]> = {
  "deploy-backup.sh install": FINGERPRINTED["deploy-backup.sh"]!.map((path) => labelFor(path)),
  "deploy-steward.sh": [...FINGERPRINTED["deploy-steward.sh"]!.map((path) => labelFor(path)), STEWARD_WRITES_BACKUPS.label],
  "deploy-gatekeeper.sh": FINGERPRINTED["deploy-gatekeeper.sh"]!.map((path) => labelFor(path)),
  "deploy-installer.sh": FINGERPRINTED["deploy-installer.sh"]!.map((path) => labelFor(path)),
  "deploy-monitor.sh": FINGERPRINTED["deploy-monitor.sh"]!.map((path) => labelFor(path)),
  "deploy-collector.sh": FINGERPRINTED["deploy-collector.sh"]!.map((path) => labelFor(path)),
  "deploy-caddy.sh": ["caddyfile-current", "zone-file-mode"],
  "deploy-api.sh": ["sitesolide-api.service", "api-release"],
  "deploy dashboard": ["dashboard-code"],
  "deploy portal": ["portal-code"],
};

function taskName(task: KitTask): string {
  return task.kind === "deploy" ? ["deploy", task.folder, ...(task.args ?? [])].join(" ") : [task.name, ...task.args].join(" ");
}

type UpgradeKit = { run: KitRunner; tasks: string[]; failing: Set<string>; unreadableCompare: Set<string> };

/**
 * setup-fakes' kit, which sets setup's labels, with what upgrade asks of it
 * on top: a script's --fingerprint, and deploy's comparison with the server,
 * answered from the model machine. Neither changes anything there.
 */
function upgradeKit(machine: FakeMachine): UpgradeKit {
  const base = fakeKit(machine);
  const tasks: string[] = [];
  const failing = new Set<string>();
  const unreadableCompare = new Set<string>();
  const run: KitRunner = async (task, environment) => {
    const name = taskName(task);
    tasks.push(name);
    if (task.kind === "script" && task.args.includes("--fingerprint")) {
      const lines = (FINGERPRINTED[task.name] ?? []).map((path) => `${"a".repeat(64)}  ${path}`);
      return { code: 0, output: ["-> local build", `   ${task.name}, fingerprint aaaaaaaaaaaa`, ...lines].join("\n") };
    }
    if (task.kind === "deploy" && task.args?.includes("--compare")) {
      if (unreadableCompare.has(task.folder)) {
        return { code: 1, output: JSON.stringify({ type: "error", message: "cannot tell whether /srv/sites/x/sitesolide.json is there", details: [], hint: "" }) };
      }
      const changes = machine.labels.has(`${task.folder}-code`) ? [] : [`/srv/sites/${task.folder}/public: 3 entries to send or delete`];
      return { code: 0, output: `{"type":"step","message":"compare with the server"}\n${JSON.stringify({ type: "result", ok: true, command: "deploy", compared: true, changes, kept: [] })}` };
    }
    if (failing.has(name)) {
      failing.delete(name);
      machine.timeline.push(`kit ${name}`);
      return { code: 1, output: "-> local build\n-> verifications\n!! the installed file does not match the local build" };
    }
    const result = await base.run(task, environment);
    if (result.code === 0) machine.install(RUN_LABELS[name] ?? []);
    return result;
  };
  return { run, tasks, failing, unreadableCompare };
}

/** Every label a machine set up and current answers: setup's, the survey's, every fingerprint's. */
function currentLabels(): string[] {
  return [
    ...ORDER,
    ...Object.values(COMPONENT_CONDITIONS).flatMap((conditions) => conditions.map((condition) => condition.label)),
    ...Object.values(RUN_LABELS).flat(),
    "no-code-door",
    "override.conf",
    "portal-password",
    "dashboard-password",
    // sshd as setup closes it, for the deploy account, and ufw letting ssh in.
    ...sshdSettings("deploy").map((setting) => setting.label),
    "ufw-22",
    // A public machine, as the configuration says.
    "machine-not-tailnet-only",
    // systemd-resolved without LLMNR.
    "resolved-drop-in",
    "llmnr-closed",
    // No file closes the dashboard: a run without an option leaves it so.
    "dashboard-reach-current",
    // restic, the release infra/backup/restic-release.sh pins.
    "restic-release",
  ];
}

type World = { machine: FakeMachine; kit: UpgradeKit; home: string };

/** A machine setup installed, every component current unless `stale` names labels to remove, `absent` components to leave out. */
function world(options: { stale?: string[]; absent?: string[]; config?: ({ zone: string } & Record<string, string>) | null } = {}): World {
  const machine = new FakeMachine([]);
  machine.logins.add("deploy");
  machine.sudo.add("deploy");
  machine.install(currentLabels());
  for (const label of options.stale ?? []) machine.labels.delete(label);
  for (const id of options.absent ?? []) machine.labels.delete(id);
  const home = folder("upgrade-home-");
  if (options.config !== null) {
    mkdirSync(join(home, ".config", "sitesolide"), { recursive: true });
    writeFileSync(join(home, ".config", "sitesolide", "config.json"), configFile(options.config ?? { server: SERVER, zone: ZONE, email: EMAIL }));
  }
  return { machine, kit: upgradeKit(machine), home };
}

async function upgrade(w: World, given: Partial<UpgradeOptions> = {}, print: Printed = printed(given.json === true)) {
  const code = await runUpgrade(
    { dryRun: false, json: false, ...given },
    { connect: () => w.machine, kit: w.kit.run, kitRoot: REPO, home: w.home, environment: {}, output: print.output },
  );
  return { code, print, statuses: print.checks.map((report) => `${report.step}:${report.status}`) };
}

/** The runs that reached the kit or the machine, in order: neither a fingerprint nor a comparison. */
function runs(w: World): string[] {
  return w.machine.timeline.filter((line) => line.startsWith("kit ") || line.endsWith(":run"));
}

describe("the command line", () => {
  test("--dry-run, --json and the ssh access, nothing else", () => {
    expect(parseUpgradeArguments([])).toEqual({ dryRun: false, json: false, sshFrom: null, sshInterfaces: null, sshPublic: false, dashboardReach: "kept", tailscale: null, tailscaleKeyStdin: false });
    expect(parseUpgradeArguments(["--dry-run", "--json"])).toMatchObject({ dryRun: true, json: true });
    const refused = parseUpgradeArguments(["--force"]);
    expect("message" in refused && refused.message).toBe("usage: sitesolide upgrade [--dry-run] [--json] [--ssh-from <networks>] [--ssh-interface <name>] [--ssh-public] [--tailscale] [--dashboard-tailnet] [--dashboard-public]");
    expect("details" in refused && refused.details[0]).toBe("not an option of upgrade: --force");
    expect(hintFor("usage: sitesolide upgrade [--dry-run] [--json] [--ssh-from <networks>] [--ssh-interface <name>] [--ssh-public] [--tailscale] [--dashboard-tailnet] [--dashboard-public]")).toContain("--dry-run");
    // Another installation is the environment's, as for every command.
    expect(parseUpgradeArguments(["--config-dir", "/tmp/x"])).toMatchObject({ message: expect.stringContaining("usage") });
  });
});

describe("fingerprints", () => {
  test("a script's --fingerprint lines, as sha256sum prints them; everything else it says is skipped", () => {
    const sha = "0123456789abcdef".repeat(4);
    const output = ["-> local build", "$ bun scripts/borrow.ts", `   steward.js, fingerprint ${sha.slice(0, 12)}`, `${sha}  /usr/local/lib/sitesolide/steward.js`, `${sha}  /etc/systemd/system/sitesolide-gatekeeper-on@.service`, `${sha}  relative/path`, `${sha}  /etc/x;rm -rf /`].join("\n");
    expect(readFingerprints(output)).toEqual([
      { sha256: sha, path: "/usr/local/lib/sitesolide/steward.js" },
      { sha256: sha, path: "/etc/systemd/system/sitesolide-gatekeeper-on@.service" },
    ]);
  });

  test("a fingerprint becomes a condition read on the machine with sha256sum, and nothing else gets into the script", () => {
    const sha = "f".repeat(64);
    const condition = sameFile({ sha256: sha, path: "/etc/caddy/Caddyfile" });
    expect(condition.label).toBe("caddyfile");
    expect(condition.test).toBe(`[ "$(sha256sum '/etc/caddy/Caddyfile' 2>/dev/null | cut -d' ' -f1)" = '${sha}' ]`);
    expect(labelFor("/etc/systemd/system/sitesolide-gatekeeper-on@.service")).toBe("sitesolide-gatekeeper-on@.service");
    expect(() => sameFile({ sha256: "nope", path: "/etc/x" })).toThrow();
    expect(() => sameFile({ sha256: sha, path: "/etc/x'; reboot; '" })).toThrow();
  });

  test("each deploy script prints the files it installs, after its build and before any connection", async () => {
    // A PATH whose ssh and rsync only leave a mark: --fingerprint must never call them.
    const bin = folder("upgrade-bin-");
    const marks = join(bin, "marks");
    for (const tool of ["ssh", "rsync"]) {
      writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${marks}"\nexit 1\n`);
      chmodSync(join(bin, tool), 0o755);
    }
    const config = folder("upgrade-config-");
    for (const [name, paths] of Object.entries(FINGERPRINTED)) {
      const proc = Bun.spawn(["bash", join(REPO, "bin", name), "--fingerprint"], {
        cwd: REPO,
        env: {
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          HOME: process.env.HOME ?? "",
          SITESOLIDE_CONFIG_DIR: config,
          SITESOLIDE_SERVER: "deploy@host.invalid",
          SITESOLIDE_ZONE: ZONE,
          SITESOLIDE_EMAIL: EMAIL,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [output, error] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      expect({ name, code: await proc.exited, error: (await proc.exited) === 0 ? "" : error }).toEqual({ name, code: 0, error: "" });
      expect(readFingerprints(output).map((fingerprint) => fingerprint.path)).toEqual(paths);
    }
    expect(existsSync(marks)).toBe(false);
  }, 120_000);
});

describe("the tree of the shared service", () => {
  function tree(): string {
    const root = folder("upgrade-tree-");
    const put = (path: string, content: string) => {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), content);
    };
    put("server.ts", "serve()\n");
    put("src/zone.ts", "export const zone = 1\n");
    put(".gitignore", "node_modules\n");
    put("src/B.ts", "upper\n");
    put("node_modules/dep/index.js", "left out\n");
    put("deploy/sitesolide-api.service", "left out\n");
    put("src/nested/node_modules/x.js", "left out at any depth\n");
    symlinkSync(join(root, "server.ts"), join(root, "link.ts"));
    return root;
  }

  test("listed as find | sort | sha256sum lists it: dot files in, the names left out at any depth, links out", () => {
    const root = tree();
    const listing = treeListing(root, API_LEFT_OUT);
    expect(listing.split("\n").filter(Boolean).map((line) => line.slice(66))).toEqual(["./.gitignore", "./server.ts", "./src/B.ts", "./src/zone.ts"]);
    expect(treeDigest(root, API_LEFT_OUT)).toMatch(/^[0-9a-f]{64}$/);
  });

  test.skipIf(Bun.which("sha256sum") === null)("the command the machine runs gives the digest computed here", () => {
    const root = tree();
    const run = Bun.spawnSync(["sh", "-c", treeDigestCommand(root, API_LEFT_OUT)], { stdout: "pipe", stderr: "pipe" });
    expect(run.stderr.toString()).toBe("");
    expect(run.stdout.toString().trim()).toBe(treeDigest(root, API_LEFT_OUT));
  });

  test("the command refuses a folder or a name that would break out of it", () => {
    expect(() => treeDigestCommand("/srv/api/current; reboot", API_LEFT_OUT)).toThrow();
    expect(() => treeDigestCommand("/srv/api/current", ["a'b"])).toThrow();
  });
});

describe("what deploy's comparison reads", () => {
  test("an rsync dry run's itemized lines: what it sends, creates or deletes counts, a time or a mode alone does not", () => {
    const gnu = [">f.st...... server.ts", "cd+++++++++ src/new/", ">f+++++++++ src/new/a.ts", ".d..t...... src/", ".f...p..... package.json", "*deleting   old.ts", ""].join("\n");
    expect(countItemized(gnu)).toBe(4);
    // openrsync, macOS's, words its lines alike.
    expect(countItemized("*deleting z\n>fcs..... y\n")).toBe(2);
    expect(countItemized("")).toBe(0);
  });

  test("the last event of a command under --json: its result or its error, whatever it printed before", () => {
    expect(lastEvent('{"type":"step","message":"x"}\n$ bun run build\n{"type":"result","ok":true,"compared":true}\n')).toEqual({ type: "result", ok: true, compared: true });
    expect(lastEvent('{"type":"error","message":"m","details":[],"hint":"h"}')).toMatchObject({ type: "error", message: "m" });
    expect(lastEvent("not json\n{broken")).toBeNull();
  });
});

describe("the components", () => {
  test("in docs/upgrading.md's order, each with one survey condition", () => {
    const components = upgradeComponents();
    expect(components.map((component) => component.id)).toEqual(ORDER);
    expect(scriptLabels(surveyScript(components))).toEqual([...ORDER, "no-code-door"]);
    // The backup install before the steward; the
    // gatekeeper and the installer after the dashboard and the steward.
    const at = (id: string) => ORDER.indexOf(id);
    expect(at("backups")).toBeLessThan(at("steward"));
    expect(at("steward")).toBeLessThan(at("dashboard"));
    expect(at("dashboard")).toBeLessThan(at("gatekeeper"));
    expect(at("steward")).toBeLessThan(at("installer"));
    expect(at("caddy-unit")).toBeLessThan(at("caddy-config"));
  });

  test("a report says what would run, or ran", () => {
    const report = { step: "steward", title: "steward", status: "todo" as const, detail: "differs: steward.js" };
    expect(withPlan(report, "bin/deploy-steward.sh").detail).toBe("differs: steward.js; would run bin/deploy-steward.sh");
    expect(withPlan({ ...report, status: "ok" }, "bin/deploy-steward.sh").detail).toBe("differed: steward.js; ran bin/deploy-steward.sh");
    expect(withPlan({ ...report, status: "done", detail: null }, "x").detail).toBeNull();
    expect(["done", "todo", "skip", "ok", "fail"].map((status) => stateOf(status as never))).toEqual(["up-to-date", "out-of-date", "missing", "upgraded", "failed"]);
  });

  test("no check names a secret: nothing under /etc/sitesolide/ is ever read", () => {
    const w = world();
    return upgrade(w, { dryRun: true }).then(() => {
      const inputs = w.machine.calls.map((call) => call.input).join("\n");
      expect(inputs).not.toMatch(/\/etc\/sitesolide\//);
      expect(inputs).not.toContain("caddy stop");
      expect(inputs).not.toContain("caddy start");
    });
  });
});

describe("a machine whose every component is current", () => {
  test("every component read, none run, and a result that says so", async () => {
    const w = world();
    const r = await upgrade(w);
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.statuses).toEqual(ORDER.map((id) => `${id}:done`));
    expect(runs(w)).toEqual([]);
    expect(r.print.lines).toContain(`-> every installed component of ${SERVER} was up to date: nothing was changed`);
    expect(r.print.results[0]).toMatchObject({ dryRun: false, server: SERVER, zone: ZONE, upgraded: [], upToDate: ORDER, missing: [] });
    // Every check went through sudo -n as the account the configuration names, but the read of the
    // connection itself, which sudo would strip of $SSH_CONNECTION.
    expect(w.machine.calls.filter((call) => call.tag !== "upgrade:connection:read").every((call) => call.account === "deploy" && call.command.startsWith("sudo -n sh -s upgrade:"))).toBe(true);
  });

  test("a dns an older entry still records is ignored: upgraded as any other", async () => {
    const w = world({ config: { server: SERVER, zone: ZONE, email: EMAIL, dns: "route53" } });
    const r = await upgrade(w);
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.statuses).toEqual(ORDER.map((id) => `${id}:done`));
    expect(runs(w)).toEqual([]);
  });
});

describe("components out of date", () => {
  test("only what differs runs, in order, through the scripts setup runs; a second run changes nothing", async () => {
    const w = world({ stale: ["steward.js", "dashboard-code", "portal-code", "caddyfile-current"] });
    const first = await upgrade(w);
    expect(first.print.errors).toEqual([]);
    expect(first.code).toBe(0);
    expect(runs(w)).toEqual(["kit deploy-steward.sh", "kit deploy dashboard", "kit deploy-caddy.sh", "kit deploy portal"]);
    expect(first.statuses.filter((status) => status.endsWith(":ok"))).toEqual(["steward:ok", "dashboard:ok", "caddy-config:ok", "portal:ok"]);
    const steward = first.print.checks.find((report) => report.step === "steward")!;
    expect(steward.detail).toBe("differed: steward.js; ran bin/deploy-steward.sh");
    expect(first.print.results[0]!.upgraded).toEqual(["steward", "dashboard", "caddy-config", "portal"]);
    expect(first.print.lines).toContain(`-> upgraded on ${SERVER}: steward, dashboard, caddy-config, portal`);

    const before = runs(w).length;
    const second = await upgrade(w);
    expect(second.code).toBe(0);
    expect(second.statuses).toEqual(ORDER.map((id) => `${id}:done`));
    expect(runs(w).length).toBe(before);
  });

  test("a zone file that says another mode runs the Caddyfile's step alone, the Caddyfile itself current", async () => {
    const w = world({ stale: ["zone-file-mode"] });
    const first = await upgrade(w);
    expect(first.code).toBe(0);
    expect(runs(w)).toEqual(["kit deploy-caddy.sh"]);
    expect(first.print.checks.find((report) => report.step === "caddy-config")!.detail).toBe("differed: zone-file-mode; ran bin/deploy-caddy.sh: validated, reloaded, verified, restored on failure");
  });

  test("the zone file's mode, as the configuration records it, one whole line", () => {
    expect(zoneFileMode(true)).toEqual({ label: "zone-file-mode", test: "grep -qx 'SITESOLIDE_TAILNET_ONLY=1' /etc/caddy/sitesolide.env" });
    expect(zoneFileMode(false)).toEqual({ label: "zone-file-mode", test: "grep -qx 'SITESOLIDE_TAILNET_ONLY=' /etc/caddy/sitesolide.env" });
  });

  test("every script and every deploy runs with the configured machine's settings, and no Cloudflare token", async () => {
    const w = world({ stale: ["monitor.js", "dashboard-code"] });
    const environments: Record<string, string>[] = [];
    const recording: KitRunner = async (task, environment) => {
      environments.push(environment);
      return w.kit.run(task, environment);
    };
    await runUpgrade(
      { dryRun: false, json: false },
      { connect: () => w.machine, kit: recording, kitRoot: REPO, home: w.home, environment: { CLOUDFLARE_API_TOKEN: "cf-secret-0123456789abcdef" }, output: printed().output },
    );
    expect(environments.length).toBeGreaterThan(0);
    for (const environment of environments) {
      expect(environment.SITESOLIDE_SERVER).toBe(SERVER);
      expect(environment.SITESOLIDE_ZONE).toBe(ZONE);
      expect(environment.SITESOLIDE_EMAIL).toBe(EMAIL);
      expect(environment.SITESOLIDE_CONFIG_DIR).toBe(join(w.home, ".config", "sitesolide"));
      expect(environment.CLOUDFLARE_API_TOKEN).toBeUndefined();
      expect(environment.SITESOLIDE_ACME).toBe("");
    }
  });

  test("a test installation's scripts and deploys are told its certificates are staging's", async () => {
    // Without it, SITESOLIDE_ACME came through empty and overrode the
    // configuration: deploy-caddy.sh and deploy's verify refused staging's
    // certificates, and every upgrade of a test installation stopped at the
    // dashboard with each address at 000, its Caddy configuration restored.
    const w = world({ stale: ["monitor.js", "dashboard-code"], config: { server: SERVER, zone: ZONE, email: EMAIL, acme: "staging" } });
    const environments: Record<string, string>[] = [];
    const recording: KitRunner = async (task, environment) => {
      environments.push(environment);
      return w.kit.run(task, environment);
    };
    await runUpgrade({ dryRun: false, json: false }, { connect: () => w.machine, kit: recording, kitRoot: REPO, home: w.home, environment: {}, output: printed().output });
    expect(environments.length).toBeGreaterThan(0);
    for (const environment of environments) expect(environment.SITESOLIDE_ACME).toBe("staging");
  });

  test("Caddy's drop-in: setup's own run, through systemctl, never caddy stop nor caddy start", async () => {
    const w = world({ stale: ["override.conf"] });
    const r = await upgrade(w);
    expect(r.code).toBe(0);
    expect(runs(w)).toEqual(["deploy setup:caddy-unit:run"]);
    const run = w.machine.calls.find((call) => call.tag === "setup:caddy-unit:run")!;
    expect(run.input).toContain("systemctl daemon-reload");
    expect(run.input).toContain("systemctl restart caddy");
    // The drop-in's comments name the two commands to forbid them: no line runs one.
    expect(run.input.split("\n").filter((line) => /^\s*(sudo\s+)?caddy\s+(stop|start)\b/.test(line))).toEqual([]);
    expect(run.input).toContain("Restart=always");
  });

  test("the backups: their install, never their first run nor their timer, which setup owns", async () => {
    const w = world({ stale: ["backup.js"] });
    const r = await upgrade(w);
    expect(r.code).toBe(0);
    expect(runs(w)).toEqual(["kit deploy-backup.sh install"]);
    expect(w.kit.tasks).not.toContain("deploy-backup.sh enable");
  });

  test("a steward started before the backups' folder existed is started again", async () => {
    const w = world({ stale: [STEWARD_WRITES_BACKUPS.label] });
    const r = await upgrade(w);
    expect(runs(w)).toEqual(["kit deploy-steward.sh"]);
    expect(r.print.checks.find((report) => report.step === "steward")!.detail).toContain(STEWARD_WRITES_BACKUPS.label);
  });

  test("the condition that only holds when its component is there: no backups, nothing asked of the steward about them", async () => {
    const w = world({ absent: ["backups"] });
    await upgrade(w, { dryRun: true });
    const steward = w.machine.calls.find((call) => call.tag === "upgrade:steward:check")!;
    expect(scriptLabels(steward.input)).not.toContain(STEWARD_WRITES_BACKUPS.label);
    const full = world();
    await upgrade(full, { dryRun: true });
    const all = full.machine.calls.find((call) => call.tag === "upgrade:steward:check")!;
    expect(scriptLabels(all.input)).toEqual(expect.arrayContaining(["steward-active", "steward-code", "steward.js", "sitesolide-steward.service", STEWARD_WRITES_BACKUPS.label]));
  });
});

describe("--dry-run", () => {
  test("every component listed with its state and what would run; nothing runs", async () => {
    const w = world({ stale: ["backup.js", "dashboard-code"], absent: ["installer"] });
    const r = await upgrade(w, { dryRun: true });
    expect(r.code).toBe(0);
    expect(runs(w)).toEqual([]);
    expect(w.machine.runs()).toEqual([]);
    const byStep = Object.fromEntries(r.print.checks.map((report) => [report.step, report]));
    expect(byStep.backups!.status).toBe("todo");
    expect(byStep.backups!.detail).toBe("differs: backup.js; would run bin/deploy-backup.sh install");
    expect(byStep.steward!.status).toBe("done");
    expect(byStep.dashboard!.detail).toBe("differs: /srv/sites/dashboard/public: 3 entries to send or delete; would run sitesolide deploy in dashboard/");
    expect(byStep.installer).toMatchObject({ status: "skip", detail: NOT_INSTALLED });
    expect(byStep.monitor!.status).toBe("done");
    const result = r.print.results[0]!;
    expect(result).toMatchObject({ dryRun: true, outOfDate: ["backups", "dashboard"], missing: ["installer"], upgraded: [] });
    expect((result.components as { component: string; state: string }[]).map((c) => `${c.component}:${c.state}`)).toContain("installer:missing");
    expect(r.print.lines).toContain("-> dry run: 2 component(s) to upgrade, backups, dashboard; nothing was changed");
    // Only reads reached the kit: fingerprints and comparisons.
    expect(w.kit.tasks.every((task) => task.endsWith("--fingerprint") || task.includes("--compare"))).toBe(true);
  });

  test("a machine already current: nothing to do", async () => {
    const r = await upgrade(world(), { dryRun: true });
    expect(r.statuses).toEqual(ORDER.map((id) => `${id}:done`));
    expect(r.print.lines).toContain("-> every installed component is up to date: nothing to do");
  });

  test("a comparison that cannot be read is said, and nothing is decided on it", async () => {
    const w = world();
    w.kit.unreadableCompare.add("portal");
    const r = await upgrade(w, { dryRun: true });
    const portal = r.print.checks.find((report) => report.step === "portal")!;
    expect(portal.status).toBe("todo");
    expect(portal.detail).toContain("unreadable: sitesolide deploy --dry-run --compare in portal/: cannot tell whether");
    const real = await upgrade(w);
    expect(real.code).toBe(1);
    expect(real.print.errors[0]!.message).toBe("upgrade stopped at portal: could not tell whether it is done: sitesolide deploy --dry-run --compare in portal/: cannot tell whether /srv/sites/x/sitesolide.json is there");
    expect(runs(w)).toEqual([]);
    expect(hintFor(real.print.errors[0]!.message)).toContain("run `sitesolide upgrade` again");
  });
});

describe("components the machine does not carry", () => {
  test("never installed here: reported missing, and setup named for them", async () => {
    // A machine an earlier release set up with --minimal.
    const w = world({ absent: ["backups", "installer"], stale: ["monitor.js"] });
    const r = await upgrade(w);
    expect(r.code).toBe(0);
    expect(runs(w)).toEqual(["kit deploy-monitor.sh"]);
    expect(w.kit.tasks.some((task) => /deploy-(backup|installer)\.sh/.test(task))).toBe(false);
    const missing = r.print.checks.filter((report) => report.status === "skip");
    expect(missing.map((report) => report.step)).toEqual(["backups", "installer"]);
    expect(missing.every((report) => report.detail === NOT_INSTALLED)).toBe(true);
    const setup = `sitesolide setup ${SERVER} --zone ${ZONE} --email ${EMAIL}`;
    expect(r.print.lines).toContain(`   not installed, left as they are: backups, installer; ${setup} installs them`);
    expect(r.print.results[0]).toMatchObject({ missing: ["backups", "installer"], next: [setup] });
  });

  test("another installation's folder is named in the setup command", async () => {
    const w = world({ absent: ["installer"], config: null });
    const config = join(w.home, "test-install");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "config.json"), configFile({ server: SERVER, zone: ZONE, email: EMAIL }));
    const print = printed();
    await runUpgrade({ dryRun: true, json: false }, { connect: () => w.machine, kit: w.kit.run, kitRoot: REPO, home: w.home, environment: { SITESOLIDE_CONFIG_DIR: config }, output: print.output });
    expect(print.results[0]!.next).toEqual([`SITESOLIDE_CONFIG_DIR=${config} sitesolide setup ${SERVER} --zone ${ZONE} --email ${EMAIL}`]);
  });

  test("a site that still opens with a code: refused before anything changes, dry run included", async () => {
    for (const dryRun of [false, true]) {
      const w = world({ absent: ["no-code-door"] });
      const r = await upgrade(w, { dryRun });
      expect(r.code).toBe(1);
      expect(r.print.errors[0]!.message).toBe(`a site of ${SERVER} still opens with a code, which this release no longer has`);
      expect(r.print.errors[0]!.details!.join("\n")).toContain("the site stays closed");
      expect(r.print.errors[0]!.details!.join("\n")).toContain("that release cannot restrict a static site");
      expect(w.machine.calls.map((call) => call.tag)).toEqual(["upgrade:survey:check"]);
      expect(w.kit.tasks).toEqual([]);
    }
  });

  /** The condition itself, run by a shell on a tree: a stanza in force or a manifest that asks counts, any value included. */
  test("what the survey reads of a code", () => {
    const root = mkdtempSync(join(tmpdir(), "no-code-door-"));
    try {
      const condition = /^\{ (.*); \} >\/dev\/null 2>&1 \|\| missing="\$missing no-code-door"$/m.exec(surveyScript([]))![1]!;
      const local = condition.replace("/etc/caddy/locks", join(root, "locks")).replace("/srv/sites", join(root, "sites"));
      const holds = () => Bun.spawnSync(["sh", "-c", local]).exitCode === 0;
      mkdirSync(join(root, "locks"));
      mkdirSync(join(root, "sites", "blog"), { recursive: true });
      const manifest = (content: string) => writeFileSync(join(root, "sites", "blog", "sitesolide.json"), content);
      // Neither file, then the empty table an earlier release leaves.
      expect(holds()).toBe(true);
      manifest('{ "slug": "blog", "publicDir": "public" }');
      writeFileSync(join(root, "locks", "verrous.caddy"), "# Preview locks\n");
      expect(holds()).toBe(true);
      manifest('{ "slug": "blog", "lock" : true }');
      expect(holds()).toBe(false);
      manifest('{ "slug": "blog" }');
      writeFileSync(join(root, "locks", "verrous.caddy"), "# Preview lock: blog\n@lock_host_blog host x\n");
      expect(holds()).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a machine with nothing of sitesolide: refused, setup named, nothing else read", async () => {
    const w = world({ absent: ORDER });
    const r = await upgrade(w);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe(`nothing of sitesolide is installed on ${SERVER}`);
    expect(r.print.errors[0]!.details).toContain(`to install the machine: sitesolide setup ${SERVER} --zone ${ZONE} --email ${EMAIL}`);
    expect(w.machine.calls.map((call) => call.tag)).toEqual(["upgrade:survey:check"]);
    expect(hintFor(r.print.errors[0]!.message)).toContain("sitesolide setup");
  });
});

describe("a failure, then the same command again", () => {
  test("stops at the component, quotes what it printed and what to inspect; the next run resumes there", async () => {
    const w = world({ stale: ["backup.js", "steward.js", "gatekeeper.js", "monitor.js"] });
    w.kit.failing.add("deploy-steward.sh");
    const first = await upgrade(w);
    expect(first.code).toBe(1);
    expect(first.statuses.at(-1)).toBe("steward:fail");
    expect(runs(w)).toEqual(["kit deploy-backup.sh install", "kit deploy-steward.sh"]);
    const error = first.print.errors[0]!;
    expect(error.message).toBe("upgrade stopped at steward: bin/deploy-steward.sh failed (exit code 1)");
    expect(error.details).toContain("!! the installed file does not match the local build");
    expect(error.details).toContain(`inspect: ssh ${SERVER} 'sudo journalctl -u sitesolide-steward -n 50'`);
    expect(error.details).toContain("run sitesolide upgrade again to resume: the components already up to date are skipped");
    expect(error.details).toContain("upgraded before it: backups");
    expect(hintFor(error.message)).toContain("resumes at that component");

    const before = runs(w).length;
    const second = await upgrade(w);
    expect(second.code).toBe(0);
    // The backups are current now: the run starts again at the steward.
    expect(runs(w).slice(before)).toEqual(["kit deploy-steward.sh", "kit deploy-gatekeeper.sh", "kit deploy-monitor.sh"]);
    expect(second.statuses.slice(0, 2)).toEqual(["caddy-unit:done", "backups:done"]);
  });

  test("a run on the machine that fails stops there too, with the end of what it said", async () => {
    const w = world({ stale: ["override.conf"] });
    w.machine.failing.add("setup:caddy-unit:run");
    const r = await upgrade(w);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe("upgrade stopped at caddy-unit: Caddy did not restart with its drop-in (exit code 1)");
    expect(r.print.errors[0]!.details).toContain("E: the run of caddy-unit broke");
    expect(r.statuses).toEqual(["caddy-unit:fail"]);
  });
});

describe("what stops upgrade before anything is read", () => {
  test("no configuration: the settings missing, and no connection", async () => {
    const w = world({ config: null });
    const r = await upgrade(w);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe("missing settings: server, zone, email");
    expect(w.machine.calls).toEqual([]);
    expect(hintFor(r.print.errors[0]!.message)).toContain("sitesolide init");
  });

  test("a server without its account", async () => {
    const r = await upgrade(world({ config: { server: HOST, zone: ZONE, email: EMAIL } }));
    expect(r.print.errors[0]!.message).toBe(`the configured server is not user@host: ${HOST}`);
  });

  test("a machine that refuses the login: cannot reach it, nothing changed", async () => {
    const w = world();
    w.machine.logins.delete("deploy");
    const r = await upgrade(w);
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe(`cannot reach ${SERVER} over SSH`);
    expect(w.machine.runs()).toEqual([]);
  });

  test("an account without passwordless sudo", async () => {
    const w = world();
    w.machine.sudo.delete("deploy");
    const r = await upgrade(w);
    expect(r.print.errors[0]!.message).toBe(`${SERVER} has no sudo without a password, which upgrade needs`);
    expect(hintFor(r.print.errors[0]!.message)).toContain("never type a password");
  });
});

describe("--json", () => {
  test("one event per line, the checklist as check events, and one result naming upgrade last", async () => {
    const lines: string[] = [];
    const w = world({ stale: ["monitor.js"] });
    const output = upgradeOutput(true, (line) => lines.push(line));
    const code = await runUpgrade({ dryRun: true, json: true }, { connect: () => w.machine, kit: w.kit.run, kitRoot: REPO, home: w.home, environment: {}, output });
    expect(code).toBe(0);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.at(-1)).toMatchObject({ type: "result", ok: true, command: "upgrade", dryRun: true, outOfDate: ["monitor"] });
    expect(events.filter((event) => event.type === "check").map((event) => event.step)).toEqual(ORDER);
    expect(events.filter((event) => event.type === "result" || event.type === "error")).toHaveLength(1);
  });

  test("a failure ends on one error, with a hint", async () => {
    const lines: string[] = [];
    const w = world({ stale: ["monitor.js"] });
    w.kit.failing.add("deploy-monitor.sh");
    const output = upgradeOutput(true, (line) => lines.push(line));
    const code = await runUpgrade({ dryRun: false, json: true }, { connect: () => w.machine, kit: w.kit.run, kitRoot: REPO, home: w.home, environment: {}, output });
    expect(code).toBe(1);
    // setupOutput writes an error with console.error in human mode only: under --json it is an event.
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.at(-1)).toMatchObject({ type: "error", message: "upgrade stopped at monitor: bin/deploy-monitor.sh failed (exit code 1)" });
    expect(String(events.at(-1)!.hint)).toContain("sitesolide upgrade");
  });
});

describe("the tailnet, through upgrade", () => {
  const configOf = (w: World) => installationOf(join(w.home, ".config", "sitesolide", "config.json"));
  const joinOf = (w: World) => w.machine.calls.find((call) => call.tag === "setup:tailscale:run");
  const KEY = `tskey-auth-${"k".repeat(24)}`;
  const withKey = (w: World, key: string | null, given: Partial<UpgradeOptions>, print = printed()) =>
    runUpgrade({ dryRun: false, json: false, ...given }, { connect: () => w.machine, kit: w.kit.run, kitRoot: REPO, home: w.home, environment: {}, output: print.output, tailscaleKey: async () => key }).then((code) => ({ code, print }));

  test("the options read, and refused malformed or alone", () => {
    expect(parseUpgradeArguments(["--tailscale"])).toMatchObject({ tailscale: "tag:server", tailscaleKeyStdin: false });
    expect(parseUpgradeArguments(["--tailscale-tag", "tag:web", "--tailscale-key-stdin"])).toMatchObject({ tailscale: "tag:web", tailscaleKeyStdin: true });
    expect(parseUpgradeArguments(["--tailscale-tag", "web"])).toMatchObject({ details: ["--tailscale-tag takes a tag of the tailnet, tag:server for instance", "see docs/upgrading.md"] });
    expect(parseUpgradeArguments(["--tailscale-key-stdin"])).toMatchObject({ details: ["--tailscale-key-stdin goes with --tailscale", "see docs/upgrading.md"] });
  });

  test("no option, nothing recorded: the tailnet is not upgrade's business, the machine is not even asked", async () => {
    const w = world();
    const r = await upgrade(w);
    expect(r.code).toBe(0);
    expect(r.statuses).toContain("tailscale:done");
    expect(w.machine.calls.some((call) => call.tag.startsWith("setup:tailscale:"))).toBe(false);
  });

  test("--tailscale without a key on a machine outside a tailnet: stops there, nothing run, nothing recorded", async () => {
    const w = world();
    const r = await withKey(w, null, { tailscale: "tag:server" });
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe("upgrade stopped at tailscale: no Tailscale auth key: the machine has not joined a tailnet");
    expect(joinOf(w)).toBeUndefined();
    expect(configOf(w)).not.toHaveProperty("tailscale");
  });

  test("--tailscale with a key: joined through a file of /run, the key printed nowhere, the tag recorded and checked by the next run", async () => {
    const w = world();
    const r = await withKey(w, KEY, { tailscale: "tag:server" });
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    const run = joinOf(w)!;
    expect(run.input).toContain(`tailscale up --auth-key="file:$key_file" --advertise-tags='tag:server' --ssh=false --accept-dns=false --accept-routes=false`);
    expect(run.command).not.toContain(KEY);
    expect(r.print.everything()).not.toContain(KEY);
    expect(configOf(w)).toMatchObject({ tailscale: "tag:server" });

    const again = await upgrade(w);
    expect(again.code).toBe(0);
    expect(again.statuses).toContain("tailscale:done");
    expect(w.machine.calls.filter((call) => call.tag === "setup:tailscale:check").length).toBeGreaterThan(1);
    expect(w.machine.calls.filter((call) => call.tag === "setup:tailscale:run")).toHaveLength(1);
  });

  test("a key that is not one never reaches the machine", async () => {
    const w = world();
    const r = await withKey(w, "not-a-key", { tailscale: "tag:server" });
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe("upgrade stopped at tailscale: the Tailscale auth key given is not one");
    expect(joinOf(w)).toBeUndefined();
    expect(r.print.everything()).not.toContain("not-a-key");
  });
});

describe("the web's ports, through upgrade", () => {
  const webRuns = (w: World) => w.machine.calls.filter((call) => call.tag === "upgrade:web-firewall:run");
  const webChecks = (w: World) => w.machine.calls.filter((call) => call.tag === "upgrade:web-firewall:check");
  const TAILNET_ONLY = { server: SERVER, zone: ZONE, email: EMAIL, tailnetOnly: "true" };

  test("a public machine: 80 and 443 neither read nor touched", async () => {
    const w = world();
    const r = await upgrade(w);
    expect(r.code).toBe(0);
    expect(r.statuses).toContain("web-firewall:done");
    expect(webChecks(w)).toEqual([]);
    expect(webRuns(w)).toEqual([]);
  });

  test("tailnet only recorded: 80 and 443 brought to tailscale0 alone, the public rules deleted, kept by the next run", async () => {
    const w = world({ config: TAILNET_ONLY });
    const r = await upgrade(w);
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.statuses).toContain("web-firewall:ok");
    const run = webRuns(w)[0]!.input;
    for (const port of [80, 443]) {
      expect(run).toContain(`ufw allow in on tailscale0 to any port ${port} proto tcp`);
      expect(run).toContain(`ufw delete allow ${port}/tcp`);
    }
    expect(run).not.toMatch(/ufw allow (80|443)\/tcp/);

    const again = await upgrade(w);
    expect(again.code).toBe(0);
    expect(again.statuses).toContain("web-firewall:done");
    expect(webRuns(w)).toHaveLength(1);
  });

  test("--ssh-public reopens ssh alone: the web's ports stay on tailscale0", async () => {
    const w = world({ config: TAILNET_ONLY });
    const r = await upgrade(w, { sshPublic: true });
    expect(r.code).toBe(0);
    expect(webRuns(w)[0]!.input).not.toMatch(/ufw allow (80|443)\/tcp/);
    expect(JSON.parse(readFileSync(join(w.home, ".config", "sitesolide", "config.json"), "utf8")).installations[ZONE]).toMatchObject({ tailnetOnly: "true" });
  });

  test("a machine that says tailnet-only and a configuration that does not: refused before any component, dry run included", async () => {
    for (const dryRun of [false, true]) {
      const w = world();
      w.machine.labels.delete("machine-not-tailnet-only");
      const r = await upgrade(w, { dryRun });
      expect(r.code).toBe(1);
      expect(r.print.errors[0]!.message).toBe(`${SERVER} is a tailnet-only installation, and ${join(w.home, ".config", "sitesolide", "config.json")} does not say so`);
      expect(r.print.errors[0]!.details.join("\n")).toContain('add "tailnetOnly": "true" to');
      expect(r.print.checks).toEqual([]);
      expect(runs(w)).toEqual([]);
      expect(w.machine.calls.map((call) => call.tag)).toEqual(["upgrade:survey:check", "upgrade:mode:check"]);
    }
  });

  test("the configuration that records the mode: the machine's mode is not even read", async () => {
    const w = world({ config: TAILNET_ONLY });
    w.machine.labels.delete("machine-not-tailnet-only");
    const r = await upgrade(w);
    expect(r.code).toBe(0);
    expect(w.machine.calls.some((call) => call.tag === "upgrade:mode:check")).toBe(false);
  });

  test("--dry-run: the difference reported, nothing run", async () => {
    const w = world({ config: TAILNET_ONLY });
    const r = await upgrade(w, { dryRun: true });
    expect(r.code).toBe(0);
    expect(r.statuses).toContain("web-firewall:todo");
    expect(webRuns(w)).toEqual([]);
  });
});

describe("who reaches the dashboard, through upgrade", () => {
  const reachRunOf = (w: World) => w.machine.calls.find((call) => call.tag === "upgrade:dashboard-reach:run");

  test("the options read, and refused together", () => {
    expect(parseUpgradeArguments(["--dashboard-tailnet"])).toMatchObject({ dashboardReach: "tailnet" });
    expect(parseUpgradeArguments(["--dashboard-public", "--dry-run"])).toMatchObject({ dashboardReach: "public", dryRun: true });
    expect(parseUpgradeArguments(["--dashboard-tailnet", "--dashboard-public"])).toMatchObject({
      details: ["--dashboard-tailnet and --dashboard-public say opposite things: give one", "see docs/upgrading.md"],
    });
  });

  test("no option: the dashboard is left as the machine has it, open here", async () => {
    const w = world();
    const r = await upgrade(w);
    expect(r.code).toBe(0);
    expect(r.statuses).toContain("dashboard-reach:done");
    expect(reachRunOf(w)).toBeUndefined();
  });

  test("--dashboard-tailnet: the file laid under the Caddy lock, proved from the machine, and kept by a run without the option", async () => {
    const w = world();
    const r = await upgrade(w, { dashboardReach: "tailnet" });
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    const run = reachRunOf(w)!.input;
    expect(run).toContain(`install -m 640 -o root -g caddy /dev/stdin ${REACH_FILE}`);
    expect(run).toContain(reachFragment());
    expect(run).toContain("lock_caddy dashboard-reach");
    expect(run).toContain("systemctl reload caddy");
    expect(run).not.toMatch(/caddy (stop|start)/);
    // Refused before anything is written while the name points elsewhere.
    expect(run.indexOf(`getent ahostsv4 dashboard.${ZONE}`)).toBeLessThan(run.indexOf("install -m 640"));
    expect(run).toContain(`--resolve dashboard.${ZONE}:443:"$public"`);
    expect(run).toContain(`--resolve dashboard.${ZONE}:443:127.0.0.1`);

    const again = await upgrade(w);
    expect(again.code).toBe(0);
    expect(again.statuses).toContain("dashboard-reach:done");
    expect(w.machine.calls.filter((call) => call.tag === "upgrade:dashboard-reach:run")).toHaveLength(1);
  });

  test("a file from another release, no option: laid again, never removed", async () => {
    const w = world({ stale: ["dashboard-reach-current"] });
    const r = await upgrade(w);
    expect(r.code).toBe(0);
    expect(reachRunOf(w)!.input).toContain(`install -m 640 -o root -g caddy /dev/stdin ${REACH_FILE}`);
  });

  test("--dashboard-public: the file removed, Caddy reloaded", async () => {
    const w = world();
    const r = await upgrade(w, { dashboardReach: "public" });
    expect(r.code).toBe(0);
    const run = reachRunOf(w)!.input;
    expect(run).toContain(`rm -f ${REACH_FILE}`);
    expect(run).not.toContain("install -m 640");
  });
});

describe("the file that closes the dashboard", () => {
  test("names the dashboard by Caddy's zone variable and by its site variable, and cuts every peer outside a tailnet", () => {
    const fragment = reachFragment();
    expect(fragment).toContain("host('dashboard.{$SITESOLIDE_ZONE}')");
    expect(fragment).toContain("vars({'sitesolide_site': 'dashboard'})");
    // The loopback too: the machine's own monitor asks Caddy for the dashboard there.
    expect(fragment).toContain("!remote_ip('100.64.0.0/10', 'fd7a:115c:a1e0::/48', '127.0.0.0/8', '::1')");
    expect(fragment).toContain("handle @dashboard_outside_tailnet {\n\tabort\n}");
    expect(fragment).not.toContain("client_ip");
    expect(fragment).not.toContain(ZONE);
  });

  test("lies in the folder every block imports", () => {
    expect(IMPORT_LOCKS).toBe("import /etc/caddy/locks/*.caddy");
    expect(REACH_FILE.startsWith("/etc/caddy/locks/")).toBe(true);
  });

  test("the conditions: asked for, opened, or kept as found", () => {
    expect(reachConditions("tailnet").map((condition) => condition.label)).toEqual(["dashboard-tailnet-only"]);
    expect(reachConditions("public")).toEqual([{ label: "dashboard-public", test: `! test -e ${REACH_FILE}` }]);
    expect(reachConditions("kept")[0]!.test.startsWith(`! test -e ${REACH_FILE} || `)).toBe(true);
  });

  test("a zone that is not one never reaches a script", () => {
    expect(() => reachRun("tailnet", "x; rm -rf /", 1)).toThrow();
  });
});

describe("ssh access, through upgrade", () => {
  const configOf = (w: World) => installationOf(join(w.home, ".config", "sitesolide", "config.json"));
  const firewallRun = (w: World) => w.machine.calls.find((call) => call.tag === "upgrade:ssh-firewall:run");

  test("the options read, and refused together or malformed", () => {
    expect(parseUpgradeArguments(["--ssh-interface", "tailscale0", "--dry-run"])).toMatchObject({ dryRun: true, sshInterfaces: ["tailscale0"], sshFrom: null });
    expect(parseUpgradeArguments(["--ssh-from", "203.0.113.0/24,198.51.100.7"])).toMatchObject({ sshFrom: ["203.0.113.0/24", "198.51.100.7/32"] });
    expect(parseUpgradeArguments(["--ssh-public", "--ssh-from", "203.0.113.0/24"])).toMatchObject({ details: ["--ssh-public opens ssh to all: it does not go with --ssh-from nor --ssh-interface", "see docs/upgrading.md"] });
    expect(parseUpgradeArguments(["--ssh-from", "203.0.113.9/24"])).toMatchObject({ details: ["--ssh-from: 203.0.113.9/24: host bits set: the network is 203.0.113.0/24", "see docs/upgrading.md"] });
    expect(parseUpgradeArguments(["--ssh-interface"])).toMatchObject({ details: ["--ssh-interface needs a value", "see docs/upgrading.md"] });
  });

  test("a machine in service, nothing recorded: port 22 found open and left so", async () => {
    const w = world();
    const r = await upgrade(w);
    expect(r.code).toBe(0);
    expect(r.statuses).toContain("ssh-firewall:done");
    expect(firewallRun(w)).toBeUndefined();
  });

  test("--ssh-interface over the public address: refused at ssh-firewall, nothing changed, nothing recorded", async () => {
    const w = world();
    const r = await upgrade(w, { sshInterfaces: ["tailscale0"] });
    expect(r.code).toBe(1);
    expect(r.print.errors[0]!.message).toBe("upgrade stopped at ssh-firewall: public ssh stays open: this connection comes from 198.51.100.2 on eth0, which ssh on tailscale0 only would refuse");
    expect(firewallRun(w)).toBeUndefined();
    expect(configOf(w)).not.toHaveProperty("sshInterface");
  });

  test("--ssh-interface over the tailnet: the rule laid, the public ones deleted, recorded, and kept by the next run", async () => {
    const w = world();
    w.machine.facts.ssh = "100.101.102.103 50000 100.64.0.7 22";
    w.machine.facts.sshdev = "tailscale0";
    const r = await upgrade(w, { sshInterfaces: ["tailscale0"] });
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    const run = firewallRun(w)!.input;
    expect(run).toContain("ufw allow in on tailscale0 to any port 22 proto tcp");
    expect(run).toContain("ufw delete allow 22/tcp");
    expect(configOf(w)).toMatchObject({ server: SERVER, zone: ZONE, email: EMAIL, sshInterface: "tailscale0" });
    // Recorded into the installation's entry: the flat file it read, rewritten in the current shape.
    expect(JSON.parse(readFileSync(join(w.home, ".config", "sitesolide", "config.json"), "utf8"))).toEqual({ installations: { [ZONE]: { server: SERVER, email: EMAIL, sshInterface: "tailscale0" } } });

    const again = await upgrade(w);
    expect(again.code).toBe(0);
    expect(again.statuses).toContain("ssh-firewall:done");
    expect(w.machine.calls.filter((call) => call.tag === "upgrade:ssh-firewall:run")).toHaveLength(1);
  });

  test("--ssh-public: open to all again without proof, the record dropped", async () => {
    const w = world({ config: { server: SERVER, zone: ZONE, email: EMAIL, sshInterface: "tailscale0" } });
    w.machine.install(["ufw-22-on-tailscale0", "ufw-22-public-closed"]);
    const r = await upgrade(w, { sshPublic: true });
    expect(r.print.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(firewallRun(w)!.input).toContain("ufw allow 22/tcp");
    expect(configOf(w)).not.toHaveProperty("sshInterface");
  });

  test("--dry-run records nothing", async () => {
    const w = world();
    expect((await upgrade(w, { dryRun: true, sshFrom: ["203.0.113.0/24"] })).code).toBe(0);
    expect(configOf(w)).not.toHaveProperty("sshFrom");
  });
});

describe("restic, as the backups component lays it", () => {
  const release = readFileSync(join(import.meta.dir, "../../infra/backup/restic-release.sh"), "utf8");

  test("the pinned release names a version and four fingerprints", () => {
    expect(release).toMatch(/^RESTIC_VERSION=\d+\.\d+\.\d+$/m);
    for (const name of ["ARCHIVE_SHA256_ARM64", "ARCHIVE_SHA256_AMD64", "BINARY_SHA256_ARM64", "BINARY_SHA256_AMD64"]) {
      expect(release).toMatch(new RegExp(`^RESTIC_${name}=[0-9a-f]{64}$`, "m"));
    }
  });

  test("the machine's binary holds when it is either architecture's, and not otherwise", () => {
    const condition = resticCondition(release);
    const binary = (arch: string) => new RegExp(`^RESTIC_BINARY_SHA256_${arch}=([0-9a-f]{64})$`, "m").exec(release)![1]!;
    const holds = (sha: string) => Bun.spawnSync(["sh", "-c", condition.test.replace(/\$\(sha256sum [^)]*\)/, sha)]).exitCode === 0;
    expect(condition.test).toInclude("/usr/local/bin/restic");
    expect(holds(binary("ARM64"))).toBe(true);
    expect(holds(binary("AMD64"))).toBe(true);
    expect(holds("0".repeat(64))).toBe(false);
    expect(holds("")).toBe(false);
  });

  test("a release file missing a fingerprint is refused", () => {
    expect(() => resticCondition("RESTIC_VERSION=0.20.0\n")).toThrow("RESTIC_BINARY_SHA256_ARM64");
  });
});
