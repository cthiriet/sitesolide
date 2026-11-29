/**
 * What `--dns` accepts: `cloudflare`, the one DNS provider setup speaks to,
 * and the default (bin/cli/dns/dns.ts, bin/cli/tls.ts).
 *
 * Ten other providers were offered for a while and never served a real
 * zone; they were removed. A machine set up with one of them still names it
 * in its configuration, and goes on serving: Caddy keeps the module it was
 * built with and the credentials it reads, which neither `upgrade` nor
 * `deploy` touches. Only setup reads the name again, and refuses it with
 * DNS_CHOICES, the way out included.
 *
 * `manual`, the records created by hand and a certificate per name on
 * demand, was removed after them, and is not left serving the same way: the
 * shared service of this release no longer allows a site's name on demand,
 * so such a machine would stop obtaining its certificates. Setup and upgrade
 * both refuse it before they change anything, with MANUAL_REMOVED.
 */
import { CLOUDFLARE } from "./cloudflare";
import type { DnsEntry } from "./dns";

/** What `--dns` took for a zone whose records were made by hand, and a configuration may still record. */
export const REMOVED_MANUAL = "manual";

/** The provider `--dns` names, undefined for a name it does not take. */
export function dnsEntry(name: string): DnsEntry | undefined {
  return name === CLOUDFLARE.name ? CLOUDFLARE : undefined;
}

/** A name as a refusal shows it: a short one of the characters names are made of, else nothing of it, which may be a token pasted in the wrong place. */
export function shownDns(name: string): string {
  return /^[a-z0-9-]{1,40}$/.test(name) ? name : "(not shown)";
}

/**
 * What a refusal of any other name says after its message, whether the name
 * was typed or read from a configuration: what `--dns` takes, and what a
 * machine set up with a provider since removed does.
 */
export const DNS_CHOICES: readonly string[] = [
  `${CLOUDFLARE.name}, the default, is the one name --dns takes`,
  "the other DNS providers were removed: a machine set up with one goes on serving as it is",
  `it moves with setup --dns ${CLOUDFLARE.name}, once the zone's DNS is at Cloudflare; see docs/upgrading.md`,
];

/**
 * What a refusal of `manual` says after its message: unlike a removed
 * provider's machine, one certified name by name must not take this release.
 */
export const MANUAL_REMOVED: readonly string[] = [
  "manual DNS, a certificate per name on demand, was removed: a zone is certified through Cloudflare's DNS challenge alone",
  "nothing was changed: a machine set up with it goes on serving as it is, and the previous release's binary still sets one up and upgrades it",
  `to take this release, move the zone's DNS to Cloudflare, then: sitesolide setup <user@host> --zone <zone> --email <address> --dns ${CLOUDFLARE.name}`,
  "see docs/upgrading.md, under Manual DNS removed",
];

/** What follows the refusal of a name `--dns` does not take: `manual`'s own way out, else the choices. */
export function dnsRefusalDetails(name: string): string[] {
  return name === REMOVED_MANUAL ? [...MANUAL_REMOVED] : [...DNS_CHOICES];
}

/** Every variable the DNS credentials are read from: never handed to a child process. */
export function dnsVariables(): string[] {
  return CLOUDFLARE.credentials.map((field) => field.variable);
}
