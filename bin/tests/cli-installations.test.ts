import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chooseInstallation,
  ConfigurationProblem,
  installationEntry,
  mergeConfig,
  parseConfigDocument,
  readConfigDocument,
  readConfigFile,
  takeInstallationOption,
  writeInstallation,
} from "../cli/config";
import { settings } from "../cli/settings";
import { CLI, REPO } from "./e2e/run";

/**
 * One configuration file describing several installations, each under its
 * zone, and the one rule that makes it safe: a command aims at the
 * installation it is told, or at the only one, and stops when there are
 * several and none is named. Nothing here reads the workstation's real
 * folder: every file is written in a temporary home, and the CLI and the
 * scripts run with SITESOLIDE_CONFIG_DIR pointing there.
 */

const HOME = "/Users/test";
const toClean: string[] = [];
afterEach(() => {
  for (const folder of toClean.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporary(): string {
  const folder = mkdtempSync(join(tmpdir(), "installations-"));
  toClean.push(folder);
  return folder;
}

const TWO = {
  installations: {
    "one.invalid": { server: "deploy@one.invalid", email: "me@one.invalid", api: "http://127.0.0.1:1" },
    "two.invalid": { server: "deploy@two.invalid", email: "me@two.invalid", api: "http://127.0.0.1:2" },
  },
};

/** A configuration folder holding `contents` as config.json. */
function folderWith(contents: unknown): string {
  const folder = temporary();
  writeFileSync(join(folder, "config.json"), JSON.stringify(contents));
  return folder;
}

/** The environment of a child process: this one's, without a setting of its own, the folder given. */
function childEnvironment(folder: string, extra: Record<string, string> = {}): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith("SITESOLIDE_")) environment[key] = value;
  return { ...environment, HOME: folder, SITESOLIDE_CONFIG_DIR: folder, ...extra };
}

function cli(cwd: string, arguments_: string[], environment: Record<string, string>) {
  const run = Bun.spawnSync(["bun", CLI, ...arguments_], { cwd, env: environment, stdin: "ignore" });
  return { code: run.exitCode, output: run.stdout.toString(), error: run.stderr.toString() };
}

describe("reading the file", () => {
  test("the current shape: the key is the zone, and the default vault is the installation's own folder", () => {
    const document = parseConfigDocument(TWO, "/c/config.json");
    const one = readConfigFile(HOME, { SITESOLIDE_CONFIG_DIR: folderWith(TWO), SITESOLIDE_ON: "one.invalid" });
    expect(document.format).toBe("installations");
    expect(one).toMatchObject({ server: "deploy@one.invalid", zone: "one.invalid", email: "me@one.invalid" });
    const folder = folderWith({ installations: { "one.invalid": TWO.installations["one.invalid"] } });
    const config = mergeConfig(readConfigFile(HOME, { SITESOLIDE_CONFIG_DIR: folder }), {}, HOME);
    expect(config.zone).toBe("one.invalid");
    // The same slug on two machines never reads the other's values.
    expect(config.vault).toBe(join(folder, "secrets", "one.invalid"));
    // A vault the entry names wins, as it always did.
    expect(readConfigFile(HOME, { SITESOLIDE_CONFIG_DIR: folderWith({ installations: { "one.invalid": { vault: "~/vault" } } }) }).vault).toBe("~/vault");
  });

  test("the flat shape of an earlier release is refused, with the shape to write instead", () => {
    const folder = folderWith({ server: "deploy@one.invalid", zone: "one.invalid", email: "me@one.invalid" });
    let problem: unknown;
    try {
      readConfigDocument(HOME, { SITESOLIDE_CONFIG_DIR: folder });
    } catch (error) {
      problem = error;
    }
    expect(problem).toBeInstanceOf(ConfigurationProblem);
    expect((problem as ConfigurationProblem).message).toBe(`${join(folder, "config.json")} has settings outside installations: server, zone, email`);
    expect((problem as ConfigurationProblem).details.join("\n")).toContain("docs/commands.md#the-configuration-and-several-installations");
    // A setting left beside the installations is refused the same way.
    expect(() => parseConfigDocument({ ...TWO, api: "https://dashboard.one.invalid" }, "/c/config.json")).toThrow("/c/config.json has settings outside installations: api");
    // The CLI stops on it before anything, the scripts too.
    const run = cli(folder, ["status"], childEnvironment(folder));
    expect(run.code).toBe(1);
    expect(run.error).toContain("has settings outside installations: server, zone, email");
    const printed = Bun.spawnSync(["bun", join(REPO, "bin", "cli", "settings.ts")], { env: childEnvironment(folder) });
    expect(printed.exitCode).toBe(1);
    expect(printed.stdout.toString()).toBe("");
  });

  test("an entry whose zone disagrees with its key is refused, one that agrees is read", () => {
    expect(() => parseConfigDocument({ installations: { "one.invalid": { zone: "two.invalid", server: "a@b" } } }, "/c/config.json")).toThrow(
      "the installation one.invalid in /c/config.json names another zone: two.invalid",
    );
    expect(parseConfigDocument({ installations: { "one.invalid": { zone: "one.invalid", server: "a@b" } } }, "/c/config.json").installations).toEqual({ "one.invalid": { server: "a@b" } });
  });

  test("a file that is no JSON is a problem the CLI names, not a crash", () => {
    const folder = temporary();
    writeFileSync(join(folder, "config.json"), "{ not json");
    expect(() => readConfigDocument(HOME, { SITESOLIDE_CONFIG_DIR: folder })).toThrow(ConfigurationProblem);
  });
});

describe("choosing the installation", () => {
  const document = parseConfigDocument(TWO, "/c/config.json");

  test("several and none named: a stop listing them, whatever else the environment says", () => {
    for (const environment of [{}, { SITESOLIDE_SERVER: "deploy@one.invalid", SITESOLIDE_ZONE: "one.invalid", SITESOLIDE_EMAIL: "me@one.invalid" }, { SITESOLIDE_ON: "" }]) {
      let problem: unknown;
      try {
        chooseInstallation(document, environment);
      } catch (error) {
        problem = error;
      }
      expect(problem).toBeInstanceOf(ConfigurationProblem);
      expect((problem as ConfigurationProblem).message).toBe("/c/config.json describes several installations, and none was named: one.invalid, two.invalid");
      expect((problem as ConfigurationProblem).details).toEqual(["name one on every command: --on <zone>, or SITESOLIDE_ON=<zone> in the environment; the option wins"]);
    }
  });

  test("the one named; the only one when none is; none when the file describes none", () => {
    expect(chooseInstallation(document, { SITESOLIDE_ON: "two.invalid" })).toMatchObject({ name: "two.invalid", settings: { server: "deploy@two.invalid" } });
    const single = parseConfigDocument({ installations: { "one.invalid": { server: "a@b" } } }, "/c/config.json");
    expect(chooseInstallation(single, {})).toMatchObject({ name: "one.invalid" });
    expect(chooseInstallation({ path: "/c/config.json", format: "absent", installations: {} }, {})).toBeNull();
  });

  test("an unknown name stops with the names the file knows", () => {
    expect(() => chooseInstallation(document, { SITESOLIDE_ON: "three.invalid" })).toThrow("no installation named three.invalid in /c/config.json");
    try {
      chooseInstallation(document, { SITESOLIDE_ON: "three.invalid" });
    } catch (error) {
      expect((error as ConfigurationProblem).details[0]).toBe("the installations it describes: one.invalid, two.invalid");
    }
    // Unless the environment describes that installation itself: setup's
    // scripts, before its entry is written.
    expect(chooseInstallation(document, { SITESOLIDE_ON: "three.invalid", SITESOLIDE_ZONE: "three.invalid" })).toEqual({ name: "three.invalid", settings: {} });
  });

  test("--on is taken out of the line anywhere before --, and given once", () => {
    expect(takeInstallationOption(["deploy", "--on", "one.invalid", "--json"])).toEqual({ arguments: ["deploy", "--json"], name: "one.invalid" });
    expect(takeInstallationOption(["--on", "one.invalid", "status"])).toEqual({ arguments: ["status"], name: "one.invalid" });
    expect(takeInstallationOption(["run", "--", "tool", "--on", "x"])).toEqual({ arguments: ["run", "--", "tool", "--on", "x"], name: null });
    expect(takeInstallationOption(["status", "--on"])).toEqual({ problem: "--on needs the zone of an installation of config.json" });
    expect(takeInstallationOption(["status", "--on", "--json"])).toEqual({ problem: "--on needs the zone of an installation of config.json" });
    expect(takeInstallationOption(["status", "--on", "a.invalid", "--on", "b.invalid"])).toEqual({ problem: "--on given twice: a.invalid and b.invalid" });
  });
});

describe("writing an installation", () => {
  test("the other entries are left as they were", () => {
    const folder = folderWith(TWO);
    const document = readConfigDocument(HOME, { SITESOLIDE_CONFIG_DIR: folder });
    writeInstallation(document, "one.invalid", { ...installationEntry(document, "one.invalid"), zone: "one.invalid", contact: "door@one.invalid" });
    writeInstallation(readConfigDocument(HOME, { SITESOLIDE_CONFIG_DIR: folder }), "three.invalid", { server: "deploy@three.invalid", email: "me@three.invalid" });
    expect(JSON.parse(readFileSync(join(folder, "config.json"), "utf8"))).toEqual({
      installations: {
        "one.invalid": { ...TWO.installations["one.invalid"], contact: "door@one.invalid" },
        "two.invalid": TWO.installations["two.invalid"],
        "three.invalid": { server: "deploy@three.invalid", email: "me@three.invalid" },
      },
    });
  });

  test("init writes one entry and keeps the others", () => {
    const folder = folderWith({ installations: { "one.invalid": { server: "deploy@one.invalid", email: "me@one.invalid", vault: "~/vault" } } });
    const first = cli(folder, ["init", "--zone", "two.invalid", "--server", "deploy@two.invalid", "--email", "me@two.invalid", "--token", "op://Development/two/token"], childEnvironment(folder));
    expect(first.error).toBe("");
    expect(first.code).toBe(0);
    const again = cli(folder, ["init", "--on", "one.invalid", "--server", "deploy@one.invalid", "--zone", "one.invalid", "--email", "me@one.invalid", "--contact", "door@one.invalid"], childEnvironment(folder));
    expect(again.code).toBe(0);
    expect(JSON.parse(readFileSync(join(folder, "config.json"), "utf8"))).toEqual({
      installations: {
        "one.invalid": { server: "deploy@one.invalid", email: "me@one.invalid", contact: "door@one.invalid", vault: "~/vault" },
        "two.invalid": { server: "deploy@two.invalid", email: "me@two.invalid", token: "op://Development/two/token" },
      },
    });
  });

  test("init refuses a token that is no reference, without showing it, and writes nothing", () => {
    const folder = folderWith(TWO);
    const before = readFileSync(join(folder, "config.json"), "utf8");
    const token = `sst_${"T".repeat(43)}`;
    const refused = cli(folder, ["init", "--zone", "one.invalid", "--server", "deploy@one.invalid", "--email", "me@one.invalid", "--token", token], childEnvironment(folder));
    expect(refused.code).toBe(1);
    expect(refused.error).toContain("token is not a 1Password reference: a token is never written in the configuration");
    expect(refused.error + refused.output).not.toContain(token);
    expect(readFileSync(join(folder, "config.json"), "utf8")).toBe(before);
  });

  test("init with a token's reference and no server writes a member's entry: the zone and the reference alone, the others kept", () => {
    const folder = folderWith(TWO);
    const written = cli(folder, ["init", "--zone", "three.invalid", "--token", "op://Development/three/token"], childEnvironment(folder));
    expect(written.error).toBe("");
    expect(written.code).toBe(0);
    expect(JSON.parse(readFileSync(join(folder, "config.json"), "utf8")).installations).toEqual({ ...TWO.installations, "three.invalid": { token: "op://Development/three/token" } });
    // Run again over that entry, the reference already written: still no server asked for.
    const again = cli(folder, ["init", "--zone", "three.invalid", "--api", "https://panel.three.invalid"], childEnvironment(folder));
    expect(again.code).toBe(0);
    expect(JSON.parse(readFileSync(join(folder, "config.json"), "utf8")).installations["three.invalid"]).toEqual({ token: "op://Development/three/token", api: "https://panel.three.invalid" });
    // A literal token is refused there too, never shown, nothing written.
    const before = readFileSync(join(folder, "config.json"), "utf8");
    const token = `sst_${"T".repeat(43)}`;
    const refused = cli(folder, ["init", "--zone", "four.invalid", "--token", token], childEnvironment(folder));
    expect(refused.code).toBe(1);
    expect(refused.error).toContain("token is not a 1Password reference: a token is never written in the configuration");
    expect(refused.error + refused.output).not.toContain(token);
    expect(readFileSync(join(folder, "config.json"), "utf8")).toBe(before);
    // Neither a server nor a token: the server is asked for, and its absence says how a member does without.
    const neither = cli(folder, ["init", "--zone", "four.invalid"], childEnvironment(folder));
    expect(neither.code).toBe(1);
    expect(neither.error).toContain("server is required");
    expect(neither.error).toContain('--token "op://<vault>/<item>/<field>"');
  });

  test("a member's entry: the commands that need SSH stop on the missing server, the others go through the API", () => {
    const folder = folderWith({ installations: { "test-zone.invalid": { token: "op://Development/sitesolide/token", api: "http://127.0.0.1:1" } } });
    const project = temporary();
    writeFileSync(join(project, "sitesolide.json"), JSON.stringify({ slug: "shop", publicDir: "public" }));
    const token = { SITESOLIDE_TOKEN: `sst_${"T".repeat(43)}` };
    for (const command of ["refresh", "rename", "disable", "lock", "remove", "backups"]) {
      const run = cli(project, [command, "--json"], childEnvironment(folder, token));
      expect({ command, code: run.code }).toEqual({ command, code: 1 });
      expect(JSON.parse(run.output.trim().split("\n").at(-1)!)).toMatchObject({
        type: "error",
        message: `sitesolide ${command} needs the owner's SSH access to the machine: the installation test-zone.invalid names no server`,
      });
    }
    const upgrade = cli(project, ["upgrade", "--dry-run"], childEnvironment(folder, token));
    expect(upgrade.code).toBe(1);
    expect(upgrade.error).toContain("missing settings: server");
    // status goes to the entry's dashboard, here an address nothing answers.
    expect(cli(project, ["status"], childEnvironment(folder, token)).error).toContain("http://127.0.0.1:1 unreachable");
  });

  test("init with several installations, and no zone nor name, stops", () => {
    const folder = folderWith(TWO);
    const refused = cli(folder, ["init", "--server", "deploy@one.invalid", "--email", "me@one.invalid"], childEnvironment(folder));
    expect(refused.code).toBe(1);
    expect(refused.error).toContain("describes several installations, and none was named: one.invalid, two.invalid");
  });
});

describe("the CLI and the scripts aim at the installation named, and stop without one", () => {
  test("several and none named: the CLI stops before anything, listing them and how to name one", () => {
    const folder = folderWith(TWO);
    for (const arguments_ of [["status"], ["login"], ["deploy"], ["upgrade", "--dry-run"]]) {
      const run = cli(folder, [...arguments_, "--json"], childEnvironment(folder, { SITESOLIDE_TOKEN: `sst_${"T".repeat(43)}` }));
      expect({ arguments_, code: run.code }).toEqual({ arguments_, code: 1 });
      const last = JSON.parse(run.output.trim().split("\n").at(-1)!) as { type: string; message: string; hint: string };
      expect(last.type).toBe("error");
      expect(last.message).toBe(`${join(folder, "config.json")} describes several installations, and none was named: one.invalid, two.invalid`);
      expect(last.hint).toContain("--on <zone>");
    }
    // What needs no installation keeps working.
    expect(cli(folder, ["help"], childEnvironment(folder)).code).toBe(0);
    expect(cli(folder, ["--version"], childEnvironment(folder)).code).toBe(0);
  });

  test("--on and SITESOLIDE_ON name it, the option winning; an unknown name stops", () => {
    const folder = folderWith(TWO);
    const token = { SITESOLIDE_TOKEN: `sst_${"T".repeat(43)}` };
    // login goes to the chosen installation's dashboard, here an address
    // nothing answers: its message says which one was chosen.
    const byVariable = cli(folder, ["login"], childEnvironment(folder, { ...token, SITESOLIDE_ON: "two.invalid" }));
    expect(byVariable.error).toContain("http://127.0.0.1:2 unreachable");
    const byOption = cli(folder, ["login", "--on", "one.invalid"], childEnvironment(folder, { ...token, SITESOLIDE_ON: "two.invalid" }));
    expect(byOption.error).toContain("http://127.0.0.1:1 unreachable");
    const anywhere = cli(folder, ["--on", "one.invalid", "login"], childEnvironment(folder, token));
    expect(anywhere.error).toContain("http://127.0.0.1:1 unreachable");
    const unknown = cli(folder, ["status", "--on", "three.invalid"], childEnvironment(folder));
    expect(unknown.code).toBe(1);
    expect(unknown.error).toContain(`!! no installation named three.invalid in ${join(folder, "config.json")}`);
    expect(unknown.error).toContain("the installations it describes: one.invalid, two.invalid");
  });

  test("a command started by the CLI receives the installation it chose, and reads that installation's vault", () => {
    const folder = folderWith(TWO);
    const project = temporary();
    writeFileSync(join(project, "sitesolide.json"), JSON.stringify({ slug: "shop", publicDir: "public" }));
    mkdirSync(join(project, "public"));
    writeFileSync(join(project, "public", "index.html"), "<p>shop</p>");
    // The vault of each installation, its own folder: the same slug, two values.
    mkdirSync(join(folder, "secrets", "one.invalid"), { recursive: true });
    mkdirSync(join(folder, "secrets", "two.invalid"), { recursive: true });
    writeFileSync(join(folder, "secrets", "one.invalid", "shop.env"), "WHICH=one\n");
    writeFileSync(join(folder, "secrets", "two.invalid", "shop.env"), "WHICH=two\n");
    const run = cli(project, ["run", "--on", "two.invalid", "--", "sh", "-c", 'echo "$SITESOLIDE_ON $WHICH"'], childEnvironment(folder));
    expect(run.error).toBe("");
    expect(run.output.trim()).toBe("two.invalid two");
    const missing = cli(project, ["run", "--on", "one.invalid", "--", "true"], childEnvironment(folder, { SITESOLIDE_VAULT: join(folder, "elsewhere") }));
    expect(missing.error).toContain(`missing from the vault: ${join(folder, "elsewhere", "shop.env")}`);
  });

  test("settings.ts, which every script of bin/ evaluates, stops on several and none named, and prints nothing to evaluate", () => {
    const folder = folderWith(TWO);
    const printed = Bun.spawnSync(["bun", join(REPO, "bin", "cli", "settings.ts")], { env: childEnvironment(folder) });
    expect(printed.exitCode).toBe(1);
    expect(printed.stdout.toString()).toBe("");
    expect(printed.stderr.toString()).toContain("describes several installations, and none was named: one.invalid, two.invalid");
    const named = Bun.spawnSync(["bun", join(REPO, "bin", "cli", "settings.ts")], { env: childEnvironment(folder, { SITESOLIDE_ON: "two.invalid" }) });
    expect(named.exitCode).toBe(0);
    expect(named.stdout.toString()).toContain("SITESOLIDE_SERVER='deploy@two.invalid'");
    expect(named.stdout.toString()).toContain(`SITESOLIDE_VAULT='${join(folder, "secrets", "two.invalid")}'`);
    // The environment's settings still win over the entry's, but choose none.
    const overridden = Bun.spawnSync(["bun", join(REPO, "bin", "cli", "settings.ts")], { env: childEnvironment(folder, { SITESOLIDE_ON: "two.invalid", SITESOLIDE_SERVER: "sample@host.invalid" }) });
    expect(overridden.stdout.toString()).toContain("SITESOLIDE_SERVER='sample@host.invalid'");
    expect(overridden.stdout.toString()).toContain("SITESOLIDE_EMAIL='me@two.invalid'");
  });

  test("a script that sources bin/config.sh stops there, never half configured", () => {
    const folder = folderWith(TWO);
    const script = `set -euo pipefail\nREPO_ROOT=${JSON.stringify(REPO)}\n. "$REPO_ROOT/bin/config.sh"\necho "reached $SITESOLIDE_SERVER"\n`;
    const stopped = Bun.spawnSync(["bash", "-c", script], { env: childEnvironment(folder) });
    expect(stopped.exitCode).toBe(1);
    expect(stopped.stdout.toString()).toBe("");
    expect(stopped.stderr.toString()).toContain("describes several installations, and none was named");
    const named = Bun.spawnSync(["bash", "-c", script], { env: childEnvironment(folder, { SITESOLIDE_ON: "one.invalid" }) });
    expect(named.exitCode).toBe(0);
    expect(named.stdout.toString().trim()).toBe("reached deploy@one.invalid");
  });

  test("the settings function itself refuses nothing: the installation is chosen before it", () => {
    expect(settings({ server: "deploy@one.invalid", zone: "one.invalid" }, {}, HOME).SITESOLIDE_ZONE).toBe("one.invalid");
  });
});
