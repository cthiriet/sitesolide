/**
 * The routes, built around their dependencies rather than importing them: the
 * tests create as many as they have cases, with no port and no disk. The
 * server, for its part, creates only one.
 */
import { clientKey, remainingWait, isAcceptableSubmission } from "../borrowed/auth";
import { AGENT_KEY, grantActor, grantExpiration, type PasswordGrant } from "./access";
import { recordQuietly, type AuditStore, type NewEvent } from "./database";
import { signInPage } from "./page";
import type { AccessReader } from "./projection";
import {
  clearCookie,
  issueToken,
  guestHash,
  doorHeaders,
  identityHeaders,
  agentKeyHash,
  AGENT_BLOCK_HEADER,
  AGENT_KEY_HEADER,
  readAnnounced,
  readCookie,
  readToken,
  cookieName,
  isAcceptableOrigin,
  setCookie,
  isAcceptableRequest,
  isWebSocketHandshake,
  isFramedElsewhere,
  returnForRequest,
  safeReturnTo,
  type Bearer,
  type Role,
} from "./gate";

export type Options = {
  /** `null` without a hash: nobody gets in, guests included. */
  key: Uint8Array | null;
  verifyPassword: (submitted: string) => Promise<boolean>;
  online: boolean;
  cookieDurationS: number;
  /** Who may open each site, from the steward's projection (src/projection.ts). */
  access: AccessReader;
  /** Absent: nothing is recorded. */
  audit?: AuditStore;
  /**
   * The owner's passkeys (src/passkey-signin.ts): whether the sign-in page
   * offers one, and whether the passkey a cookie names is still registered.
   * Absent: none offered, and a passkey's cookie opens nothing.
   */
  passkeys?: { offered: () => boolean; known: (ref: string) => boolean };
};

/**
 * Who a valid cookie says its holder is, as the audit names them: the
 * owner, or a password access by who it was given to, `password:<id>` when
 * that is not an email or the access is gone.
 */
export function actorOf(bearer: Bearer | null, grant: PasswordGrant | null = null): string {
  if (bearer === null) return "anonymous";
  if (bearer.guest === null) return "owner";
  return grant !== null && grant.id === bearer.guest ? grantActor(grant) : `password:${bearer.guest}`;
}

export type Routes = {
  verify: (req: Request) => Response;
  signIn: (req: Request) => Promise<Response>;
  signOut: (req: Request) => Response;
  health: () => Response;
};

function refuse(text: string, status: number): Response {
  return new Response(text, { status, headers: { "Cache-Control": "no-store" } });
}

/** A refused agent key: JSON for the script that sent it, never the sign-in page. */
function keyRefused(status: number, error: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store", "X-Portal": "key", ...headers } });
}

/** How long a site's sign-in failures are kept once nobody fails there any more. */
const QUIET_PERIOD_MS = 24 * 60 * 60 * 1000;

/** How many clients' failures the portal remembers at once. */
export const ATTEMPTS_KEPT = 10_000;

/** How many of the owner's password checks may wait behind the one in progress. */
export const VERIFICATIONS_WAITING = 8;

export function createRoutes(options: Options, clock: () => number = Date.now): Routes {
  /**
   * The rate limiting, in memory, per site and per client within it
   * (`clientKey`: the address Caddy saw, an IPv6 address by its /64). Per
   * site ever since guests type their own password: whoever gets it wrong on
   * one site does not slow the owner down on another. Per client since a
   * counter for the whole site let anyone who sent wrong passwords keep the
   * owner and every guest out of it for an hour at a time, for as long as
   * they cared to. What a guesser with many addresses gains, three tries per
   * address before the wait, weighs nothing against passwords drawn over 92
   * bits, and the owner can sign in with a passkey instead.
   *
   * A restart resets it to zero, which gives nothing more to whoever is trying
   * their luck, for the same reason. Bounded: past ten thousand clients, those
   * whose wait is over are forgotten.
   */
  const attempts = new Map<string, { failures: number; lastAt: number }>();
  let sweptAt = 0;

  /**
   * One argon2id verification at a time, all hosts together: each one reserves
   * 64 MiB, and a burst of simultaneous requests would exceed the service's
   * MemoryMax before the failure counter had moved.
   *
   * The others wait in line rather than being turned away: refused, anyone
   * who kept one check in progress, a new address each time, kept the owner
   * from signing in by password on every site. The line is short, and a
   * client holds one place in it, running or waiting, so that filling it
   * takes as many addresses as it has places, each of them counted.
   */
  let last: Promise<unknown> = Promise.resolve();
  const inLine = new Set<string>();

  /** The verification, in its turn; null when the client already holds a place or the line is full. */
  async function verifyInTurn(client: string, submitted: string): Promise<boolean | null> {
    if (inLine.has(client) || inLine.size > VERIFICATIONS_WAITING) return null;
    inLine.add(client);
    const before = last;
    const mine = before.then(() => options.verifyPassword(submitted));
    // The next in line waits for this one to end, however it ended.
    last = mine.catch(() => undefined);
    try {
      return await mine;
    } finally {
      inLine.delete(client);
    }
  }

  /**
   * The host set by Caddy and the site whose accesses decide, in lowercase,
   * or null if they do not have that shape: see readAnnounced in src/gate.ts.
   */
  function announcedOf(req: Request): { host: string; site: string } | null {
    return readAnnounced(req.headers.get("x-portal-hote"));
  }

  function door(returnTo: string, status: number, message = "", headers: Record<string, string> = {}, aboutPassword = false) {
    return new Response(signInPage(returnTo, message, options.passkeys?.offered() ?? false, aboutPassword), {
      status,
      headers: { ...doorHeaders(), ...headers },
    });
  }

  /** The sign-in page again, answering the password just posted. */
  function passwordDoor(returnTo: string, status: number, message: string, headers: Record<string, string> = {}) {
    return door(returnTo, status, message, headers, true);
  }

  const audit = (event: NewEvent, now: number) => recordQuietly(options.audit, event, now);

  /** A counter's failures as they stand, forgotten after a quiet day. */
  function recordOf(counter: string, now: number): { failures: number; lastAt: number } {
    const kept = attempts.get(counter);
    return kept === undefined || now - kept.lastAt >= QUIET_PERIOD_MS ? { failures: 0, lastAt: 0 } : kept;
  }

  /**
   * One more failure for a counter. The counters are bounded, and so is the
   * work of bounding them: a full table is swept of what no longer waits once
   * a minute at most, and between two sweeps the oldest counter leaves for
   * the new one. Without either, addresses enough to keep it full made every
   * failure walk the whole table, which only grew.
   */
  function countFailure(counter: string, record: { failures: number }, now: number): void {
    if (attempts.size >= ATTEMPTS_KEPT && !attempts.has(counter)) {
      if (now - sweptAt >= 60_000) {
        sweptAt = now;
        for (const [key, one] of attempts) if (now - one.lastAt >= QUIET_PERIOD_MS || remainingWait(one.failures, one.lastAt, now) === 0) attempts.delete(key);
      }
      if (attempts.size >= ATTEMPTS_KEPT) attempts.delete(attempts.keys().next().value!);
    }
    attempts.set(counter, { failures: record.failures + 1, lastAt: now });
  }

  /**
   * A request that carries an agent key: judged on the key alone, whatever
   * cookie comes with it, and answered in JSON, since no person reads it.
   *
   * No Origin or frame check: those protect a cookie a browser sends by
   * itself, and a browser never sends this header by itself. A page of
   * another origin that set it would first send a preflight, which carries
   * no key and meets the sign-in page.
   *
   * A valid key always opens: drawn over 256 bits, it cannot be guessed,
   * and a stale key retried by one agent must not shut out another agent on
   * the same machine. Refusals are counted per site and per client all the
   * same, to bound what they write to the audit. A success is not recorded:
   * an agent makes a request per action, and the site keeps its own log of
   * what the agent did.
   */
  function verifyAgent(presented: string, host: string, site: string, req: Request, now: number): Response {
    // A block from before agent keys would hand the key on to the site: no key opens through it.
    if (req.headers.get(AGENT_BLOCK_HEADER) !== "1") {
      return keyRefused(401, "this site's block predates agent keys: deploy the site again");
    }
    // A portal without its signing key recognises nobody: the same rule for keys as for cookies.
    const key = options.key !== null && AGENT_KEY.test(presented) ? options.access.agentByHash(agentKeyHash(presented), site, now) : null;
    if (key !== null) return new Response(null, { status: 200, headers: identityHeaders("agent", key.name) });
    const client = clientKey(req.headers.get("x-forwarded-for"));
    const counter = `agent|${site}|${client}`;
    const record = recordOf(counter, now);
    const wait = remainingWait(record.failures, record.lastAt, now);
    if (wait > 0) {
      const seconds = Math.ceil(wait / 1000);
      return keyRefused(429, `too many refused keys, try again in ${seconds} s`, { "Retry-After": String(seconds) });
    }
    countFailure(counter, record, now);
    audit({ actor: "anonymous", action: "portal.key_refused", target: host, detail: { method: "agent-key" } }, now);
    // One message for every cause: unknown, removed, expired, malformed, or for another site.
    return keyRefused(401, "agent key refused");
  }

  function open(returnTo: string, token: string, durationS: number): Response {
    return new Response(null, {
      status: 303,
      headers: {
        Location: returnTo,
        "Set-Cookie": setCookie(token, options.online, durationS),
        "Cache-Control": "no-store",
      },
    });
  }

  return {
    /**
     * Queried by `forward_auth` before every request of a protected site. A
     * 200 lets it through; any other response goes out as is to the visitor,
     * body included, and that is what makes the 401 the login page.
     *
     * Without `X-Portal-Hote`, 401: this route is never reached by anything
     * but Caddy, which always sets the header, and its absence must open
     * nothing. The cookie is read for the host the browser is on, and a
     * password access is judged against the site's, the same on the site's
     * own domain as on its preview.
     */
    verify(req) {
      const announced = announcedOf(req);
      if (announced === null) return refuse("portal: unknown host", 401);
      const { host, site } = announced;

      const now = clock();
      // An agent key decides alone: present, it is the whole answer, right or wrong.
      const presented = req.headers.get(AGENT_KEY_HEADER);
      if (presented !== null) return verifyAgent(presented, host, site, req, now);

      const method = req.headers.get("x-forwarded-method") ?? "GET";
      const returnTo = returnForRequest(method, req.headers.get("x-forwarded-uri"));
      const token = readCookie(req.headers.get("cookie"), cookieName(options.online));

      const bearer = readToken(token, options.key, host, Math.floor(now / 1000), options.cookieDurationS);
      if (bearer === null) return door(returnTo, 401);

      // A password access is read again on every request, and that is what
      // makes removing it immediate: the cookie stays properly signed, the
      // access is no longer in the steward's projection.
      let role: Role = "admin";
      if (bearer.guest !== null) {
        if (options.access.passwordById(site, bearer.guest, now) === null) return door(returnTo, 401, "This access is no longer valid.");
        role = "visitor";
      } else if (bearer.passkey !== undefined) {
        // The owner, by a passkey: still registered, or this cookie is done.
        if (options.passkeys === undefined || !options.passkeys.known(bearer.passkey)) return door(returnTo, 401, "This passkey is no longer registered.");
      } else if (options.passkeys?.offered() === true) {
        // The owner, by the password, from before a passkey signed in here.
        // The password opens nothing any more (see signIn), and neither does
        // what it opened: a password phished before the passkey would
        // otherwise stay admin on every site for the cookie's thirty days.
        return door(returnTo, 401, "Sign in with your passkey.");
      }

      if (!isAcceptableRequest(method, req.headers.get("origin"), host, options.online, isWebSocketHandshake(req.headers))) {
        return refuse("portal: origin refused", 403);
      }
      // In a frame of another origin, a sibling host's above all: see
      // isFramedElsewhere in src/gate.ts.
      if (isFramedElsewhere(req.headers)) return refuse("portal: this site is not shown in another site's frame", 403);
      // Caddy copies these onto the request it sends the site, after taking
      // off any the visitor sent: see portalStanza in bin/cli/portal.ts. A
      // block from before identities copies nothing, and the site simply
      // learns nothing.
      return new Response(null, { status: 200, headers: identityHeaders(role) });
    },

    async signIn(req) {
      const announced = announcedOf(req);
      if (announced === null) return refuse("portal: unknown host", 400);
      const { host, site } = announced;

      // The only check that exists before there is a cookie. Without it, any
      // page at all could aim at this route and, through failed attempts made
      // in the visitor's name, close the gate to the real user. It therefore
      // comes before the counter.
      if (!isAcceptableOrigin(req.headers.get("origin"), host, options.online)) {
        return refuse("portal: origin refused", 403);
      }

      // An HTML form without a file arrives urlencoded: URLSearchParams is
      // enough, and formData(), which the types mark as deprecated on the
      // server side, would only bring the multipart parsing nobody needs
      // here.
      const form = new URLSearchParams(await req.text().catch(() => ""));
      const returnTo = safeReturnTo(form.get("retour"));

      const now = clock();
      // Counted by site: its own domain is no second set of attempts. Forgotten
      // after a quiet day: only the owner's own success clears them otherwise,
      // and a burst long past would make every later typo on the site, a
      // guest's included, wait up to an hour, for good. An attacker who waits
      // a day between bursts gets four tries a day, fewer than the hour's
      // wait already lets through.
      // And by client within the site: counted for the site alone, anyone who
      // sent wrong passwords kept the owner out of it for an hour at a time.
      const client = clientKey(req.headers.get("x-forwarded-for"));
      const counter = `${site}|${client}`;
      const record = recordOf(counter, now);
      const wait = remainingWait(record.failures, record.lastAt, now);
      if (wait > 0) {
        const seconds = Math.ceil(wait / 1000);
        return passwordDoor(returnTo, 429, `Too many attempts. Try again in ${seconds} s.`, {
          "Retry-After": String(seconds),
        });
      }

      const submitted = form.get("motdepasse");
      if (!isAcceptableSubmission(submitted)) return passwordDoor(returnTo, 400, "Password missing.");

      // Password access first: it is found back through its hash, without
      // argon2id, and must not wait for another verification to finish. A
      // lapsed access, or one meant for another site, falls back into the
      // general case and counts as a failure.
      const nowS = Math.floor(now / 1000);
      if (options.key !== null) {
        const grant = options.access.passwordByHash(guestHash(submitted), site, now);
        if (grant !== null) {
          // The site's failures are left as they stand. They are attempts at
          // the owner's password as much as at any access, and knowing one
          // access proves nothing of the owner's: clearing them here let
          // whoever holds an access sign in between failures and try the
          // owner's password, which opens every site as admin, unthrottled.
          // Only the owner's own success clears them, below.
          //
          // A name given before the registry is not an email: the activity shows it beside the access's identifier.
          const actor = grantActor(grant);
          audit({ actor, action: "portal.signin", target: host, detail: actor === grant.who ? { method: "password-access" } : { method: "password-access", name: grant.who } }, now);
          const expiration = grantExpiration(grant, nowS, options.cookieDurationS);
          return open(returnTo, issueToken(options.key, host, expiration, grant.id), expiration - nowS);
        }
      }

      // Once the owner holds a passkey that signs in here, the owner's
      // password opens nothing, as on the dashboard: typed on the origin of
      // every protected site, it is the one secret a hosted site taken over
      // could phish with a copy of this page, and it opens every site as
      // admin. Not even verified, and still a failure, so that what was a
      // guess at an access is counted as before. Root's removal of the last
      // passkey gives it back (`sitesolide passkey remove`).
      const passkeyOnly = options.passkeys?.offered() === true;
      let ok = false;
      if (!passkeyOnly) {
        if (options.key !== null) {
          const verified = await verifyInTurn(client, submitted);
          if (verified === null) {
            return passwordDoor(returnTo, 429, "A check is in progress. Try again.", { "Retry-After": "1" });
          }
          ok = verified;
        }
      }

      if (!ok) {
        countFailure(counter, record, now);
        // The rate limiting above bounds these writes: a stranger hammering
        // one site writes a row per attempt it is allowed, not per request.
        audit({ actor: "anonymous", action: "portal.signin_failed", target: host, detail: { method: "password" } }, now);
        // A single message for every cause: wrong password, revoked access,
        // absent or malformed hash. What the portal knows about its own
        // configuration is not learned here.
        // The same words with a passkey held: the page offers it first, and
        // saying who signs in how would tell a guest about the owner.
        return passwordDoor(returnTo, 401, "Password refused.");
      }

      attempts.delete(counter);
      audit({ actor: "owner", action: "portal.signin", target: host, detail: { method: "password" } }, now);
      const expiration = nowS + options.cookieDurationS;
      return open(returnTo, issueToken(options.key!, host, expiration), options.cookieDurationS);
    },

    /** Signs out of this site: the cookie erased, and back to its home page. */
    signOut(req) {
      const announced = announcedOf(req);
      if (announced === null) return refuse("portal: unknown host", 400);
      const { host, site } = announced;
      if (!isAcceptableOrigin(req.headers.get("origin"), host, options.online)) {
        return refuse("portal: origin refused", 403);
      }
      const now = clock();
      const nowS = Math.floor(now / 1000);
      const token = readCookie(req.headers.get("cookie"), cookieName(options.online));
      const bearer = readToken(token, options.key, host, nowS, options.cookieDurationS);
      // Only someone who was in signs out: a stranger posting here, any Origin
      // being easy to forge outside a browser, writes nothing.
      const grant = bearer?.guest === null || bearer?.guest === undefined ? null : options.access.passwordById(site, bearer.guest, now);
      if (bearer !== null) audit({ actor: actorOf(bearer, grant), action: "portal.signout", target: host }, now);
      // The cookie is erased even if it was no longer valid: a dead cookie
      // would otherwise stay in the browser.
      return new Response(null, { status: 303, headers: { Location: "/", "Set-Cookie": clearCookie(options.online), "Cache-Control": "no-store" } });
    },

    /**
     * What `sitesolide deploy` queries before protecting a site. `configure`
     * says that a hash is in place: protecting a site behind a portal
     * that refuses everyone would close that site to its owner.
     */
    health: () => Response.json({ ok: true, configure: options.key !== null }),
  };
}
