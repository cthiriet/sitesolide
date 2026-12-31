/**
 * The steward's owner socket, reached over the owner's SSH:
 * `/run/sitesolide-steward-owner/owner.sock`, which only root on the machine
 * opens. What no token does goes through it: the owner's passkeys, a project
 * renamed, turned off or on, a removed project's name released, and the names a
 * store holds, which `refresh` reads.
 *
 * `curl` asks it on the machine, the JSON body on standard input, so that
 * nothing of a request goes through a shell.
 */
import type { Failure } from "./remote";

export const OWNER_SOCKET = "/run/sitesolide-steward-owner/owner.sock";

export type Reading<T> = { ok: true; value: T } | { ok: false; failure: Failure };

/** What a command run on the machine leaves. */
export type Execution = { code: number; output: string; error: string };

/** A command on the machine over the owner's SSH, `input` on its standard input. */
export type RunOnMachine = (command: string, input?: string) => Promise<Execution>;

/** curl's answer: the body, then the status on the last line. null when it is not that. */
export function readCurlAnswer(output: string): { status: number; body: string } | null {
  const text = output.endsWith("\n") ? output.slice(0, -1) : output;
  const cut = text.lastIndexOf("\n");
  const status = text.slice(cut + 1);
  if (!/^[0-9]{3}$/.test(status)) return null;
  return { status: Number(status), body: cut === -1 ? "" : text.slice(0, cut) };
}

const SOCKET = `--unix-socket ${OWNER_SOCKET}`;
const SLUG = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A read, as root on the machine; the status on a line of its own after the
 * body. The address quoted: a `?` is a pattern to the remote shell. A slug
 * is built into the address only once it has a slug's shape: the address is
 * quoted, and a quote in it would end the quoting.
 */
export function ownerReadCommand(
  path: "/passkeys" | `/store?slug=${string}`,
): string {
  const slug = /\?slug=(.*)$/.exec(path)?.[1];
  if (slug !== undefined && !SLUG.test(slug)) throw new Error("not a project's slug: no read is built from it");
  return `sudo curl -sS --max-time 30 -w '\\n%{http_code}\\n' ${SOCKET} 'http://steward${path}'`;
}

/** The owner socket's routes that change something, each taking its JSON body on standard input. */
export type OwnerWritePath =
  | "/tokens/project"
  | "/control/rename"
  | "/control/lifecycle"
  | "/passkeys/link"
  | "/passkeys/credential";

/**
 * How long curl waits, in seconds, for the routes not given the thirty of
 * every other write. A rename or a turn-off waits for the machine's run: they are given longer. The release of a
 * removed project's name comes once the project is gone, and is given less.
 */
const WRITE_SECONDS: Partial<Record<OwnerWritePath, number>> = { "/tokens/project": 10, "/control/rename": 270, "/control/lifecycle": 270 };

/** A change, the JSON body on standard input: no address of the request, nor any value, ever goes through a shell. */
export function ownerWriteCommand(method: "PUT" | "DELETE" | "POST" | "PATCH", path: OwnerWritePath): string {
  return `sudo curl -sS --max-time ${WRITE_SECONDS[path] ?? 30} -X ${method} -H 'Content-Type: application/json' --data-binary @- -w '\\n%{http_code}\\n' ${SOCKET} http://steward${path}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The steward's answer over SSH, or the failure in the command's words: an
 * ssh that did not connect, a socket missing (a steward from before the
 * owner's socket), a route the steward does not carry yet (`outdated`), or
 * its refusal as it stands. `unchanged` adds that nothing was changed to a
 * refusal, which a read or a change that may have half happened leaves out.
 */
export async function askSteward(
  run: RunOnMachine,
  command: string,
  input: string | undefined,
  words: {
    outdated: string;
    unchanged: boolean;
  },
): Promise<Reading<Record<string, unknown>>> {
  const done = await run(command, input);
  if (done.code === 255) {
    return { ok: false, failure: { error: "ssh-failed", message: "cannot reach the server over SSH: nothing was changed", details: [done.error.trim() || "no message"] } };
  }
  if (done.code !== 0) {
    // curl's 7: no socket, a steward whose unit has no owner's socket yet.
    return {
      ok: false,
      failure: {
        error: "steward-outdated",
        message: "the steward on the server has no owner's socket: run sitesolide upgrade first, which brings the steward up to date",
        details: [done.error.trim() || "no message", `the socket: ${OWNER_SOCKET}`],
      },
    };
  }
  const answer = readCurlAnswer(done.output);
  if (answer === null) return { ok: false, failure: { error: "failure", message: "the steward answered with something this CLI cannot read: nothing was changed" } };
  let body: unknown;
  try {
    body = JSON.parse(answer.body);
  } catch {
    body = null;
  }
  if (!isObject(body)) return { ok: false, failure: { error: "failure", message: `the steward answered ${answer.status} with something this CLI cannot read` } };
  if (answer.status === 404 && body.message === "no such route") {
    return { ok: false, failure: { error: "steward-outdated", message: words.outdated } };
  }
  if (answer.status >= 400) {
    const code = typeof body.error === "string" ? body.error : "failure";
    const said = typeof body.message === "string" ? body.message : `refused (${answer.status})`;
    return { ok: false, failure: { error: code, message: words.unchanged ? `${said}: nothing was changed` : said } };
  }
  return { ok: true, value: body };
}

const unreadable = (what: string): { ok: false; failure: Failure } => ({ ok: false, failure: { error: "failure", message: `the steward's ${what} does not read: nothing was changed` } });

// --- a project turned off, on, or renamed -------------------------------

/**
 * A project turned off or on, over the owner's socket: the steward runs the
 * machine's own run and waits on it. A refusal carries the run's log.
 */
export async function sshLifecycle(run: RunOnMachine, slug: string, action: "disable" | "enable"): Promise<Reading<{ log: string[] }>> {
  const done = await run(ownerWriteCommand("POST", "/control/lifecycle"), JSON.stringify({ slug, action }));
  const read = await askSteward(async () => done, "", undefined, { outdated: "the steward on the server cannot turn a project off or on yet: run sitesolide upgrade first", unchanged: false });
  if (!read.ok) {
    const answer = readCurlAnswer(done.output);
    let details: string[] = [];
    try {
      const body = answer === null ? null : (JSON.parse(answer.body) as { details?: unknown });
      if (Array.isArray(body?.details)) details = body.details.filter((line): line is string => typeof line === "string");
    } catch {
      // No log to quote.
    }
    return { ok: false, failure: { ...read.failure, details: [...(read.failure.details ?? []), ...details] } };
  }
  const { log } = read.value;
  return { ok: true, value: { log: Array.isArray(log) ? log.filter((line): line is string => typeof line === "string") : [] } };
}

/** A rename as the steward answered it: the new address and the machine's log. */
export type RenameAnswer = { slug: string; to: string; url: string; log: string[] };

/**
 * A project renamed, over the owner's socket: the steward runs the machine's
 * rename and waits on it, then re-keys its registries. A refusal carries the
 * run's log in its details, and says nothing of what was changed: a failed
 * rename puts everything back, which its log says.
 */
export async function sshRename(run: RunOnMachine, slug: string, to: string): Promise<Reading<RenameAnswer>> {
  const done = await run(ownerWriteCommand("POST", "/control/rename"), JSON.stringify({ slug, to }));
  const read = await askSteward(async () => done, "", undefined, { outdated: "the steward on the server cannot rename a project yet: run sitesolide upgrade first", unchanged: false });
  if (!read.ok) {
    const answer = readCurlAnswer(done.output);
    let details: string[] = [];
    try {
      const body = answer === null ? null : (JSON.parse(answer.body) as { details?: unknown });
      if (Array.isArray(body?.details)) details = body.details.filter((line): line is string => typeof line === "string");
    } catch {
      // No log to quote.
    }
    return { ok: false, failure: { ...read.failure, details: [...(read.failure.details ?? []), ...details] } };
  }
  const { url, log } = read.value;
  if (typeof url !== "string" || !Array.isArray(log)) return unreadable("answer");
  return { ok: true, value: { slug, to, url, log: log.filter((line): line is string => typeof line === "string") } };
}
