/**
 * What a run is told, from its environment.
 *
 * Three things only, in production. The zone has no default at all: a
 * ready-made zone here would be the one of this file's author, and the monitor
 * would probe his sites from somebody else's machine. It comes from
 * /etc/caddy/sitesolide.env, the file Caddy reads, through the unit's
 * EnvironmentFile, so that the two can never disagree on what is served. The
 * heartbeat's address comes from /etc/sitesolide/dashboard-monitor.env, set
 * from the dashboard, and so does the backups' own, BACKUP_HEARTBEAT_URL. An
 * address that is not one is reported as a problem of the monitor itself,
 * never quoted, and its heartbeat stays silent. Any other
 * variable that file holds is ignored, ALERT_WEBHOOK_URL and
 * ALERT_WEBHOOK_FORMAT among them, left there by a release that had an alert
 * webhook.
 *
 * Every path is where the machine keeps it, and a test tree moves them through
 * variables, SITES_DIR, DISK_PATHS, PROBE_ADDRESS and the rest, read ONLY when
 * the run is given TEST_TREE_FLAG on its command line. dashboard-monitor.env
 * is edited from a web page, and systemd hands this process every variable it
 * holds: a `DISK_PATHS=` there would leave no disk checked, a `PROBE_ADDRESS`
 * pointing at any server that answers 200 every site well, and nothing would
 * say so. An argument, because a variable meant to unlock them could be set in
 * that same file; the unit's ExecStart passes none, and
 * tests/units.test.ts holds it to that. The zone stays read from the
 * environment, that file could override it too, but a wrong zone fails every
 * probe's handshake at once, which is loud, not blind.
 *
 * Pure: receives the environment, returns the configuration or why there is
 * none.
 */
import { alertUrl } from "./notify";
import { tailnetOnlyFromEnvironment } from "../../api/src/tailnet-only";

export type ProbeConfig = {
  /** Where Caddy listens: the loopback and 443 on the machine. */
  address: string;
  port: number;
  /** A test authority's certificate, null for the system's store. */
  ca: string | null;
  /** One probe, at most. */
  timeoutMs: number;
};

export type Config = {
  zone: string;
  /**
   * The machine is reached over its tailnet alone: nothing is certified on
   * demand, and neither the bare domain nor a customer domain is probed. From
   * /etc/caddy/sitesolide.env, like the zone. See src/hosts.ts.
   */
  tailnetOnly: boolean;
  sitesDir: string;
  domainsFile: string;
  stateDir: string;
  backupFile: string;
  /** /etc/systemd/system, whose service units are read as systemd has them loaded. */
  unitsFolder: string;
  /** /etc/sitesolide-loopback.nft, the loopback rule laid on the machine, which says whether the second block is open. */
  loopbackFile: string;
  /** /etc/passwd, which names the uid a listening socket was opened by. */
  accountsFile: string;
  /** /proc/net/tcp and tcp6, the kernel's sockets, the listening ones among them. */
  procNetTcp: string[];
  /** The filesystems to watch, by a path on each; duplicates are merged by device. */
  diskPaths: string[];
  probe: ProbeConfig;
  /** How many probes run at once. */
  concurrency: number;
  /** All the probes of a run together, at most: past it, the rest are unknown. */
  probeBudgetMs: number;
  heartbeatUrl: string | null;
  /** A second heartbeat, on the backups alone. */
  backupHeartbeatUrl: string | null;
  /** What is wrong with the configuration itself, reported as a check. */
  problems: string[];
};

/**
 * The unit's TimeoutStartSec is 50 s, and the heartbeat must leave before it:
 * the readings take 10 s at most (all at once, the units' two systemctl calls
 * in a row of SYSTEMCTL_TIMEOUT_MS each), the probes 25, the heartbeat 10,
 * which leaves 5 to spare.
 */
const PROBE_BUDGET_MS = 25_000;
const PROBE_TIMEOUT_MS = 5_000;
const CONCURRENCY = 8;

/**
 * The argument that lets a test tree move the paths. The unit never passes it,
 * and the alerting file, being variables, cannot.
 */
export const TEST_TREE_FLAG = "--test-tree";

export function readConfig(
  env: Record<string, string | undefined>,
  options: { testTree?: boolean } = {},
): { config: Config } | { error: string } {
  const zone = (env.SITESOLIDE_ZONE ?? "").trim();
  if (zone === "") {
    return { error: "SITESOLIDE_ZONE is missing, and no zone is assumed here: is /etc/caddy/sitesolide.env in place?" };
  }
  const testTree = options.testTree === true;

  const problems: string[] = [];
  // Optional: absent, the heartbeat is silent and the journal alone hears.
  // bin/tests/units-env.test.ts reads `?? null` as exactly that. Plain http
  // reaches only a test tree's loopback receivers.
  const heartbeat = alertUrl("HEARTBEAT_URL", env.HEARTBEAT_URL ?? null, testTree);
  if (heartbeat.problem !== null) problems.push(heartbeat.problem);
  const backupHeartbeat = alertUrl("BACKUP_HEARTBEAT_URL", env.BACKUP_HEARTBEAT_URL ?? null, testTree);
  if (backupHeartbeat.problem !== null) problems.push(backupHeartbeat.problem);
  // One check for both would hide a platform that is down: the backups' ping
  // turns it green again in the same minute.
  const shared = backupHeartbeat.url !== null && backupHeartbeat.url === heartbeat.url;
  if (shared) problems.push("BACKUP_HEARTBEAT_URL is the same address as HEARTBEAT_URL: give each its own check");

  // The paths a test tree moves; in production, nothing but the machine's.
  const tree: Record<string, string | undefined> = testTree ? env : {};
  const port = Number(tree.PROBE_PORT ?? "443");
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return { error: "PROBE_PORT is not a port" };

  return {
    config: {
      zone,
      tailnetOnly: tailnetOnlyFromEnvironment(env),
      sitesDir: tree.SITES_DIR ?? "/srv/sites",
      domainsFile: tree.DOMAINS_FILE ?? "/etc/caddy/domaines.map",
      // The unit's StateDirectory=; systemd's STATE_DIRECTORY says the same,
      // and is a variable the alerting file could override like any other.
      stateDir: tree.STATE_DIRECTORY ?? "/var/lib/sitesolide-monitor",
      backupFile: tree.BACKUP_STATUS_FILE ?? "/var/lib/sitesolide-backup/last-run.json",
      unitsFolder: tree.UNITS_FOLDER ?? "/etc/systemd/system",
      loopbackFile: tree.LOOPBACK_FILE ?? "/etc/sitesolide-loopback.nft",
      accountsFile: tree.ACCOUNTS_FILE ?? "/etc/passwd",
      procNetTcp: (tree.PROC_NET_TCP ?? "/proc/net/tcp,/proc/net/tcp6").split(",").filter((path) => path !== ""),
      diskPaths: (tree.DISK_PATHS ?? "/,/srv,/var").split(",").map((path) => path.trim()).filter((path) => path !== ""),
      probe: { address: tree.PROBE_ADDRESS ?? "127.0.0.1", port, ca: null, timeoutMs: PROBE_TIMEOUT_MS },
      concurrency: CONCURRENCY,
      probeBudgetMs: PROBE_BUDGET_MS,
      heartbeatUrl: heartbeat.url,
      backupHeartbeatUrl: shared ? null : backupHeartbeat.url,
      problems,
    },
  };
}
