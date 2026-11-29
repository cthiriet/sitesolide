/**
 * The contract between the three pieces of the sites' management: the steward,
 * which holds /etc/sitesolide under root's identity and commands the
 * gatekeeper, the dashboard's service, which relays it with no privilege at
 * all, and the page, which imports nothing from here but types.
 *
 * This file carries only shapes and constants, no rule at all: the decision
 * belongs to the steward, and a rule written here would end up copied into the
 * page, where it would protect nothing. `import type` only on the web side, so
 * that nothing of the server enters the browser's bundle.
 *
 * A value travels in a body, never in a URL: a URL ends up in a log, a body
 * does not.
 */
import type { StoreMissing, StoreView } from "../../borrowed/store-protocol";

/** The steward's Unix socket. The directory is 0750 root:site-dashboard. */
export const DEFAULT_SOCKET = "/run/sitesolide-steward/secretaire.sock";

/** Fixed duration of an unlocking, which use does not extend. */
export const UNLOCK_DURATION_MS = 10 * 60 * 1000;

/**
 * What `systemctl restart` has the right to take before the steward stops
 * waiting for it. A Bun service comes back up in one or two seconds: beyond
 * thirty, something is wrong, and the readings that follow will say so.
 */
export const RESTART_TIMEOUT_MS = 30_000;

/**
 * The longest answer to `/restart`: the restart, the eight seconds of
 * observation, a last `systemctl show` that can take five seconds, and some
 * margin. The relay waits as long, and the dashboard's server keeps the
 * connection open at least as long. Both sides read this number here, failing
 * which the relay would give up a restart that the steward is still carrying
 * through to its end.
 */
export const MAX_RESTART_MS = 50_000;

/**
 * The longest answer to `/general`: the gatekeeper validates Caddy's whole
 * configuration, reloads it, checks that the site answers as it must, and
 * restores the previous state at the slightest failure. Same reason as above:
 * the relay and the dashboard's server wait as long.
 */
export const MAX_PORTAL_MS = 90_000;

// --- What the steward describes ----------------------------------------------

/**
 * `managed`: the steward knows how to re-read it and rewrite it.
 * `absent`: one the platform expects, missing from /etc/sitesolide.
 * `unmanaged`: present but unreadable for it (unknown shape, unexpected
 * owner or mode, symbolic link). Listed, never rewritten, `reason` says why.
 */
export type FileState = "managed" | "absent" | "unmanaged";

/**
 * One of the platform's own environment files, which systemd reads through
 * `EnvironmentFile=` and the steward manages variable by variable: the
 * dashboard's and the portal's, and the machine's two the dashboard's site
 * lists (src/secrets/scope.ts, PLATFORM_FILES).
 */
export type FileView = {
  /** The flat name under /etc/sitesolide, `dashboard.env`. It is also what the requests name `file`. */
  name: string;
  state: FileState;
  /** In English, for the page. null except for `unmanaged`. */
  reason: string | null;
  /** Owner and mode the steward demands, `site-portal:site-portal 0600`. */
  expected: string;
  /** The names of the variables, in the file's order. Empty except for a `managed` file. */
  variables: string[];
  /**
   * The variables that change only through `/password`, never through
   * `/variable`, never read back nor restored: every `PASSWORD_HASH` the file
   * carries. The page offers "Change password" there in the value's place.
   */
  passwords: string[];
  /** Modification date in milliseconds, null if the file is missing. */
  modifiedAt: number | null;
  /**
   * A previous version is kept and can be restored. Always false for a file
   * that carries a password hash: restoring would make the old password valid
   * again, perhaps the one that leaked.
   */
  previous: boolean;
  /** The file changed after the service's last startup. */
  restartPending: boolean;
};

export type ServiceView = {
  unit: string;
  /** systemd's `ActiveState`: active, activating, failed... */
  state: string;
  /** `SubState`: running, auto-restart, dead... */
  subState: string;
  /** `ActiveEnterTimestamp` in milliseconds, null if never started. */
  startedAt: number | null;
};

/**
 * A site's portal, as the machine carries it.
 *
 * `requested`: the manifest dropped on the VM carries `"portal": true`.
 * `installed`: the Caddy block in service carries the portal guard.
 * `modifiable`: the gatekeeper agrees to change it; otherwise `reason` says why
 * (the portal itself, the dashboard, which would not close itself behind a door
 * it could no longer reopen, the landing with no manifest).
 */
export type PortalView = {
  requested: boolean;
  installed: boolean;
  modifiable: boolean;
  reason: string | null;
};

export type ProjectView = {
  /**
   * The directory under /srv/sites, the one the sites page names: the zone's
   * name for the landing. Every deployed site is listed, static or app.
   */
  slug: string;
  /** null for a static site, or when systemd could say nothing of the unit. */
  service: ServiceView | null;
  /** The platform's own files, for the dashboard's and the portal's sites; empty for every other. */
  files: FileView[];
  portal: PortalView;
  /** The project's store, null for a static site and a storeless project. */
  store: StoreView | null;
};

export type Operation =
  | "unlock"
  | "lock"
  | "read"
  // A token's listing of a project's files and variable names, which reads no
  // value: journaled when refused, so that Activity never says "read" for it.
  | "list"
  | "set"
  | "remove"
  | "create"
  | "restore"
  // A file set in a project's store, its content replaced.
  | "replace"
  | "password"
  | "portal"
  // A new code for a site that opens with one: `portal` says the general
  // access chosen, this the code replaced, never the code itself.
  | "code"
  | "restart"
  // A guest given password access to a project, or taken off.
  | "access.add"
  | "access.remove"
  // The names a journal written while people signed in with a company
  // account, or before the access registry, carries: read, never written
  // any more. A role changed, the registry made from the stores before it,
  // the right to create projects, a person's session to the dashboard.
  | "access.change"
  | "access.migrate"
  | "people.create"
  | "dashboard.signin"
  | "dashboard.signin_failed"
  | "dashboard.signout"
  | "member.invite"
  | "member.role"
  | "member.remove"
  | "member.signin"
  | "member.signin_failed"
  | "member.signout"
  | "sharing"
  | "guest.create"
  | "guest.revoke"
  // A project's flat files merged into its store, and one deleted once the
  // store covered it: what the steward did before projects kept their
  // secrets in their store alone. Read, never written.
  | "migrate"
  | "retire"
  // Read, never written any more: a person's restore refused before it
  // reached the backups, a person's own token created or revoked, a project
  // a person's token created.
  | "backup.restore"
  | "token.create"
  | "token.revoke"
  | "project.create"
  // A project removed from the machine: the name its token owned, free again.
  | "project.remove"
  // A project renamed on the machine: the old slug, the new one in the detail.
  | "project.rename"
  // A value drawn on the machine into a project's store, never shown: the
  // name alone is journaled.
  | "generate"
  // The owner's passkeys: one registered or removed, a one-time registration
  // link minted by root over SSH, and the owner's sign-in with one.
  | "passkey.add"
  | "passkey.remove"
  | "passkey.link"
  | "passkey.signin"
  | "passkey.signin_failed";

export type OperationResult = "ok" | "rejects" | "failure";

/** One line of the log. Never a value, nor the hash of a value. */
export type LogEntry = {
  a: number;
  operation: Operation;
  result: OperationResult;
  /**
   * Who asked, as the steward verified it: `owner` for the dashboard's
   * password or SSH, `token:<id>` for a token it judged, `anonymous` for a
   * sign-in it could not attribute, `system` for what it did on its own, the migration. Never
   * taken from a request. A line written before this field reads as `owner`.
   */
  actor: string;
  /** The guest an event of access is about, null otherwise. */
  member: string | null;
  slug: string | null;
  file: string | null;
  variable: string | null;
  /** The verdict of a restart, the short reason for a refusal. Never a value. */
  detail: string | null;
};

/**
 * `active`: the unit is active and its restart counter has not moved over the
 * end of the observation window.
 * `looping`: it comes back in auto-restart, or its counter climbs.
 * `failure`: it fell, or never reached `active`.
 * `scheduled`: the restart of the dashboard itself. The relay that would carry
 * the verdict is precisely what restarts: the steward answers first, launches
 * the restart just after, and the verdict reaches the log.
 */
export type VerdictKind = "active" | "looping" | "failure" | "scheduled";

export type Verdict = {
  kind: VerdictKind;
  state: string;
  subState: string;
  /** Restarts counted by systemd during the observation. */
  restarts: number;
  /**
   * Why it did not come back, when the steward can say better than systemd:
   * a service that could not load its secret files (exit status 243) is
   * worded as deploy and the monitor word it. Absent otherwise.
   */
  reason?: string;
};

// --- The errors --------------------------------------------------------------

/**
 * `locked`: token missing, wrong or expired (401 at the steward, 423 at the
 * dashboard). `refused`: wrong password (401). `too-many-attempts` (429, with
 * `wait` in seconds). `invalid` (400). `out-of-scope` (403).
 * `not-found` (404). `unmanaged` and `already-present` (409). `failure` (500,
 * or 503 when the steward is busy: too many requests in flight or too many
 * writes waiting, the request can be made again a moment later).
 *
 * `message` is in English and is displayed as it stands under the field
 * concerned: the page does not copy the rules, it shows the steward's refusal.
 */
export type ErrorCode =
  | "locked"
  | "refused"
  | "too-many-attempts"
  | "invalid"
  | "out-of-scope"
  | "not-found"
  | "unmanaged"
  | "already-present"
  | "failure";

export type Failure = { error: ErrorCode; message: string; wait?: number };

// --- The steward's routes, on its socket -------------------------------------
//
//   GET    /projects              -> ProjectsResponse
//   GET    /projects/missing      -> MissingResponse, the names the stores lack, read without any unit
//   GET    /log[?slug=<s>]   -> LogResponse, the last 50, of the site if named
//          [&limit=<n>[&before=<ms>]] -> LogResponse with `paged`, a page of `n`, dated before `ms`
//          the journal and the access log read as one history, by date (src/secrets/log.ts)
//   POST   /unlock  UnlockRequest -> UnlockResponse
//   POST   /signin  { password }  -> 204, the owner's sign-in to the dashboard
//   GET    /signin/state         -> SignInStateResponse, whether a password is set and its hash's fingerprint
//   POST   /lock    WithToken             -> 204
//   POST   /value         VariableRequest       -> ValueResponse
//   PUT    /variable       SetRequest           -> FileResponse
//   DELETE /variable       VariableRequest       -> FileResponse
//   POST   /file        FileRequest        -> FileResponse
//   POST   /restore      FileRequest        -> FileResponse
//   POST   /password     PasswordRequest     -> PasswordResponse
//   POST   /general      { token?, slug, access, renew?, confirmation } -> GeneralResponse (src/access/protocol.ts)
//   POST   /restart     ProjectRequest         -> RestartResponse
//
// A project's store, `/etc/sitesolide/projects/<slug>/`, its shapes in
// bin/cli/store-protocol.ts (borrowed). No route but `/store/value` returns
// a value, and it only to the owner's live unlock:
//
//   GET    /store?slug=<s>                    -> StoreListResponse
//   PUT    /store/variable   WithToken & StoreSetRequest       -> StoreChangeResponse
//   DELETE /store/variable   WithToken & StoreRemoveRequest    -> StoreChangeResponse
//   PATCH  /store            WithToken & StoreChangeRequest    -> StoreChangeResponse
//   POST   /store/generate   WithToken & StoreGenerateRequest  -> StoreChangeResponse
//   PUT    /store/file       WithToken & StoreFileRequest      -> StoreChangeResponse
//   DELETE /store/file       WithToken & StoreFileRemoveRequest -> StoreChangeResponse
//   POST   /store/restore    WithToken & StoreRestoreRequest   -> StoreRestoreResponse
//   POST   /store/value      WithToken & StoreRevealRequest    -> StoreRevealResponse
//
// A write answers 201 when it made the store's folder. The owner's socket,
// root's alone, answers the same routes without a token, but `/store/value`,
// and `POST /restart { slug }`.
//
// Any error returns `Failure`.

export type WithToken = { token: string };
/** The password while the owner holds no passkey, or a fresh assertion of one, which the steward verifies. */
export type UnlockRequest = { password: string } | { challengeId: string; credential: unknown };
export type ProjectRequest = WithToken & { slug: string };
export type FileRequest = ProjectRequest & { file: string };
export type VariableRequest = FileRequest & { variable: string };
export type SetRequest = VariableRequest & { value: string };

/**
 * Changing a password demands proving it is the owner again, checked by the
 * steward at that very moment: a stolen unlocking token is not enough. The
 * proof is the dashboard's password retyped while the owner holds no
 * passkey, a fresh assertion of one once they do, the password then being
 * refused as it is for the unlock. `newPassword` null: the steward draws it
 * itself and returns it only once.
 */
export type PasswordProof = { dashboardPassword: string } | { challengeId: string; credential: unknown };
export type PasswordRequest = VariableRequest & PasswordProof & { newPassword: string | null };

export type ProjectsResponse = { projects: ProjectView[] };
/** The projects whose store lacks a declared name, and which: what `storeMissing` reads from each one's listing. */
export type MissingResponse = { projects: { slug: string; missing: StoreMissing }[] };
/**
 * `paged`: the answer to `limit`, which a steward that predates pages ignores,
 * answering its latest fifty without this flag. The reader tells the two apart
 * by it.
 */
export type LogResponse = { entries: LogEntry[]; paged?: true };
export type UnlockResponse = { token: string; expiresAt: number };
/**
 * `fingerprint`: of the hash in force, null without one. Never the hash, and
 * of no use against the password (hashFingerprint in ./unlock): the
 * dashboard compares it with the one it kept at its last start.
 */
export type SignInStateResponse = { configured: boolean; fingerprint: string | null };
export type ValueResponse = { value: string };
export type FileResponse = { file: FileView };
/** `password`: the one the steward drew, null if the request carried one. */
export type PasswordResponse = { file: FileView; password: string | null };
export type RestartResponse = { verdict: Verdict };

// --- The dashboard's routes, under /api/secrets ------------------------------
//
// The same ones, without the token: the dashboard keeps it in memory, attached
// to the session, and never sends it to the browser.
//
//   GET    /api/secrets                -> DashboardResponse
//   GET    /api/secrets/log[?slug=<s>] -> LogResponse
//   POST   /api/secrets/unlock  { password } | { challengeId, credential } -> { until }
//   POST   /api/secrets/lock    -> 204
//   POST   /api/secrets/value         { slug, file, variable } -> ValueResponse
//   PUT    /api/secrets/variable       { slug, file, variable, value } -> FileResponse
//   DELETE /api/secrets/variable       { slug, file, variable } -> FileResponse
//   POST   /api/secrets/file        { slug, file } -> FileResponse
//   POST   /api/secrets/restore      { slug, file } -> FileResponse
//   POST   /api/secrets/password     { slug, file, variable, dashboardPassword | challengeId + credential, newPassword } -> PasswordResponse
//   POST   /api/secrets/restart     { slug } -> RestartResponse
//
// A session is required everywhere (401), Origin checked on everything that is
// not a GET (403). Locked: 423 and `Failure`. Steward unreachable: 502 and
// `Failure` with code `failure`.

/** Distributive, so that a union of requests (a password or a passkey) stays one. */
export type WithoutToken<T> = T extends unknown ? Omit<T, "token"> : never;

export type DashboardResponse = {
  projects: ProjectView[];
  /** End of this session's unlocking, null if locked. */
  until: number | null;
};

export type DashboardUnlockResponse = { until: number };
