/**
 * `sitesolide setup --tailnet-only`: an installation that only a tailnet
 * reaches, a machine behind a NAT with no public address for instance.
 *
 *   records       `<zone>` and `*.<zone>` point at the machine's tailnet
 *                 addresses, `tailscale ip`, never at the default route's
 *   certificates  Cloudflare's DNS challenge alone: no certificate authority
 *                 reaches the machine, so on-demand TLS (`--dns manual`) is refused
 *   firewall      80 and 443 allowed in ufw on tailscale0 alone, never from
 *                 anywhere, by setup and by every `sitesolide upgrade`:
 *                 closed on every other interface. On tailscale0 itself
 *                 the rule decides nothing: Tailscale's own chain,
 *                 ts-input, jumped to from INPUT before ufw's, accepts
 *                 every packet that arrives there, so the tailnet's policy
 *                 is the one filter on that interface (TAILNET_FILTER)
 *
 * THE MACHINE IS IN THE TAILNET ALREADY. Setup reads its addresses in the
 * preflight and refuses when Tailscale gives none: under Tailnet Lock a node
 * is only usable once a signing device has signed it, which no command here
 * can do. The workstation running setup is in the tailnet too, which is how
 * it resolves and reaches the 100.x addresses the records publish.
 *
 * NEVER WIDER BY ITSELF. The mode is recorded in the configuration,
 * `"tailnetOnly": "true"`, which setup and upgrade read back: a later run
 * without the option keeps it, and no option turns it off. The machine
 * records it too, in its zone file, and that copy is read before anything
 * rewrites the file: setup's and upgrade's preflights, and
 * bin/deploy-caddy.sh itself, refuse a configuration that lacks the mode the
 * machine says, a configuration copied to another workstation or written
 * again by hand, which would make the machine public without anyone asking.
 * Leaving the mode is deliberate, on both sides: the line emptied on the
 * machine, the key taken out of the configuration (machineTailnetOnlyRefusal).
 *
 * NOTHING ON DEMAND. No authority reaches the machine over HTTP-01 or
 * TLS-ALPN-01, so the zone's wildcard is its one certificate: `<slug>.<zone>`
 * is served, the bare domain and the customer domains are not.
 * bin/deploy-caddy.sh writes the mode into /etc/caddy/sitesolide.env,
 * SITESOLIDE_TAILNET_ONLY=1, from the configuration; there the shared
 * service's ask endpoint refuses every name, the monitor probes none of
 * those, and a deployment that declares a domain is refused.
 */
import { inNetwork, sshRuleConditions, sshRulesRun, type SshAccess } from "./ssh-access";
import type { Condition } from "./steps";
import { TAILNET_ONLY_SET, TAILNET_ONLY_VARIABLE } from "../../api/src/zone-names";

/** The interface tailscaled makes on Linux, the one the web's ports open on. */
export const TAILNET_INTERFACE = "tailscale0";

/**
 * What the firewall step and the plans say of tailscale0: ufw does not filter
 * it, Tailscale's chain accepting first; the tailnet's policy does. See
 * docs/setup.md, the tailnet's policy.
 */
export const TAILNET_FILTER = `${TAILNET_INTERFACE} itself filtered by the tailnet's policy, not ufw`;

/** The configuration's key, and the one value that sets it. */
export const TAILNET_ONLY_KEY = "tailnetOnly";
const TAILNET_ONLY_VALUE = "true";

/** The ranges Tailscale draws its addresses from: CGNAT's shared space, and its own unique-local prefix. */
export const TAILNET_IPV4 = "100.64.0.0/10";
export const TAILNET_IPV6 = "fd7a:115c:a1e0::/48";

const ON_TAILNET: SshAccess = { from: [], interfaces: [TAILNET_INTERFACE] };

/** Whether the configuration records the mode. Any other value is the default, public reach. */
export function tailnetOnlyFromConfig(file: Record<string, unknown>): boolean {
  return file[TAILNET_ONLY_KEY] === TAILNET_ONLY_VALUE;
}

/** The configuration's key for the mode, absent when public. */
export function tailnetOnlyToConfig(tailnetOnly: boolean): Partial<Record<typeof TAILNET_ONLY_KEY, string>> {
  return tailnetOnly ? { [TAILNET_ONLY_KEY]: TAILNET_ONLY_VALUE } : {};
}

/**
 * The machine's tailnet addresses from what `tailscale ip -4` and `-6`
 * printed: the first inside Tailscale's ranges, null when none is.
 */
export function tailnetAddresses(ipv4: string, ipv6: string): { ipv4: string | null; ipv6: string | null } {
  const pick = (text: string, network: string) =>
    text
      .split(/\s+/)
      .map((line) => line.trim())
      .find((address) => address !== "" && inNetwork(address, network)) ?? null;
  return { ipv4: pick(ipv4, TAILNET_IPV4), ipv6: pick(ipv6, TAILNET_IPV6) };
}

/**
 * What ufw must hold for a web port. Public: a rule letting everyone in.
 * Tailnet only: the rule on tailscale0, and no other rule letting that port
 * in, a public one above all: ssh-access.ts's conditions, for this port.
 */
export function webRuleConditions(port: number, tailnetOnly: boolean): Condition[] {
  if (!tailnetOnly) return [{ label: `ufw-${port}`, test: `ufw status | grep -Eq '^${port}/tcp +ALLOW'` }];
  return sshRuleConditions(port, ON_TAILNET);
}

/**
 * The rules for a web port, tailnet only: the rule on tailscale0 laid first,
 * then every other rule letting the port in deleted, a public one included,
 * as ssh-access.ts does for ssh.
 */
export function tailnetWebRulesRun(port: number): string {
  return sshRulesRun(port, ON_TAILNET);
}

/**
 * What reads the mode the machine records, one word, `tailnet-only` or
 * `public`, never the zone file itself: grep -q prints nothing of it. No zone
 * file, a machine not installed yet, says public. bin/deploy-caddy.sh sends
 * the same line, word for word.
 */
export const MACHINE_MODE_COMMAND = `if grep -qx ${TAILNET_ONLY_VARIABLE}=${TAILNET_ONLY_SET} /etc/caddy/sitesolide.env 2>/dev/null; then echo tailnet-only; else echo public; fi`;

/**
 * The same reading as a check of bin/cli/steps.ts: holds when the machine
 * does not say tailnet-only, a public machine or one with no zone file yet;
 * missing, the machine says it.
 */
export const MACHINE_NOT_TAILNET_ONLY: Condition = { label: "machine-not-tailnet-only", test: `! grep -qx '${TAILNET_ONLY_VARIABLE}=${TAILNET_ONLY_SET}' /etc/caddy/sitesolide.env` };

/**
 * The refusal when the machine says tailnet-only and the configuration does
 * not: going on would write the zone file public again, certify on demand,
 * and, for setup, open 80 and 443 to all. Most likely the configuration lost
 * the key, so the first way out keeps the mode; leaving it is a deliberate
 * edit on both sides, and no option of any command does it.
 */
export function machineTailnetOnlyRefusal(server: string, configFile: string): { message: string; details: string[] } {
  return {
    message: `${server} is a tailnet-only installation, and ${configFile} does not say so`,
    details: [
      `/etc/caddy/sitesolide.env on the machine says ${TAILNET_ONLY_VARIABLE}=${TAILNET_ONLY_SET}; going on would make it public: certificates on demand again, and setup would open 80 and 443 to all`,
      "nothing was changed",
      `to keep it tailnet-only: add "${TAILNET_ONLY_KEY}": "${TAILNET_ONLY_VALUE}" to ${configFile}, then run the same command again`,
      `to make it public on purpose: on the machine, sudo sed -i 's/^${TAILNET_ONLY_VARIABLE}=.*/${TAILNET_ONLY_VARIABLE}=/' /etc/caddy/sitesolide.env, then sitesolide setup, which opens 80 and 443 to all`,
      "see docs/setup.md#a-tailnet-only-installation---tailnet-only",
    ],
  };
}

/**
 * The zone file says the mode the configuration records, tailnet-only or
 * public, as bin/deploy-caddy.sh writes it, one whole line. Missing or
 * different, setup's and upgrade's Caddyfile step runs that script, which
 * deposits it and restarts the services that read it.
 */
export function zoneFileMode(tailnetOnly: boolean): Condition {
  const line = `${TAILNET_ONLY_VARIABLE}=${tailnetOnly ? TAILNET_ONLY_SET : ""}`;
  return { label: "zone-file-mode", test: `grep -qx '${line}' /etc/caddy/sitesolide.env` };
}
