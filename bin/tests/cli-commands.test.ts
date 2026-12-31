import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiOptionRefusal, COMMANDS, commandRefusal, sshOptionRefusal } from "../cli/commands";
import { API_COMMANDS } from "../cli/remote";
import { CLI } from "./e2e/run";

/** The CLI in a child process, on a workstation where init never ran. */
async function bare(arguments_: string[]): Promise<{ code: number; output: string; error: string }> {
  const home = mkdtempSync(join(tmpdir(), "sitesolide-commands-"));
  try {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SITESOLIDE_")));
    const proc = Bun.spawn(["bun", CLI, ...arguments_], { cwd: home, stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...inherited, HOME: home } });
    const [output, error] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code: await proc.exited, output, error };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("a command the CLI does not run", () => {
  test("every command of the dispatch is known", () => {
    const source = readFileSync(join(import.meta.dir, "..", "sitesolide.ts"), "utf8");
    const dispatch = source.slice(source.lastIndexOf("switch (command) {"));
    const cases = [...dispatch.matchAll(/^ {4}case "([a-z-]+)":/gm)].map((match) => match[1]!);
    expect(cases).toContain("deploy");
    cases.push(...API_COMMANDS);
    for (const command of cases) expect({ command, known: COMMANDS.has(command) }).toEqual({ command, known: true });
    expect(commandRefusal("deploy")).toBeNull();
  });

  test("is named first, and a removed one says what replaced it", () => {
    expect(commandRefusal("frobnicate")).toMatchObject({ message: "unknown command: frobnicate", removed: false });
    const people = commandRefusal("people")!;
    expect(people.message).toBe("unknown command: people");
    expect(people.details.join(" ")).toContain("in the site's Access section");
    // `machine` stayed among the known commands after its code left: it read
    // the configuration, then fell to the usage.
    expect(COMMANDS.has("machine")).toBe(false);
    expect(commandRefusal("machine")).toMatchObject({ message: "unknown command: machine", removed: true });
    expect(commandRefusal("machine")!.details.join(" ")).toContain("sitesolide setup <user@host>");
  });

  test("before any configuration is read: never missing settings", async () => {
    const people = await bare(["people"]);
    expect(people.code).toBe(1);
    expect(people.error.split("\n")[0]).toBe("!! unknown command: people");
    expect(people.error).toContain("in the site's Access section");
    expect(people.error).not.toContain("missing settings");

    const machine = await bare(["machine", "create"]);
    expect(machine.code).toBe(1);
    expect(machine.error.split("\n")[0]).toBe("!! unknown command: machine");
    expect(machine.error).toContain("sitesolide machine is gone");
    expect(machine.error).not.toContain("missing settings");

    const typo = await bare(["deplyo"]);
    expect(typo.code).toBe(1);
    expect(typo.error.split("\n")[0]).toBe("!! unknown command: deplyo");
    expect(typo.error).toContain("usage:");

    const json = await bare(["people", "--json"]);
    expect(JSON.parse(json.output.trim().split("\n").at(-1)!)).toMatchObject({ type: "error", message: "unknown command: people" });
  });

  test("share points to the dashboard, whatever follows it", async () => {
    for (const arguments_ of [["share"], ["share", "alice@acme.test"], ["share", "--agent", "claude"]]) {
      const share = await bare(arguments_);
      expect({ arguments_, code: share.code }).toEqual({ arguments_, code: 1 });
      expect(share.error).toContain("in the dashboard, in the site's Access section");
      expect(share.error).not.toContain("missing settings");
    }
  });

  test("--api is refused by name, but for init, whose option it is", async () => {
    expect(apiOptionRefusal("init", ["init", "--api", "https://dashboard.test-zone.invalid"])).toBeNull();
    expect(apiOptionRefusal("status", ["status"])).toBeNull();
    const refused = await bare(["secrets", "--api"]);
    expect(refused.code).toBe(1);
    expect(refused.error).toContain("--api is gone: nothing was sent");
    // What follows -- belongs to the command run starts.
    expect((await bare(["run", "--", "tool", "--api"])).error).not.toContain("--api is gone");
  });
});

describe("an option a command does not take over SSH", () => {
  test("a mistyped --dry-run is refused rather than passed over, naming what the command takes", () => {
    for (const [command, option] of [
      ["domain", "--dryrun"],
      ["remove", "--dry-ru"],
      ["domain", "--active"],
      ["disable", "-n"],
    ] as const) {
      const refused = sshOptionRefusal(command, [command, option]);
      expect({ command, message: refused?.message }).toEqual({ command, message: `${option}: not an option of sitesolide ${command}: nothing was changed` });
    }
  });

  test("what each command documents passes, a value that starts with a dash included", () => {
    for (const arguments_ of [
      ["deploy", "--dry-run", "--compare", "--json"],
      ["deploy", "--yes", "--slug", "notes", "--force"],
      ["domain", "--activate", "--force", "--dry-run"],
      ["remove", "--confirm", "-odd-", "--dry-run"],
      ["rename", "new-name", "--dry-run", "--json"],
    ]) {
      expect({ arguments_, refused: sshOptionRefusal(arguments_[0]!, arguments_) }).toEqual({ arguments_, refused: null });
    }
  });

  test("a command that reads its own arguments is left to it", () => {
    for (const command of ["passkey", "refresh", "run"]) expect(sshOptionRefusal(command, [command, "--anything"])).toBeNull();
  });
});
