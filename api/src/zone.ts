import { readFileSync } from "node:fs";
import { MAIN_ZONE } from "./config";
import type { Decision } from "./domains";

/**
 * The served zone's own names, `<zone>`, `www.<zone>` and `<label>.<zone>`,
 * before the table of customer domains is even read.
 *
 * On a tailnet-only machine none of this is consulted: src/domains.ts refuses
 * every name first, no certificate authority reaching the machine.
 *
 * The zone itself and `www.<zone>` are allowed. The bare domain is served as
 * a customer domain is, by the customer domains' block or by the block of the
 * app that declares it, both certified on demand; `www.<zone>` by the
 * wildcard block, which sends it to the bare domain, or by that app's block,
 * which does the same on demand. Two names, renewed rather than multiplied:
 * allowing them spends no limit.
 *
 * Every other name of the zone is refused. The zone has one wildcard
 * certificate, obtained through a DNS-01 challenge by the zone's TLS policy
 * (/etc/caddy/tls-zone.caddy, see bin/cli/tls.ts): Caddy never asks for a
 * name the zone's blocks serve, and a name of the zone that reaches the ask
 * endpoint all the same is one already covered, for which a second
 * certificate would count against the authority's limits, or one of two
 * labels or more, which the wildcard does not match and no block serves.
 */

/**
 * A file read through a cache: at most once per window of `ttlMs`. The
 * domain table (src/domains.ts) is read through it: a missing file is its
 * empty value, and any other failure keeps the last value read, which never
 * allows more than it did.
 */
export function cachedFile<T>(path: string, ttlMs: number, parse: (content: string) => T, absent: T): { get: (now: number) => T } {
  let value = absent;
  // A failed read waits out the window too, the very first one included: the
  // endpoint is called during a TLS handshake, and a file that cannot be read
  // would otherwise be read again, and logged, on every one of them.
  let lastRead = -Infinity;
  return {
    get(now) {
      if (now - lastRead < ttlMs) return value;
      try {
        value = parse(readFileSync(path, "utf8"));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          value = absent;
        } else {
          console.error(`could not read ${path}:`, err);
        }
      }
      lastRead = now;
      return value;
    },
  };
}

export type ZoneOptions = {
  /** The zone served; empty, no name is the zone's, and the domain table alone decides. */
  zone?: string;
};

export type Zone = {
  /** The decision for a name of the zone, null for a name that is not one. */
  decide: (host: string) => Decision | null;
};

/** The zone's own names, decided from the name alone. The host is already normalized, see normalizeHost. */
export function createZone(options: ZoneOptions = {}): Zone {
  const zone = options.zone ?? MAIN_ZONE;
  return {
    decide(host) {
      if (zone === "" || (host !== zone && !host.endsWith(`.${zone}`))) return null;

      if (host === zone) return { allowed: true, reason: "the zone itself" };
      if (host === `www.${zone}`) return { allowed: true, reason: "the zone's www" };

      return { allowed: false, reason: "covered by the wildcard" };
    },
  };
}
