/**
 * The Tokens page's routes, `/api/tokens`: the owner's side of the control API,
 * behind the dashboard's session like every other page. The owner makes a
 * token for themselves and their agents: every token is the owner's.
 *
 * Same stance as src/secrets/routes.ts: the dashboard checks the origin, the
 * session and the shape of the body, adds the unlock token it holds, and
 * relays. The steward decides what a token may be, and its refusal comes back
 * to the page as it stands.
 *
 * **Creating a token demands the dashboard unlocked**, the same ten-minute
 * unlock as the Secrets section, held in the same place: a token can run code
 * on the machine, it deserves the password retyped. The token's value comes
 * back once, in the answer to the creation, and is never stored here.
 *
 * Every creation and revocation goes into the audit, actor `owner`.
 *
 * The list is the tokens alone: what a token did, its deployments and its
 * work through the steward, is the Activity page's, which a token's sheet
 * reads with `actor=token:<id>` (src/audit/).
 */
import type { SessionReader } from "../routes";
import { isAcceptableOrigin, type Session } from "../sessions";
import type { Tokens } from "../secrets/tokens";
import { reach, type ControlSteward } from "./client";
import type { Scope, TeamPageResponse, TokenView } from "./protocol";
import type { ControlStore } from "./store";

export type TeamDependencies = {
  session: SessionReader;
  publicUrl: string;
  steward: ControlSteward;
  /** The unlock tokens of the Secrets section, shared: one unlock opens both. */
  tokens: Tokens;
  /** The dashboard's audit, where each creation and revocation is recorded. */
  store: ControlStore;
};

type Handler = (req: Request) => Promise<Response>;

export type TeamRoutes = { team: Handler; createToken: Handler; renameToken: Handler; revokeToken: Handler; renameProject: Handler; projectLifecycle: Handler };

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

const error = (status: number, code: string, message: string) => json({ error: code, message }, status);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  if (Number(req.headers.get("content-length") ?? 0) > 16 * 1024) return null;
  try {
    const text = await req.text();
    if (text.length > 16 * 1024) return null;
    const body: unknown = JSON.parse(text);
    return isObject(body) ? body : null;
  } catch {
    return null;
  }
}

/** What the page says when the steward does not carry the control routes yet. */
export const NOT_AVAILABLE_REASON =
  "The steward on this machine does not have the control API yet: run sitesolide upgrade, then sitesolide setup again for this machine if the installer is missing.";

export function createTeamRoutes(dependencies: TeamDependencies, clock: () => number = Date.now): TeamRoutes {
  const { session, publicUrl, steward, tokens, store } = dependencies;

  async function check(req: Request, writing: boolean): Promise<Session | Response> {
    if (writing && !isAcceptableOrigin(req.headers.get("origin"), publicUrl)) return json({ error: "origin-refused" }, 403);
    return (await session(req, clock())) ?? json({ error: "no-session" }, 401);
  }

  function relayRefusal(reached: Awaited<ReturnType<typeof reach>>): Response {
    if (reached.kind === "unreachable") return error(502, "failure", "Can't reach the token service on the server.");
    if (reached.kind === "unavailable") return error(503, "not-available", NOT_AVAILABLE_REASON);
    if (reached.kind === "unreadable") return error(502, "failure", "The server sent an unreadable answer.");
    return json({ error: reached.body.error, message: reached.body.message }, reached.status);
  }

  /**
   * The answer of a run on the machine, a rename or a lifecycle action: its
   * body when done, otherwise its refusal with the run's log, or the
   * relay's own.
   */
  function runAnswer(reached: Awaited<ReturnType<typeof reach>> | Response): Record<string, unknown> | Response {
    if (reached instanceof Response) return reached;
    if (reached.kind !== "received") return relayRefusal(reached);
    if (reached.status !== 200) {
      return json({ error: reached.body.error, message: reached.body.message, log: Array.isArray(reached.body.details) ? reached.body.details : [] }, reached.status);
    }
    return reached.body;
  }

  /**
   * A call under the session's unlock, the token never back in the answer.
   * Without a live unlock, the 423 `refused` words, without disturbing the
   * steward; so too when the steward forgot the token before the dashboard,
   * which then forgets it, if it is still the one that served.
   */
  async function underUnlock(open: Session, refused: string, call: (token: string) => Promise<Response>): Promise<Awaited<ReturnType<typeof reach>> | Response> {
    const kept = tokens.read(open.hash);
    if (kept === null) return error(423, "locked", refused);
    const reached = await reach(() => call(kept.token), [kept.token]);
    if (reached.kind === "received" && reached.status === 401 && reached.body.error === "locked") {
      if (tokens.read(open.hash)?.token === kept.token) tokens.forget(open.hash);
      return error(423, "locked", refused);
    }
    return reached;
  }

  return {
    /** The tokens, and the end of this session's unlock. */
    async team(req) {
      const open = await check(req, false);
      if (open instanceof Response) return open;
      const reached = await reach(() => steward.listTokens());
      const until = tokens.read(open.hash)?.expiresAt ?? null;
      if (reached.kind === "unavailable") {
        return json({ available: false, reason: NOT_AVAILABLE_REASON, tokens: [], until } satisfies TeamPageResponse);
      }
      if (reached.kind !== "received" || reached.status !== 200) return relayRefusal(reached);
      if (!Array.isArray(reached.body.tokens)) return error(502, "failure", "The server sent an unreadable answer.");
      return json({ available: true, reason: null, tokens: reached.body.tokens as TokenView[], until } satisfies TeamPageResponse);
    },

    async createToken(req) {
      const open = await check(req, true);
      if (open instanceof Response) return open;
      const body = await readBody(req);
      if (body === null) return error(400, "invalid", "Unreadable request body.");
      const { label, expiresAt, scope } = body;
      const reached = await underUnlock(open, "Unlock first: creating a token needs the dashboard password.", (token) =>
        steward.createToken({ token, label: label as string, expiresAt: expiresAt as number | null, scope: scope as Scope }),
      );
      if (reached instanceof Response) return reached;
      if (reached.kind !== "received" || reached.status !== 201) return relayRefusal(reached);
      const created = reached.body.token as TokenView;
      store.recordAudit({
        at: clock(),
        actor: "owner",
        action: "token.create",
        target: null,
        detail: { id: created.id, label: created.label, email: created.email, expiresAt: created.expiresAt, scope: created.scope },
      });
      return json({ token: created, secret: reached.body.secret }, 201);
    },

    /**
     * The owner renames a project, under the session's unlock: the steward
     * renames it on the machine, then its own registries. The answer carries
     * the run's log and the new address.
     */
    async renameProject(req) {
      const open = await check(req, true);
      if (open instanceof Response) return open;
      const body = await readBody(req);
      if (body === null || typeof body.slug !== "string" || typeof body.to !== "string") return error(400, "invalid", "Missing or non-text field: slug, to.");
      const reached = await underUnlock(open, "Unlock first: renaming a project needs the dashboard password.", (token) =>
        steward.rename({ token, slug: body.slug as string, to: body.to as string }),
      );
      const ran = runAnswer(reached);
      if (ran instanceof Response) return ran;
      store.recordAudit({ at: clock(), actor: "owner", action: "project.rename", target: body.slug as string, detail: { to: body.to } });
      return json(ran);
    },

    /** The owner turns a project off or on, or removes it, under the session's unlock. */
    async projectLifecycle(req) {
      const open = await check(req, true);
      if (open instanceof Response) return open;
      const body = await readBody(req);
      if (body === null || typeof body.slug !== "string" || typeof body.action !== "string") return error(400, "invalid", "Missing or non-text field: slug, action.");
      const confirmation = typeof body.confirmation === "string" ? body.confirmation : "";
      const reached = await underUnlock(open, "Unlock first: this needs the dashboard password.", (token) =>
        steward.lifecycle({ token, slug: body.slug as string, action: body.action as string, confirmation }),
      );
      const ran = runAnswer(reached);
      if (ran instanceof Response) return ran;
      store.recordAudit({ at: clock(), actor: "owner", action: `project.${body.action}`, target: body.slug as string, detail: {} });
      return json(ran);
    },

    /** The owner gives a token another name, under the session's unlock. */
    async renameToken(req) {
      const open = await check(req, true);
      if (open instanceof Response) return open;
      const body = await readBody(req);
      if (body === null || typeof body.id !== "string" || typeof body.label !== "string") return error(400, "invalid", "Missing or non-text field: id, label.");
      const reached = await underUnlock(open, "Unlock first: renaming a token needs the dashboard password.", (token) =>
        steward.renameToken({ token, id: body.id as string, label: body.label as string }),
      );
      if (reached instanceof Response) return reached;
      if (reached.kind !== "received" || reached.status !== 200) return relayRefusal(reached);
      const renamed = reached.body.token as TokenView;
      store.recordAudit({ at: clock(), actor: "owner", action: "token.rename", target: null, detail: { id: renamed.id, label: renamed.label } });
      return json({ token: renamed });
    },

    async revokeToken(req) {
      const open = await check(req, true);
      if (open instanceof Response) return open;
      const body = await readBody(req);
      if (body === null || typeof body.id !== "string") return error(400, "invalid", "Missing or non-text field: id.");
      const reached = await reach(() => steward.revokeToken(body.id as string));
      if (reached.kind !== "received" || reached.status !== 200) return relayRefusal(reached);
      const revoked = reached.body.token as TokenView;
      store.recordAudit({
        at: clock(),
        actor: "owner",
        action: "token.revoke",
        target: null,
        detail: { id: revoked.id, label: revoked.label, email: revoked.email },
      });
      return json({ token: revoked });
    },
  };
}
