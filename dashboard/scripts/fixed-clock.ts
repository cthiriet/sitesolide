/**
 * The page bench's fixed-time mode: with BENCH_NOW set to a number of
 * milliseconds since the epoch, `Date.now()` and `new Date()` answer that
 * instant for as long as the process lives, in the bench and, preloaded, in
 * the service it starts. Timers still run on the real clock, only the date
 * stands still: every timestamp the bench or the service writes is then the
 * same from one run to the next, which is what lets scripts/visual/capture.ts
 * compare two builds pixel for pixel. Without the variable, nothing changes.
 */
const asked = process.env.BENCH_NOW;
if (asked !== undefined && asked !== "") {
  const now = Number(asked);
  if (!Number.isSafeInteger(now)) throw new Error(`BENCH_NOW must be milliseconds since the epoch, not ${asked}`);
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...parts: unknown[]) {
      // @ts-expect-error: the arguments are Date's own, passed through as given.
      super(...(parts.length === 0 ? [now] : parts));
    }
    static override now(): number {
      return now;
    }
  }
  globalThis.Date = FixedDate as DateConstructor;
}

export {};
