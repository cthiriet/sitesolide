import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODE_FOLDER, MACHINE_FOLDER, snapshotName } from "../borrowed/backups";
import { generateUnit } from "../borrowed/unit";
import { PRAGMAS, openDatabase, openForReading, recordAudit, readAudit } from "../src/backup/database";
import { HOLDER_NAME, LOCK_NAME, takeLock } from "../src/backup/lock";
import { projectFolders, readProject } from "../src/backup/projects";
import { recoveryPlan, INTERRUPTED_REASON } from "../src/backup/recovery";
import { excludedFromRestore, isActor, judgeResult, CODE_REFUSAL, MACHINE_REFUSAL, readRequest, readRestoreLaunch, restoreUnit, encodeRequest } from "../src/backup/request";
import { descriptionMismatch } from "../src/backup/extract";
import { childCommand, confinement, readReport, unitName, type Job } from "../src/backup/runner";
import { configFrom } from "../src/backup/config";
import { machineBinds, machineProject } from "../src/backup/machine";
import { isSiteFolder } from "../src/secrets/scope";

const FOLDER = mkdtempSync(join(tmpdir(), "backup-rules-"));
afterAll(() => rmSync(FOLDER, { recursive: true, force: true }));
const T = Date.UTC(2026, 9, 4, 13, 0, 0);

describe("the restore's unit and request", () => {
  test("one template, the folder alone as the instance", () => {
    expect(restoreUnit("cms")).toBe("sitesolide-restore@cms.service");
    expect(restoreUnit("test-zone.invalid")).toBe("sitesolide-restore@test-zone.invalid.service");
    expect(restoreUnit("../etc")).toBeNull();
    expect(readRestoreLaunch(["sitesolide-restore@cms.service"])).toEqual({ ok: true, folder: "cms" });
    for (const argv of [[], ["sitesolide-restore@cms.service", "x"], ["sitesolide-restore@.service"], ["sitesolide-gatekeeper-on@cms.service"], ["sitesolide-restore@a/b.service"], ["sitesolide-restore@-x.service"]]) {
      expect(readRestoreLaunch(argv).ok).toBe(false);
    }
  });

  test("a request is fresh, names this site's snapshot, and a known kind of requester", () => {
    const snapshot = snapshotName("cms", T - 3_600_000, "scheduled");
    const good = { nonce: "0123456789abcdef", snapshot, actor: "owner", requestedAt: T };
    expect(readRequest("cms", encodeRequest(good), T + 1000)).toEqual({ request: good });
    expect(readRequest("cms", encodeRequest(good), T + 6 * 60_000)).toEqual({ refusal: "the restore request is too old, start it again from the dashboard" });
    expect(readRequest("cms", encodeRequest(good), T - 5 * 60_000)).toEqual({ refusal: "the restore request is dated in the future" });
    expect(readRequest("shop", encodeRequest(good), T)).toEqual({ refusal: "the restore request names no snapshot of this site" });
    expect(readRequest("cms", encodeRequest({ ...good, actor: "root; rm -rf /" }), T)).toEqual({ refusal: "the restore request names no valid requester" });
    expect(readRequest("cms", encodeRequest({ ...good, nonce: "x" }), T)).toEqual({ refusal: "the restore request is unreadable" });
    expect(readRequest("cms", "{", T)).toEqual({ refusal: "the restore request is unreadable" });
  });

  test("the machine's own state is no site: never restored from the dashboard, nor by the one-shot", () => {
    expect(excludedFromRestore(MACHINE_FOLDER)).toBe(MACHINE_REFUSAL);
    expect(excludedFromRestore("cms")).toBeNull();
    expect(isSiteFolder(MACHINE_FOLDER)).toBe(false);
    expect(isSiteFolder(CODE_FOLDER)).toBe(false);
    expect(excludedFromRestore(CODE_FOLDER)).toBe(CODE_REFUSAL);
    expect(readProject(FOLDER, MACHINE_FOLDER, join(FOLDER, "passwd"), false)).toEqual({ folder: MACHINE_FOLDER, error: "not a project folder" });
  });

  test("the requester is an email, the owner or a token, as every audit says it", () => {
    for (const actor of ["owner", "alice@test-zone.invalid", "token:abc_DEF-1"]) expect(isActor(actor)).toBe(true);
    for (const actor of ["", "system", "alice", "token:", "a b@c.d", "x".repeat(400), 3, null]) expect(isActor(actor)).toBe(false);
  });

  test("the result counts only when it is root's, closed to others, and readable", () => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({ nonce: "n", state: "ok", message: "done\nreally", snapshot: "s", preRestore: null, actor: "owner", startedAt: 1, at: 2 }),
    );
    const info = { uid: 0, mode: 0o644, regular: true };
    expect(judgeResult({ info, bytes }, 0)).toMatchObject({ state: "ok", message: "done really" });
    expect(judgeResult(null, 0)).toBeNull();
    expect(judgeResult({ info: { ...info, uid: 1000 }, bytes }, 0)).toEqual({ unreadable: "the restore's result is not owned by root" });
    expect(judgeResult({ info: { ...info, mode: 0o666 }, bytes }, null)).toEqual({ unreadable: "the restore's result is writable by other accounts" });
    expect(judgeResult({ info, bytes: new TextEncoder().encode("{}") }, 0)).toEqual({ unreadable: "the restore's result is unreadable" });
    expect(judgeResult({ info: { ...info, regular: false }, bytes: null }, 0)).toHaveProperty("unreadable");
  });
});

describe("an archive's description, against the snapshot asked for", () => {
  const expected = { folder: "cms", takenAt: T };
  const takenAt = new Date(T).toISOString();

  test("format 2 must name the folder and the second of the snapshot", () => {
    expect(descriptionMismatch({ format: 2, folder: "cms", takenAt }, expected)).toBeNull();
    expect(descriptionMismatch({ format: 2, folder: "cms", takenAt: new Date(T + 999).toISOString() }, expected)).toBeNull();
    expect(descriptionMismatch({ format: 2, folder: "shop", takenAt }, expected)).toBe("the archive is a snapshot of another site than the one being restored");
    expect(descriptionMismatch({ format: 2, takenAt }, expected)).toBe("the archive is a snapshot of another site than the one being restored");
    expect(descriptionMismatch({ format: 2, folder: "cms", takenAt: new Date(T + 1000).toISOString() }, expected)).toBe("the archive was taken at another time than its name says");
    expect(descriptionMismatch({ format: 2, folder: "cms" }, expected)).toBe("the archive was taken at another time than its name says");
  });

  test("format 1, written before the check, and an archive made by hand, are not judged", () => {
    expect(descriptionMismatch({ format: 1, takenAt }, expected)).toBeNull();
    expect(descriptionMismatch({ files: 3 }, expected)).toBeNull();
  });
});

describe("what an interrupted restore left", () => {
  const none = { data: true, incoming: false, previous: false, failed: false };

  test("nothing: nothing to do", () => {
    expect(recoveryPlan(none)).toEqual({ kind: "clean", steps: [], note: null });
  });

  test("the states whose meaning is certain are repaired", () => {
    expect(recoveryPlan({ ...none, incoming: true }).kind).toBe("clean");
    expect(recoveryPlan({ data: false, incoming: true, previous: true, failed: false })).toMatchObject({
      kind: "clean",
      steps: [{ rename: [".restore-previous", "data"] }, { remove: ".restore-incoming" }],
    });
    expect(recoveryPlan({ data: false, incoming: false, previous: true, failed: true })).toMatchObject({
      kind: "clean",
      steps: [{ rename: [".restore-previous", "data"] }, { remove: ".restore-failed" }],
    });
    expect(recoveryPlan({ ...none, failed: true })).toMatchObject({ kind: "clean", steps: [{ remove: ".restore-failed" }] });
  });

  test("the new data in place beside the old one is a human's decision", () => {
    expect(recoveryPlan({ ...none, previous: true })).toEqual({ kind: "refuse", reason: INTERRUPTED_REASON });
    expect(recoveryPlan({ data: true, incoming: true, previous: true, failed: true }).kind).toBe("refuse");
    expect(recoveryPlan({ data: false, incoming: false, previous: true, failed: false }).kind).toBe("refuse");
  });
});

describe("the lock shared by a run and a restore", () => {
  test("one holder at a time, and only the holder releases it", () => {
    const run = join(FOLDER, "lock-1");
    mkdirSync(run);
    const first = takeLock(run, "run");
    expect(first.ok).toBe(true);
    const second = takeLock(run, "restore");
    expect(second).toEqual({ ok: false, holder: { who: "run", pid: process.pid, since: expect.any(Number) } });
    if (first.ok) first.release();
    expect(existsSync(join(run, LOCK_NAME))).toBe(false);
    expect(takeLock(run, "restore").ok).toBe(true);
  });

  test("a holder whose process is dead is taken over at once", () => {
    const run = join(FOLDER, "lock-2");
    mkdirSync(join(run, LOCK_NAME), { recursive: true });
    writeFileSync(join(run, LOCK_NAME, HOLDER_NAME), "run 999999 1\n");
    const taken = takeLock(run, "restore", (pid) => pid !== 999999);
    expect(taken.ok).toBe(true);
  });

  test("a stale holder another taker replaced in the meantime is left to that taker", () => {
    const run = join(FOLDER, "lock-race");
    mkdirSync(join(run, LOCK_NAME), { recursive: true });
    writeFileSync(join(run, LOCK_NAME, HOLDER_NAME), "run 999999 1\n");
    let rival: ReturnType<typeof takeLock> | null = null;
    // Between this taker's judgement and its rename, a rival takes the dead
    // holder's lock over and holds it.
    const alive = (pid: number) => {
      if (pid === 999999 && rival === null) rival = takeLock(run, "restore", () => false);
      return pid !== 999999;
    };
    const taken = takeLock(run, "run", alive);
    expect(rival!.ok).toBe(true);
    expect(taken.ok).toBe(false);
    expect(readFileSync(join(run, LOCK_NAME, HOLDER_NAME), "utf8")).toStartWith("restore ");
  });

  test("a holder that cannot be read is respected for a minute: it may be writing it", () => {
    const run = join(FOLDER, "lock-3");
    mkdirSync(join(run, LOCK_NAME), { recursive: true });
    expect(takeLock(run, "run").ok).toBe(false);
    expect(takeLock(run, "run", () => true, () => Date.now() + 120_000).ok).toBe(true);
  });
});

describe("the projects as a run reads them", () => {
  const sites = join(FOLDER, "projects-sites");
  const passwd = join(FOLDER, "projects-passwd");
  mkdirSync(join(sites, "cms", "data"), { recursive: true });
  writeFileSync(join(sites, "cms", "data", "app.db"), "x");
  writeFileSync(join(sites, "cms", "sitesolide.json"), JSON.stringify({ slug: "cms", start: "bun run server.ts", port: 3040 }));
  mkdirSync(join(sites, "notes", "public"), { recursive: true });
  writeFileSync(join(sites, "notes", "sitesolide.json"), JSON.stringify({ slug: "notes", publicDir: "public" }));
  mkdirSync(join(sites, "orphan", "data"), { recursive: true });
  writeFileSync(join(sites, "orphan", "data", "x"), "x");
  mkdirSync(join(sites, "Not-A-Site"));
  writeFileSync(passwd, "site-cms:x:1042:1042::/nonexistent:/usr/sbin/nologin\n");

  test("a static site has neither data nor account, and is left out, not failed", () => {
    expect(readProject(sites, "notes", passwd, true)).toMatchObject({ excluded: "no data folder", project: { folder: "notes", owner: null } });
  });

  test("a project with data needs its account, and gets its ids", () => {
    expect(readProject(sites, "cms", passwd, true)).toMatchObject({ excluded: null, project: { account: "site-cms", owner: { uid: 1042, gid: 1042 } } });
    expect(readProject(sites, "orphan", passwd, true)).toEqual({ folder: "orphan", error: "account site-orphan does not exist" });
  });

  test("a folder that is not a site is not listed", () => {
    expect(projectFolders(sites)).toEqual(["cms", "notes", "orphan"]);
  });
});

describe("the component's database", () => {
  test("carries the repository's settings, read back from the connection", () => {
    const db = openDatabase(join(FOLDER, "backup.db"));
    const read = (name: string) => Object.values(db.query(`PRAGMA ${name}`).get() as Record<string, unknown>)[0];
    expect(read("busy_timeout")).toBe(10000);
    expect(read("journal_mode")).toBe("wal");
    expect(read("journal_size_limit")).toBe(67108864);
    expect(read("synchronous")).toBe(1);
    expect(read("foreign_keys")).toBe(1);
    expect(read("temp_store")).toBe(2);
    expect(read("cache_size")).toBe(-16000);
    expect(PRAGMAS[0]).toBe("busy_timeout = 10000");
    db.close();
  });

  test("the audit is the shared shape, and a reader neither creates nor writes", () => {
    expect(openForReading(join(FOLDER, "absent.db"))).toBeNull();
    expect(existsSync(join(FOLDER, "absent.db"))).toBe(false);
    const db = openDatabase(join(FOLDER, "audit.db"));
    const columns = (db.query("PRAGMA table_info(audit)").all() as { name: string; type: string; notnull: number }[]).map((c) => [c.name, c.type, c.notnull]);
    expect(columns).toEqual([
      ["id", "INTEGER", 0],
      ["at", "TEXT", 1],
      ["actor", "TEXT", 1],
      ["action", "TEXT", 1],
      ["target", "TEXT", 0],
      ["detail", "TEXT", 0],
    ]);
    recordAudit(db, { actor: "system", action: "backup.run", target: null, detail: { ok: true } }, T);
    recordAudit(db, { actor: "owner", action: "backup.restore", target: "cms", detail: { result: "ok" } }, T + 1);
    recordAudit(db, { actor: "owner", action: "backup.restore", target: "shop", detail: null }, T + 2);
    db.close();
    const reader = openForReading(join(FOLDER, "audit.db"))!;
    expect(readAudit(reader, "cms", 10).map((entry) => [entry.action, entry.target])).toEqual([
      ["backup.restore", "cms"],
      ["backup.run", null],
    ]);
    expect(readAudit(reader, null, 10)[0]).toEqual({ id: 3, at: "2026-10-04T13:00:00.002Z", actor: "owner", action: "backup.restore", target: "shop", detail: null });
    expect(() => reader.run("DELETE FROM audit")).toThrow();
    reader.close();
  });
});

describe("a child, run as the project", () => {
  const job: Job = {
    mode: "copy",
    folder: "cms",
    account: "site-cms",
    uid: 1042,
    args: ["/srv/sites/cms/data", "/var/cache/sitesolide-backup/cms"],
    readWrite: ["/srv/sites/cms/data"],
    bind: ["/srv/sites/cms/data"],
    cacheDirectory: "sitesolide-backup/cms",
    stdin: null,
    stdout: "pipe",
    timeoutMs: 1_800_000,
  };
  const config = { isolation: "systemd" as const, systemdRun: "/usr/bin/systemd-run", bun: "/usr/local/bin/bun", script: "/usr/local/lib/sitesolide/backup.js", offsiteFile: "/etc/sitesolide/dashboard-backup.env" };

  test("goes through systemd-run, as the project's account, its pipes handed over", () => {
    const command = childCommand(job, config, "a1b2c3d4");
    expect(command.slice(0, 11)).toEqual([
      "/usr/bin/systemd-run",
      "--quiet",
      "--wait",
      "--pipe",
      "--collect",
      "--service-type=exec",
      "--unit=sitesolide-backup-copy-cms-a1b2c3d4.service",
      "--description=Backup copy of cms",
      "--uid=site-cms",
      "--gid=site-cms",
      "--nice=10",
    ]);
    expect(command).toContain("--setenv=BACKUP_EXPECTED_UID=1042");
    expect(command.slice(-5)).toEqual(["/usr/local/bin/bun", "/usr/local/lib/sitesolide/backup.js", "copy", "/srv/sites/cms/data", "/var/cache/sitesolide-backup/cms"]);
    expect(command[command.indexOf("--") - 1]).toBe("CacheDirectoryMode=0700");
    expect(unitName({ mode: "extract", folder: "test-zone.invalid" }, "00ff00ff")).toBe("sitesolide-backup-extract-test-zone.invalid-00ff00ff.service");
  });

  test("with no isolation, the same mode as a plain child, for the workstation", () => {
    expect(childCommand(job, { ...config, isolation: "none" })).toEqual(["/usr/local/bin/bun", "/usr/local/lib/sitesolide/backup.js", "copy", ...job.args]);
  });

  test("is confined at least like the project's own service, and cut from the network", () => {
    // Every directive of the generated unit that applies to a process with no
    // port and no secret, found again in the child's.
    const unit = generateUnit({ slug: "cms", start: "bun run server.ts", port: 3040 }, { slug: "cms", zone: "test-zone.invalid", contact: "" });
    const wanted = unit
      .split("\n")
      .filter((line) => /^(NoNewPrivileges|PrivateTmp|PrivateDevices|ProtectSystem|ProtectHome|ReadWritePaths|TemporaryFileSystem|BindPaths|ProtectKernelTunables|ProtectKernelModules|ProtectControlGroups|RestrictNamespaces|RestrictSUIDSGID|RestrictRealtime|LockPersonality|UMask|IPAddressDeny)=/.test(line))
      .map((line) => line.replace(/^(\w+)=true$/, "$1=yes"));
    const properties = confinement(job);
    for (const line of wanted) expect(properties).toContain(line);
    expect(properties).toContain("IPAddressDeny=any");
    expect(properties).not.toContain("IPAddressAllow=127.0.0.1 ::1");
    expect(properties).toContain("InaccessiblePaths=-/etc/sitesolide");
    expect(properties).toContain("InaccessiblePaths=-/var/backups");
    expect(properties).toContain("RuntimeMaxSec=1800");
  });

  test("the machine's own state: read by a dynamic user through one capability, its folders bound read-only, still cut from the network", () => {
    const project = machineProject(configFrom({ BACKUP_ISOLATION: "systemd", SITESOLIDE_ZONE: "test-zone.invalid" }, { bun: "/usr/local/bin/bun", script: "/usr/local/lib/sitesolide/backup.js" }))!;
    const machine: Job = { ...job, folder: "machine", account: null, uid: null, args: ["/srv/machine"], readWrite: [], bind: [], cacheDirectory: "sitesolide-backup/machine", bindReadOnly: machineBinds(project), readAll: true };
    const properties = confinement(machine);
    // Not root: uid 0 without capabilities still signals root's processes and asks PID 1 for units.
    for (const line of ["DynamicUser=yes", "AmbientCapabilities=CAP_DAC_READ_SEARCH", "CapabilityBoundingSet=CAP_DAC_READ_SEARCH"]) expect(properties).toContain(line);
    expect(properties.filter((line) => line.startsWith("BindReadOnlyPaths="))).toEqual([
      "BindReadOnlyPaths=-/etc/sitesolide:/srv/machine/etc/sitesolide",
      "BindReadOnlyPaths=-/var/lib/sitesolide-steward:/srv/machine/var/lib/sitesolide-steward",
      "BindReadOnlyPaths=-/etc/caddy:/srv/machine/etc/caddy",
    ]);
    // Bound, not hidden: an inaccessible source would leave the binds empty.
    expect(properties.filter((line) => line.startsWith("InaccessiblePaths="))).toEqual(["InaccessiblePaths=-/var/backups"]);
    expect(properties.some((line) => /^(ReadWritePaths|BindPaths)=/.test(line))).toBe(false);
    for (const line of ["TemporaryFileSystem=/srv:ro", "ProtectSystem=strict", "NoNewPrivileges=yes", "IPAddressDeny=any"]) expect(properties).toContain(line);
    const command = childCommand(machine, config, "a1b2c3d4");
    expect(command.some((arg) => arg.startsWith("--uid=") || arg.startsWith("--setenv=BACKUP_EXPECTED_UID="))).toBe(false);
    // A project's copy keeps no capability at all, under its own account.
    expect(confinement(job).some((line) => /^(CapabilityBoundingSet|AmbientCapabilities|DynamicUser)=/.test(line))).toBe(false);
  });

  test("reports one JSON line, and the rest is kept as the tail of a failure", () => {
    expect(readReport('noise\n{"event":"summary","files":3}\n')).toEqual({ summary: { event: "summary", files: 3 }, error: null, path: null, code: null, detail: null, tail: "noise" });
    expect(readReport('{"event":"error","message":"a folder of the data cannot be read (permission denied)","path":"private"}')).toEqual({
      summary: null,
      error: "a folder of the data cannot be read (permission denied)",
      path: "private",
      code: null,
      detail: null,
      tail: "",
    });
    expect(readReport('{"event":"error","message":"a database could not be copied (SQLITE_CORRUPT)","code":"database","detail":"x"}')).toMatchObject({ code: "database", detail: "x" });
    expect(readReport('{"event":"error","message":"m","code":"Not A Code; rm"}').code).toBeNull();
    expect(readReport("Failed to start transient service unit: Unit already exists.").tail).toContain("Unit already exists");
  });
});
