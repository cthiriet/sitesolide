/**
 * `sitesolide upgrade --dashboard-tailnet`: the dashboard answers the tailnet
 * alone, and `--dashboard-public` everyone again.
 *
 * The dashboard is the most privileged thing the machine serves after root:
 * it holds every project's secrets, opens and closes every door, and its API
 * is what a team token deploys through. Its password and its passkeys guard
 * it, on a page the whole internet can try. Behind a tailnet the page is not
 * there to try: a flaw in its login, or in a route that forgot to ask for
 * one, is out of reach of anyone the tailnet did not admit.
 *
 * WHAT CLOSES IT. One file among the ones every site block imports,
 * /etc/caddy/locks/, beside the preview locks: a `handle` that aborts any
 * request for the dashboard whose peer is neither a tailnet address nor the
 * machine itself. It names the
 * dashboard by its host and by the variable its own-domain block sets, as a
 * preview lock does, so a custom domain pointed at it is closed the same. Its
 * name sorts before the gatekeeper's file, and sibling handles keep the order
 * they are written in: no preview code opens what this one aborts.
 *
 * WHY A FILE OF THE MACHINE, and no record in the configuration. Two
 * workstations upgrade the same machine. A record kept on one would let the
 * other, which holds none, open the dashboard again without a word. So the
 * file is the record: a run without either option leaves the dashboard as it
 * finds it, and only re-lays the file when this release writes it otherwise.
 *
 * THE ADDRESSES. 100.64.0.0/10 and fd7a:115c:a1e0::/48 are every tailnet's,
 * and tailscaled's own firewall chain drops them when they arrive anywhere but
 * on its interface: a packet from the internet cannot carry one. `remote_ip`
 * and not `client_ip`: the peer of the connection, whatever a header says.
 * Which devices of the tailnet reach port 443 is its policy's to say.
 *
 * THE LOOPBACK STAYS. The monitor, the gatekeeper and the installer ask Caddy
 * for every site on 127.0.0.1, the dashboard among them: cut there, the
 * monitor reports it down every minute, which happened on the first machine
 * closed this way. So what this closes is the internet, and a project of the
 * machine reaches the dashboard's login on the loopback as it always could.
 *
 * THE NAME. The dashboard keeps its name, so its certificate, its passkeys and
 * every token's address stay what they were; the name must point to the
 * machine's tailnet address, a record its owner makes where the zone is
 * served. The run refuses until the machine itself resolves the name to that
 * address: closing first would leave a dashboard nobody reaches.
 *
 * THE PROOF. After the reload the machine asks itself three times: by the
 * name, which arrives from its tailnet address, and on the loopback, both of
 * which must be answered, and by its public address, which must be cut. Either one failing puts the previous
 * state back and reloads again.
 */
import { DNS_CREDENTIALS_FILE, restartPrelude } from "./tls";
import { SITE_VARIABLE, ZONE_HOST } from "./fragment";
import type { Condition } from "./steps";

/** `tailnet` and `public` are asked for; `kept` is a run without either option. */
export type DashboardReach = "tailnet" | "public" | "kept";

export const DASHBOARD_SLUG = "dashboard";

/** Before the gatekeeper's verrous.caddy in the order the import reads them. */
export const REACH_FILE = "/etc/caddy/locks/00-dashboard-tailnet.caddy";

/** Every tailnet's addresses: the CGNAT range Tailscale hands out, and its ULA prefix. */
export const TAILNET_RANGES = ["100.64.0.0/10", "fd7a:115c:a1e0::/48"] as const;

/** The machine itself, which its own monitor and deployers probe Caddy from. */
export const LOOPBACK_RANGES = ["127.0.0.0/8", "::1"] as const;

const ZONE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

function requireZone(zone: string): string {
  if (!ZONE.test(zone)) throw new Error("unexpected zone");
  return zone;
}

/**
 * The file, whole: what the check compares and the run lays. The zone is
 * Caddy's to substitute, as in every fragment: no file of the machine's
 * configuration is written here with a domain in it.
 */
export function reachFragment(): string {
  const host = `${DASHBOARD_SLUG}.${ZONE_HOST}`;
  const ranges = [...TAILNET_RANGES, ...LOOPBACK_RANGES].map((range) => `'${range}'`).join(", ");
  return [
    "# Laid by sitesolide upgrade --dashboard-tailnet (bin/cli/dashboard-reach.ts),",
    "# removed by --dashboard-public. Do not edit by hand.",
    "#",
    "# The dashboard answers the tailnet and the machine itself: any other peer",
    "# is cut, before the preview locks and before the dashboard's own routes.",
    `@dashboard_outside_tailnet expression \`(host('${host}') || vars({'${SITE_VARIABLE}': '${DASHBOARD_SLUG}'})) && !remote_ip(${ranges})\``,
    "handle @dashboard_outside_tailnet {",
    "\tabort",
    "}",
    "",
  ].join("\n");
}

function sha256(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

const SAME_FILE = `echo '${sha256(reachFragment())}  ${REACH_FILE}' | sha256sum -c --status -`;

/**
 * What a run must find. `kept` never asks for the file, only that one already
 * there is this release's: a machine closed stays closed, an open one open.
 */
export function reachConditions(reach: DashboardReach): Condition[] {
  if (reach === "public") return [{ label: "dashboard-public", test: `! test -e ${REACH_FILE}` }];
  if (reach === "tailnet") return [{ label: "dashboard-tailnet-only", test: SAME_FILE }];
  return [{ label: "dashboard-reach-current", test: `! test -e ${REACH_FILE} || ${SAME_FILE}` }];
}

const VALIDATE = `bash -c 'set -a; [ ! -f ${DNS_CREDENTIALS_FILE} ] || . ${DNS_CREDENTIALS_FILE}; . /etc/caddy/sitesolide.env; set +a; caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile' >/dev/null 2>&1`;

const DELIMITER = "SITESOLIDE_DASHBOARD_REACH";

/**
 * The run, as root, under the Caddy lock. `kept` is only reached when the
 * file is there and differs: it lays this release's, as `tailnet` does.
 */
export function reachRun(reach: DashboardReach, zone: string, pid: number): string {
  const host = `${DASHBOARD_SLUG}.${requireZone(zone)}`;
  const prelude = restartPrelude(pid);
  const putBack = `
previous=""
existed=""
changed=""
cleanup() {
  [ -n "$changed" ] || { [ -z "$previous" ] || rm -f "$previous"; return 0; }
  if [ -n "$existed" ]; then cp "$previous" ${REACH_FILE}; else rm -f ${REACH_FILE}; fi
  systemctl reload caddy || true
  [ -z "$previous" ] || rm -f "$previous"
  echo "dashboard-reach: the previous state is back" >&2
}
validate_caddy() {
  ${VALIDATE}
}
reload_caddy() {
  systemctl reload caddy || return 1
  sleep 2
  systemctl is-active --quiet caddy
}`;
  if (reach === "public") {
    return `
${prelude}
${putBack}
[ -e ${REACH_FILE} ] || { echo "dashboard-reach: the dashboard already answers everyone"; exit 0; }
lock_caddy dashboard-reach
previous=$(mktemp); cp ${REACH_FILE} "$previous"; existed=yes
changed=yes
rm -f ${REACH_FILE}
validate_caddy || { echo "dashboard-reach: caddy validate refuses the configuration without the file" >&2; exit 1; }
reload_caddy || { echo "dashboard-reach: Caddy did not reload" >&2; exit 1; }
changed=""
echo "dashboard-reach: ${host} answers everyone again; its name must point to the machine's public address again"
`;
  }
  return `
${prelude}
${putBack}
command -v tailscale >/dev/null 2>&1 || { echo "dashboard-reach: the machine is in no tailnet: sitesolide setup --tailscale joins one" >&2; exit 1; }
address=$(tailscale ip -4 2>/dev/null </dev/null | head -n 1)
case "$address" in 100.*) ;; *) echo "dashboard-reach: the machine has no tailnet address: it has not joined, or is not signed yet" >&2; exit 1;; esac
resolved=$(getent ahostsv4 ${host} 2>/dev/null | awk '{ print $1 }' | sort -u | tr '\\n' ' ')
if [ "$resolved" != "$address " ]; then
  echo "dashboard-reach: ${host} does not point to the machine's tailnet address yet, nothing was changed" >&2
  echo "make this record where the zone is served, DNS only and not proxied, and no AAAA beside it:" >&2
  echo "  ${host}  A  $address" >&2
  echo "then run the same command again; the machine resolves it to: \${resolved:-nothing}" >&2
  exit 1
fi
public=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \\([0-9.]*\\).*/\\1/p' | head -n 1)
[ -n "$public" ] || { echo "dashboard-reach: could not read the machine's public address, nothing was changed" >&2; exit 1; }
lock_caddy dashboard-reach
if [ -e ${REACH_FILE} ]; then previous=$(mktemp); cp ${REACH_FILE} "$previous"; existed=yes; fi
changed=yes
install -m 640 -o root -g caddy /dev/stdin ${REACH_FILE} <<'${DELIMITER}'
${reachFragment()}${DELIMITER}
validate_caddy || { echo "dashboard-reach: caddy validate refuses the configuration with the file" >&2; exit 1; }
reload_caddy || { echo "dashboard-reach: Caddy did not reload" >&2; exit 1; }
# By the name, from the tailnet address, and on the loopback, where the
# monitor asks: answered. By the public address: cut.
inside=$(curl -s -o /dev/null -m 10 -w '%{http_code}' https://${host}/ </dev/null || true)
case "$inside" in 2*|3*|4*) ;; *) echo "dashboard-reach: ${host} did not answer over the tailnet (\${inside:-nothing})" >&2; exit 1;; esac
own=$(curl -s -o /dev/null -m 10 -w '%{http_code}' --resolve ${host}:443:127.0.0.1 https://${host}/ </dev/null || true)
case "$own" in 2*|3*|4*) ;; *) echo "dashboard-reach: ${host} did not answer the machine itself (\${own:-nothing})" >&2; exit 1;; esac
if curl -s -o /dev/null -m 10 --resolve ${host}:443:"$public" https://${host}/ </dev/null; then
  echo "dashboard-reach: ${host} still answers on the public address" >&2
  exit 1
fi
changed=""
[ -z "$previous" ] || rm -f "$previous"
echo "dashboard-reach: ${host} answers the tailnet alone, at $address"
`;
}
