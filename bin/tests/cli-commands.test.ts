import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, commandRefusal, sshOptionRefusal } from "../cli/commands";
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
    expect(cases.length).toBeGreaterThan(10);
    for (const command of cases) expect({ command, known: COMMANDS.has(command) }).toEqual({ command, known: true });
    expect(commandRefusal("deploy")).toBeNull();
  });

  test("is named first, and a removed one says what replaced it", () => {
    expect(commandRefusal("frobnicate")).toMatchObject({ message: "unknown command: frobnicate", removed: false });
    const people = commandRefusal("people")!;
    expect(people.message).toBe("unknown command: people");
    expect(people.details.join(" ")).toContain("sitesolide share <name|email>");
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
    expect(people.error).toContain("sitesolide share <name|email>");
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

  test("a share flag a release took away gives its pointer before the configuration check", async () => {
    for (const [arguments_, said] of [
      [["share", "--role", "developer", "a@acme.test"], "--role is gone"],
      [["share", "--domain", "acme.test"], "--domain is gone"],
      [["share", "--only-admins"], "--only-admins is gone"],
      [["share", "@acme.test"], "a whole domain is given access no more"],
    ] as const) {
      const result = await bare([...arguments_]);
      expect({ arguments_, code: result.code }).toEqual({ arguments_, code: 1 });
      expect(result.error).toContain(said);
      expect(result.error).not.toContain("missing settings");
    }
  });
});

describe("an option a command does not take over SSH", () => {
  test("a mistyped --dry-run is refused rather than passed over, naming what the command takes", () => {
    for (const [command, option] of [
      ["lock", "--dryrun"],
      ["remove", "--dry-ru"],
      ["unlock", "--status"],
      ["domain", "--active"],
      ["disable", "-n"],
    ] as const) {
      const refused = sshOptionRefusal(command, [command, option]);
      expect({ command, message: refused?.message }).toEqual({ command, message: `${option}: not an option of sitesolide ${command}: nothing was changed` });
    }
    expect(sshOptionRefusal("lock", ["lock", "--dryrun"])?.details).toEqual(["sitesolide lock takes --dry-run, --status, --new-code"]);
    expect(sshOptionRefusal("unlock", ["unlock", "-x"])?.details).toEqual(["sitesolide unlock takes --dry-run"]);
  });

  test("what each command documents passes, a value that starts with a dash included", () => {
    for (const arguments_ of [
      ["deploy", "--dry-run", "--compare", "--json"],
      ["deploy", "--yes", "--slug", "notes", "--force"],
      ["logs", "--follow", "--lines", "200"],
      ["lock", "--new-code", "--dry-run"],
      ["domain", "--activate", "--force", "--dry-run"],
      ["remove", "--confirm", "-odd-", "--dry-run"],
      ["rename", "new-name", "--dry-run", "--json"],
      ["status"],
    ]) {
      expect({ arguments_, refused: sshOptionRefusal(arguments_[0]!, arguments_) }).toEqual({ arguments_, refused: null });
    }
  });

  test("a command that reads its own arguments is left to it", () => {
    for (const command of ["share", "passkey", "secrets", "refresh", "run", "restart"]) expect(sshOptionRefusal(command, [command, "--anything"])).toBeNull();
  });
});
