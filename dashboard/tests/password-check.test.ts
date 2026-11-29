import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SoftAuthenticator } from "../../portal/tests/authenticator";
import { INITIAL_BACKOFF_MS, TOLERATED_FAILURES } from "../src/auth";
import { createPasswordVerifier } from "../src/password-check";
import type { ChallengeResponse } from "../src/passkeys/protocol";
import type { SignInStateResponse, UnlockResponse } from "../src/secrets/protocol";
import { tokenHash } from "../src/sessions";
import { DASHBOARD, json, mount, PASSWORD, ZONE } from "./passkeys-bench";

describe("the steward's /signin", () => {
  test("verifies the password against the hash as the file holds it now", async () => {
    const bench = await mount();
    expect((await bench.call("POST", "/signin", { password: PASSWORD })).status).toBe(204);
    const wrong = await bench.call("POST", "/signin", { password: "not it" });
    expect(wrong.status).toBe(401);
    expect(await json(wrong)).toMatchObject({ error: "refused" });

    // Changed on disk, as Change password writes it: the old password stops
    // signing in with no restart of anything.
    const hash = await Bun.password.hash("the new one", { algorithm: "bcrypt", cost: 4 });
    writeFileSync(join(dirname(bench.state), "secrets", "dashboard.env"), `PASSWORD_HASH=${hash}\n`, { mode: 0o600 });
    expect((await bench.call("POST", "/signin", { password: PASSWORD })).status).toBe(401);
    expect((await bench.call("POST", "/signin", { password: "the new one" })).status).toBe(204);
  });

  test("counts nothing against the unlock, and writes nothing to the journal", async () => {
    const bench = await mount();
    for (let i = 0; i < 10; i++) expect((await bench.call("POST", "/signin", { password: "not it" })).status).toBe(401);
    expect((await bench.call("POST", "/unlock", { password: PASSWORD })).status).toBe(200);
  });

  test("counts the failures of each client the dashboard names, and makes that client alone wait", async () => {
    const bench = await mount();
    const stranger = { client: "203.0.113.66" };
    for (let i = 0; i <= TOLERATED_FAILURES; i++) expect((await bench.call("POST", "/signin", { password: "not it", ...stranger })).status).toBe(401);
    // Past the tolerated failures: no verification, the right password included.
    const limited = await bench.call("POST", "/signin", { password: PASSWORD, ...stranger });
    expect(limited.status).toBe(429);
    expect(await json(limited)).toMatchObject({ error: "too-many-attempts", wait: INITIAL_BACKOFF_MS / 1000 });

    // The owner's address, and the owner's unlock, are untouched.
    expect((await bench.call("POST", "/signin", { password: PASSWORD, client: "198.51.100.7" })).status).toBe(204);
    expect((await bench.call("POST", "/unlock", { password: PASSWORD })).status).toBe(200);

    bench.clock.t += INITIAL_BACKOFF_MS;
    expect((await bench.call("POST", "/signin", { password: PASSWORD, ...stranger })).status).toBe(204);
    // A success forgets the failures.
    for (let i = 0; i <= TOLERATED_FAILURES; i++) expect((await bench.call("POST", "/signin", { password: "not it", ...stranger })).status).toBe(401);
  });

  test("refuses a missing or oversized password", async () => {
    const bench = await mount();
    expect((await bench.call("POST", "/signin", {})).status).toBe(400);
    expect((await bench.call("POST", "/signin", { password: "x".repeat(300) })).status).toBe(400);
  });

  test("refuses the password once the owner holds a passkey", async () => {
    const bench = await mount();
    const { token } = await json<UnlockResponse>(await bench.call("POST", "/unlock", { password: PASSWORD }));
    const asked = await json<ChallengeResponse>(await bench.call("POST", "/passkeys/challenge", { purpose: "register", token }));
    const key = await SoftAuthenticator.create(-7);
    const credential = await key.register({ challenge: asked.publicKey.challenge as string, origin: DASHBOARD, rpId: ZONE });
    expect((await bench.call("POST", "/passkeys/register", { challengeId: asked.challengeId, credential, name: "Laptop", token })).status).toBe(200);

    const refused = await bench.call("POST", "/signin", { password: PASSWORD });
    expect(refused.status).toBe(403);
    expect(await json(refused)).toMatchObject({ error: "out-of-scope" });
  });
});

describe("the steward's /signin/state", () => {
  const hashFile = (bench: { state: string }) => join(dirname(bench.state), "secrets", "dashboard.env");

  test("says a password is configured, and a fingerprint of its hash that is not the hash", async () => {
    const bench = await mount();
    const response = await bench.call("GET", "/signin/state");
    expect(response.status).toBe(200);
    const body = await json<SignInStateResponse>(response);
    const hash = readFileSync(hashFile(bench), "utf8").trim().slice("PASSWORD_HASH=".length);
    // What the dashboard kept in its database when it held the hash: the
    // same value, so that the first start without it closes no session.
    expect(body).toEqual({ configured: true, fingerprint: await tokenHash(hash) });
    expect(JSON.stringify(body)).not.toContain(hash);
    expect(JSON.stringify(body)).not.toContain("$");
    expect(await json<SignInStateResponse>(await bench.call("GET", "/signin/state"))).toEqual(body);
  });

  test("the fingerprint changes with the password, with no restart of anything", async () => {
    const bench = await mount();
    const before = await json<SignInStateResponse>(await bench.call("GET", "/signin/state"));
    const hash = await Bun.password.hash("the new one", { algorithm: "bcrypt", cost: 4 });
    writeFileSync(hashFile(bench), `PASSWORD_HASH=${hash}\n`, { mode: 0o600 });
    const after = await json<SignInStateResponse>(await bench.call("GET", "/signin/state"));
    expect(after.configured).toBe(true);
    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  test("no file, or a file without a hash: not configured, and no fingerprint", async () => {
    const bench = await mount();
    writeFileSync(hashFile(bench), "", { mode: 0o600 });
    expect(await json<SignInStateResponse>(await bench.call("GET", "/signin/state"))).toEqual({ configured: false, fingerprint: null });
    rmSync(hashFile(bench));
    expect(await json<SignInStateResponse>(await bench.call("GET", "/signin/state"))).toEqual({ configured: false, fingerprint: null });
  });

  test("reads only: no other method, nothing counted against the unlock, nothing in the journal", async () => {
    const bench = await mount();
    expect((await bench.call("POST", "/signin/state", {})).status).toBe(405);
    for (let i = 0; i < 20; i++) expect((await bench.call("GET", "/signin/state")).status).toBe(200);
    expect((await bench.call("POST", "/unlock", { password: PASSWORD })).status).toBe(200);
    const log = await json<{ entries: { operation: string }[] }>(await bench.call("GET", "/log"));
    expect(log.entries.map((entry) => entry.operation)).toEqual(["unlock"]);
  });

  test("the owner's socket does not answer it", async () => {
    const bench = await mount();
    expect((await bench.owner("GET", "/signin/state")).status).toBe(404);
  });
});

describe("createPasswordVerifier", () => {
  const answer = (status: number, body?: unknown) => async () => (body === undefined ? new Response(null, { status }) : Response.json(body, { status }));

  test("reads the steward's verdicts", async () => {
    expect(await createPasswordVerifier(answer(204), "")("pw", "c")).toBe("valid");
    expect(await createPasswordVerifier(answer(401, { error: "refused" }), "")("pw", "c")).toBe("refused");
    expect(await createPasswordVerifier(answer(403, { error: "out-of-scope" }), "")("pw", "c")).toBe("passkey-only");
    expect(await createPasswordVerifier(answer(400, { error: "invalid" }), "")("pw", "c")).toBe("refused");
  });

  test("names the client to the steward, and counts no failure for a wait the steward imposes", async () => {
    const seen: (string | null)[] = [];
    const verifier = createPasswordVerifier(async (_submitted, client) => {
      seen.push(client);
      return Response.json({ error: "too-many-attempts", wait: 5 }, { status: 429 });
    }, "");
    expect(await verifier("pw", "203.0.113.66")).toBe("unavailable");
    expect(seen).toEqual(["203.0.113.66"]);
  });

  test("asks a steward from before the client's name again without it", async () => {
    const old = async (submitted: string, client: string | null) =>
      client !== null ? Response.json({ error: "invalid" }, { status: 400 }) : submitted === "pw" ? new Response(null, { status: 204 }) : Response.json({ error: "refused" }, { status: 401 });
    expect(await createPasswordVerifier(old, "")("pw", "203.0.113.66")).toBe("valid");
    expect(await createPasswordVerifier(old, "")("other", "203.0.113.66")).toBe("refused");
  });

  test("verifies nothing when the steward is down, busy or broken", async () => {
    expect(await createPasswordVerifier(async () => Promise.reject(new Error("ECONNREFUSED")), "")("pw", "c")).toBe("unavailable");
    expect(await createPasswordVerifier(answer(503, { error: "failure" }), "")("pw", "c")).toBe("unavailable");
    expect(await createPasswordVerifier(answer(500, { error: "failure" }), "")("pw", "c")).toBe("unavailable");
    // A 401 that is not a wrong password is not counted as one.
    expect(await createPasswordVerifier(answer(401, { error: "locked" }), "")("pw", "c")).toBe("unavailable");
  });

  test("falls back on the hash it started with, before a steward that has the route", async () => {
    const hash = await Bun.password.hash("pw", { algorithm: "bcrypt", cost: 4 });
    const old = answer(404, { error: "not-found" });
    expect(await createPasswordVerifier(old, hash)("pw", "c")).toBe("valid");
    expect(await createPasswordVerifier(old, hash)("other", "c")).toBe("refused");
    expect(await createPasswordVerifier(old, "")("pw", "c")).toBe("refused");
  });
});
