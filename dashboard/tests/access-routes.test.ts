import { describe, expect, test } from "bun:test";
import { createAccessRoutes, ACCESS_LOCKED } from "../src/access/routes";
import type { AccessSteward } from "../src/access/client";
import { createTokens } from "../src/secrets/tokens";

/**
 * The dashboard's access routes: they decide nothing, check the origin of a
 * change and the owner's session, add the session's unlock when they hold
 * one, and relay to the steward.
 */

const PUBLIC_URL = "https://dashboard.test-zone.invalid";
const NOW = 1_800_000_000_000;

type Call = { method: string; path: string; body: Record<string, unknown> | null };

const ACCESS = {
  slug: "blog",
  host: "blog.test-zone.invalid",
  url: "https://blog.test-zone.invalid/",
  general: { access: "restricted", modifiable: true, reason: null },
  entries: [],
  portal: { reading: "steward", writtenAt: 1 },
};

function setup(who: "owner" | "none", answers: { status?: number; body?: Record<string, unknown> } = {}) {
  const calls: Call[] = [];
  const answer = (method: string, path: string, body: Record<string, unknown> | null) => {
    calls.push({ method, path, body });
    return Promise.resolve(Response.json(answers.body ?? ACCESS, { status: answers.status ?? 200 }));
  };
  const steward: AccessSteward = {
    list: (slug) => answer("GET", `/access?slug=${slug}`, null),
    put: (body) => answer("PUT", "/access/entry", body as Record<string, unknown>),
    remove: (body) => answer("DELETE", "/access/entry", body as Record<string, unknown>),
    putAgent: (body) => answer("PUT", "/access/agent", body as Record<string, unknown>),
    removeAgent: (body) => answer("DELETE", "/access/agent", body as Record<string, unknown>),
    general: (body) => answer("POST", "/general", body as Record<string, unknown>),
  };
  const tokens = createTokens(() => NOW);
  const session = { hash: "h1", createdAt: NOW, seenAt: NOW, identity: "owner" };
  const routes = createAccessRoutes(
    {
      publicUrl: PUBLIC_URL,
      steward,
      session: async () => (who === "owner" ? session : null),
      tokens,
    },
    () => NOW,
  );
  const request = (method: string, path: string, body?: object, origin: string | null = PUBLIC_URL) =>
    new Request(`${PUBLIC_URL}${path}`, { method, headers: origin === null ? {} : { origin }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { routes, calls, tokens, request };
}

describe("reading a project's access", () => {
  test("goes to the steward, with what the page needs added", async () => {
    const { routes, calls, request } = setup("owner");
    const response = await routes.list(request("GET", "/api/access?slug=blog"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...ACCESS, until: null });
    expect(calls).toEqual([{ method: "GET", path: "/access?slug=blog", body: null }]);
  });

  test("no session, no answer; one project at a time", async () => {
    expect((await setup("none").routes.list(new Request(`${PUBLIC_URL}/api/access?slug=blog`))).status).toBe(401);
    const { routes, request } = setup("owner");
    expect((await routes.list(request("GET", "/api/access"))).status).toBe(400);
  });
});

describe("changing it", () => {
  test("a change from another origin is refused before anything", async () => {
    const { routes, calls, request } = setup("owner");
    expect((await routes.put(request("PUT", "/api/access/entry", { slug: "blog", who: "a@acme.test" }, "https://evil.test"))).status).toBe(403);
    expect((await routes.remove(request("DELETE", "/api/access/entry", { slug: "blog", who: "a@acme.test" }, null))).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("the owner's unlock goes with the change when the dashboard holds it; nothing else the page sends", async () => {
    const { routes, calls, tokens, request } = setup("owner", { status: 201, body: { entry: {}, change: "add" } });
    await routes.put(request("PUT", "/api/access/entry", { slug: "blog", who: "a@acme.test" }));
    tokens.set("h1", { token: "unlock-1234567890ab", expiresAt: NOW + 1000 });
    await routes.put(request("PUT", "/api/access/entry", { slug: "blog", who: "b@acme.test", role: "viewer", expiresInS: null }));
    expect(calls).toEqual([
      { method: "PUT", path: "/access/entry", body: { slug: "blog", who: "a@acme.test" } },
      { method: "PUT", path: "/access/entry", body: { token: "unlock-1234567890ab", slug: "blog", who: "b@acme.test", expiresInS: null } },
    ]);
  });

  test("a body past its bound, sent without a length, is given up as it streams, never read whole", async () => {
    const { routes, calls } = setup("owner");
    let pulled = 0;
    const piece = new TextEncoder().encode(" ".repeat(16 * 1024));
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        if (pulled > 200) controller.close();
        else controller.enqueue(piece);
      },
    });
    const response = await routes.put(new Request(`${PUBLIC_URL}/api/access/entry`, { method: "PUT", headers: { origin: PUBLIC_URL }, body, duplex: "half" } as RequestInit));
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
    // Three megabytes offered: a few pieces past the 16 KiB bound are read, then the rest is left.
    expect(pulled).toBeLessThan(10);
  });

  test("the steward's `locked` becomes the page's 423, the stale unlock forgotten", async () => {
    const { routes, tokens, request } = setup("owner", { status: 401, body: { error: "locked", message: "locked" } });
    tokens.set("h1", { token: "unlock-1234567890ab", expiresAt: NOW + 1000 });
    const response = await routes.put(request("PUT", "/api/access/entry", { slug: "blog", who: "b@acme.test" }));
    expect(response.status).toBe(423);
    expect(await response.json()).toEqual({ error: "locked", message: ACCESS_LOCKED });
    expect(tokens.read("h1")).toBeNull();
  });

  test("an agent key: from another origin refused, the unlock added when held, the steward's `locked` the page's 423", async () => {
    const { routes, calls, tokens, request } = setup("owner", { status: 401, body: { error: "locked", message: "locked" } });
    expect((await routes.putAgent(request("PUT", "/api/access/agent", { slug: "blog", name: "claude" }, "https://evil.test"))).status).toBe(403);
    expect((await routes.removeAgent(request("DELETE", "/api/access/agent", { slug: "blog", name: "claude" }, null))).status).toBe(403);
    expect(calls).toEqual([]);
    const locked = await routes.putAgent(request("PUT", "/api/access/agent", { slug: "blog", name: "claude", token: "from-the-page" }));
    expect(locked.status).toBe(423);
    expect(await locked.json()).toEqual({ error: "locked", message: ACCESS_LOCKED });
    tokens.set("h1", { token: "unlock-1234567890ab", expiresAt: NOW + 1000 });
    await routes.putAgent(request("PUT", "/api/access/agent", { slug: "blog", name: "claude", expiresInS: null }));
    await routes.removeAgent(request("DELETE", "/api/access/agent", { slug: "blog", name: "claude" }));
    expect(calls).toEqual([
      { method: "PUT", path: "/access/agent", body: { slug: "blog", name: "claude" } },
      { method: "PUT", path: "/access/agent", body: { token: "unlock-1234567890ab", slug: "blog", name: "claude", expiresInS: null } },
      { method: "DELETE", path: "/access/agent", body: { slug: "blog", name: "claude" } },
    ]);
    // The second answer was `locked` too: the stale unlock is forgotten.
    expect(tokens.read("h1")).toBeNull();
  });

  test("the key in the steward's answer goes back to the page as it stands", async () => {
    const answer = { slug: "blog", agent: { name: "claude", by: "owner", createdAt: 1, expiresAt: null, expired: false }, change: "add", key: "sak_bench-fake-agent-key-0001-xxxxxxxxxxxxxxxxx" };
    const { routes, tokens, request } = setup("owner", { status: 201, body: answer });
    tokens.set("h1", { token: "unlock-1234567890ab", expiresAt: NOW + 1000 });
    const response = await routes.putAgent(request("PUT", "/api/access/agent", { slug: "blog", name: "claude" }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(answer);
  });

  test("general access: public with the unlock and the slug retyped, restricted with neither", async () => {
    const { routes, calls, tokens, request } = setup("owner");
    // Public without the unlock: the page's 423, the steward not even asked.
    expect((await routes.general(request("PUT", "/api/access/general", { slug: "blog", access: "public", confirmation: "blog" }))).status).toBe(423);
    expect(calls).toEqual([]);
    // Restricted without the unlock: less exposure is never refused for want of one.
    expect((await routes.general(request("PUT", "/api/access/general", { slug: "blog", access: "restricted" }))).status).toBe(200);
    expect(calls).toEqual([{ method: "POST", path: "/general", body: { slug: "blog", access: "restricted", confirmation: "" } }]);
    tokens.set("h1", { token: "unlock-1234567890ab", expiresAt: NOW + 1000 });
    expect((await routes.general(request("PUT", "/api/access/general", { slug: "blog", access: "public", confirmation: "blog" }))).status).toBe(200);
    expect(calls.at(-1)).toEqual({ method: "POST", path: "/general", body: { token: "unlock-1234567890ab", slug: "blog", access: "public", confirmation: "blog" } });
    // Malformed, or the code of an earlier release: refused before the steward.
    const before = calls.length;
    for (const body of [{ slug: "blog", access: "open" }, { slug: "blog", access: "code", confirmation: "blog" }, { access: "public" }]) {
      expect((await routes.general(request("PUT", "/api/access/general", body))).status).toBe(400);
    }
    expect(calls).toHaveLength(before);
  });

  test("the steward's answer goes back to the page as it stands", async () => {
    const answer = { portal: { requested: false, installed: false, modifiable: true, reason: null }, general: { access: "public", modifiable: true, reason: null }, detail: "off: validated, reloaded" };
    const { routes, tokens, request } = setup("owner", { body: answer });
    tokens.set("h1", { token: "unlock-1234567890ab", expiresAt: NOW + 1000 });
    const response = await routes.general(request("PUT", "/api/access/general", { slug: "blog", access: "public", confirmation: "blog" }));
    expect(await response.json()).toEqual(answer);
  });
});
