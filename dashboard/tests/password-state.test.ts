/**
 * The dashboard without the owner's password hash: what it asks the steward
 * instead, on the real steward's routes, and what it does while the steward
 * does not say.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as config from "../src/config";
import { applyRotation, closeSession, openDatabase, openSession, PASSWORD_HASH_KEY, purgeSessions, readSession, touchSession } from "../src/database";
import { createPasswordVerifier } from "../src/password-check";
import { createPasswordState, readPasswordState, type PasswordState } from "../src/password-state";
import { createRoutes, type Routes } from "../src/routes";
import { tokenHash } from "../src/sessions";
import { mount, PASSWORD, type Bench } from "./passkeys-bench";

// The redirection from tests/setup.ts, checked rather than assumed: this test
// opens the service's real database, and without it would close real sessions.
test("DATA_DIR is redirected to the test directory", () => {
  expect(config.DATA_DIR).toContain(".test-data");
});

describe("the web process holds no hash", () => {
  test("its configuration reads no PASSWORD_HASH, and neither does its server", () => {
    expect(Object.keys(config)).not.toContain("PASSWORD_HASH");
    for (const file of ["src/config.ts", "server.ts", "src/routes.ts", "src/password-check.ts", "src/password-state.ts", "src/database.ts"]) {
      expect({ file, reads: /\bPASSWORD_HASH\b/.test(readFileSync(join(import.meta.dir, "..", file), "utf8")) }).toEqual({ file, reads: false });
    }
  });

  test("nor does it verify a password itself", () => {
    for (const file of ["server.ts", "src/routes.ts", "src/password-check.ts", "src/password-state.ts"]) {
      expect({ file, verifies: readFileSync(join(import.meta.dir, "..", file), "utf8").includes("isPasswordValid") }).toEqual({ file, verifies: false });
    }
  });
});

const PUBLIC_URL = "https://dashboard.test-zone.invalid";
const WEEK = 7 * 24 * 3600 * 1000;

type Steward = (method: string, path: string, body?: unknown) => Promise<Response>;

/** The dashboard as server.ts wires it, started at `startedAt` in front of this steward. */
async function start(steward: Steward, startedAt: number): Promise<{ routes: Routes; state: PasswordState; settled: boolean; lines: string[] }> {
  const lines: string[] = [];
  const state = createPasswordState({ call: () => steward("GET", "/signin/state"), applyRotation, startedAt, log: (line) => lines.push(line) });
  const settled = await state.check();
  const store = { openSession, readSession: state.reader(readSession), touchSession, closeSession, purgeSessions };
  const routes = createRoutes(
    store,
    {
      verifyPassword: createPasswordVerifier((submitted, client) => steward("POST", "/signin", client === null ? { password: submitted } : { password: submitted, client })),
      configured: state.configured,
      publicUrl: PUBLIC_URL,
      online: true,
      sessionDurationMs: WEEK,
      stateFile: "/nonexistent/state.json",
    },
    () => startedAt + 1_000,
  );
  return { routes, state, settled, lines };
}

async function signIn(routes: Routes, password: string): Promise<{ status: number; cookie: string | null }> {
  const response = await routes.signIn(
    new Request(`${PUBLIC_URL}/api/signin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: PUBLIC_URL, "X-Forwarded-For": "198.51.100.7" },
      body: JSON.stringify({ password }),
    }),
  );
  const set = response.headers.get("set-cookie");
  return { status: response.status, cookie: set === null ? null : set.split(";")[0]! };
}

async function session(routes: Routes, cookie: string | null): Promise<{ open: boolean; configured: boolean }> {
  const response = await routes.session(new Request(`${PUBLIC_URL}/api/session`, { headers: cookie === null ? {} : { Cookie: cookie } }));
  return (await response.json()) as { open: boolean; configured: boolean };
}

const hashFile = (bench: Bench) => join(dirname(bench.state), "secrets", "dashboard.env");
async function changePassword(bench: Bench, password: string): Promise<void> {
  writeFileSync(hashFile(bench), `PASSWORD_HASH=${await Bun.password.hash(password, { algorithm: "bcrypt", cost: 4 })}\n`, { mode: 0o600 });
}
const down: Steward = async () => Promise.reject(new Error("ENOENT"));
/** A steward from before `/signin/state`: every other route as it is. */
const before = (bench: Bench): Steward => async (method, path, body) => (path === "/signin/state" ? Response.json({ error: "not-found", message: "no such route" }, { status: 404 }) : bench.call(method, path, body));

const T0 = 1_800_000_000_000;

// One database for the whole run: each test starts from no session at all.
beforeEach(() => purgeSessions(Number.MAX_SAFE_INTEGER));

describe("in front of the steward", () => {
  test("the steward verifies the sign-in: the right password opens a session, a wrong one does not", async () => {
    const bench = await mount();
    const { routes, settled } = await start(bench.call, T0);
    expect(settled).toBe(true);
    expect((await signIn(routes, "not it")).status).toBe(401);
    const opened = await signIn(routes, PASSWORD);
    expect(opened.status).toBe(200);
    expect(await session(routes, opened.cookie)).toMatchObject({ open: true, configured: true });
    expect(await session(routes, null)).toMatchObject({ open: false, configured: true });
  });

  test("a restart with the same password keeps the sessions; with another, closes those opened under the old one", async () => {
    const bench = await mount();
    const first = await start(bench.call, T0);
    const opened = await signIn(first.routes, PASSWORD);

    const same = await start(bench.call, T0 + 60_000);
    expect(same.settled).toBe(true);
    expect(same.lines).toEqual([]);
    expect(await session(same.routes, opened.cookie)).toMatchObject({ open: true });

    await changePassword(bench, "the new one");
    const changed = await start(bench.call, T0 + 120_000);
    expect(changed.settled).toBe(true);
    expect(changed.lines).toEqual(["password changed: 1 session(s) closed"]);
    expect(await session(changed.routes, opened.cookie)).toMatchObject({ open: false, configured: true });
    expect(await readSession(opened.cookie!.split("=")[1]!)).toBeNull();
    expect((await signIn(changed.routes, PASSWORD)).status).toBe(401);
    expect((await signIn(changed.routes, "the new one")).status).toBe(200);
  });

  test("the first start after the hash left the environment keeps the sessions: the database held this fingerprint already", async () => {
    const bench = await mount();
    const hash = readFileSync(hashFile(bench), "utf8").trim().slice("PASSWORD_HASH=".length);
    // The row as the dashboard that held the hash wrote it, at its last start.
    const database = openDatabase(join(config.DATA_DIR, "dashboard.db"));
    const row = () => database.query<{ value: string }, [string]>("SELECT valeur AS value FROM reglages WHERE cle = ?").get(PASSWORD_HASH_KEY)?.value;
    database.query("INSERT INTO reglages (cle, valeur) VALUES (?, ?) ON CONFLICT(cle) DO UPDATE SET valeur = excluded.valeur").run(PASSWORD_HASH_KEY, await tokenHash(hash));
    const token = await openSession(T0 - 3_600_000);

    const migrated = await start(bench.call, T0);
    expect(migrated.settled).toBe(true);
    expect(migrated.lines).toEqual([]);
    expect(await session(migrated.routes, `__Host-session=${token}`)).toMatchObject({ open: true });
    // Never the hash, before or after.
    expect(row()).toBe(await tokenHash(hash));
    expect(row()).not.toContain("$");
    database.close();
  });

  test("no password configured: the steward says so, and the sessions stay", async () => {
    const bench = await mount();
    const first = await start(bench.call, T0);
    const opened = await signIn(first.routes, PASSWORD);
    writeFileSync(hashFile(bench), "", { mode: 0o600 });
    const without = await start(bench.call, T0 + 60_000);
    expect(without.settled).toBe(true);
    expect(without.lines).toEqual(["no password is configured: nobody will be able to sign in with one"]);
    expect(await session(without.routes, opened.cookie)).toMatchObject({ open: true, configured: false });
    expect((await signIn(without.routes, PASSWORD)).status).toBe(401);
  });
});

describe("while the steward does not say", () => {
  test("unreachable at the start: the form stays, the sign-in is unavailable, and a session from before waits rather than passes", async () => {
    const bench = await mount();
    const first = await start(bench.call, T0);
    const opened = await signIn(first.routes, PASSWORD);

    // The password changed, the dashboard restarted, the steward down.
    await changePassword(bench, "the new one");
    let steward: Steward = down;
    const restarted = await start((method, path, body) => steward(method, path, body), T0 + 60_000);
    expect(restarted.settled).toBe(false);
    expect(await session(restarted.routes, opened.cookie)).toMatchObject({ open: false, configured: true });
    expect((await signIn(restarted.routes, PASSWORD)).status).toBe(503);
    // Not closed, only not honoured: nothing says yet that the password changed.
    expect(await readSession(opened.cookie!.split("=")[1]!)).not.toBeNull();
    expect(await restarted.state.check()).toBe(false);

    // The steward back: the change is seen then, and the old session closed.
    steward = bench.call;
    expect(await restarted.state.check()).toBe(true);
    expect(restarted.lines.at(-1)).toBe("password changed: 1 session(s) closed");
    expect(await session(restarted.routes, opened.cookie)).toMatchObject({ open: false });
    expect(await readSession(opened.cookie!.split("=")[1]!)).toBeNull();
  });

  test("unreachable at the start, the password unchanged: the session from before is honoured again once the steward answers", async () => {
    const bench = await mount();
    const first = await start(bench.call, T0);
    const opened = await signIn(first.routes, PASSWORD);
    let steward: Steward = down;
    const restarted = await start((method, path, body) => steward(method, path, body), T0 + 60_000);
    expect(await session(restarted.routes, opened.cookie)).toMatchObject({ open: false });
    steward = bench.call;
    expect(await restarted.state.check()).toBe(true);
    expect(await session(restarted.routes, opened.cookie)).toMatchObject({ open: true, configured: true });
  });

  test("a steward from before the route: the password still signs in through it, and only a session from before this start waits", async () => {
    const bench = await mount();
    const first = await start(bench.call, T0);
    const old = await signIn(first.routes, PASSWORD);

    let steward: Steward = before(bench);
    const ahead = await start((method, path, body) => steward(method, path, body), T0 + 60_000);
    expect(ahead.settled).toBe(false);
    expect(await session(ahead.routes, old.cookie)).toMatchObject({ open: false, configured: true });
    expect((await signIn(ahead.routes, "not it")).status).toBe(401);
    const fresh = await signIn(ahead.routes, PASSWORD);
    expect(fresh.status).toBe(200);
    // Verified by the steward since this start: honoured.
    expect(await session(ahead.routes, fresh.cookie)).toMatchObject({ open: true });

    // The steward upgraded: both are honoured, the password not having changed.
    steward = bench.call;
    expect(await ahead.state.check()).toBe(true);
    expect(await session(ahead.routes, old.cookie)).toMatchObject({ open: true });
    expect(await session(ahead.routes, fresh.cookie)).toMatchObject({ open: true });
  });

  test("a change seen late closes the sessions from before this start alone", async () => {
    const bench = await mount();
    const first = await start(bench.call, T0);
    const old = await signIn(first.routes, PASSWORD);
    await changePassword(bench, "the new one");
    let steward: Steward = before(bench);
    const ahead = await start((method, path, body) => steward(method, path, body), T0 + 60_000);
    const fresh = await signIn(ahead.routes, "the new one");
    expect(fresh.status).toBe(200);
    steward = bench.call;
    expect(await ahead.state.check()).toBe(true);
    expect(ahead.lines.at(-1)).toBe("password changed: 1 session(s) closed");
    expect(await session(ahead.routes, old.cookie)).toMatchObject({ open: false });
    expect(await session(ahead.routes, fresh.cookie)).toMatchObject({ open: true });
  });
});

describe("readPasswordState", () => {
  const FINGERPRINT = "a".repeat(64);
  const answer = (status: number, body?: unknown) => async () => (body === undefined ? new Response(null, { status }) : Response.json(body, { status }));

  test("reads the steward's answer", async () => {
    expect(await readPasswordState(answer(200, { configured: true, fingerprint: FINGERPRINT }))).toEqual({ kind: "read", configured: true, fingerprint: FINGERPRINT });
    expect(await readPasswordState(answer(200, { configured: false, fingerprint: null }))).toEqual({ kind: "read", configured: false, fingerprint: null });
  });

  test("a steward from before the route is told apart from one that does not answer", async () => {
    expect(await readPasswordState(answer(404, { error: "not-found" }))).toEqual({ kind: "unknown-route" });
    expect(await readPasswordState(async () => Promise.reject(new Error("ECONNREFUSED")))).toEqual({ kind: "unavailable" });
    expect(await readPasswordState(answer(500, { error: "failure" }))).toEqual({ kind: "unavailable" });
    expect(await readPasswordState(answer(503, { error: "failure" }))).toEqual({ kind: "unavailable" });
  });

  test("takes nothing that is not a fingerprint: a hash handed over is not kept", async () => {
    const hash = await Bun.password.hash("pw", { algorithm: "bcrypt", cost: 4 });
    for (const body of [{ configured: true, fingerprint: hash }, { configured: true, fingerprint: null }, { configured: false, fingerprint: FINGERPRINT }, { configured: "yes", fingerprint: FINGERPRINT }, {}, null, "text"]) {
      expect({ body, reading: await readPasswordState(answer(200, body)) }).toEqual({ body, reading: { kind: "unavailable" } });
    }
  });
});
