/**
 * What this process knows of the owner's password without holding its hash:
 * whether one is configured, and whether it changed since the last start.
 *
 * The hash used to come through the environment. This process faces the
 * Internet with no privilege, and a hash in its memory is one a compromise
 * reads and cracks offline: it stays in root's file, where the steward
 * verifies a password against it (src/password-check.ts) and answers, on
 * `/signin/state`, a fingerprint of it that is of no use against the
 * password (hashFingerprint in src/secrets/unlock.ts).
 *
 * The fingerprint is compared once, with the one kept at the last start: a
 * password changed outside this process, by root's script or by setup,
 * closes the sessions opened under the old one (applyRotation in
 * src/database.ts).
 *
 * UNTIL THE STEWARD HAS SAID, nothing tells whether the password changed,
 * and this process had the answer in its environment before. So a session
 * opened before this start is not honoured meanwhile, and not closed
 * either: it comes back the moment the steward answers an unchanged
 * fingerprint. A session opened since this start is honoured, the steward
 * having verified its password or its passkey against what holds now. A
 * steward down when the dashboard starts therefore signs the owner out for
 * as long as it stays down, where the page used to open on the snapshot;
 * honouring them instead would leave a stolen session alive past the
 * password change meant to end it, for as long as someone kept the steward
 * from answering.
 *
 * A steward from before the route (404) is one that has not said: asked
 * again, like one that is down, until it is upgraded. The owner signs in
 * again through it meanwhile, its `/signin` verifying as before.
 *
 * Whether a password is configured only decides what the sign-in page says.
 * Unknown, it reads as configured: the form stays, and the steward refuses
 * or is unavailable, which the page says; "no password is configured" shown
 * for a steward that restarts would send the owner to repair what works.
 */
import { callSteward } from "./secrets/client";
import type { Session } from "./sessions";

export type PasswordStateReading =
  | { kind: "read"; configured: boolean; fingerprint: string | null }
  /** A steward from before `/signin/state`. */
  | { kind: "unknown-route" }
  | { kind: "unavailable" };

/** As often as the steward is asked again while it has not said. */
export const RETRY_MS = 2_000;

export function stewardPasswordStateCall(socket: string, timeoutMs: number): () => Promise<Response> {
  return () => callSteward(socket, "GET", "/signin/state", undefined, timeoutMs);
}

/** A SHA-256 in hexadecimal and nothing else: whatever else comes back is not kept, a hash least of all. */
const FINGERPRINT = /^[0-9a-f]{64}$/;

export async function readPasswordState(call: () => Promise<Response>): Promise<PasswordStateReading> {
  let response: Response;
  try {
    response = await call();
  } catch {
    return { kind: "unavailable" };
  }
  if (response.status === 404) return { kind: "unknown-route" };
  if (!response.ok) return { kind: "unavailable" };
  let body: { configured?: unknown; fingerprint?: unknown } | null;
  try {
    body = (await response.json()) as { configured?: unknown; fingerprint?: unknown } | null;
  } catch {
    return { kind: "unavailable" };
  }
  if (typeof body !== "object" || body === null) return { kind: "unavailable" };
  if (body.configured === false && body.fingerprint === null) return { kind: "read", configured: false, fingerprint: null };
  if (body.configured === true && typeof body.fingerprint === "string" && FINGERPRINT.test(body.fingerprint)) {
    return { kind: "read", configured: true, fingerprint: body.fingerprint };
  }
  return { kind: "unavailable" };
}

export type PasswordState = {
  /** Is a password configured? True while the steward has not said. */
  configured: () => boolean;
  /**
   * The store's reading of a session, which answers none for a session
   * opened before this start while the steward has not said whether the
   * password changed. The row stays.
   */
  reader: (read: (token: string) => Promise<Session | null>) => (token: string) => Promise<Session | null>;
  /**
   * Asks the steward once. True once it has said, and from then on without
   * asking; never rejects.
   */
  check: () => Promise<boolean>;
};

export type PasswordStateDependencies = {
  call: () => Promise<Response>;
  /** applyRotation of src/database.ts. */
  applyRotation: (fingerprint: string, openedBefore: number) => number;
  /** When this process started: what was opened before it waits for the steward. */
  startedAt: number;
  log?: (line: string) => void;
};

export function createPasswordState(dependencies: PasswordStateDependencies): PasswordState {
  const log = dependencies.log ?? (() => undefined);
  let said: { configured: boolean } | null = null;
  let asking: Promise<boolean> | null = null;
  let waitingSaid = false;

  async function ask(): Promise<boolean> {
    const reading = await readPasswordState(dependencies.call);
    if (reading.kind !== "read") {
      if (!waitingSaid) {
        waitingSaid = true;
        const why = reading.kind === "unknown-route" ? "it is older than this dashboard, upgrade it" : "it does not answer";
        log(`the steward has not said whether the password changed (${why}): the sessions opened before this start wait for it`);
      }
      return false;
    }
    if (reading.fingerprint === null) {
      // No hash is not a new password: nothing is closed for a secret that
      // never arrived, and nobody gets in with a password anyway.
      log("no password is configured: nobody will be able to sign in with one");
    } else {
      const closed = dependencies.applyRotation(reading.fingerprint, dependencies.startedAt);
      if (closed > 0) log(`password changed: ${closed} session(s) closed`);
    }
    said = { configured: reading.configured };
    return true;
  }

  return {
    configured: () => said?.configured ?? true,
    reader: (read) => async (token) => {
      const session = await read(token);
      if (session === null) return null;
      return said === null && session.createdAt < dependencies.startedAt ? null : session;
    },
    async check() {
      if (said !== null) return true;
      // One question at a time: a slow answer is not asked for twice.
      asking ??= ask()
        .catch(() => false)
        .finally(() => {
          asking = null;
        });
      return asking;
    },
  };
}
