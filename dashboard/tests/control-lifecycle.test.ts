import { describe, expect, test } from "bun:test";
import { judgeLifecycleResult } from "../src/control/lifecycle";
import type { Examination } from "../src/secrets/system";

describe("the lifecycle run's result", () => {
  const result = { slug: "oldsite", action: "disable", requestedAt: 42, state: "succeeded", startedAt: 1, finishedAt: 2, log: ["-> oldsite turned off"], error: null };
  const present = (value: unknown, uid = 0, mode = 0o600): Examination => ({ kind: "present", info: { uid, mode } as never, bytes: new TextEncoder().encode(JSON.stringify(value)) }) as Examination;

  test("trusted when root wrote it for this request", () => {
    expect(judgeLifecycleResult(present(result), "oldsite", 42, 0)).toEqual({ kind: "read", result: result as never });
  });

  test("an earlier request's is no answer, another account's or a writable one is refused", () => {
    expect(judgeLifecycleResult(present(result), "oldsite", 43, 0).kind).toBe("absent");
    expect(judgeLifecycleResult(present(result, 1000), "oldsite", 42, 0).kind).toBe("unreadable");
    expect(judgeLifecycleResult(present(result, 0, 0o666), "oldsite", 42, 0).kind).toBe("unreadable");
    expect(judgeLifecycleResult(present({ ...result, slug: "blog" }), "oldsite", 42, 0).kind).toBe("unreadable");
  });
});
