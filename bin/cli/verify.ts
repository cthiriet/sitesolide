/**
 * The attempts of the verification at a site's address, the last look of
 * `deploy` and `refresh` before the stability check: when to ask again, and
 * when to hand the answer over to be judged.
 *
 * One wait, bounded, said once. WARM_UP_MS: a 502, 503 or 504 is Caddy
 * saying the app behind it does not answer yet, which an app that warms up
 * before it listens does for a few seconds after its restart, healthy all
 * along. Any other answer is judged at once, and a site that does not answer
 * at all fails at once: the zone's wildcard certificate is already there.
 */
import type { Clock } from "./credentials";

/** Between two attempts. */
export const VERIFY_RETRY_MS = 5_000;

/**
 * How long, from the first 502, 503 or 504, the address is asked again. On
 * 2026-10-24 an app that calls its cloud's API before it listens answered 502
 * right after its restart, which failed `refresh` before the stability check,
 * and 200 seconds later.
 */
export const WARM_UP_MS = 30_000;

/** Caddy's answers while the app behind it does not listen yet, or not in time. */
const NOT_READY = new Set([502, 503, 504]);

/** What one attempt reads: the status, and the portal's header. */
export type Answer = { status: number; door: string | null };

/**
 * The answer to judge, `warmedUp` when it is still a 502, 503 or 504 after
 * WARM_UP_MS of asking again; or the last attempt's failure, when nothing
 * answered.
 */
export type Asked = (Answer & { warmedUp: boolean }) | { error: Error };

export async function askAddress(ask: () => Promise<Answer>, clock: Clock, say: (line: string) => void): Promise<Asked> {
  let warmUpDeadline: number | null = null;
  for (;;) {
    let answer: Answer;
    try {
      answer = await ask();
    } catch (err) {
      return { error: err as Error };
    }
    if (!NOT_READY.has(answer.status)) return { ...answer, warmedUp: false };
    if (warmUpDeadline === null) {
      say(`   ${answer.status}: the app does not answer Caddy yet, as one still starting does; asking again for up to ${WARM_UP_MS / 1000} s`);
      warmUpDeadline = clock.now() + WARM_UP_MS;
    }
    if (clock.now() + VERIFY_RETRY_MS >= warmUpDeadline) return { ...answer, warmedUp: true };
    await clock.sleep(VERIFY_RETRY_MS);
  }
}
