/**
 * What the dashboard is handed: /var/lib/sitesolide-monitor/status.json.
 *
 * The dashboard cannot read the machine, by design (dashboard/README.md): its
 * collector, under root, carries this file into the snapshot it already drops
 * every minute, parsed and written anew from the fields the dashboard knows,
 * never as it stands, since root reads it in a directory this monitor's
 * account owns. The dashboard then judges it in dashboard/src/monitor.ts and
 * shows what is down among its Issues.
 *
 * It is the contract between the two, kept small and additive: a field is
 * added, never renamed, and the dashboard reads each one defensively, since
 * either side may be deployed before the other. It holds what is down and how
 * the heartbeat fared, never its address. `webhook` and `undelivered`, which
 * a release with an alert webhook wrote, are no longer written: a dashboard
 * of that release reads their absence as a monitor that says nothing of its
 * alerting, and today's ignores them in a status an older monitor wrote.
 *
 * Pure.
 */
import { isDown, type Tracked } from "./alerts";
import type { Kind, Severity } from "./checks";

const STATUS_VERSION = 1;

export type StatusProblem = {
  id: string;
  kind: Kind;
  label: string;
  severity: Severity;
  slug: string | null;
  summary: string;
  /** When the failure started, in epoch milliseconds. */
  since: number;
};

/**
 * `unconfigured`: no address set, the journal is the only output. `failed`:
 * the last ping did not go through.
 */
export type HeartbeatState = "ok" | "failed" | "unconfigured";

export type MonitorStatus = {
  version: typeof STATUS_VERSION;
  /** When the run that wrote it began, in epoch milliseconds. */
  generatedAt: number;
  zone: string;
  /** How many checks the monitor follows. */
  checks: number;
  /** What is down, an alert having left: critical first. */
  down: StatusProblem[];
  heartbeat: HeartbeatState;
  /** The same for the backups' own heartbeat. */
  backupHeartbeat: HeartbeatState;
  /**
   * Probes and certificate readings the run had no time left to make: their
   * checks kept their last state, and the next run starts with them.
   */
  unchecked: number;
};

export function buildStatus(options: {
  now: number;
  zone: string;
  checks: Readonly<Record<string, Tracked>>;
  heartbeat: HeartbeatState;
  /** Absent: unconfigured. */
  backupHeartbeat?: HeartbeatState;
  unchecked: number;
}): MonitorStatus {
  const down = Object.entries(options.checks)
    .filter(([, tracked]) => isDown(tracked))
    .map(([id, tracked]) => ({
      id,
      kind: tracked.kind,
      label: tracked.label,
      severity: tracked.severity,
      slug: tracked.slug,
      summary: tracked.summary,
      since: tracked.since,
    }))
    .sort((a, b) => (a.severity === b.severity ? a.id.localeCompare(b.id) : a.severity === "critical" ? -1 : 1));
  return {
    version: STATUS_VERSION,
    generatedAt: options.now,
    zone: options.zone,
    checks: Object.keys(options.checks).length,
    down,
    heartbeat: options.heartbeat,
    backupHeartbeat: options.backupHeartbeat ?? "unconfigured",
    unchecked: options.unchecked,
  };
}
