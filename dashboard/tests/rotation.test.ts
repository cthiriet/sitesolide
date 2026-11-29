import { describe, expect, test } from "bun:test";
import { DATA_DIR } from "../src/config";
import { applyRotation, closeSession, readSession, openSession } from "../src/database";
import { isRotationDetected } from "../src/sessions";

// The redirection from tests/setup.ts, checked rather than assumed: this test
// opens the service's real database, and without it would close real sessions.
test("DATA_DIR is redirected to the test directory", () => {
  expect(DATA_DIR).toContain(".test-data");
});

describe("decision", () => {
  test("an unchanged hash closes nothing", () => {
    expect(isRotationDetected("abc", "abc")).toBe(false);
  });

  test("a different hash closes the sessions", () => {
    expect(isRotationDetected("abc", "def")).toBe(true);
  });

  test("on first startup there is nothing to purge", () => {
    expect(isRotationDetected(null, "abc")).toBe(false);
  });

  /**
   * An empty hash is not a new password, it is a secret that never
   * arrived. Purging would make the user pay for a configuration failure, when
   * nobody can get in any more anyway.
   */
  test("a missing secret does not pass for a rotation", () => {
    expect(isRotationDetected("abc", "")).toBe(false);
    expect(isRotationDetected(null, "")).toBe(false);
  });
});

describe("applied to the database", () => {
  // What the steward answers: fingerprints, never the hashes.
  const FIRST = "1".repeat(64);
  const SECOND = "2".repeat(64);
  const START = 2000;

  test("a changed password closes the sessions opened under the old one", async () => {
    applyRotation(FIRST, START);
    const token = await openSession(1000);
    expect(await readSession(token)).not.toBeNull();

    // A restart with no change must close nothing.
    expect(applyRotation(FIRST, START)).toBe(0);
    expect(await readSession(token)).not.toBeNull();

    expect(applyRotation(SECOND, START)).toBe(1);
    expect(await readSession(token)).toBeNull();
  });

  test("a change seen after the start leaves the sessions opened since: the steward verified them", async () => {
    applyRotation(FIRST, START);
    const before = await openSession(START - 1);
    const since = await openSession(START);
    expect(applyRotation(SECOND, START)).toBe(1);
    expect(await readSession(before)).toBeNull();
    expect(await readSession(since)).not.toBeNull();
    closeSession((await readSession(since))!.hash);
  });

  test("a missing secret leaves the sessions in place", async () => {
    applyRotation(SECOND, START);
    const token = await openSession(1000);
    expect(applyRotation("", START)).toBe(0);
    expect(await readSession(token)).not.toBeNull();
    closeSession((await readSession(token))!.hash);
  });
});
