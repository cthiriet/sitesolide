/**
 * One connection to the machine for a whole run, instead of one per command.
 *
 * A deployment of the platform runs ssh and rsync some two hundred times, one
 * after the other, and each used to open its own connection: the key
 * exchange, the authentication, the agent or the security key asked again.
 * OpenSSH shares a connection between its clients when they name the same
 * control socket: the first command opens it and stays behind as its master,
 * the next ones go through it, and the master leaves by itself
 * CONTROL_PERSIST_SECONDS after the last one. Nothing else is left running,
 * and nothing has to be closed.
 *
 * What it does not change. The first command connects as it always did: the
 * same configuration, the same agent, the same keys offered in the same
 * order, the host key checked against known_hosts. The commands that follow
 * do not authenticate at all, which is the point, and reach the host the
 * master reached. `ssh -t` works through it. A socket whose master died is
 * found dead, removed, and the command connects on its own, measured against
 * a real sshd with the master killed, the server side killed, and a file in
 * the socket's place.
 *
 * The socket lives in a folder of this account alone, 0700: whoever reaches
 * it speaks to the machine as the deployment account without authenticating.
 * `%C` names it, OpenSSH's hash of the local host, the remote host, the port
 * and the user, so two machines never share one.
 *
 * When that folder cannot be had, or its path is too long for a socket, the
 * options are simply left out and every command connects on its own, as
 * before: a missing optimisation is no reason to fail.
 *
 * `sitesolide setup` and the steps of `upgrade` that harden the machine do
 * not go through here (SSH_OPTIONS in setup.ts): they prove that a new
 * connection is accepted, which a shared one would not. Nor does a command
 * that sets ConnectTimeout, the Caddy lock's: that option bounds the opening
 * of a connection, not the wait on a master whose network died, and the lock
 * is released from an exit trap that must not hang.
 */
import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/** How long the shared connection outlives the last command, in seconds. */
export const CONTROL_PERSIST_SECONDS = 60;

/**
 * The longest folder that still leaves room for the socket: a socket's path
 * holds 104 bytes on macOS, 108 on Linux, its last one a zero; OpenSSH binds
 * it under a temporary name first, the path, a dot and 16 characters; and
 * `%C` is 40 characters after the slash.
 */
export const CONTROL_FOLDER_MAX = 104 - 1 - 17 - 40 - 1;

/** A path that reads the same to a shell, to rsync's RSYNC_RSH and to ssh, which expands `%` and `~`. */
const PLAIN_PATH = /^\/[A-Za-z0-9_./@+-]+$/;

/**
 * Where the control sockets go: the session's runtime directory, which is
 * this account's and emptied at logout, or the cache, beside the kits.
 */
export function controlFolder(environment: Record<string, string | undefined>, home: string): string {
  const runtime = environment.XDG_RUNTIME_DIR;
  if (runtime !== undefined && isAbsolute(runtime)) return join(runtime, "sitesolide-ssh");
  const cache = environment.XDG_CACHE_HOME;
  return join(cache !== undefined && isAbsolute(cache) ? cache : join(home, ".cache"), "sitesolide", "ssh");
}

/** The options for a folder, or none when its path cannot carry a socket or is not plain. */
export function controlOptions(folder: string): string[] {
  if (folder.length > CONTROL_FOLDER_MAX || !PLAIN_PATH.test(folder)) return [];
  return ["-o", "ControlMaster=auto", "-o", `ControlPersist=${CONTROL_PERSIST_SECONDS}`, "-o", `ControlPath=${folder}/%C`];
}

/**
 * The folder made, this account's alone: a real directory, not a link, owned
 * by whoever runs this, closed to everyone else. False when it cannot be.
 */
function prepared(folder: string): boolean {
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const info = lstatSync(folder);
    if (!info.isDirectory() || info.uid !== process.getuid?.()) return false;
    if ((info.mode & 0o777) !== 0o700) chmodSync(folder, 0o700);
    return true;
  } catch {
    return false;
  }
}

/**
 * The options every ssh of the CLI and of the scripts of bin/ carries, the
 * folder made on the way; empty when the connection cannot be shared.
 */
export function sshOptions(environment: Record<string, string | undefined> = process.env, home = homedir()): string[] {
  const folder = controlFolder(environment, home);
  const options = controlOptions(folder);
  return options.length > 0 && prepared(folder) ? options : [];
}

/** `ssh` and its options as one string, for rsync's RSYNC_RSH and the scripts' SITESOLIDE_SSH_OPTIONS: no word of it holds a space. */
export function remoteShell(options: readonly string[]): string {
  return ["ssh", ...options].join(" ");
}
