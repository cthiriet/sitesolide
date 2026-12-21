/**
 * Where the portal reads who may open a site from: the steward's projection,
 * `/etc/sitesolide-portal/access.json` (src/access.ts), read again as soon as
 * it changes, so that a password access removed is refused at its next
 * request.
 *
 * **Read again when it changes, judged before use.** Every decision looks at
 * the file's identity, its inode, size and modification time, one `stat`
 * and nothing more when it has not moved; a file that moved is read whole
 * and judged by `readProjection`. One that does not read opens nothing but
 * what needs no list: the owner. It is said once in the journal, and read
 * again at the next change.
 *
 * **Before the steward writes it**, on a machine being set up, a missing
 * file is read the same way: nothing opens but what needs no list.
 *
 * **A failed read is tried again.** A file judged and refused stays refused
 * until it changes: reading it again would refuse it again. A read that
 * failed on the way, too many open files or an I/O error, says nothing of
 * the file: the file is not marked seen, and is read again a few seconds
 * later, so that a passing error does not keep every restricted site closed
 * until the steward writes again.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { basename } from "node:path";
import {
  EMPTY_PROJECTION,
  PROJECTION_MAX_BYTES,
  agentIndex,
  grantOpens,
  passwordIndex,
  readProjection,
  type AgentKey,
  type PasswordGrant,
  type Projection,
} from "./access";

/** What the portal decides from: the steward's projection, or nothing. */
export type Reading = "steward" | "unreadable";

export type AccessReader = {
  /** Where the decisions come from now, and when the steward wrote what is read. */
  state: () => { reading: Reading; writtenAt: number | null };
  /** The password access this hash opens on this host, right now. */
  passwordByHash: (hash: string, host: string, now: number) => PasswordGrant | null;
  /** The password access a cookie names, still in place and unexpired on this host. */
  passwordById: (host: string, id: string, now: number) => PasswordGrant | null;
  /** The agent key this hash opens on this host, right now. */
  agentByHash: (hash: string, host: string, now: number) => AgentKey | null;
};

export type AccessReaderOptions = {
  /** The steward's projection. */
  file: string;
  log?: (line: string) => void;
  /** Milliseconds; the tests hand their own. */
  now?: () => number;
  /** How the file is read: `readText`, unless a test hands a read that fails. */
  read?: (path: string) => Read;
};

/** How long a read that failed on the way waits before the file is read again. */
export const READ_RETRY_MS = 3_000;

/**
 * The file's identity: what changes when the steward writes it again, or when
 * its rights are repaired (the change time). Read without following a link:
 * a link in its place is no projection, dangling or not.
 */
function identityOf(path: string): string | null {
  try {
    const info = lstatSync(path);
    return `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
  } catch {
    return null;
  }
}

/**
 * The file's text, opened without following a link, bounded; `refused`, with
 * why, for a file that is no projection whatever happens to it next (a link,
 * not a plain file, too big, not UTF-8); `failed` for a read that broke on the
 * way and may well succeed in a moment.
 */
export type Read = { text: string } | { refused: string } | { failed: string };

function errorName(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : error instanceof Error ? error.name : "unknown";
}

export function readText(path: string, max: number = PROJECTION_MAX_BYTES): Read {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    // A link in its place is refused by O_NOFOLLOW: no projection, whatever comes.
    return errorName(error) === "ELOOP" ? { refused: `${basename(path)} is a link` } : { failed: errorName(error) };
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) return { refused: `${basename(path)} is not a plain file` };
    if (info.size > max) return { refused: `${basename(path)} is larger than a projection ever is` };
    const buffer = new Uint8Array(info.size + 1);
    let done = 0;
    while (done <= info.size) {
      const n = readSync(fd, buffer, done, buffer.length - done, null);
      if (n === 0) break;
      done += n;
    }
    // Grown while it was read: written again in the meantime, read again.
    if (done > info.size) return { failed: "changing" };
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(buffer.slice(0, done)) };
    } catch {
      return { refused: `${basename(path)} is not UTF-8` };
    }
  } catch (error) {
    return { failed: errorName(error) };
  } finally {
    closeSync(fd);
  }
}

/** What a watched file says of itself to the journal, each line once until its state changes. */
export type WatchedLines<T> = {
  missing: string;
  failed: (why: string) => string;
  unreadable: (why: string) => string;
  /** The state a value read stands for, and its line. */
  read: (value: T) => [state: string, line: string];
};

/**
 * A file of the steward's, as the rules above read it, for the access
 * projection and the passkeys' (src/passkey-signin.ts) alike: one `lstat`
 * when it has not moved, a read and a judgement when it has, `empty` for a
 * file missing, refused or judged unreadable, and a read that failed on the
 * way tried again `READ_RETRY_MS` later.
 */
export function watchFile<T>(options: {
  file: string;
  empty: T;
  judge: (text: string) => T | { unreadable: string };
  read: (path: string) => Read;
  now: () => number;
  log: (line: string) => void;
  lines: WatchedLines<T>;
}): () => T {
  const { file, empty, lines } = options;
  let seen: string | null = null;
  /** A read that failed on the way: the identity it was for, and when, so that it is tried again a few seconds later and not at every request. */
  let failure: { identity: string; at: number } | null = null;
  let current = empty;
  let said: string | null = null;

  function say(state: string, line: string): void {
    if (said === state) return;
    said = state;
    options.log(line);
  }

  return () => {
    const identity = identityOf(file);
    if (identity === null) {
      seen = null;
      current = empty;
      say("missing", lines.missing);
      return current;
    }
    if (identity === seen) return current;
    if (failure !== null && failure.identity === identity && options.now() - failure.at < READ_RETRY_MS) return current;
    const text = options.read(file);
    if ("failed" in text) {
      // Nothing is known of the file: nothing opens from it for now, and it is
      // read again in a few seconds, changed or not.
      failure = { identity, at: options.now() };
      current = empty;
      say(`failed:${text.failed}`, lines.failed(text.failed));
      return current;
    }
    failure = null;
    // Judged from here on: a file refused stays refused until it changes.
    seen = identity;
    const read = "refused" in text ? { unreadable: text.refused } : options.judge(text.text);
    if (typeof read === "object" && read !== null && "unreadable" in read) {
      current = empty;
      say(`unreadable:${identity}`, lines.unreadable(read.unreadable));
      return current;
    }
    current = read as T;
    say(...lines.read(current));
    return current;
  };
}

type AccessState = { reading: Reading; projection: Projection; index: ReturnType<typeof passwordIndex>; agents: ReturnType<typeof agentIndex> };

export function createAccessReader(options: AccessReaderOptions): AccessReader {
  const { file } = options;
  const refresh = watchFile<AccessState>({
    file,
    empty: { reading: "unreadable", projection: EMPTY_PROJECTION, index: new Map(), agents: new Map() },
    judge(text) {
      const read = readProjection(text);
      return "unreadable" in read ? read : { reading: "steward", projection: read, index: passwordIndex(read), agents: agentIndex(read) };
    },
    read: options.read ?? readText,
    now: options.now ?? Date.now,
    log: options.log ?? ((line: string) => console.log(line)),
    lines: {
      missing: `access: ${file} is missing: only the owner opens a site until the steward writes it again`,
      failed: (why) => `access: ${file} could not be read (${why}): only the owner opens a site, read again in a few seconds`,
      unreadable: (why) => `access: ${why}: only the owner opens a site until the steward writes it again`,
      read: ({ projection }) => [
        `steward:${projection.writtenAt}`,
        `access: projection of ${new Date(projection.writtenAt).toISOString()} read, ${Object.keys(projection.sites).length} site(s)`,
      ],
    },
  });

  return {
    state() {
      const current = refresh();
      return { reading: current.reading, writtenAt: current.reading === "steward" ? current.projection.writtenAt : null };
    },

    passwordByHash(hash, host, now) {
      const found = refresh().index.get(hash);
      return found !== undefined && found.host === host && grantOpens(found.grant, now) ? found.grant : null;
    },

    agentByHash(hash, host, now) {
      const found = refresh().agents.get(hash);
      return found !== undefined && found.host === host && grantOpens(found.key, now) ? found.key : null;
    },

    passwordById(host, id, now) {
      const grant = refresh().projection.sites[host]?.passwords.find((one) => one.id === id);
      return grantOpens(grant, now) ? grant : null;
    },
  };
}
