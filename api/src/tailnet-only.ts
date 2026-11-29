/**
 * How the machine says it is reached over its tailnet alone, the one writing
 * of that rule every part of the platform reads it by:
 *
 *   - the shared service refuses every name on demand with it (src/domains.ts);
 *   - bin/deploy-caddy.sh writes the variable, through bin/cli/settings.ts and
 *     bin/cli/tailnet-only.ts;
 *   - the monitor reads it, to probe no name that would need a certificate
 *     on demand;
 *   - the dashboard reads it from the copy dashboard/scripts/borrow.ts makes.
 *
 * Pure, and importing nothing: it is borrowed and bundled as it stands, and
 * this service, deployed alone, reads it beside its other modules.
 */

/**
 * The variable of /etc/caddy/sitesolide.env that says the machine is reached
 * over its tailnet alone, `sitesolide setup --tailnet-only`, and its one value
 * that sets it. bin/deploy-caddy.sh writes it from the workstation's
 * configuration, on every run, empty on a public installation: a later
 * EnvironmentFile cannot then set it by itself, the monitor's alerting file
 * among them, which systemd loads before this one.
 *
 * No certificate authority reaches such a machine, so nothing is certified
 * on demand there: the shared service refuses every name, and the monitor
 * probes no name that would need it, the bare domain and the customer
 * domains. The zone's wildcard, through Cloudflare's DNS challenge, is the
 * one certificate the machine has. See bin/cli/tailnet-only.ts.
 */
export const TAILNET_ONLY_VARIABLE = "SITESOLIDE_TAILNET_ONLY";
export const TAILNET_ONLY_SET = "1";

/** Whether an environment says tailnet-only. Anything but the one value is a public installation. */
export function tailnetOnlyFromEnvironment(environment: Record<string, string | undefined>): boolean {
  return environment[TAILNET_ONLY_VARIABLE] === TAILNET_ONLY_SET;
}
