import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildStatus } from "../../monitor/src/status";
import { monitorRefusal } from "../src/monitor";
import { SIZE_MAX_AGE_MS, sizeWindow } from "../src/sizes";
import { INACTIVE_FILE, type Raw } from "../src/state";

/**
 * The collector, run as its timer runs it, on a test tree, when the account
 * that owns a directory it reads or writes as root lays a trap there.
 *
 * Two such directories: the monitor's state directory, which its account,
 * sitesolide-monitor, owns; and the dashboard's own, which site-dashboard owns. A link put in the
 * right place would have root copy a file only root may read into a snapshot
 * site-dashboard reads, or overwrite a file of somebody else's, and chown it
 * to the account that laid the link.
 *
 * Every path is handed through the environment and lies under a temporary
 * directory; the owners are left empty, this test running without root. The
 * machine's readings, `systemctl show`, `du`, `ss`, answer what they answer on
 * the workstation, or fail, which the collector takes as a blank: nothing here
 * depends on them, but for the units read beside a project's main one, where
 * a fake `systemctl` first on the PATH says what was asked of which unit.
 */

const COLLECTOR = join(import.meta.dir, "..", "collector.ts");
const D = mkdtempSync(join(tmpdir(), "collector-"));
const SITES = join(D, "srv", "sites");
const DASHBOARD_DATA = join(SITES, "dashboard", "data");
const MONITOR = join(D, "var", "lib", "sitesolide-monitor");
const ETC = join(D, "etc");
/** A file only root could read on the machine, and what must never leak of it. */
const SECRET_FILE = join(ETC, "dashboard-secret.env");
const SECRET = "TOKEN=collector-test-secret-value";
/** A file of another project's, which nothing may overwrite. */
const VICTIM = join(SITES, "shop", "data", "shop.db");

afterAll(() => rmSync(D, { recursive: true, force: true }));

beforeEach(() => {
  rmSync(D, { recursive: true, force: true });
  for (const folder of [DASHBOARD_DATA, MONITOR, ETC, join(SITES, "shop", "data")]) mkdirSync(folder, { recursive: true });
  writeFileSync(SECRET_FILE, `${SECRET}\n`);
  writeFileSync(VICTIM, "untouched");
});

/**
 * One pass of the collector; the snapshot it wrote. `path` goes before the
 * PATH, for a fake command; `extra` adds to the environment.
 */
async function collect(path: string | null = null, extra: Record<string, string> = {}): Promise<Raw> {
  const child = Bun.spawn([process.execPath, "run", COLLECTOR], {
    env: {
      PATH: `${path === null ? "" : `${path}:`}${process.env.PATH ?? "/usr/bin:/bin"}`,
      SITESOLIDE_ZONE: "test-zone.invalid",
      SITES_DIR: SITES,
      STATE_FILE: join(DASHBOARD_DATA, "state.json"),
      OWNER: "",
      CODES_FILE: join(D, "locks-codes.json"),
      DOMAINS_FILE: join(D, "domaines.map"),
      BLOCKS_FOLDER: join(D, "blocks"),
      MONITOR_FILE: join(MONITOR, "status.json"),
      ...extra,
    },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
  });
  const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect({ code, stderr: code === 0 ? "" : stderr }).toEqual({ code: 0, stderr: "" });
  return JSON.parse(readFileSync(join(DASHBOARD_DATA, "state.json"), "utf8")) as Raw;
}

/** A status as the monitor writes it, by its own code. */
function monitorStatus(): string {
  return JSON.stringify(
    buildStatus({ now: Date.now(), zone: "test-zone.invalid", checks: {}, heartbeat: "ok", unchecked: 0 }),
  );
}

/**
 * A `systemctl` that answers `show` with every property it is asked for, each
 * valued with the unit it was asked about, one block per unit named: what the collector asks, of which unit, reads straight from the
 * snapshot. It leaves a line in `systemctl-calls` each time it runs, and
 * refuses a name holding a `+` as systemd refuses a name it cannot take,
 * stopping there. Anything else fails.
 */
function fakeSystemctl(): string {
  const bin = join(D, "bin");
  mkdirSync(bin, { recursive: true });
  const script = [
    "#!/bin/sh",
    '[ "$1" = show ] || exit 1',
    "shift",
    `echo call >> '${join(D, "systemctl-calls")}'`,
    'properties=""',
    'units=""',
    'while [ "$#" -gt 0 ]; do',
    '  case "$1" in -p) properties="$properties $2"; shift ;; --*) ;; *) units="$units $1" ;; esac',
    "  shift",
    "done",
    "first=1",
    "for unit in $units; do",
    '  case "$unit" in *+*) exit 1 ;; esac',
    '  [ "$first" = 1 ] || echo',
    "  first=0",
    '  for property in $properties; do printf "%s=%s\\n" "$property" "$unit"; done',
    "done",
    "",
  ].join("\n");
  writeFileSync(join(bin, "systemctl"), script, { mode: 0o755 });
  return bin;
}

/** How many times the fake `systemctl` ran. */
function systemctlCalls(): number {
  return readFileSync(join(D, "systemctl-calls"), "utf8").split("\n").filter(Boolean).length;
}

function project(slug: string, manifest: unknown): void {
  mkdirSync(join(SITES, slug), { recursive: true });
  writeFileSync(join(SITES, slug, "sitesolide.json"), JSON.stringify(manifest));
}

describe("the units read beside a project's main one", () => {
  const SERVICE = ["LoadState", "ActiveState", "SubState", "MemoryCurrent", "MemoryPeak", "MemoryMax", "NRestarts", "ActiveEnterTimestamp", "CPUUsageNSec", "ControlGroup"];
  const RUN = [...SERVICE, "Result", "ExecMainStatus", "ExecMainStartTimestamp", "ExecMainExitTimestamp"];
  const TIMER = ["LoadState", "ActiveState", "SubState", "LastTriggerUSec", "NextElapseUSecRealtime"];

  test("named from the manifest, never by rank: a scheduled service written first is not the main unit", async () => {
    project("lab", {
      slug: "lab",
      services: {
        sync: { start: "/srv/sites/lab/app/sync", schedule: "hourly" },
        web: { start: "/srv/sites/lab/app/web", port: 3050 },
        queue: { start: "/srv/sites/lab/app/queue", internal: true },
      },
    });
    const lab = (await collect(fakeSystemctl())).folders.find((one) => one.slug === "lab")!;
    expect(Object.keys(lab.unit!)).toEqual(SERVICE);
    expect(lab.unit!.LoadState).toBe("lab");
    expect(Object.keys(lab.units!).sort()).toEqual(["lab.queue", "lab.sync", "lab.sync.timer"]);
    // The service and its timer, side by side under their own names, each
    // asked of systemd by the name it takes.
    expect(lab.units!["lab.queue"]).toEqual(Object.fromEntries(SERVICE.map((key) => [key, "lab.queue.service"])));
    expect(lab.units!["lab.sync"]).toEqual(Object.fromEntries(RUN.map((key) => [key, "lab.sync.service"])));
    expect(lab.units!["lab.sync.timer"]).toEqual(Object.fromEntries(TIMER.map((key) => [key, "lab.sync.timer"])));
    // The whole machine in one process, each unit keeping the properties
    // asked of it alone.
    expect(systemctlCalls()).toBe(1);
  });

  test("a project whose every service is scheduled: the anchor is its main unit, every service and timer beside it", async () => {
    project("nightly", {
      slug: "nightly",
      services: {
        report: { start: "/srv/sites/nightly/app/report", schedule: "daily" },
        purge: { start: "/srv/sites/nightly/app/purge", schedule: "*:0/15" },
      },
    });
    const nightly = (await collect(fakeSystemctl())).folders.find((one) => one.slug === "nightly")!;
    expect(nightly.unit!.LoadState).toBe("nightly");
    expect(Object.keys(nightly.units!).sort()).toEqual(["nightly.purge", "nightly.purge.timer", "nightly.report", "nightly.report.timer"]);
    expect(nightly.units!["nightly.report"]!.Result).toBe("nightly.report.service");
  });

  test("a single start, a static site and a manifest that does not read have no other unit", async () => {
    project("tool", { slug: "tool", start: "bun run server.ts", port: 3030 });
    project("notes", { slug: "notes", publicDir: "public" });
    mkdirSync(join(SITES, "broken"), { recursive: true });
    writeFileSync(join(SITES, "broken", "sitesolide.json"), "{ not json");
    const { folders } = await collect(fakeSystemctl());
    for (const slug of ["tool", "notes", "broken"]) expect([slug, folders.find((one) => one.slug === slug)!.units]).toEqual([slug, undefined]);
  });
});

describe("the file cache of each unit's cgroup, and the highest working set seen", () => {
  const CGROUP = join(D, "cgroup");
  const STATE = join(DASHBOARD_DATA, "state.json");
  const MB = 1024 * 1024;

  /**
   * A `systemctl` answering as a running service would: `ControlGroup` under
   * /system.slice, its name with `.service` as systemd writes it, or what
   * `CONTROL_GROUP` names, MemoryCurrent from the file
   * `memory-current`, an ActiveEnterTimestamp that never moves.
   */
  function runningSystemctl(): string {
    const bin = join(D, "bin-running");
    mkdirSync(bin, { recursive: true });
    const script = [
      "#!/bin/sh",
      '[ "$1" = show ] || exit 1',
      "shift",
      'properties=""',
      'units=""',
      'while [ "$#" -gt 0 ]; do',
      '  case "$1" in -p) properties="$properties $2"; shift ;; --*) ;; *) units="$units $1" ;; esac',
      "  shift",
      "done",
      "first=1",
      "for unit in $units; do",
      '  [ "$first" = 1 ] || echo',
      "  first=0",
      "  for property in $properties; do",
      '    case "$property" in',
      "      LoadState) echo LoadState=loaded ;;",
      "      ActiveState) echo ActiveState=active ;;",
      "      SubState) echo SubState=running ;;",
      `      MemoryCurrent) echo "MemoryCurrent=$(cat '${join(D, "memory-current")}')" ;;`,
      "      MemoryPeak) echo MemoryPeak=268435456 ;;",
      "      MemoryMax) echo MemoryMax=268435456 ;;",
      "      ActiveEnterTimestamp) echo ActiveEnterTimestamp=@1756400000 ;;",
      '      ControlGroup) case "$unit" in *.*) name=$unit ;; *) name=$unit.service ;; esac; echo "ControlGroup=${CONTROL_GROUP:-/system.slice/$name}" ;;',
      '      *) echo "$property=" ;;',
      "    esac",
      "  done",
      "done",
      "",
    ].join("\n");
    writeFileSync(join(bin, "systemctl"), script, { mode: 0o755 });
    return bin;
  }

  function memoryStat(unit: string, text: string): void {
    mkdirSync(join(CGROUP, "system.slice", unit), { recursive: true });
    writeFileSync(join(CGROUP, "system.slice", unit, "memory.stat"), text);
  }

  const shop = (raw: Raw) => raw.folders.find((folder) => folder.slug === "shop")!.unit!;

  test("inactive_file is passed on as the kernel wrote it, beside systemd's properties", async () => {
    project("shop", { slug: "shop", start: "bun server.ts", port: 3040 });
    writeFileSync(join(D, "memory-current"), String(250 * MB));
    memoryStat("shop.service", `anon ${11 * MB}\nfile ${230 * MB}\nactive_file ${10 * MB}\ninactive_file ${220 * MB}\n`);
    const unit = shop(await collect(runningSystemctl(), { CGROUP_DIR: CGROUP }));
    expect(unit.ControlGroup).toBe("/system.slice/shop.service");
    expect(unit[INACTIVE_FILE]).toBe(String(220 * MB));
  });

  test("a memory.stat missing, without the line, or not a number leaves MemoryCurrent alone", async () => {
    project("shop", { slug: "shop", start: "bun server.ts", port: 3040 });
    writeFileSync(join(D, "memory-current"), String(250 * MB));
    const bin = runningSystemctl();
    expect(shop(await collect(bin, { CGROUP_DIR: CGROUP }))[INACTIVE_FILE]).toBeUndefined();
    memoryStat("shop.service", `anon ${11 * MB}\nfile ${230 * MB}\n`);
    expect(shop(await collect(bin, { CGROUP_DIR: CGROUP }))[INACTIVE_FILE]).toBeUndefined();
    memoryStat("shop.service", "inactive_file lots\n");
    expect(shop(await collect(bin, { CGROUP_DIR: CGROUP }))[INACTIVE_FILE]).toBeUndefined();
  });

  test("a control group that climbs out of the hierarchy, or none, is not read", async () => {
    project("shop", { slug: "shop", start: "bun server.ts", port: 3040 });
    writeFileSync(join(D, "memory-current"), String(250 * MB));
    // What the climb would reach.
    writeFileSync(join(D, "memory.stat"), "inactive_file 7\n");
    const bin = runningSystemctl();
    expect(shop(await collect(bin, { CGROUP_DIR: CGROUP, CONTROL_GROUP: "/.." }))[INACTIVE_FILE]).toBeUndefined();
    expect(shop(await collect(bin, { CGROUP_DIR: join(CGROUP, "x"), CONTROL_GROUP: "/../.." }))[INACTIVE_FILE]).toBeUndefined();
  });

  test("the highest working set is carried from pass to pass while the unit's start does not move", async () => {
    project("shop", { slug: "shop", start: "bun server.ts", port: 3040 });
    const bin = runningSystemctl();
    const pass = async (current: number, inactive: number) => {
      writeFileSync(join(D, "memory-current"), String(current));
      memoryStat("shop.service", `inactive_file ${inactive}\n`);
      return collect(bin, { CGROUP_DIR: CGROUP });
    };
    await pass(250 * MB, 200 * MB);
    // The second pass carries the first one's working set.
    expect((await pass(250 * MB, 230 * MB)).previous?.peaks?.shop).toEqual({ since: 1_756_400_000_000, bytes: 50 * MB });
    // The third, the highest of the two before it, not the latest.
    expect((await pass(250 * MB, 230 * MB)).previous?.peaks?.shop).toEqual({ since: 1_756_400_000_000, bytes: 50 * MB });
    // A peak from another start is dropped: this one's alone counts.
    const written = JSON.parse(readFileSync(STATE, "utf8")) as Raw;
    writeFileSync(STATE, JSON.stringify({ ...written, previous: { ...written.previous, peaks: { shop: { since: 1, bytes: 240 * MB } } } }));
    expect((await pass(250 * MB, 230 * MB)).previous?.peaks?.shop).toEqual({ since: 1_756_400_000_000, bytes: 20 * MB });
  });
});

describe("the monitor's status, copied as root from the monitor's directory", () => {
  test("no status, no field: the monitor is not installed", async () => {
    rmSync(MONITOR, { recursive: true, force: true });
    expect((await collect()).monitor).toBeNull();
  });

  test("a status of the directory's owner is copied from the fields the dashboard knows", async () => {
    const written = monitorStatus();
    writeFileSync(join(MONITOR, "status.json"), JSON.stringify({ ...JSON.parse(written), smuggled: SECRET }));
    const raw = await collect();
    expect(JSON.parse(raw.monitor!)).toEqual(JSON.parse(written));
    expect(JSON.stringify(raw)).not.toContain(SECRET);
  });

  test("on a machine that ran the DynamicUser unit, still read through the link systemd made, until the directory moves back", async () => {
    // /var/lib/sitesolide-monitor -> private/sitesolide-monitor, relative as
    // systemd writes it, until the static account's unit first starts.
    const hidden = join(D, "var", "lib", "private", "sitesolide-monitor");
    rmSync(MONITOR, { recursive: true, force: true });
    mkdirSync(hidden, { recursive: true });
    symlinkSync(join("private", "sitesolide-monitor"), MONITOR);
    const written = monitorStatus();
    writeFileSync(join(hidden, "status.json"), written);
    expect(JSON.parse((await collect()).monitor!)).toEqual(JSON.parse(written));

    // The link systemd made is followed; one at status.json still is not.
    rmSync(join(hidden, "status.json"));
    symlinkSync(SECRET_FILE, join(hidden, "status.json"));
    expect((await collect()).monitor).toBe(monitorRefusal("status.json is a symbolic link"));
  });

  test("a symbolic link in its place is refused, and what it points to never reaches the snapshot", async () => {
    symlinkSync(SECRET_FILE, join(MONITOR, "status.json"));
    const raw = await collect();
    expect(raw.monitor).toBe(monitorRefusal("status.json is a symbolic link"));
    expect(readFileSync(join(DASHBOARD_DATA, "state.json"), "utf8")).not.toContain("collector-test-secret-value");

    // Even towards a well-formed status: a link is never followed.
    rmSync(join(MONITOR, "status.json"));
    writeFileSync(join(ETC, "status.json"), monitorStatus());
    symlinkSync(join(ETC, "status.json"), join(MONITOR, "status.json"));
    expect((await collect()).monitor).toBe(monitorRefusal("status.json is a symbolic link"));
  });

  test("a hard link, a named pipe and an oversized file are refused, the pipe without hanging", async () => {
    linkSync(SECRET_FILE, join(MONITOR, "status.json"));
    expect((await collect()).monitor).toBe(monitorRefusal("status.json has more than one name"));

    rmSync(join(MONITOR, "status.json"));
    expect(Bun.spawnSync(["mkfifo", join(MONITOR, "status.json")]).exitCode).toBe(0);
    expect((await collect()).monitor).toBe(monitorRefusal("status.json is not a regular file"));

    rmSync(join(MONITOR, "status.json"));
    writeFileSync(join(MONITOR, "status.json"), JSON.stringify({ ...JSON.parse(monitorStatus()), padding: "x".repeat(1024 * 1024) }));
    expect((await collect()).monitor).toBe(monitorRefusal(`status.json is larger than ${1024 * 1024} bytes`));
  });
});

describe("the snapshot the collector writes as root into a directory it does not own", () => {
  test("a link at the old temporary name of the snapshot is not followed", async () => {
    symlinkSync(VICTIM, join(DASHBOARD_DATA, "state.json.tmp"));
    const raw = await collect();
    expect(readFileSync(VICTIM, "utf8")).toBe("untouched");
    expect(raw.zone).toBe("test-zone.invalid");
    expect(lstatSync(join(DASHBOARD_DATA, "state.json")).isFile()).toBe(true);
  });
});

describe("the previous snapshot, read back as root from the dashboard's directory", () => {
  const STATE = join(DASHBOARD_DATA, "state.json");

  test("one the collector wrote is read back for the processor rates", async () => {
    writeFileSync(STATE, JSON.stringify({ generated: 1234, folders: [{ slug: "shop", unit: { CPUUsageNSec: "42" } }] }));
    expect((await collect()).previous).toEqual({ generated: 1234, cpu: { shop: 42 }, peaks: {} });
  });

  test("a symbolic link in its place is not followed: what it points to never reaches the snapshot", async () => {
    // A file of root's, of the shape the collector reads its counters from:
    // through the link, root copied its date and its keys into a reading
    // site-dashboard reads.
    const elsewhere = join(ETC, "elsewhere.json");
    writeFileSync(elsewhere, JSON.stringify({ generated: 1234, folders: [{ slug: "copied-through-the-link", unit: { CPUUsageNSec: "7" } }] }));
    symlinkSync(elsewhere, STATE);
    const raw = await collect();
    expect(raw.previous).toBeNull();
    expect(lstatSync(STATE).isFile()).toBe(true);
    expect(readFileSync(elsewhere, "utf8")).toContain("copied-through-the-link");
  });

  test("a named pipe in its place neither hangs the collector nor stops the snapshot", async () => {
    // A pipe nobody writes into held root's collector on its open until the
    // unit's timeout, at every pass, and nothing was ever written again.
    expect(Bun.spawnSync(["mkfifo", STATE]).exitCode).toBe(0);
    const raw = await collect();
    expect(raw.previous).toBeNull();
    expect(lstatSync(STATE).isFile()).toBe(true);
  }, 30_000);
});

/**
 * An `ss` that prints what the machine would: the listening ports for `-ltnH`,
 * and for `-tnpH state established` the two ends of one connection to 3049,
 * held by a process that no longer exists by the time the collector reads its
 * cgroup.
 */
function fakeSs(): string {
  const bin = join(D, "bin-ss");
  mkdirSync(bin, { recursive: true });
  const script = [
    "#!/bin/sh",
    'case "$*" in',
    '  *-ltnH*) printf "LISTEN 0 511 127.0.0.1:3049 0.0.0.0:*\\n" ;;',
    "  *established*)",
    "    printf '0 0 127.0.0.1:41000 127.0.0.1:3049 users:((\"bun\",pid=999999999,fd=9))\\n'",
    "    printf '0 0 127.0.0.1:3049 127.0.0.1:41000 users:((\"bun\",pid=999999998,fd=4))\\n'",
    "    ;;",
    "  *) exit 1 ;;",
    "esac",
    "",
  ].join("\n");
  writeFileSync(join(bin, "ss"), script, { mode: 0o755 });
  return bin;
}

describe("the links between processes", () => {
  test("seen now, and remembered from the reading before, its malformed lines dropped", async () => {
    const hourAgo = Date.now() - 3_600_000;
    writeFileSync(
      join(DASHBOARD_DATA, "state.json"),
      JSON.stringify({
        generated: hourAgo,
        folders: [],
        links: [
          { from: "lab.api.service", port: 3050, open: 2, seen: hourAgo },
          { from: "../../etc/passwd", port: 3050, open: 2, seen: hourAgo },
        ],
      }),
    );
    const raw = await collect(fakeSs());
    expect(raw.ports).toEqual([3049]);
    expect(raw.links).toEqual([
      { from: null, port: 3049, open: 1, seen: raw.generated },
      { from: "lab.api.service", port: 3050, open: 0, seen: hourAgo },
    ]);
  });
});

/**
 * A `du` that answers at once for most folders and never for those named
 * `stuck-*`, as on a tree of millions of names or a mount that no longer
 * answers, and leaves a line in `calls` for every folder it was asked about.
 * It ignores SIGTERM, as a process the kernel holds would: only SIGKILL ends it.
 */
function fakeDu(calls: string): string {
  const bin = join(D, "bin-du");
  mkdirSync(bin, { recursive: true });
  const script = [
    "#!/bin/sh",
    'folder="$3"',
    `printf '%s\\n' "$folder" >> '${calls}'`,
    'case "$folder" in',
    "  */stuck-*) trap '' TERM; while :; do sleep 1; done ;;",
    '  *) printf "1234\\t%s\\n" "$folder" ;;',
    "esac",
    "",
  ].join("\n");
  writeFileSync(join(bin, "du"), script, { mode: 0o755 });
  return bin;
}

describe("every unit of the pass, asked in one systemctl", () => {
  test("a name systemd refuses costs its own reading, the others being read one by one", async () => {
    project("lab", { slug: "lab", start: "bun server.ts", port: 3050 });
    mkdirSync(join(SITES, "lost+found"), { recursive: true });
    const raw = await collect(fakeSystemctl());
    const units = Object.fromEntries(raw.folders.map((folder) => [folder.slug, folder.unit?.LoadState ?? null]));
    expect(units).toEqual({ dashboard: "dashboard", lab: "lab", "lost+found": null, shop: "shop" });
    // The one that failed for all, then one per unit.
    expect(systemctlCalls()).toBe(5);
  });
});

describe("the reading, against the commands it used to run", () => {
  /** What a command prints, or null when it fails. */
  /** `du -b` is GNU's: a workstation without it, macOS, compares everything but the sizes. */
  const GNU_DU = Bun.spawnSync(["du", "-sxb", "--", "."], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;

  function output(command: string[], path: string | null = null): string | null {
    const child = Bun.spawnSync(command, { env: { ...process.env, PATH: `${path === null ? "" : `${path}:`}${process.env.PATH ?? ""}`, TZ: "UTC" }, stderr: "ignore" });
    return child.exitCode === 0 ? child.stdout.toString() : null;
  }

  /** One unit, asked alone, as the collector asked each of them. */
  function unitAlone(bin: string, name: string, asked: readonly string[]): Record<string, string> {
    const shown = output(["systemctl", "show", name, "--timestamp=unix", ...asked.flatMap((p) => ["-p", p])], bin) ?? "";
    return Object.fromEntries(shown.split("\n").filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  }

  // free, df -B1 and nproc are Linux's: the comparison runs where the machine's
  // commands exist, and a workstation of another system skips it.
  test.skipIf(process.platform !== "linux")("same fields and same values as systemctl per unit, du, free, df and nproc gave", async () => {
    const SERVICE = ["LoadState", "ActiveState", "SubState", "MemoryCurrent", "MemoryPeak", "MemoryMax", "NRestarts", "ActiveEnterTimestamp", "CPUUsageNSec", "ControlGroup"];
    const RUN = [...SERVICE, "Result", "ExecMainStatus", "ExecMainStartTimestamp", "ExecMainExitTimestamp"];
    const TIMER = ["LoadState", "ActiveState", "SubState", "LastTriggerUSec", "NextElapseUSecRealtime"];
    project("lab", {
      slug: "lab",
      services: {
        web: { start: "/srv/sites/lab/app/web", port: 3050 },
        sync: { start: "/srv/sites/lab/app/sync", schedule: "hourly" },
      },
    });
    project("blog", { slug: "blog", start: "bun server.ts", port: 3051 });
    mkdirSync(join(SITES, "blog", "app", "deep"), { recursive: true });
    for (let i = 0; i < 40; i++) writeFileSync(join(SITES, "blog", "app", "deep", `file-${i}`), "x".repeat(i * 37));
    const bin = fakeSystemctl();

    // Twice: the second pass carries its sizes over from the first.
    for (const pass of [1, 2]) {
      const raw = await collect(bin);
      expect(Object.keys(raw).sort()).toEqual(["blocks", "codes", "domains", "folders", "generated", "links", "machine", "monitor", "ports", "previous", "tailnetOnly", "zone"]);
      expect(raw.folders.map((folder) => folder.slug).sort()).toEqual(["blog", "dashboard", "lab", "shop"]);
      for (const folder of raw.folders) {
        expect(Object.keys(folder)).toEqual(folder.units === undefined ? ["slug", "manifest", "unit", "bytes", "deployed"] : ["slug", "manifest", "unit", "units", "bytes", "deployed"]);
        expect(folder.unit).toEqual(unitAlone(bin, folder.slug, SERVICE));
        // The dashboard's own folder holds the snapshot, rewritten since.
        if (folder.slug !== "dashboard" && GNU_DU) expect({ pass, bytes: folder.bytes }).toEqual({ pass, bytes: Number(output(["du", "-sxb", "--", join(SITES, folder.slug)])!.split(/\s+/)[0]) });
      }
      const lab = raw.folders.find((folder) => folder.slug === "lab")!;
      expect(lab.units).toEqual({ "lab.sync": unitAlone(bin, "lab.sync.service", RUN), "lab.sync.timer": unitAlone(bin, "lab.sync.timer", TIMER) });

      const free = output(["free", "-b"])!.split("\n")[1]!.trim().split(/\s+/);
      const df = output(["df", "-B1", "--output=size,avail", SITES])!.split("\n")[1]!.trim().split(/\s+/);
      const machine = raw.machine!;
      expect(Object.keys(machine)).toEqual(["load1", "load5", "load15", "cores", "memoryTotal", "memoryAvailable", "diskTotal", "diskFree"]);
      expect(machine.cores).toBe(Number(output(["nproc"])!.trim()));
      expect(machine.memoryTotal).toBe(Number(free[1]));
      expect(machine.diskTotal).toBe(Number(df[0]));
      // These two move between the collector's reading and this one: the same
      // unit and the same order of magnitude, a whole number of kilobytes.
      expect(machine.memoryAvailable! % 1024).toBe(0);
      expect(Math.abs(machine.memoryAvailable! - Number(free[6]))).toBeLessThan(Number(free[1]) / 4);
      expect(Math.abs(machine.diskFree! - Number(df[1]))).toBeLessThan(Number(df[0]) / 4);
    }
  }, 30_000);
});

describe("the size of each project, kept from the previous snapshot", () => {
  const STATE = join(DASHBOARD_DATA, "state.json");
  const measured = (calls: string): string[] => {
    const lines = readFileSync(calls, "utf8").split("\n").filter(Boolean).map((line) => line.slice(SITES.length + 1)).sort();
    writeFileSync(calls, "");
    return lines;
  };

  /** The snapshot on disk, its date moved to `generated`. */
  function redate(generated: number): void {
    const raw = JSON.parse(readFileSync(STATE, "utf8")) as Raw;
    writeFileSync(STATE, JSON.stringify({ ...raw, generated }));
  }

  /**
   * The snapshot on disk dated now, at a moment when no window turns within
   * the next ten seconds: a pass run right after reads every size as current.
   */
  async function datedNow(): Promise<void> {
    const slugs = (JSON.parse(readFileSync(STATE, "utf8")) as Raw).folders.map((folder) => folder.slug);
    while (slugs.some((slug) => sizeWindow(slug, Date.now()) !== sizeWindow(slug, Date.now() + 10_000))) await Bun.sleep(500);
    redate(Date.now());
  }

  test("measured once, then carried over: no du on the pass that follows", async () => {
    project("lab", { slug: "lab", start: "bun server.ts", port: 3050 });
    const calls = join(D, "du-calls");
    const bin = fakeDu(calls);
    const first = await collect(bin);
    expect(measured(calls)).toEqual(["dashboard", "lab", "shop"]);
    await datedNow();
    const second = await collect(bin);
    expect(measured(calls)).toEqual([]);
    expect(second.folders.map((folder) => [folder.slug, folder.bytes])).toEqual(first.folders.map((folder) => [folder.slug, 1234]));
  }, 30_000);

  test("measured again once its quarter of an hour turned, and not a pass before", async () => {
    project("lab", { slug: "lab", start: "bun server.ts", port: 3050 });
    const calls = join(D, "du-calls");
    const bin = fakeDu(calls);
    await collect(bin);
    measured(calls);

    // Fifteen minutes old: every project's window turned exactly once.
    redate(Date.now() - SIZE_MAX_AGE_MS);
    await collect(bin);
    expect(measured(calls)).toEqual(["dashboard", "lab", "shop"]);

    // A moment old: nothing is measured.
    await datedNow();
    await collect(bin);
    expect(measured(calls)).toEqual([]);
  }, 120_000);

  test("a manifest whose date moved, a new folder and a size that was unknown are measured, the others kept", async () => {
    project("lab", { slug: "lab", start: "bun server.ts", port: 3050 });
    project("blog", { slug: "blog", start: "bun server.ts", port: 3051 });
    mkdirSync(join(SITES, "stuck-a"), { recursive: true });
    const calls = join(D, "du-calls");
    const bin = fakeDu(calls);
    const first = await collect(bin, { MEASURE_TIMEOUT_MS: "300" });
    expect(first.folders.find((folder) => folder.slug === "stuck-a")!.bytes).toBeNull();
    measured(calls);

    // A deployment replaces the folder and writes its manifest anew.
    const later = new Date(Date.now() + 5000);
    utimesSync(join(SITES, "lab", "sitesolide.json"), later, later);
    await datedNow();
    project("fresh", { slug: "fresh", start: "bun server.ts", port: 3052 });
    const second = await collect(bin, { MEASURE_TIMEOUT_MS: "300" });
    expect(measured(calls)).toEqual(["fresh", "lab", "stuck-a"]);
    expect(Object.fromEntries(second.folders.map((folder) => [folder.slug, folder.bytes]))).toEqual({ blog: 1234, dashboard: 1234, fresh: 1234, lab: 1234, shop: 1234, "stuck-a": null });
  }, 30_000);

  test("a size the previous snapshot holds that is no size is measured, never copied", async () => {
    await collect(fakeDu(join(D, "du-calls")));
    const raw = JSON.parse(readFileSync(STATE, "utf8")) as Raw;
    const forged = raw.folders.map((folder) => ({ ...folder, bytes: folder.slug === "shop" ? "9999" : -1 }));
    writeFileSync(STATE, JSON.stringify({ ...raw, folders: forged }));
    await datedNow();
    const second = await collect(fakeDu(join(D, "du-calls")));
    expect(second.folders.map((folder) => folder.bytes)).toEqual([1234, 1234]);
  }, 30_000);
});

describe("the size of each project, measured within a bound", () => {
  test("a measure that does not end in time reads as unknown, and the others and the snapshot go on", async () => {
    mkdirSync(join(SITES, "stuck-a"), { recursive: true });
    const calls = join(D, "du-calls");
    const started = Date.now();
    const raw = await collect(fakeDu(calls), { MEASURE_TIMEOUT_MS: "300", MEASURE_BUDGET_MS: "10000" });
    expect(Date.now() - started).toBeLessThan(10_000);
    const bytes = Object.fromEntries(raw.folders.map((folder) => [folder.slug, folder.bytes]));
    expect(bytes).toEqual({ dashboard: 1234, shop: 1234, "stuck-a": null });
    // Called with -x, and with the folder after "--".
    expect(readFileSync(calls, "utf8").split("\n").filter(Boolean).sort()).toEqual(["dashboard", "shop", "stuck-a"].map((slug) => join(SITES, slug)));
  }, 30_000);

  test("past the budget of every measure together, nothing more is started", async () => {
    for (const slug of ["stuck-a", "stuck-b", "stuck-c"]) mkdirSync(join(SITES, slug), { recursive: true });
    const calls = join(D, "du-calls");
    const raw = await collect(fakeDu(calls), { MEASURE_TIMEOUT_MS: "400", MEASURE_BUDGET_MS: "600" });
    const stuck = raw.folders.filter((folder) => folder.slug.startsWith("stuck-"));
    expect(stuck.map((folder) => folder.bytes)).toEqual([null, null, null]);
    // The first two ran out the budget between them; the third was never measured.
    const asked = readFileSync(calls, "utf8").split("\n").filter((line) => line.includes("stuck-"));
    expect(asked.length).toBeLessThan(3);
  }, 30_000);
});
