import { describe, expect, test } from "bun:test";
import { buildStatus } from "../../monitor/src/status";
import type { Tracked } from "../../monitor/src/alerts";
import { BACKUP_SEVERITY } from "../borrowed/backups";
import {
  MONITOR_STALE_MS,
  copyMonitorStatus,
  duration,
  monitorAlerting,
  monitorDiscrepancies,
  problemLabel,
  monitorRefusal,
  statusFileRefusal,
} from "../src/monitor";
import { buildSnapshot, type Raw } from "../src/state";

const NOW = 1_756_400_000_000;
const MINUTE = 60_000;

function tracked(status: Tracked["status"], kind: Tracked["kind"], severity: Tracked["severity"], summary: string, slug: string | null = null): Tracked {
  return { kind, label: summary, severity, slug, status, streak: 0, since: NOW - 12 * MINUTE, summary };
}

/**
 * A status as the monitor writes it, by its own code: this test is the
 * contract between the two, and breaks on the side that changed it.
 */
function status(checks: Record<string, Tracked>, overrides: Partial<ReturnType<typeof buildStatus>> = {}): string {
  return JSON.stringify({
    ...buildStatus({ now: NOW - 30_000, zone: "test-zone.invalid", checks, heartbeat: "ok", unchecked: 0 }),
    ...overrides,
  });
}

/** A status as a monitor with an alert webhook wrote it, before that went: the same, and two fields more. */
function older(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ ...(JSON.parse(status({})) as Record<string, unknown>), webhook: "failed", undelivered: 3, ...overrides });
}

describe("the monitor among the Issues", () => {
  test("no status, from a collector older than the monitor or with no monitor installed, says nothing", () => {
    expect(monitorDiscrepancies(undefined, NOW)).toEqual([]);
    expect(monitorDiscrepancies(null, NOW)).toEqual([]);
  });

  test("what is down shows with its site, critical as an error, and how long it has lasted", () => {
    const content = status({
      "site:shop.test-zone.invalid": tracked("down", "site", "critical", "https://shop.test-zone.invalid/ answered 502", "shop"),
      "certificate:*.test-zone.invalid": tracked("recovering", "certificate", "warning", "The certificate for *.test-zone.invalid expires in 9 days, on 2026-09-07"),
      caddy: tracked("ok", "caddy", "critical", "Caddy is active (running)"),
      "site:cms.test-zone.invalid": tracked("failing", "site", "critical", "https://cms.test-zone.invalid/ answered 502", "cms"),
    });
    expect(monitorDiscrepancies(content, NOW)).toEqual([
      { slug: "shop", severity: "error", label: "Not answering", message: "https://shop.test-zone.invalid/ answered 502 (monitor, for 12 min)" },
      {
        slug: null,
        severity: "warning",
        label: "Certificate expiring",
        message: "The certificate for *.test-zone.invalid expires in 9 days, on 2026-09-07 (monitor, for 12 min)",
      },
    ]);
  });

  test("a backup in trouble is the dashboard's one backup severity, a warning, whatever word the monitor sends", () => {
    expect(BACKUP_SEVERITY).toBe("warning");
    const content = status({
      backup: tracked("down", "backup", "warning", "The last backup run failed for builder, 3 min ago"),
      "backup:other": tracked("down", "backup", "critical", "Backups: the server's repository check failed 2 h ago"),
    });
    expect(monitorDiscrepancies(content, NOW).map(({ severity, label }) => [severity, label]).sort()).toEqual([
      ["warning", "Backup check failed"],
      ["warning", "Backup failed"],
    ]);
  });

  test("a project's unit, the disk and the memory are left to the dashboard's own judgement", () => {
    const content = status({
      "unit:cms.service": tracked("down", "unit", "critical", "cms.service is failed (failed)", "cms"),
      // A scheduled service's failed run and its timer stopped: src/state.ts
      // judges both from the units the collector reads.
      "unit:shop.sync.service": tracked("down", "unit", "warning", "shop.sync.service: last run failed (exit code 1)", "shop"),
      "unit:shop.sync.timer": tracked("down", "unit", "critical", "shop.sync.timer is inactive (dead)", "shop"),
      "disk:/": tracked("down", "disk", "critical", "/ is 93% full, 5.2 GB free"),
      memory: tracked("down", "memory", "warning", "4% of memory available"),
      "unit:sitesolide-collector.service": tracked("down", "platform", "warning", "sitesolide-collector.service is failed (failed)"),
    });
    expect(monitorDiscrepancies(content, NOW).map((d) => d.message)).toEqual([
      "sitesolide-collector.service is failed (failed) (monitor, for 12 min)",
    ]);
  });

  test("a status older than five minutes is not shown as the present", () => {
    const content = status({ caddy: tracked("down", "caddy", "critical", "Caddy is inactive (dead), result success") });
    const later = NOW - 30_000 + MONITOR_STALE_MS + MINUTE;
    expect(monitorDiscrepancies(content, later)).toEqual([
      {
        slug: null,
        severity: "warning",
        label: "Monitor silent",
        message:
          'Monitor silent for 6 min: sitesolide-monitor.timer no longer runs, or its runs fail, see "journalctl -u sitesolide-monitor"',
      },
    ]);
  });

  test("a heartbeat that does not go through is said, never quoting where it goes", () => {
    const content = status({}, { heartbeat: "failed" });
    expect(monitorDiscrepancies(content, NOW).map((d) => [d.severity, d.message])).toEqual([
      ["warning", "The monitor's heartbeat did not go through: its outside service will report the machine as down"],
    ]);
  });

  test("the backups' heartbeat that does not go through is said as its own", () => {
    expect(monitorDiscrepancies(status({}, { backupHeartbeat: "failed" }), NOW).map((d) => [d.severity, d.label])).toEqual([["warning", "Backup alert failed"]]);
    expect(monitorAlerting(status({}, { backupHeartbeat: "failed" }), NOW)).toEqual({ heartbeat: "ok", backupHeartbeat: "failed", at: NOW - 30_000 });
    // A monitor from before it says nothing of it: unknown, never "not set".
    expect(monitorAlerting(status({}, { backupHeartbeat: undefined }), NOW)).toEqual({ heartbeat: "ok", at: NOW - 30_000 });
  });

  test("the alert webhook an older monitor reports on is ignored", () => {
    expect(monitorDiscrepancies(older(), NOW)).toEqual([]);
    expect(monitorDiscrepancies(older({ heartbeat: "failed" }), NOW).map((d) => d.label)).toEqual(["Heartbeat failed"]);
  });

  test("checks the monitor had no time to make are said, as a warning", () => {
    expect(monitorDiscrepancies(status({}, { unchecked: 3 }), NOW)).toEqual([
      {
        slug: null,
        severity: "warning",
        label: "Checks skipped",
        message: "3 checks skipped by the monitor's last pass, out of time: they keep their last state, the next pass starts with them",
      },
    ]);
    expect(monitorDiscrepancies(status({}, { unchecked: 1 }), NOW)[0]!.message).toStartWith("1 check skipped by");
    expect(monitorDiscrepancies(status({}), NOW)).toEqual([]);
  });

  test("an unreadable status is a warning, never a crash; unknown fields are ignored", () => {
    expect(monitorDiscrepancies("{", NOW)[0]!.message).toStartWith("Monitor status unreadable:");
    expect(monitorDiscrepancies("[]", NOW)[0]!.message).toBe("Monitor status unreadable: an object was expected");
    expect(monitorDiscrepancies("{}", NOW)[0]!.message).toBe("Monitor status unreadable: no date");
    const future = JSON.stringify({ generatedAt: NOW, down: [{ kind: "site", summary: "x answered 502", severity: "critical", extra: 1 }, "junk"], newField: true });
    expect(monitorDiscrepancies(future, NOW)).toEqual([{ slug: null, severity: "error", label: "Not answering", message: "x answered 502 (monitor)" }]);
  });

  test("each problem is named in one to three words, by its kind", () => {
    const label = (kind: string, summary: string) => problemLabel({ kind, summary });
    expect(label("site", "https://shop.test-zone.invalid/ answered 502")).toBe("Not answering");
    expect(label("site", "https://shop.test-zone.invalid/ did not answer: ERR_TLS_CERT_ALTNAME_INVALID")).toBe("Certificate error");
    expect(label("certificate", "The certificate for shop.example expires in 9 days, on 2026-11-04")).toBe("Certificate expiring");
    expect(label("certificate", "The certificate for shop.example expired on 2026-11-04")).toBe("Certificate expired");
    expect(label("backup", "The last backup run failed for photos, 5 h ago")).toBe("Backup failed");
    expect(label("backup", "The last backup run finished 30 h ago, more than 26 h")).toBe("Backup overdue");
    expect(label("backup", "Backups: the bucket's repository check failed 2 h ago")).toBe("Backup check failed");
    expect(label("backup", "The backup status is not valid JSON")).toBe("Backup unreadable");
    expect(label("caddy", "Caddy is inactive (dead)")).toBe("Caddy down");
    expect(label("from-a-newer-monitor", "something")).toBe("Monitor alert");
  });

  test("durations read the way the monitor writes them", () => {
    expect(duration(10_000)).toBe("less than a minute");
    expect(duration(59 * MINUTE)).toBe("59 min");
    expect(duration(47 * 60 * MINUTE)).toBe("47 h");
    expect(duration(72 * 60 * MINUTE)).toBe("3 days");
  });

  test("the snapshot carries them, errors first like every other discrepancy", () => {
    const raw: Raw = {
      generated: NOW,
      zone: "test-zone.invalid",
      folders: [],
      codes: "{}",
      domains: null,
      ports: [],
      blocks: {},
      machine: null,
      previous: null,
      monitor: status({ caddy: tracked("down", "caddy", "critical", "Caddy is inactive (dead), result success") }),
    };
    expect(buildSnapshot(raw).discrepancies).toEqual([
      { slug: null, severity: "error", label: "Caddy down", message: "Caddy is inactive (dead), result success (monitor, for 12 min)" },
    ]);
  });
});

describe("how the heartbeat fared, among the snapshot's fields", () => {
  test("no status says nothing, from a collector older than the monitor or with no monitor installed", () => {
    expect(monitorAlerting(undefined, NOW)).toBeNull();
    expect(monitorAlerting(null, NOW)).toBeNull();
  });

  test("the heartbeat and when the pass began, as the monitor writes them", () => {
    expect(monitorAlerting(status({}, { heartbeat: "failed" }), NOW)).toEqual({ heartbeat: "failed", backupHeartbeat: "unconfigured", at: NOW - 30_000 });
    expect(monitorAlerting(status({}, { heartbeat: "unconfigured" }), NOW)).toEqual({ heartbeat: "unconfigured", backupHeartbeat: "unconfigured", at: NOW - 30_000 });
  });

  test("a status an older monitor wrote, with its alert webhook, reads the same, the webhook left out", () => {
    expect(monitorAlerting(older({ heartbeat: "ok" }), NOW)).toEqual({ heartbeat: "ok", backupHeartbeat: "unconfigured", at: NOW - 30_000 });
    expect(monitorAlerting(older({ webhook: "paused", undelivered: "many" }), NOW)).toEqual({ heartbeat: "ok", backupHeartbeat: "unconfigured", at: NOW - 30_000 });
    const copied = JSON.parse(copyMonitorStatus(older())) as Record<string, unknown>;
    expect(Object.keys(copied)).not.toContain("webhook");
    expect(Object.keys(copied)).not.toContain("undelivered");
  });

  test("a status the collector copied says the same as the one the monitor wrote", () => {
    const written = status({}, { heartbeat: "unconfigured" });
    expect(monitorAlerting(copyMonitorStatus(written), NOW)).toEqual(monitorAlerting(written, NOW));
  });

  test("a status that is refused, unreadable, without a date or from a monitor that does not name the heartbeat is unknown, never not set", () => {
    expect(monitorAlerting(monitorRefusal("status.json is a symbolic link"), NOW)).toBeNull();
    expect(monitorAlerting("{", NOW)).toBeNull();
    expect(monitorAlerting("[]", NOW)).toBeNull();
    expect(monitorAlerting("{}", NOW)).toBeNull();
    const original = JSON.parse(status({})) as Record<string, unknown>;
    expect(monitorAlerting(JSON.stringify({ ...original, heartbeat: undefined }), NOW)).toBeNull();
    expect(monitorAlerting(JSON.stringify({ ...original, heartbeat: "paused" }), NOW)).toBeNull();
    expect(monitorAlerting(JSON.stringify({ ...original, generatedAt: "now" }), NOW)).toBeNull();
  });

  test("a status older than five minutes no longer describes the machine", () => {
    const content = status({});
    expect(monitorAlerting(content, NOW - 30_000 + MONITOR_STALE_MS)).not.toBeNull();
    expect(monitorAlerting(content, NOW - 30_000 + MONITOR_STALE_MS + 1)).toBeNull();
  });

  test("never an address: only the states and the date leave", () => {
    const original = JSON.parse(status({}, { heartbeat: "ok" })) as Record<string, unknown>;
    const alerting = monitorAlerting(JSON.stringify({ ...original, heartbeatUrl: "https://hc.test-zone.invalid/secret" }), NOW);
    expect(Object.keys(alerting ?? {}).sort()).toEqual(["at", "backupHeartbeat", "heartbeat"]);
  });

  test("the snapshot carries it, null without a status", () => {
    const raw: Raw = {
      generated: NOW,
      zone: "test-zone.invalid",
      folders: [],
      codes: "{}",
      domains: null,
      ports: [],
      blocks: {},
      machine: null,
      previous: null,
    };
    expect(buildSnapshot(raw).alerting).toBeNull();
    expect(buildSnapshot({ ...raw, monitor: null }).alerting).toBeNull();
    expect(buildSnapshot({ ...raw, monitor: status({}, { heartbeat: "unconfigured" }) }).alerting).toEqual({ heartbeat: "unconfigured", backupHeartbeat: "unconfigured", at: NOW - 30_000 });
  });
});

/**
 * What the collector, as root, lets through from a file the monitor's account
 * owns: decided here, so that it is tested without root, and run by
 * collector.ts, whose own test lays the traps on a real tree.
 */
describe("the monitor's status as the collector copies it", () => {
  /** The monitor's static account, a system uid like the one useradd --system draws. */
  const ACCOUNT_UID = 996;
  const NOBODY_UID = 65534;
  const file = { link: false, regular: true, links: 1, uid: ACCOUNT_UID, size: 400 };

  test("a small regular file of the directory's owner, with a single name, passes", () => {
    expect(statusFileRefusal(file, ACCOUNT_UID, 1024)).toBeNull();
  });

  test("the owner compared is the directory's, whatever kind of account it is", () => {
    // A state directory systemd 257 ID-maps, left to the nobody user on the
    // host, with the files the monitor wrote through the mapping.
    expect(statusFileRefusal({ ...file, uid: NOBODY_UID }, NOBODY_UID, 1024)).toBeNull();
    // A file of nobody's in the account's directory: not the monitor's.
    expect(statusFileRefusal({ ...file, uid: NOBODY_UID }, ACCOUNT_UID, 1024)).toBe("status.json does not belong to the owner of its directory");
  });

  test("a link, anything but a regular file, a second name, another owner or too many bytes is refused", () => {
    expect(statusFileRefusal({ ...file, link: true, regular: false }, ACCOUNT_UID, 1024)).toBe("status.json is a symbolic link");
    expect(statusFileRefusal({ ...file, regular: false }, ACCOUNT_UID, 1024)).toBe("status.json is not a regular file");
    expect(statusFileRefusal({ ...file, links: 2 }, ACCOUNT_UID, 1024)).toBe("status.json has more than one name");
    // A hard link to a file of root's keeps root as its owner.
    expect(statusFileRefusal({ ...file, uid: 0 }, ACCOUNT_UID, 1024)).toBe("status.json does not belong to the owner of its directory");
    expect(statusFileRefusal({ ...file, size: 1025 }, ACCOUNT_UID, 1024)).toBe("status.json is larger than 1024 bytes");
  });

  test("written anew from the fields the dashboard knows, never byte for byte", () => {
    const written = status(
      { "site:shop.test-zone.invalid": tracked("down", "site", "critical", "https://shop.test-zone.invalid/ answered 502", "shop") },
      { unchecked: 2 },
    );
    const original = JSON.parse(written) as { down: unknown[] };
    const smuggled = JSON.stringify({ ...original, smuggled: "SECRET=value", down: [...original.down, "junk", { kind: 1 }] });
    expect(JSON.parse(copyMonitorStatus(smuggled))).toEqual(original);
    expect(monitorDiscrepancies(copyMonitorStatus(written), NOW)).toEqual(monitorDiscrepancies(written, NOW));
  });

  test("strings are cut, unknown words dropped, and a status with no date is refused", () => {
    const long = "x".repeat(5000);
    const raw = { generatedAt: NOW, zone: long, heartbeat: "exfiltrated", down: [{ kind: "site", summary: long, severity: "loud", slug: 3 }] };
    const copy = JSON.parse(copyMonitorStatus(JSON.stringify(raw))) as { zone: string; heartbeat?: string; down: unknown[] };
    expect(copy.zone).toHaveLength(1000);
    expect(copy.heartbeat).toBeUndefined();
    expect(copy.down).toEqual([{ kind: "site", summary: "x".repeat(1000), slug: null }]);
    expect(copyMonitorStatus("{")).toBe(monitorRefusal("status.json is not valid JSON"));
    expect(copyMonitorStatus("[]")).toBe(monitorRefusal("status.json is not an object"));
    expect(copyMonitorStatus("{}")).toBe(monitorRefusal("status.json has no date"));
  });

  test("a refusal shows among the Issues, as a warning", () => {
    expect(monitorDiscrepancies(monitorRefusal("status.json is a symbolic link"), NOW)).toEqual([
      { slug: null, severity: "warning", label: "Monitor refused", message: "Monitor status refused by the collector: status.json is a symbolic link" },
    ]);
  });
});
