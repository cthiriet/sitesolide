import { describe, expect, test } from "bun:test";
import type { Tracked } from "../src/alerts";
import { TEST_TREE_FLAG, readConfig } from "../src/config";
import { STATE_VERSION, emptyState, parseState, type State } from "../src/store";

const T0 = Date.UTC(2026, 9, 4, 12, 0, 0);

const TRACKED: Tracked = {
  kind: "caddy",
  label: "caddy",
  severity: "critical",
  slug: null,
  status: "down",
  streak: 0,
  since: T0,
  summary: "Caddy is inactive (dead), result success",
};

describe("the memory between two runs", () => {
  test("no file is a first run, said nowhere", () => {
    expect(parseState(null)).toEqual({ state: emptyState(), problem: null });
  });

  test("what was written is read back", () => {
    const state: State = { version: STATE_VERSION, checks: { caddy: TRACKED }, restarts: { count: 2, increasedAt: T0 } };
    expect(parseState(JSON.stringify(state))).toEqual({ state, problem: null });
    const later: State = { ...state, checks: { caddy: { ...TRACKED, status: "failing", recent: "ofo", checkedAt: T0 } } };
    expect(parseState(JSON.stringify(later))).toEqual({ state: later, problem: null });
  });

  test("a check whose recent verdicts are not that is dropped like any malformed one", () => {
    const text = JSON.stringify({ version: STATE_VERSION, checks: { caddy: { ...TRACKED, recent: "<script>" }, other: { ...TRACKED, recent: "ffffff" } } });
    expect(parseState(text).state.checks).toEqual({});
  });

  test("a truncated or foreign file is a fresh start with a reason, never a crash", () => {
    expect(parseState('{"version": 1, "checks": {')).toEqual({ state: emptyState(), problem: "state.json is not valid JSON, starting afresh" });
    expect(parseState('{"version": 99}').problem).toBe("state.json is from another version, starting afresh");
    expect(parseState("[]").state).toEqual(emptyState());
  });

  test("one malformed check is dropped, the others kept", () => {
    const text = JSON.stringify({
      version: STATE_VERSION,
      checks: { caddy: TRACKED, broken: { ...TRACKED, status: "sideways" }, other: "nonsense" },
      restarts: { count: "two" },
    });
    const { state } = parseState(text);
    expect(Object.keys(state.checks)).toEqual(["caddy"]);
    expect(state.restarts).toBeNull();
  });

  test("the outbox an older release kept for its alert webhook is read without a word, and dropped", () => {
    const notice = { event: "down", id: "caddy", kind: "caddy", label: "caddy", severity: "critical", slug: null, summary: "x", at: T0, since: T0 };
    const text = JSON.stringify({ version: STATE_VERSION, checks: { caddy: TRACKED }, restarts: null, outbox: [notice] });
    expect(parseState(text)).toEqual({ state: { version: STATE_VERSION, checks: { caddy: TRACKED }, restarts: null }, problem: null });
  });
});

describe("the configuration", () => {
  test("no zone, no run: none is assumed", () => {
    const read = readConfig({});
    expect("error" in read && read.error).toContain("SITESOLIDE_ZONE is missing");
  });

  const MACHINE = {
    zone: "test-zone.invalid",
    tailnetOnly: false,
    sitesDir: "/srv/sites",
    domainsFile: "/etc/caddy/domaines.map",
    stateDir: "/var/lib/sitesolide-monitor",
    backupFile: "/var/lib/sitesolide-backup/last-run.json",
    diskPaths: ["/", "/srv", "/var"],
    probe: { address: "127.0.0.1", port: 443, ca: null },
    heartbeatUrl: null,
    problems: [],
  };

  /**
   * What dashboard-monitor.env, edited from the dashboard, could add to the
   * alerting it is meant for: each one blinds the monitor without a word, no
   * disk checked, every probe answered by somebody else, no backup read.
   */
  const BLINDING = {
    SITES_DIR: "/nonexistent",
    DOMAINS_FILE: "/dev/null",
    PROBE_ADDRESS: "192.0.2.1",
    PROBE_PORT: "8443",
    DISK_PATHS: "",
    BACKUP_STATUS_FILE: "/nonexistent.json",
    STATE_DIRECTORY: "/tmp/elsewhere",
  };

  test("in production, the machine's paths whatever the environment says: only the zone and the alerting are read", () => {
    const read = readConfig({ SITESOLIDE_ZONE: "test-zone.invalid", ...BLINDING });
    if (!("config" in read)) throw new Error("expected a configuration");
    expect(read.config).toMatchObject(MACHINE);
    expect(readConfig({ SITESOLIDE_ZONE: "test-zone.invalid", PROBE_PORT: "https" })).toHaveProperty("config");
  });

  test("on a test tree, given by an argument the unit never passes, every path is overridable", () => {
    expect(TEST_TREE_FLAG).toBe("--test-tree");
    const plain = readConfig({ SITESOLIDE_ZONE: "test-zone.invalid" }, { testTree: true });
    if (!("config" in plain)) throw new Error("expected a configuration");
    expect(plain.config).toMatchObject(MACHINE);
    const custom = readConfig({ SITESOLIDE_ZONE: "test-zone.invalid", STATE_DIRECTORY: "/tmp/x", PROBE_PORT: "8443", DISK_PATHS: "/, /data" }, { testTree: true });
    if (!("config" in custom)) throw new Error("expected a configuration");
    expect(custom.config).toMatchObject({ stateDir: "/tmp/x", probe: { port: 8443 }, diskPaths: ["/", "/data"] });
    expect(readConfig({ SITESOLIDE_ZONE: "test-zone.invalid", PROBE_PORT: "https" }, { testTree: true })).toEqual({ error: "PROBE_PORT is not a port" });
  });

  test("tailnet-only from the zone file's one value, a public installation otherwise", () => {
    const tailnet = readConfig({ SITESOLIDE_ZONE: "test-zone.invalid", SITESOLIDE_TAILNET_ONLY: "1" });
    if (!("config" in tailnet)) throw new Error("expected a configuration");
    expect(tailnet.config.tailnetOnly).toBe(true);
    for (const value of [undefined, "", "0", "true"]) {
      const read = readConfig({ SITESOLIDE_ZONE: "test-zone.invalid", SITESOLIDE_TAILNET_ONLY: value });
      if (!("config" in read)) throw new Error("expected a configuration");
      expect(read.config.tailnetOnly).toBe(false);
    }
  });

  test("the backups' heartbeat needs a check of its own: the platform's address is refused, never quoted", () => {
    const platform = "https://hc.test-zone.invalid/ping/secret";
    const base = { SITESOLIDE_ZONE: "test-zone.invalid", HEARTBEAT_URL: platform };
    const apart = readConfig({ ...base, BACKUP_HEARTBEAT_URL: "https://hc.test-zone.invalid/ping/other" });
    if (!("config" in apart)) throw new Error(apart.error);
    expect(apart.config).toMatchObject({ heartbeatUrl: platform, backupHeartbeatUrl: "https://hc.test-zone.invalid/ping/other", problems: [] });
    const same = readConfig({ ...base, BACKUP_HEARTBEAT_URL: ` ${platform} ` });
    if (!("config" in same)) throw new Error(same.error);
    expect(same.config).toMatchObject({ heartbeatUrl: platform, backupHeartbeatUrl: null });
    expect(same.config.problems).toEqual(["BACKUP_HEARTBEAT_URL is the same address as HEARTBEAT_URL: give each its own check"]);
  });

  test("a heartbeat address in plain http is refused, the loopback of a test tree aside", () => {
    const production = readConfig({ SITESOLIDE_ZONE: "test-zone.invalid", HEARTBEAT_URL: "http://hc.test-zone.invalid/ping/secret" });
    if (!("config" in production)) throw new Error("expected a configuration");
    expect(production.config.heartbeatUrl).toBeNull();
    expect(production.config.problems).toEqual(["HEARTBEAT_URL must be an https URL"]);

    const loopback = { SITESOLIDE_ZONE: "test-zone.invalid", HEARTBEAT_URL: "http://127.0.0.1:8080/ping" };
    const tree = readConfig(loopback, { testTree: true });
    if (!("config" in tree)) throw new Error("expected a configuration");
    expect(tree.config).toMatchObject({ heartbeatUrl: "http://127.0.0.1:8080/ping", problems: [] });
  });

  test("a wrong heartbeat address is a problem of the monitor, the heartbeat stays silent", () => {
    const read = readConfig({ SITESOLIDE_ZONE: "test-zone.invalid", HEARTBEAT_URL: "hc-ping-secret" });
    if (!("config" in read)) throw new Error("expected a configuration");
    expect(read.config.heartbeatUrl).toBeNull();
    expect(read.config.problems).toEqual(["HEARTBEAT_URL is not a URL"]);
    expect(read.config.problems.join(" ")).not.toContain("secret");
  });

  test("the alert webhook's variables an older release left in the file are ignored, never a problem", () => {
    const read = readConfig({
      SITESOLIDE_ZONE: "test-zone.invalid",
      HEARTBEAT_URL: "https://hc-ping.test-zone.invalid/5a7f",
      ALERT_WEBHOOK_URL: "not a url",
      ALERT_WEBHOOK_FORMAT: "yaml",
    });
    if (!("config" in read)) throw new Error("expected a configuration");
    expect(read.config).toMatchObject({ heartbeatUrl: "https://hc-ping.test-zone.invalid/5a7f", problems: [] });
    expect(Object.keys(read.config).filter((key) => /webhook/i.test(key))).toEqual([]);
  });
});
