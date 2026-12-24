/**
 * The addresses no project reaches: what an `outbound` unit and every install
 * refuse, and the `privateNetworks` key, by which the owner opens a private
 * range again.
 *
 * Imported by bin/cli/manifest.ts and bin/cli/unit.ts, and borrowed with them
 * by the dashboard. Pure, and with no import but a type, so that a flat copy
 * in dashboard/borrowed/ still resolves.
 */
import type { Manifest } from "./manifest";

/**
 * What every generated unit with the network refuses, `outbound` included,
 * and every install: the cloud's metadata service and its link-local
 * neighbours (169.254.0.0/16 and fe80::/10, systemd's `link-local`),
 * multicast, 0.0.0.0/8, which Linux delivers to the loopback, and the ranges
 * a provider's private network and the hosts around the machine live in:
 * RFC 1918, the carrier-grade NAT range and the IPv6 unique local addresses,
 * AWS's IPv6 metadata address fd00:ec2::254 among them.
 *
 * The resolver is the catch: a machine whose /etc/resolv.conf names an
 * address in one of these ranges, GCP's 169.254.169.254 or an AWS VPC's
 * resolver, resolves nothing for its projects. systemd-resolved's stub,
 * 127.0.0.53, passes, since resolved is the one that talks to the
 * provider, and a provider's public resolvers pass. See unreachableResolvers.
 */
export const PRIVATE_RANGES: readonly string[] = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "fc00::/7",
];

/** PRIVATE_RANGES with systemd's own words for link-local and multicast, as a unit writes them. */
export const PRIVATE_DENY = ["link-local", "multicast", ...PRIVATE_RANGES].join(" ");

/**
 * The ranges `privateNetworks` may open again, the owner's decision: a
 * provider's private network, a database on another of its machines. Never
 * link-local, where the metadata service answers, nor the loopback, nor
 * multicast.
 */
const OPENABLE_RANGES = ["10.0.0.0/8", "100.64.0.0/10", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"];

/** AWS's IPv6 metadata service, inside fc00::/7, which no entry may cover. */
const IPV6_METADATA = "fd00:ec2::254";

/** What a manifest may list. A private network is a few ranges, not a routing table. */
const MAX_PRIVATE_NETWORKS = 16;

/** An address as bits: the family's width and its value. */
type Bits = { width: 32 | 128; value: bigint };

function ipv4Bits(text: string): Bits | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part) || Number(part) > 255) return null;
    value = (value << 8n) | BigInt(part);
  }
  return { width: 32, value };
}

function ipv6Bits(text: string): Bits | null {
  if (!/^[0-9a-f:]+$/i.test(text) || text.length > 39) return null;
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groups = (half: string) => (half === "" ? [] : half.split(":"));
  const head = groups(halves[0]!);
  const tail = halves.length === 2 ? groups(halves[1]!) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  let value = 0n;
  for (const group of [...head, ...Array<string>(missing).fill("0"), ...tail]) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    value = (value << 16n) | BigInt(`0x${group}`);
  }
  return { width: 128, value };
}

function addressBits(address: string): Bits | null {
  return address.includes(":") ? ipv6Bits(address) : ipv4Bits(address);
}

/** A range read: its network's bits and its prefix length. */
export type Range = { bits: Bits; prefix: number };

/**
 * `10.1.0.0/16` or `fd12:3456::/48`, read, or null. The prefix is required
 * and the address must be the network's own, host bits clear: `10.1.2.3/16`
 * is refused rather than read as something its author may not have meant.
 */
export function parseRange(text: unknown): Range | null {
  if (typeof text !== "string") return null;
  const match = /^([^/]+)\/(0|[1-9][0-9]{0,2})$/.exec(text);
  if (match === null) return null;
  const bits = addressBits(match[1]!);
  if (bits === null) return null;
  const prefix = Number(match[2]);
  if (prefix > bits.width) return null;
  const host = (1n << BigInt(bits.width - prefix)) - 1n;
  if ((bits.value & host) !== 0n) return null;
  return { bits, prefix };
}

/** Whether `inner` lies wholly inside `outer`. */
function within(inner: Range, outer: Range): boolean {
  if (inner.bits.width !== outer.bits.width || inner.prefix < outer.prefix) return false;
  const shift = BigInt(outer.bits.width - outer.prefix);
  return inner.bits.value >> shift === outer.bits.value >> shift;
}

/** Whether an address, IPv4 or IPv6, lies in `range`. */
function holds(range: Range, address: string): boolean {
  const bits = addressBits(address);
  return bits !== null && within({ bits, prefix: bits.width }, range);
}

/** What PRIVATE_DENY refuses, its two words spelled out, and the loopback. */
const DENIED_RANGES = [...PRIVATE_RANGES, "127.0.0.0/8", "169.254.0.0/16", "224.0.0.0/4", "::1/128", "fe80::/10", "ff00::/8"].map(
  (range) => parseRange(range)!,
);

/** Whether an address lies in what an install with the network refuses: PRIVATE_DENY and the loopback. */
export function isDeniedAddress(address: string): boolean {
  return DENIED_RANGES.some((range) => holds(range, address));
}

/**
 * The refusals of `privateNetworks`, for validate(): ranges among
 * PRIVATE_RANGES that a project with `"network": "outbound"` reaches again,
 * which only the owner of the machine deploys (scopeRefusals in
 * dashboard/src/control/policy.ts).
 */
export function privateNetworksErrors(manifest: Manifest, isApplication: boolean): string[] {
  const errors: string[] = [];
  if (manifest.privateNetworks === undefined) return errors;
  const entries = manifest.privateNetworks as unknown;
  if (!Array.isArray(entries) || entries.length === 0) {
    errors.push('privateNetworks: a non-empty list of ranges, such as ["10.0.1.0/24"]');
    return errors;
  }
  if (entries.length > MAX_PRIVATE_NETWORKS) errors.push(`privateNetworks: ${MAX_PRIVATE_NETWORKS} ranges at most`);
  const openable = OPENABLE_RANGES.map((range) => parseRange(range)!);
  const metadata = parseRange(`${IPV6_METADATA}/128`)!;
  const seen = new Set<string>();
  for (const entry of entries) {
    const range = parseRange(entry);
    if (range === null) {
      errors.push(`privateNetworks: "${String(entry)}" must be a range such as 10.0.1.0/24 or fd12:3456::/48, its address the network's own`);
      continue;
    }
    if (!openable.some((outer) => within(range, outer))) {
      errors.push(`privateNetworks: ${String(entry)} must lie inside ${OPENABLE_RANGES.join(", ")}; link-local, where the cloud's metadata service answers, never opens`);
    } else if (within(metadata, range)) {
      errors.push(`privateNetworks: ${String(entry)} covers ${IPV6_METADATA}, the cloud's metadata service`);
    }
    if (seen.has(String(entry))) errors.push(`privateNetworks: ${String(entry)} is listed twice`);
    seen.add(String(entry));
  }
  if (manifest.network !== "outbound") errors.push('privateNetworks: needs "network": "outbound", which it narrows');
  if (!isApplication) errors.push("privateNetworks: without `start`, nothing runs to reach anything");
  return errors;
}

/** systemd-resolved's stub resolver, which /etc/resolv.conf names when resolved runs. */
export const RESOLVED_STUB = "127.0.0.53";

/**
 * The nameservers of an /etc/resolv.conf that an install or an `outbound`
 * unit cannot reach, systemd-resolved's stub excepted: the installs allow
 * it, and the `outbound` units keep the loopback. A machine that lists one
 * resolves nothing for its projects; docs/upgrading.md says what to do.
 */
export function unreachableResolvers(resolvConf: string): string[] {
  return resolvConf
    .split("\n")
    .map((line) => /^\s*nameserver\s+(\S+)/.exec(line)?.[1])
    .filter((server): server is string => server !== undefined)
    // An IPv6 zone, fe80::1%eth0, is not part of the address.
    .map((server) => server.replace(/%.*$/, ""))
    .filter((server) => server !== RESOLVED_STUB && isDeniedAddress(server));
}
