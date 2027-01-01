/**
 * The result of a run that turns a project off or on, or removes it, as the
 * steward trusts it. Pure.
 */
import type { Examination } from "../secrets/system";
import type { LifecycleResult } from "./protocol";

export type LifecycleJudgement = { kind: "read"; result: LifecycleResult } | { kind: "absent" } | { kind: "unreadable"; reason: string };

/**
 * The run's result, trusted only as root wrote it, not writable by another
 * account, for this slug and this request: another run's, an earlier
 * request's above all, is no answer to this one.
 */
export function judgeLifecycleResult(examination: Examination, slug: string, requestedAt: number, uidRoot: number | null): LifecycleJudgement {
  if (examination.kind === "absent") return { kind: "absent" };
  const { info, bytes } = examination;
  if (bytes === null) return { kind: "unreadable", reason: "the result is not a plain file" };
  if (uidRoot !== null && info.uid !== uidRoot) return { kind: "unreadable", reason: "the result is not owned by root" };
  if ((info.mode & 0o022) !== 0) return { kind: "unreadable", reason: "the result is writable by other accounts" };
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { kind: "unreadable", reason: "the result does not read" };
  }
  const result = value as Partial<LifecycleResult> | null;
  if (result === null || typeof result !== "object" || result.slug !== slug) return { kind: "unreadable", reason: "the result names another project" };
  if (result.requestedAt !== requestedAt) return { kind: "absent" };
  if (result.state !== "running" && result.state !== "succeeded" && result.state !== "failed") return { kind: "unreadable", reason: "the result has no state" };
  if (!Array.isArray(result.log) || !result.log.every((line) => typeof line === "string")) return { kind: "unreadable", reason: "the result has no log" };
  return { kind: "read", result: result as LifecycleResult };
}
