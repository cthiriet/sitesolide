/**
 * What `--json` prints: one event per line on standard output, for a program
 * rather than a person.
 *
 * The builders of small software are more and more often agents, and an agent
 * reading `-> build (bun run build)` has to guess where a step ends and what
 * the run concluded. With `--json`, every line the CLI would have printed
 * becomes an event, the run ends with exactly one `result` or one `error`, and
 * nothing else reaches standard output: the output of the build, of rsync and
 * of the scripts of bin/ arrives as `output` events, so that a line of theirs
 * can never be mistaken for one of ours.
 *
 *   {"type":"step","message":"build (bun run build)"}
 *   {"type":"planned","message":"rsync -a --delete ..."}
 *   {"type":"result","ok":true,"command":"deploy","url":"https://shop.example.com/"}
 *   {"type":"error","message":"build failed: bun run build","details":[],"hint":"..."}
 *
 * The human output is not built from these events and does not change: the
 * output layer of bin/sitesolide.ts chooses one or the other, and only there.
 *
 * Pure, the line splitter of a stream aside: returns values, touches nothing.
 */
import type { ServiceKind } from "./manifest";

/** Every event `--json` can print. `docs/agents.md` describes them for whoever reads them. */
export type OutputEvent =
  /** A step of the run, the `-> ...` lines of the human output. */
  | { type: "step"; message: string }
  /** Something said along the way: a file found present, a decision explained. */
  | { type: "info"; message: string }
  /** What a dry run would have done, and did not. */
  | { type: "planned"; message: string }
  /**
   * Something went wrong without stopping the run: runtime secrets the store
   * lacks, a store that could not be listed. `details` name the commands that
   * fix it, never a value.
   */
  | { type: "warning"; message: string; details: string[] }
  /** A line printed by a command the CLI launched: the build, rsync, a script of bin/. */
  | { type: "output"; stream: "stdout" | "stderr"; line: string }
  /** A file the run generated and shows: a systemd unit, a Caddy block. */
  | { type: "file"; name: string; content: string }
  /** The manifest inferred from a folder that has none, see bin/cli/infer.ts. */
  | { type: "inferred"; kind: string; manifest: Record<string, unknown>; reasons: string[]; notes: string[] }
  /** One journal entry, for `logs`. */
  | { type: "log"; at: string | null; unit: string | null; priority: number | null; message: string }
  /**
   * One line of `setup`'s or `upgrade`'s checklist: a step found already
   * done, run now, skipped, still to do in a dry run, or failed. See
   * bin/cli/steps.ts.
   */
  | { type: "check"; step: string; status: "done" | "ok" | "skip" | "todo" | "fail"; title: string; detail: string | null }
  /**
   * The last event of a run that succeeded, with what it concluded. deploy's
   * carries `missingSecrets`, the declared runtime names and files the store
   * lacks (null when they could not be read, or in a dry run), and
   * `buildSecrets`, each build secret's name and where its value came from.
   */
  | ({ type: "result"; ok: true; command: string } & Record<string, unknown>)
  /** The last event of a run that failed: what, why, and what to do next. */
  | { type: "error"; message: string; details: string[]; hint: string };

/** One event, one line: JSON never carries a raw line break inside a string. */
export function formatEvent(event: OutputEvent): string {
  return JSON.stringify(event);
}

/**
 * The event a line of the human output stands for, or null for a line that
 * only spaces the human output out.
 *
 * The CLI's messages already carry their kind in their shape: `-> ` opens a
 * step, `[dry-run] ` a planned command, `!! ` a warning. Reading it here
 * spares every call site a second, JSON-only, wording of the same message.
 */
export function eventFor(line: string): OutputEvent | null {
  const message = line.trimStart();
  if (message.trim() === "") return null;
  if (message.startsWith("-> ")) return { type: "step", message: message.slice(3) };
  if (message.startsWith("[dry-run] ")) return { type: "planned", message: message.slice("[dry-run] ".length) };
  if (message.startsWith("!! ")) return { type: "warning", message: message.slice(3), details: [] };
  return { type: "info", message: message.trimEnd() };
}

/**
 * Calls `onLine` for every line of a stream, the last one included when it
 * has no line break. A chunk ends anywhere, in the middle of a line or of a
 * character: the decoder keeps a split character, and the buffer a split line.
 *
 * `limit`, for a stream someone else writes: a line longer than `length`
 * characters is never held whole, nor handed over; `onOverflow` is called
 * once for it, and reading resumes at the next line.
 */
export async function forEachLine(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
  limit?: { length: number; onOverflow: () => void },
): Promise<void> {
  const decoder = new TextDecoder();
  let pending = "";
  /** The rest of a line already found too long, dropped up to its end. */
  let skipping = false;
  const deliver = (line: string): void => {
    if (limit !== undefined && line.length > limit.length) limit.onOverflow();
    else onLine(line);
  };
  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });
    let end = pending.indexOf("\n");
    while (end !== -1) {
      const line = pending.slice(0, end).replace(/\r$/, "");
      pending = pending.slice(end + 1);
      if (skipping) skipping = false;
      else deliver(line);
      end = pending.indexOf("\n");
    }
    if (limit !== undefined && pending.length > limit.length) {
      if (!skipping) limit.onOverflow();
      skipping = true;
      pending = "";
    }
  }
  pending += decoder.decode();
  if (pending !== "" && !skipping) deliver(pending.replace(/\r$/, ""));
}

// --- what a project runs -----------------------------------------------------

/** How many services of each kind a project declares, see ServiceKind in manifest.ts. */
export type Runs = { servers: number; workers: number; scheduled: number };

export function runsOf(services: readonly { kind: ServiceKind }[]): Runs {
  const count = (kind: ServiceKind): number => services.filter((service) => service.kind === kind).length;
  return { servers: count("server"), workers: count("worker"), scheduled: count("scheduled") };
}

/**
 * What the first line of `deploy` says a project runs. A project that only
 * serves is named as it always was, `service` or `3 services`; once a worker
 * or a scheduled service is among them, each kind is counted on its own,
 * `2 services, 1 worker, 1 scheduled`, a service then meaning one that
 * listens on its port.
 */
export function describeRuns(isApplication: boolean, runs: Runs): string {
  if (!isApplication) return "static";
  if (runs.workers === 0 && runs.scheduled === 0) return runs.servers > 1 ? `${runs.servers} services` : "service";
  const parts: string[] = [];
  if (runs.servers > 0) parts.push(`${runs.servers} service${runs.servers > 1 ? "s" : ""}`);
  if (runs.workers > 0) parts.push(`${runs.workers} worker${runs.workers > 1 ? "s" : ""}`);
  if (runs.scheduled > 0) parts.push(`${runs.scheduled} scheduled`);
  return parts.join(", ");
}
