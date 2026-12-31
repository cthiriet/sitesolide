import { describe, expect, test } from "bun:test";
import { askSteward, OWNER_SOCKET, ownerReadCommand, ownerWriteCommand, readCurlAnswer, type Execution } from "../cli/owner-socket";

/**
 * The steward's owner socket over the owner's SSH: the commands sent to the
 * machine, and what is made of each answer. Nothing runs but a local shell,
 * which splits the commands as the machine's would.
 */

const WORDS = { outdated: "the steward is too old: run sitesolide upgrade first", unchanged: true };
const READ = ownerReadCommand("/passkeys");

const ask = (answer: Execution, words = WORDS) => askSteward(async () => answer, READ, undefined, words);
/** curl's output: the body, then the status on a line of its own. */
const curl = (status: number, body: unknown): Execution => ({ code: 0, output: `${typeof body === "string" ? body : JSON.stringify(body)}\n${status}\n`, error: "" });

describe("the steward's answer over SSH", () => {
  test("the command and its body go to the machine as they are, and the object comes back", async () => {
    const ran: unknown[] = [];
    const run = async (command: string, input?: string) => {
      ran.push({ command, input });
      return curl(200, { done: true });
    };
    expect(await askSteward(run, READ, '{"slug":"kanban"}', WORDS)).toEqual({ ok: true, value: { done: true } });
    expect(ran).toEqual([{ command: READ, input: '{"slug":"kanban"}' }]);
  });

  test("ssh's 255 is ssh-failed, with ssh's own message, nothing changed", async () => {
    expect(await ask({ code: 255, output: "", error: "ssh: connect to host vm port 22: Connection refused\n" })).toEqual({
      ok: false,
      failure: { error: "ssh-failed", message: "cannot reach the server over SSH: nothing was changed", details: ["ssh: connect to host vm port 22: Connection refused"] },
    });
    expect(await ask({ code: 255, output: "", error: "" })).toMatchObject({ ok: false, failure: { error: "ssh-failed", details: ["no message"] } });
  });

  test("curl's failure is a steward with no owner's socket: steward-outdated, the socket named", async () => {
    expect(await ask({ code: 7, output: "", error: "curl: (7) Couldn't connect to server\n" })).toEqual({
      ok: false,
      failure: {
        error: "steward-outdated",
        message: "the steward on the server has no owner's socket: run sitesolide upgrade first, which brings the steward up to date",
        details: ["curl: (7) Couldn't connect to server", `the socket: ${OWNER_SOCKET}`],
      },
    });
  });

  test("404 no such route is an older steward; any other 404 is a refusal", async () => {
    expect(await ask(curl(404, { error: "not-found", message: "no such route" }))).toEqual({ ok: false, failure: { error: "steward-outdated", message: WORDS.outdated } });
    expect(await ask(curl(404, { error: "not-found", message: "no such passkey" }))).toEqual({ ok: false, failure: { error: "not-found", message: "no such passkey: nothing was changed" } });
  });

  test("a refusal comes back with its code and the steward's words; one without either is a failure", async () => {
    for (const [status, code] of [
      [400, "invalid"],
      [403, "out-of-scope"],
      [507, "log-full"],
    ] as const) {
      expect(await ask(curl(status, { error: code, message: "the steward says no" }))).toEqual({ ok: false, failure: { error: code, message: "the steward says no: nothing was changed" } });
      expect(await ask(curl(status, { error: code, message: "the steward says no" }), { ...WORDS, unchanged: false })).toEqual({ ok: false, failure: { error: code, message: "the steward says no" } });
    }
    expect(await ask(curl(500, {}))).toEqual({ ok: false, failure: { error: "failure", message: "refused (500): nothing was changed" } });
  });

  test("an answer that does not read is a failure, never guessed at", async () => {
    expect(await ask({ code: 0, output: "Welcome to the machine\n", error: "" })).toEqual({ ok: false, failure: { error: "failure", message: "the steward answered with something this CLI cannot read: nothing was changed" } });
    expect(await ask(curl(200, "<html>"))).toEqual({ ok: false, failure: { error: "failure", message: "the steward answered 200 with something this CLI cannot read" } });
  });
});

describe("the commands sent to the machine", () => {
  test("curl's answer: the body, then the status on its own line", () => {
    expect(readCurlAnswer('{"ok":true}\n200\n')).toEqual({ status: 200, body: '{"ok":true}' });
    expect(readCurlAnswer('{"a":1}\n{"b":2}\n404')).toEqual({ status: 404, body: '{"a":1}\n{"b":2}' });
    expect(readCurlAnswer("204\n")).toEqual({ status: 204, body: "" });
    expect(readCurlAnswer("")).toBeNull();
    expect(readCurlAnswer("body\nnot a status\n")).toBeNull();
  });

  /**
   * The arguments curl receives once the machine's shell has split the
   * command: what matters, rather than the text, since ssh hands the command
   * to a shell. `sudo` and `curl` are functions here that print them.
   */
  function curlArguments(command: string): string[] {
    const listed = Bun.spawnSync(["sh", "-c", `sudo() { "$@"; }; curl() { for a in "$@"; do printf '%s\\n' "$a"; done; }; ${command}`], { stdout: "pipe" });
    return listed.stdout.toString().split("\n").slice(0, -1);
  }

  test("the reads, split by a shell: root's curl on the owner socket, the address whole, the status last", () => {
    expect(OWNER_SOCKET).toBe("/run/sitesolide-steward-owner/owner.sock");
    for (const [path, address] of [
      ["/passkeys", "http://steward/passkeys"],
      ["/store?slug=kanban", "http://steward/store?slug=kanban"],
    ] as const) {
      const command = ownerReadCommand(path);
      expect(command).toStartWith("sudo curl -sS --max-time 30 ");
      const arguments_ = curlArguments(command);
      const socket = arguments_.indexOf("--unix-socket");
      expect({ path, socket: arguments_[socket + 1], address: arguments_.at(-1) }).toEqual({ path, socket: OWNER_SOCKET, address });
      expect(arguments_).toContain("\\n%{http_code}\\n");
    }
  });

  test("the changes, split by a shell: the method, the body on standard input, never on the command line", () => {
    for (const [method, path] of [
      ["POST", "/passkeys/link"],
      ["DELETE", "/passkeys/credential"],
    ] as const) {
      const arguments_ = curlArguments(ownerWriteCommand(method, path));
      expect(arguments_.slice(0, 5)).toEqual(["-sS", "--max-time", "30", "-X", method]);
      expect(arguments_).toContain("--data-binary");
      expect(arguments_[arguments_.indexOf("--data-binary") + 1]).toBe("@-");
      expect(arguments_[arguments_.indexOf("--unix-socket") + 1]).toBe(OWNER_SOCKET);
      expect(arguments_.at(-1)).toBe(`http://steward${path}`);
    }
  });
});
