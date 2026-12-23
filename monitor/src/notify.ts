/**
 * What leaves the machine: the heartbeat, a dead man's switch, healthchecks.io
 * style, configured as HEARTBEAT_URL in /etc/sitesolide/dashboard-monitor.env
 * from the dashboard's Secrets, and optional. Every run pings it: the URL
 * itself while the platform stands, `<url>/fail` while the platform itself is
 * down, the body listing what is down in either case. It is the only thing
 * that notices the machine itself dying: the outside service alerts when the
 * pings stop, which no check run on this machine ever could.
 *
 * The address is never written anywhere else: not in the journal, not in the
 * status the dashboard reads, not in an error message. Whoever holds it can
 * silence the heartbeat.
 *
 * Only the platform fails the heartbeat: Caddy, a disk, the memory, the
 * monitor's own blindness, the bare domain and the dashboard. The outside
 * service sends one alert when a check goes down and none after: while the
 * heartbeat is held on `/fail`, the machine can die without anybody hearing of
 * it. What breaks the platform is fixed within the hour, or nothing else
 * matters; one project broken for a week, a certificate fourteen days from
 * expiry or a missed backup can stay unresolved for days, and holding the
 * heartbeat on `/fail` all that time would disarm the one thing that notices
 * the machine dying. They go to the dashboard and the journal; the
 * heartbeat's body lists them all the same, where the outside service keeps
 * it. The backups have a heartbeat of their own for that reason,
 * BACKUP_HEARTBEAT_URL, a second check at the outside service: it can stay on
 * `/fail` for days and disarm nothing.
 *
 * Pure, `deliver` aside, which only carries a request built here.
 */
import { isDown, type Tracked } from "./alerts";
import { BACKUP_CHECK_ID } from "./checks";

/** What the outside service keeps of a ping is plenty with that. */
const MAX_HEARTBEAT_BODY = 2000;

export type Delivery = { ok: true } | { ok: false; reason: string };

/** The hosts plain http may reach on a test tree: the loopback, nothing else. */
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * The heartbeat's address, or why it is refused. https only: the address is a
 * secret, whoever reads it can silence the heartbeat, and plain http hands it
 * to each network on the way. `loopback` lets plain http through to the
 * loopback, for the tests' local receivers and only on a test tree. The
 * reason never quotes the value.
 */
export function alertUrl(name: string, raw: string | null | undefined, loopback = false): { url: string | null; problem: string | null } {
  const value = (raw ?? "").trim();
  if (value === "") return { url: null, problem: null };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { url: null, problem: `${name} is not a URL` };
  }
  const local = loopback && url.protocol === "http:" && LOOPBACK.has(url.hostname);
  if (url.protocol !== "https:" && !local) {
    return { url: null, problem: `${name} must be an https URL` };
  }
  return { url: url.toString(), problem: null };
}

/** The dashboard's directory, served at `dashboard.<zone>` like any project. */
const DASHBOARD_SLUG = "dashboard";

/** The kinds that are the platform's whatever they name. */
const PLATFORM_KINDS: ReadonlySet<Tracked["kind"]> = new Set(["caddy", "disk", "memory", "monitor"]);

/**
 * Whether a check is the platform's rather than one project's: Caddy, a disk,
 * the memory, the monitor's own blindness, and two sites, the bare domain and
 * the dashboard, which every installation serves and from which the author
 * sees the rest. The memory and the monitor are warnings on the dashboard, yet
 * they fail the heartbeat: a machine out of memory is about to lose every
 * site, and a monitor that cannot read the machine cannot be trusted when it
 * says all is well. And where projects may listen, when critical.
 */
function platformWide(tracked: Tracked, zone: string): boolean {
  if (PLATFORM_KINDS.has(tracked.kind)) return true;
  // Where projects may listen, once the second block is open (critical): a
  // project that can take another's visitors, the owner's password typed on
  // a sign-in page among them, pages whoever holds the heartbeat, which is
  // the one channel the monitor has. A warning, before the
  // block opens, does not: nobody is sent there yet.
  if (tracked.kind === "binds") return tracked.severity === "critical";
  return tracked.kind === "site" && (tracked.label === zone || tracked.label === `${DASHBOARD_SLUG}.${zone}`);
}

/** Whether the heartbeat fails this run: something of the platform is down. */
export function heartbeatFails(checks: Readonly<Record<string, Tracked>>, zone: string): boolean {
  return Object.values(checks).some((tracked) => isDown(tracked) && platformWide(tracked, zone));
}

/**
 * The heartbeat's request: `<url>/fail` when something of the platform is
 * down, the URL itself otherwise, the body listing what is down in either
 * case, the platform's first: a project down a week long travels in the body
 * of a successful ping. The suffix goes on the path, before any query string.
 */
export function heartbeatRequest(url: string, checks: Readonly<Record<string, Tracked>>, zone: string): { url: string; init: RequestInit } {
  const failing = heartbeatFails(checks, zone);
  const rank = (tracked: Tracked): number => (platformWide(tracked, zone) ? 0 : 2) + (tracked.severity === "critical" ? 0 : 1);
  const down = Object.values(checks)
    .filter(isDown)
    .sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
  const total = Object.keys(checks).length;
  const head =
    down.length === 0
      ? `ok: ${total} checks pass`
      : failing
        ? `down: ${down.length} of ${total} checks`
        : `ok for the platform: ${down.length} of ${total} checks down, none of them platform-wide`;
  let body = head;
  for (const tracked of down) {
    const line = `\n${tracked.severity === "critical" ? "DOWN" : "WARNING"} ${tracked.summary}`;
    if (body.length + line.length > MAX_HEARTBEAT_BODY) break;
    body += line;
  }
  return ping(url, failing, body);
}

/**
 * The backups' heartbeat: the URL itself while the backup check holds,
 * `<url>/fail` once it is down. No backup check at all is a failure too: the
 * address was set to hear of the backups, and there is nothing to hear.
 */
export function backupHeartbeatRequest(url: string, checks: Readonly<Record<string, Tracked>>): { url: string; init: RequestInit } {
  const backup = checks[BACKUP_CHECK_ID];
  if (backup === undefined) return ping(url, true, "down: this server has no backup status");
  const down = isDown(backup);
  return ping(url, down, `${down ? "down" : "ok"}: ${backup.summary}`.slice(0, MAX_HEARTBEAT_BODY));
}

/**
 * The heartbeat's last word when a run fails before judging anything: `/fail`
 * and the reason, rather than silence. Silence would be noticed as well, but
 * only once the outside service's grace period runs out, and without a reason.
 */
export function crashRequest(url: string, reason: string): { url: string; init: RequestInit } {
  return ping(url, true, `the monitor failed: ${reason}`.slice(0, MAX_HEARTBEAT_BODY));
}

/** A ping of the heartbeat, `/fail` on its path when it fails, before any query string. */
function ping(url: string, failing: boolean, body: string): { url: string; init: RequestInit } {
  const target = new URL(url);
  if (failing) target.pathname = `${target.pathname.replace(/\/+$/, "")}/fail`;
  return { url: target.toString(), init: { method: "POST", headers: { "Content-Type": "text/plain; charset=utf-8" }, body } };
}

/**
 * Sends a request, bounded in time, and says how it went without ever quoting
 * the address: a fetch error message carries the URL, so only its code or its
 * name is kept. Never throws.
 */
export async function deliver(
  request: { url: string; init: RequestInit },
  timeoutMs: number,
  fetcher: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<Delivery> {
  try {
    const response = await fetcher(request.url, { ...request.init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel();
    if (response.status >= 200 && response.status < 300) return { ok: true };
    return { ok: false, reason: `HTTP ${response.status}` };
  } catch (error) {
    const { code, name } = error as { code?: unknown; name?: unknown };
    if (typeof code === "string" && code !== "") return { ok: false, reason: code };
    if (typeof name === "string" && name !== "" && name !== "Error") return { ok: false, reason: name };
    return { ok: false, reason: "request failed" };
  }
}
