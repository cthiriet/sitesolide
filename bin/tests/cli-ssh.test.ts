import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONTROL_FOLDER_MAX, CONTROL_PERSIST_SECONDS, controlFolder, controlOptions, remoteShell, sshOptions } from "../cli/ssh";
import { createFakeVm, type FakeVm } from "./e2e/fake-vm";

/**
 * One connection shared by every ssh and rsync of a run: the options, the
 * folder the control sockets live in, and what the scripts of bin/ and the
 * fakes of the end-to-end tests make of them. What OpenSSH itself does with
 * them, a dead master included, was measured against a real sshd and is told
 * in bin/cli/ssh.ts; no test here opens a connection.
 */

// Under /tmp by name: a temporary directory of macOS is too long a path for a socket.
const WORK = mkdtempSync("/tmp/cli-ssh-");
const REPO = join(import.meta.dir, "..", "..");
const vms: FakeVm[] = [];

afterAll(() => {
  rmSync(WORK, { recursive: true, force: true });
  for (const vm of vms) vm.cleanup();
});

describe("the options that share one connection", () => {
  test("a master opened on demand, gone a minute after the last command, its socket named by %C", () => {
    expect(CONTROL_PERSIST_SECONDS).toBe(60);
    expect(controlOptions("/run/user/1000/sitesolide-ssh")).toEqual([
      "-o",
      "ControlMaster=auto",
      "-o",
      "ControlPersist=60",
      "-o",
      "ControlPath=/run/user/1000/sitesolide-ssh/%C",
    ]);
  });

  test("nothing that chooses a key, an agent or a host key: the first connection is ssh's own", () => {
    const options = controlOptions("/run/user/1000/sitesolide-ssh").filter((word) => word !== "-o");
    expect(options.map((option) => option.split("=")[0])).toEqual(["ControlMaster", "ControlPersist", "ControlPath"]);
  });

  test("the socket's folder: the session's runtime directory, else the cache, beside the kits", () => {
    expect(controlFolder({ XDG_RUNTIME_DIR: "/run/user/1000" }, "/home/me")).toBe("/run/user/1000/sitesolide-ssh");
    expect(controlFolder({}, "/home/me")).toBe("/home/me/.cache/sitesolide/ssh");
    expect(controlFolder({ XDG_CACHE_HOME: "/var/cache/me" }, "/home/me")).toBe("/var/cache/me/sitesolide/ssh");
    // A relative one is no directory to trust.
    expect(controlFolder({ XDG_RUNTIME_DIR: "run", XDG_CACHE_HOME: "cache" }, "/home/me")).toBe("/home/me/.cache/sitesolide/ssh");
  });

  test("a folder too long for a socket shares nothing, rather than making ssh fail", () => {
    // The socket's own path, then the temporary name OpenSSH binds first:
    // within the 104 bytes of macOS, the last one a zero.
    const longest = `/${"a".repeat(CONTROL_FOLDER_MAX - 1)}`;
    expect(`${longest}/${"c".repeat(40)}.${"r".repeat(16)}`.length).toBe(103);
    expect(controlOptions(longest).length).toBe(6);
    expect(controlOptions(`${longest}a`)).toEqual([]);
    // A workstation's cache under a usual home fits.
    expect(controlOptions(controlFolder({}, "/Users/a-name-of-16chr")).length).toBe(6);
  });

  test("a path a shell, rsync or ssh would read otherwise shares nothing", () => {
    for (const folder of ["/home/my name/.cache/sitesolide/ssh", "/home/100%/ssh", "/home/~me/ssh", "/home/a'b/ssh", "/home/$HOME/ssh", "relative/ssh", "/home/a*/ssh"]) {
      expect([folder, controlOptions(folder)]).toEqual([folder, []]);
    }
  });

  test("as one string for RSYNC_RSH and the scripts, no word holding a space", () => {
    const options = controlOptions("/run/user/1000/sitesolide-ssh");
    expect(remoteShell(options)).toBe("ssh -o ControlMaster=auto -o ControlPersist=60 -o ControlPath=/run/user/1000/sitesolide-ssh/%C");
    expect(remoteShell(options).split(" ")).toEqual(["ssh", ...options]);
    expect(remoteShell([])).toBe("ssh");
  });
});

describe("the folder of the control sockets", () => {
  test("made on the way, this account's alone", () => {
    const runtime = join(WORK, "made");
    mkdirSync(runtime);
    const options = sshOptions({ XDG_RUNTIME_DIR: runtime }, WORK);
    expect(options.at(-1)).toBe(`ControlPath=${runtime}/sitesolide-ssh/%C`);
    const info = lstatSync(join(runtime, "sitesolide-ssh"));
    expect([info.isDirectory(), info.mode & 0o777, info.uid]).toEqual([true, 0o700, process.getuid!()]);
  });

  test("one left open to others is closed before it is used", () => {
    const runtime = join(WORK, "open");
    mkdirSync(join(runtime, "sitesolide-ssh"), { recursive: true });
    chmodSync(join(runtime, "sitesolide-ssh"), 0o755);
    expect(sshOptions({ XDG_RUNTIME_DIR: runtime }, WORK).length).toBe(6);
    expect(lstatSync(join(runtime, "sitesolide-ssh")).mode & 0o777).toBe(0o700);
  });

  test("a link or a file in its place, or a parent that cannot be written: nothing is shared, nothing fails", () => {
    const linked = join(WORK, "linked");
    mkdirSync(join(linked, "elsewhere"), { recursive: true });
    symlinkSync(join(linked, "elsewhere"), join(linked, "sitesolide-ssh"));
    expect(sshOptions({ XDG_RUNTIME_DIR: linked }, WORK)).toEqual([]);

    const filed = join(WORK, "filed");
    mkdirSync(filed);
    writeFileSync(join(filed, "sitesolide-ssh"), "");
    expect(sshOptions({ XDG_RUNTIME_DIR: filed }, WORK)).toEqual([]);

    expect(sshOptions({ XDG_RUNTIME_DIR: "/proc/nowhere" }, WORK)).toEqual([]);
  });
});

/** A script that sources bin/config.sh, then runs `body`, with a fake ssh and a fake rsync that say what they were given. */
function runScript(body: string, runtime: string): { code: number; output: string; error: string } {
  const fakes = join(WORK, `fakes-${Bun.hash(body + runtime).toString(36)}`);
  mkdirSync(fakes, { recursive: true });
  writeFileSync(join(fakes, "ssh"), '#!/bin/sh\nprintf "ssh:"; printf " [%s]" "$@"; echo\n', { mode: 0o755 });
  writeFileSync(join(fakes, "rsync"), '#!/bin/sh\necho "rsync: RSYNC_RSH=[$RSYNC_RSH]"\n', { mode: 0o755 });
  const script = join(fakes, "script.sh");
  writeFileSync(script, `#!/usr/bin/env bash\nset -euo pipefail\nREPO_ROOT='${REPO}'\n. "$REPO_ROOT/bin/config.sh"\n${body}\n`, { mode: 0o755 });
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith("SITESOLIDE_") && !key.startsWith("XDG_") && key !== "RSYNC_RSH") environment[key] = value;
  const run = Bun.spawnSync(["bash", script], {
    env: { ...environment, PATH: `${fakes}:${process.env.PATH ?? ""}`, HOME: WORK, SITESOLIDE_CONFIG_DIR: join(WORK, "no-config"), SITESOLIDE_SERVER: "sample@host.invalid", XDG_RUNTIME_DIR: runtime },
  });
  return { code: run.exitCode, output: run.stdout.toString(), error: run.stderr.toString() };
}

describe("the scripts of bin/, through bin/config.sh", () => {
  test("every ssh carries the options first, its own arguments untouched, rsync's ssh too, but a bounded one", () => {
    const runtime = join(WORK, "scripts");
    mkdirSync(runtime);
    const shared = `-o ControlMaster=auto -o ControlPersist=60 -o ControlPath=${runtime}/sitesolide-ssh/%C`;
    const run = runScript(
      ['ssh -n "$SITESOLIDE_SERVER" "sudo test -d /srv/sites && echo \'two  spaces\'"', 'answer="$(ssh -t "$SITESOLIDE_SERVER" true)"; echo "$answer"', 'rsync -a here "$SITESOLIDE_SERVER:/there/"', 'ssh -o BatchMode=yes -o ConnectTimeout=10 "$SITESOLIDE_SERVER" true'].join("\n"),
      runtime,
    );
    expect(run.error).toBe("");
    const words = shared.split(" ").map((word) => `[${word}]`).join(" ");
    expect(run.output.split("\n").filter(Boolean)).toEqual([
      `ssh: ${words} [-n] [sample@host.invalid] [sudo test -d /srv/sites && echo 'two  spaces']`,
      `ssh: ${words} [-t] [sample@host.invalid] [true]`,
      `rsync: RSYNC_RSH=[ssh ${shared}]`,
      // Bounded by ConnectTimeout: on a connection of its own.
      "ssh: [-o] [BatchMode=yes] [-o] [ConnectTimeout=10] [sample@host.invalid] [true]",
    ]);
    expect(lstatSync(join(runtime, "sitesolide-ssh")).mode & 0o777).toBe(0o700);
  });

  test("where no socket fits, ssh and rsync run as they always did", () => {
    const runtime = join(WORK, "r".repeat(CONTROL_FOLDER_MAX));
    mkdirSync(runtime);
    const run = runScript('ssh -n "$SITESOLIDE_SERVER" true\nrsync -a here "$SITESOLIDE_SERVER:/there/"\necho "options=[${SITESOLIDE_SSH_OPTIONS:-}]"', runtime);
    expect(run.error).toBe("");
    expect(run.output.split("\n").filter(Boolean)).toEqual(["ssh: [-n] [sample@host.invalid] [true]", "rsync: RSYNC_RSH=[]", "options=[]"]);
    expect(existsSync(join(runtime, "sitesolide-ssh"))).toBe(false);
  });
});

describe("the fake machine of the end-to-end tests", () => {
  const fake = (vm: FakeVm, arguments_: string[], extra: Record<string, string> = {}) =>
    Bun.spawnSync(["ssh", ...arguments_], { env: { ...process.env, ...vm.env, ...extra }, stdout: "pipe", stderr: "pipe" });

  test("its ssh refuses a command that connects on its own, and answers one that shares the connection", () => {
    const vm = createFakeVm();
    vms.push(vm);
    const shared = sshOptions(vm.env, WORK);
    expect(shared.length).toBe(6);

    const alone = fake(vm, [vm.env.SITESOLIDE_SERVER!, "true"]);
    expect(alone.exitCode).toBe(255);
    expect(alone.stderr.toString()).toContain("the connection is not shared");

    const elsewhere = fake(vm, ["-o", "ControlMaster=auto", "-o", "ControlPersist=60", "-o", "ControlPath=/tmp/%C", vm.env.SITESOLIDE_SERVER!, "true"]);
    expect(elsewhere.stderr.toString()).toContain("the connection is not shared");

    expect(fake(vm, [...shared, vm.env.SITESOLIDE_SERVER!, "true"]).exitCode).toBe(0);
    expect(fake(vm, [...shared, "-t", vm.env.SITESOLIDE_SERVER!, "true"]).exitCode).toBe(0);
    expect(vm.logs().filter((line) => line.startsWith("REFUSED")).length).toBe(2);
  });

  test("a command bounded by ConnectTimeout connects on its own: that option bounds nothing on a shared connection", () => {
    const vm = createFakeVm();
    vms.push(vm);
    const bounded = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];
    expect(fake(vm, [...bounded, vm.env.SITESOLIDE_SERVER!, "true"]).exitCode).toBe(0);
    const shared = fake(vm, [...sshOptions(vm.env, WORK), ...bounded, vm.env.SITESOLIDE_SERVER!, "true"]);
    expect(shared.exitCode).toBe(255);
    expect(shared.stderr.toString()).toContain("a bounded command shares a connection");
  });

  test("its rsync refuses one whose ssh would connect on its own", () => {
    const vm = createFakeVm();
    vms.push(vm);
    vm.acceptWrites();
    const rsync = (extra: Record<string, string>) => Bun.spawnSync(["rsync", "-a", "here", "there"], { env: { ...process.env, ...vm.env, RSYNC_RSH: "", ...extra }, stdout: "pipe", stderr: "pipe" });
    expect(rsync({}).exitCode).toBe(1);
    expect(rsync({ RSYNC_RSH: "ssh" }).exitCode).toBe(1);
    expect(rsync({ RSYNC_RSH: remoteShell(sshOptions(vm.env, WORK)) }).exitCode).toBe(0);
    expect(vm.logs()).toEqual(["REFUSED rsync -a here there", "REFUSED rsync -a here there", "ACCEPTED rsync -a here there"]);
  });

  test("every ssh of the CLI goes through sshTo, the logs' terminal after the shared options, but the lock's bounded release", () => {
    const source = readFileSync(join(REPO, "bin", "sitesolide.ts"), "utf8");
    // Spelled out three times: sshTo, what is shown of it, and the release.
    expect(source.match(/\["ssh"/g)?.length).toBe(3);
    expect(source).toContain('return ["ssh", ...sshOptions(), ...options, server, command];');
    expect(source).toContain('return (plain ? ["ssh", ...command.slice(1 + shared.length)] : command).join(" ");');
    expect(source).toContain('["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", server, lockCommand(releaseScript(line))]');
    expect(source).toContain('follow ? ["-t"] : []');
  });
});
