import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundle } from "../borrowed/bundle";
import { judgeLock, holderText } from "../src/gatekeeper/machine";
import { lockHeldMessage } from "../src/gatekeeper/transaction";
import { REQUEST_MAX_AGE_MS } from "../src/control/protocol";
import { readLaunch, readRequest } from "../src/installer/instance";
import { STABILITY_WINDOW_MS } from "../src/installer/pipeline";
import { main } from "../src/installer/main";
import { createHost, systemdRunArguments, type Commands, type ProjectRun } from "../src/installer/real";
import { STORE_PREVIOUS_ROOT, STORE_ROOT } from "../borrowed/store";

/**
 * The contract between the steward and the installer, the installer's unit
 * file, and the confinement it asks systemd for the project's account.
 */

const REPO = join(import.meta.dir, "..", "..");
const UNIT = readFileSync(join(REPO, "infra", "installer", "sitesolide-installer@.service"), "utf8");
const toClean: string[] = [];
afterEach(() => {
  for (const folder of toClean.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;
const REQUEST = {
  deployment: "0123456789abcdef01234567",
  slug: "shop",
  requestedAt: NOW,
  token: { id: "aaaaaaaaaaaa", email: "ada@test-zone.invalid" },
  scope: { slugs: [], create: true, outbound: false, domain: false, public: false },
  creating: true,
  manifest: "{}",
};

describe("the launch", () => {
  test("the slug from %n, and nothing else", () => {
    expect(readLaunch(["sitesolide-installer@shop.service"])).toEqual({ ok: true, slug: "shop" });
    for (const argv of [[], ["a", "b"], ["sitesolide-installer@.service"], ["sitesolide-installer@../x.service"], ["sitesolide-installer@Shop.service"], ["sitesolide-gatekeeper-on@shop.service"], ["sitesolide-installer@a.b.service"]]) {
      expect(readLaunch(argv).ok).toBe(false);
    }
  });
});

describe("the steward's request", () => {
  test("read for this slug, fresh", () => {
    expect(readRequest(JSON.stringify(REQUEST), "shop", NOW + 1000)).toEqual({ ok: true, request: REQUEST });
  });

  test("a replay, another slug, a missing field: nothing to do", () => {
    expect(readRequest(JSON.stringify(REQUEST), "shop", NOW + REQUEST_MAX_AGE_MS + 1)).toMatchObject({ ok: false, reason: expect.stringContaining("stale") });
    expect(readRequest(JSON.stringify(REQUEST), "cms", NOW)).toMatchObject({ ok: false });
    expect(readRequest(null, "shop", NOW)).toMatchObject({ ok: false });
    expect(readRequest("{", "shop", NOW)).toMatchObject({ ok: false });
    for (const key of ["deployment", "token", "scope", "creating", "manifest"]) {
      const { [key as keyof typeof REQUEST]: _dropped, ...partial } = REQUEST;
      expect(readRequest(JSON.stringify(partial), "shop", NOW).ok).toBe(false);
    }
    expect(readRequest(JSON.stringify({ ...REQUEST, scope: { ...REQUEST.scope, public: "yes" } }), "shop", NOW).ok).toBe(false);
  });

  test("main writes no result for a request it refuses: the real deployment keeps its own", async () => {
    const root = mkdtempSync(join(tmpdir(), "installer-main-"));
    toClean.push(root);
    mkdirSync(join(root, "state", "installs"), { recursive: true });
    mkdirSync(join(root, "results"));
    writeFileSync(join(root, "state", "installs", "shop.json"), JSON.stringify({ ...REQUEST, requestedAt: Date.now() - REQUEST_MAX_AGE_MS - 60_000 }));
    const code = await main(["sitesolide-installer@shop.service"], { SITESOLIDE_ZONE: "test-zone.invalid", STEWARD_STATE: join(root, "state"), INSTALLER_FOLDER: join(root, "results") });
    expect(code).toBe(0);
    expect(() => readFileSync(join(root, "results", `${REQUEST.deployment}.json`))).toThrow();
    expect(await main(["nonsense"], {})).toBe(2);
    expect(await main(["sitesolide-installer@shop.service"], {})).toBe(2);
  });
});

describe("--extract, the reader the project's account runs", () => {
  test("the built entry reads the archive on standard input and says so in one line of JSON", async () => {
    const root = mkdtempSync(join(tmpdir(), "installer-extract-"));
    toClean.push(root);
    const process = Bun.spawn([globalThis.process.execPath, join(REPO, "dashboard", "installer.ts"), "--extract", root], {
      stdin: bundle([{ kind: "file", path: "public/index.html", mtime: 1, executable: false, content: new TextEncoder().encode("hi") }]),
      stdout: "pipe",
    });
    expect(JSON.parse(await process.stdout.text())).toEqual({ ok: true, summary: { files: 1, directories: 1, bytes: 2 } });
    expect(await process.exited).toBe(0);
    expect(readFileSync(join(root, "public", "index.html"), "utf8")).toBe("hi");
  });
});

describe("the confinement asked of systemd-run", () => {
  const run = {
    slug: "shop",
    purpose: "extract" as const,
    command: ["/usr/local/bin/bun", "/usr/local/lib/sitesolide/installer.js", "--extract", "/srv/sites/shop/.incoming"],
    stdin: 3,
    binds: [{ source: "/srv/sites/shop/.incoming", target: "/srv/sites/shop/.incoming" }],
    workingDirectory: null,
    network: "none" as const,
    timeoutS: 300,
    memory: "256M",
  };

  test("the project's account, /srv hidden but the staging directory, no network for the extraction", () => {
    const line = systemdRunArguments(run).join(" ");
    for (const expected of [
      "-p User=site-shop",
      "-p Group=site-shop",
      "-p NoNewPrivileges=yes",
      "-p ProtectSystem=strict",
      "-p TemporaryFileSystem=/srv:ro",
      "-p BindPaths=/srv/sites/shop/.incoming:/srv/sites/shop/.incoming",
      "-p InaccessiblePaths=-/etc/sitesolide",
      "-p PrivateNetwork=yes",
      "-p MemoryMax=256M",
      "-p RuntimeMaxSec=300",
      "--wait --pipe",
    ]) {
      expect(line).toContain(expected);
    }
    expect(line.endsWith("/usr/local/bin/bun /usr/local/lib/sitesolide/installer.js --extract /srv/sites/shop/.incoming")).toBe(true);
  });

  test("install: the network, never the loopback, the staged app/ at its final path, writable", () => {
    const line = systemdRunArguments({ ...run, purpose: "install", network: "public", binds: [{ source: "/srv/sites/shop/.incoming/app", target: "/srv/sites/shop/app" }], workingDirectory: "/srv/sites/shop/app", command: ["/bin/sh", "-s"] }).join(" ");
    expect(line).toContain("-p IPAddressDeny=localhost -p IPAddressDeny=link-local -p IPAddressDeny=multicast -p IPAddressDeny=0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 172.16.0.0/12 192.168.0.0/16 fc00::/7");
    expect(line).toContain("-p IPAddressAllow=127.0.0.53");
    expect(line).not.toContain("PrivateNetwork");
    expect(line).toContain("-p BindPaths=/srv/sites/shop/.incoming/app:/srv/sites/shop/app -p ReadWritePaths=/srv/sites/shop/app");
    expect(line).toContain("-p WorkingDirectory=/srv/sites/shop/app");
  });

  /** A real host whose systemd-run is `asProject`, over a throwaway tree. */
  function installHost(root: string, asProject: (run: ProjectRun) => Promise<{ code: number; output: string }>, extra: { resolvConf?: string; log?: (line: string) => void; now?: () => number } = {}) {
    return createHost({
      sitesDir: root,
      unitsFolder: root,
      secretsFolder: root,
      spoolFolder: root,
      accountsFile: join(root, "passwd"),
      projectPortsFile: join(root, "nft"),
      deployAccount: null,
      dashboardAccount: null,
      extractor: [],
      machine: {} as never,
      commands: { asProject } as never,
      log: extra.log ?? (() => {}),
      resolvConf: extra.resolvConf ?? join(root, "resolv.conf"),
      ...(extra.now === undefined ? {} : { now: extra.now }),
    });
  }

  test("through the proxy, the registries' marker is there for the install alone, root's deadline in it", async () => {
    const root = mkdtempSync(join(tmpdir(), "installer-install-"));
    toClean.push(root);
    mkdirSync(join(root, "shop", ".incoming"), { recursive: true });
    const marker = join(root, "shop", ".installing");
    const seen: { network: string; marker: string | null }[] = [];
    const host = installHost(
      root,
      async (requested) => {
        seen.push({ network: requested.network, marker: existsSync(marker) ? readFileSync(marker, "utf8") : null });
        return { code: 3, output: "failed" };
      },
      { now: () => 1_800_000_000_000 },
    );
    expect((await host.install("shop", join(root, "shop", ".incoming"), "bun install", "proxy")).code).toBe(3);
    expect(seen).toEqual([{ network: "proxy", marker: `${JSON.stringify({ until: 1_800_000_000_000 + 960_000 })}\n` }]);
    expect(statSync(join(root, "shop")).isDirectory()).toBe(true);
    // Taken away whatever the install's outcome.
    expect(existsSync(marker)).toBe(false);

    seen.length = 0;
    await host.install("shop", join(root, "shop", ".incoming"), "bun install", "public");
    expect(seen).toEqual([{ network: "public", marker: null }]);
  });

  test("with the outside network, a resolver the deny lines cut off is said before the install", async () => {
    const root = mkdtempSync(join(tmpdir(), "installer-install-"));
    toClean.push(root);
    mkdirSync(join(root, "shop", ".incoming"), { recursive: true });
    writeFileSync(join(root, "resolv.conf"), "nameserver 169.254.169.254\n");
    const logged: string[] = [];
    const host = installHost(root, async () => ({ code: 0, output: "" }), { log: (line) => logged.push(line) });
    await host.install("shop", join(root, "shop", ".incoming"), "bun install", "public");
    expect(logged.join("\n")).toContain("169.254.169.254, which an install cannot reach");
    logged.length = 0;
    writeFileSync(join(root, "resolv.conf"), "nameserver 127.0.0.53\n");
    await host.install("shop", join(root, "shop", ".incoming"), "bun install", "public");
    expect(logged).toEqual([]);
  });

  test("nothing expanded in the command line, and the manifest's command never in it", async () => {
    expect(systemdRunArguments(run)).toContain("--expand-environment=no");
    const seen: { command: string[]; stdin: unknown }[] = [];
    const root = mkdtempSync(join(tmpdir(), "installer-install-"));
    toClean.push(root);
    const host = createHost({
      sitesDir: root,
      unitsFolder: root,
      secretsFolder: root,
      spoolFolder: root,
      accountsFile: join(root, "passwd"),
      projectPortsFile: join(root, "nft"),
      deployAccount: null,
      dashboardAccount: null,
      extractor: [],
      machine: {} as never,
      commands: {
        asProject: async (requested: ProjectRun) => {
          seen.push({ command: requested.command, stdin: requested.stdin });
          return { code: 0, output: "" };
        },
      } as never,
      log: () => {},
    });
    mkdirSync(join(root, "shop", ".incoming"), { recursive: true });
    await host.install("shop", join(root, "shop", ".incoming"), "echo $HOME %n && bun install", "public");
    expect(seen[0]!.command).toEqual(["/bin/sh", "-s"]);
    expect(new TextDecoder().decode(seen[0]!.stdin as Uint8Array)).toBe("echo $HOME %n && bun install\n");
  });
});

describe("what the real host reads of systemd", () => {
  function hostWith(commands: Partial<Commands>, unitsFolder = "/nonexistent") {
    return createHost({
      sitesDir: unitsFolder,
      unitsFolder,
      secretsFolder: unitsFolder,
      spoolFolder: unitsFolder,
      accountsFile: join(unitsFolder, "passwd"),
      projectPortsFile: join(unitsFolder, "nft"),
      deployAccount: null,
      dashboardAccount: null,
      extractor: [],
      machine: {} as never,
      commands: commands as Commands,
      log: () => {},
    });
  }

  test("each schedule asked of systemd-analyze as one argument, the refused ones named, none when it cannot run", async () => {
    const asked: string[][] = [];
    const host = hostWith({
      systemdAnalyze: async (arguments_) => {
        asked.push(arguments_);
        return arguments_[1] === "every hour" ? { code: 1, output: "Failed to parse calendar specification" } : { code: 0, output: "" };
      },
    });
    expect(await host.refusedSchedules(["hourly", "every hour", "Mon..Fri 08:00"])).toEqual(["every hour"]);
    expect(asked).toEqual([["calendar", "hourly"], ["calendar", "every hour"], ["calendar", "Mon..Fri 08:00"]]);
    expect(await hostWith({ systemdAnalyze: async () => ({ code: 127, output: "cannot run" }) }).refusedSchedules(["hourly"])).toBeNull();
    expect(await hostWith({ systemdAnalyze: async () => ({ code: 137, output: "" }) }).refusedSchedules(["hourly"])).toBeNull();
    // What validate() refuses never reaches the command.
    await expect(hostWith({}).refusedSchedules(["hourly; reboot"])).rejects.toThrow("invalid schedule");
  });

  test("the standing of each unit, by its name, a timer's or a service's, with its exit status", async () => {
    const shown: string[][] = [];
    const host = hostWith({
      systemctl: async (arguments_) => {
        shown.push(arguments_);
        return {
          code: 0,
          output: "Id=shop.service\nActiveState=active\nSubState=running\nNRestarts=0\nExecMainStatus=0\n\nId=shop.jobs.service\nActiveState=activating\nSubState=auto-restart\nNRestarts=3\nExecMainStatus=243\n",
        };
      },
    });
    const standing = await host.standing(["shop", "shop.jobs"]);
    expect(shown[0]).toEqual(["show", "-p", "Id", "-p", "ActiveState", "-p", "SubState", "-p", "NRestarts", "-p", "ExecMainStatus", "shop", "shop.jobs.service"]);
    expect(standing?.get("shop.jobs")).toEqual({ active: "activating", sub: "auto-restart", restarts: 3, status: 243 });
    expect(standing?.get("shop")).toEqual({ active: "active", sub: "running", restarts: 0, status: 0 });
    // A systemd that does not say it: unknown, never a status made up.
    const silent = hostWith({ systemctl: async () => ({ code: 0, output: "Id=shop.service\nActiveState=active\nSubState=running\nNRestarts=0\n" }) });
    expect((await silent.standing(["shop"]))?.get("shop")).toEqual({ active: "active", sub: "running", restarts: 0, status: null });
    expect(await hostWith({ systemctl: async () => ({ code: 1, output: "" }) }).standing(["shop"])).toBeNull();
    // A unit systemd did not answer for is no answer at all.
    expect(await host.standing(["shop", "shop.other"])).toBeNull();
  });

  test("the generated units of a project, its timers by their own name, and only what the generator wrote hanging on the main one", async () => {
    const root = mkdtempSync(join(tmpdir(), "installer-units-"));
    toClean.push(root);
    const generated = (part: string) => `# Unit of project shop, generated by bin/sitesolide.ts from its\n[Unit]\nPartOf=${part}\n`;
    writeFileSync(join(root, "shop.service"), generated("x"));
    writeFileSync(join(root, "shop.jobs.service"), generated("shop.service"));
    writeFileSync(join(root, "shop.sync.service"), generated("shop.service"));
    writeFileSync(join(root, "shop.sync.timer"), generated("shop.service"));
    writeFileSync(join(root, "shop.hand.timer"), "[Unit]\nPartOf=shop.service\n");
    writeFileSync(join(root, "shop.other.timer"), generated("other.service"));
    writeFileSync(join(root, "shop.sync.socket"), generated("shop.service"));
    const host = hostWith({}, root);
    expect(await host.generatedUnits("shop")).toEqual(["shop.jobs", "shop.sync", "shop.sync.timer"]);
    expect(await host.readUnit("shop.sync.timer")).toBe(generated("shop.service"));
    expect(await host.readUnit("shop.jobs")).toBe(generated("shop.service"));
  });
});

describe("the unit template", () => {
  test("a oneshot, started by the steward alone, with its environment and its limits", () => {
    for (const line of [
      "Type=oneshot",
      "ExecStart=/usr/local/bin/bun /usr/local/lib/sitesolide/installer.js %n",
      "EnvironmentFile=/etc/caddy/sitesolide.env",
      "EnvironmentFile=/etc/sitesolide-installer.env",
      "RuntimeDirectory=sitesolide-installer",
      "RuntimeDirectoryMode=0700",
      "NoNewPrivileges=true",
      "ProtectSystem=strict",
      "ReadOnlyPaths=/etc/sitesolide",
      "IPAddressDeny=any",
      "IPAddressAllow=localhost",
    ]) {
      expect(UNIT.split("\n")).toContain(line);
    }
    const directives = UNIT.split("\n").filter((line) => !line.startsWith("#"));
    expect(directives).not.toContain("[Install]");
    expect(directives.join("\n")).not.toMatch(/caddy (stop|start)/);
  });

  test("the stores of secrets writable inside the read-only secrets, where the installer lays them, and nothing else of it", () => {
    const directives = UNIT.split("\n").filter((line) => !line.startsWith("#"));
    const writable = directives.filter((line) => line.startsWith("ReadWritePaths=")).flatMap((line) => line.slice("ReadWritePaths=".length).split(" "));
    expect(writable).toContain(`-${STORE_ROOT}`);
    expect(writable).toContain(`-${STORE_PREVIOUS_ROOT}`);
    expect(writable.filter((path) => path.replace(/^-/, "").startsWith("/etc/sitesolide"))).toEqual([`-${STORE_ROOT}`]);
    // Nested after the read-only secrets, as systemd reads them: the deeper path wins.
    expect(directives.indexOf("ReadOnlyPaths=/etc/sitesolide")).toBeLessThan(directives.findIndex((line) => line.includes(STORE_ROOT)));
    // bin/deploy-installer.sh lays the stores' root before the unit names it.
    const script = readFileSync(join(REPO, "bin", "deploy-installer.sh"), "utf8");
    expect(script).toContain(`STORE_ROOT="${STORE_ROOT}"`);
    expect(script).toContain("mkdir -p -m 700 $STORE_ROOT; chown root:root $STORE_ROOT; chmod 700 $STORE_ROOT");
  });

  test("every folder of /run a unit writes in is laid at boot, or its namespace fails after a reboot", () => {
    const folder = join(REPO, "infra", "installer");
    const laid = readFileSync(join(folder, "sitesolide-installer.tmpfiles.conf"), "utf8");
    const variants = readFileSync(join(folder, "sitesolide-rename-lifecycle@.service.in"), "utf8");
    for (const text of [UNIT, variants]) {
      const named = text
        .split("\n")
        .filter((line) => line.startsWith("ReadWritePaths="))
        .flatMap((line) => line.slice("ReadWritePaths=".length).split(" "))
        .filter((path) => path.startsWith("/run/"));
      expect(named).toContain("/run/sitesolide-gatekeeper");
      for (const path of named) expect(laid.split("\n")).toContain(`d ${path} 0755 root root -`);
    }
    // Laid by the script that places the units, at once and not only at the next boot.
    expect(readFileSync(join(REPO, "bin", "deploy-installer.sh"), "utf8")).toContain("sudo systemd-tmpfiles --create $TMPFILES_CONF");
  });

  test("its delay covers the steps it bounds: extraction, install, a Caddy step, and the services watched after their restart", () => {
    const minutes = Number(/^TimeoutStartSec=(\d+)min$/m.exec(UNIT)?.[1]);
    expect(minutes * 60).toBeGreaterThan(300 + 900 + 90 + STABILITY_WINDOW_MS / 1000);
  });
});

describe("Caddy's lock, held by an installer", () => {
  test("a dead installer's lock is taken over at once, as a dead gatekeeper's", () => {
    const now = 1_800_000_000_000;
    const text = holderText({ who: "installer", pid: 42, a: now - 1000 });
    expect(judgeLock(text, now - 1000, now, () => false)).toMatchObject({ kind: "stale", reason: "installer 42 is gone" });
    expect(judgeLock(text, now - 1000, now, () => true)).toMatchObject({ kind: "held" });
  });

  test("the gatekeeper says a deployment holds it, not the workstation", () => {
    expect(lockHeldMessage("installer", Date.UTC(2026, 9, 4, 14, 3, 12))).toBe("a deployment is being installed on the machine (since 14:03:12 UTC): try again in a moment");
  });
});

describe("a staged folder swapped for a link", () => {
  // The project's running service shares the account the extraction ran as,
  // and reaches the staging directory through /proc/<pid>/root: what root
  // binds, hands over and moves into place must be a directory, never a link
  // to another project's.
  function staged(): { root: string; staging: string; victim: string; host: ReturnType<typeof createHost>; ran: ProjectRun[] } {
    const root = mkdtempSync(join(tmpdir(), "installer-link-"));
    toClean.push(root);
    const staging = join(root, "shop", ".incoming");
    const victim = join(root, "other", "public");
    mkdirSync(staging, { recursive: true });
    mkdirSync(victim, { recursive: true });
    writeFileSync(join(victim, "private.html"), "kept");
    const ran: ProjectRun[] = [];
    const host = createHost({
      sitesDir: root,
      unitsFolder: root,
      secretsFolder: root,
      spoolFolder: root,
      accountsFile: join(root, "passwd"),
      projectPortsFile: join(root, "nft"),
      deployAccount: null,
      dashboardAccount: null,
      extractor: [],
      machine: {} as never,
      commands: {
        asProject: async (run: ProjectRun) => {
          ran.push(run);
          return { code: 0, output: "" };
        },
      } as never,
      log: () => {},
      resolvConf: join(root, "resolv.conf"),
    });
    return { root, staging, victim, host, ran };
  }

  test("place refuses it, and the name Caddy serves stays what it was", async () => {
    const { root, staging, victim, host } = staged();
    symlinkSync(victim, join(staging, "public"));
    await expect(host.place("shop", staging, ["public"])).rejects.toThrow("the staged public/ is not a plain directory");
    expect(existsSync(join(root, "shop", "public"))).toBe(false);
    expect(readFileSync(join(victim, "private.html"), "utf8")).toBe("kept");
  });

  test("install refuses it before anything is bound", async () => {
    const { staging, victim, host, ran } = staged();
    symlinkSync(victim, join(staging, "app"));
    await expect(host.install("shop", staging, "bun install", "public")).rejects.toThrow("the staged app/ is not a plain directory");
    expect(ran).toEqual([]);
  });

  test("a linked public/ holds no file to serve", async () => {
    const { staging, victim, host } = staged();
    symlinkSync(victim, join(staging, "public"));
    expect(await host.hasFiles(staging, "public")).toBe(false);
  });

  test("a real folder is placed, a link inside it kept as a link", async () => {
    const { root, staging, victim, host } = staged();
    mkdirSync(join(staging, "public"));
    writeFileSync(join(staging, "public", "index.html"), "new");
    symlinkSync(victim, join(staging, "public", "aside"));
    await host.place("shop", staging, ["public"]);
    expect(readFileSync(join(root, "shop", "public", "index.html"), "utf8")).toBe("new");
    expect(lstatSync(join(root, "shop", "public", "aside")).isSymbolicLink()).toBe(true);
  });
});

describe("the rename's and the lifecycle's units, one source", () => {
  const SOURCE = join(REPO, "infra", "installer", "sitesolide-rename-lifecycle@.service.in");
  /** The unit bin/deploy-installer.sh installs as `sitesolide-<mode>@.service`, its directives alone. */
  function directives(mode: string): string[] {
    const run = Bun.spawnSync(["bash", join(REPO, "infra", "render-unit.sh"), SOURCE, mode], { stdout: "pipe", stderr: "pipe" });
    expect({ mode, code: run.exitCode }).toEqual({ mode, code: 0 });
    const text = run.stdout.toString();
    expect(text).not.toMatch(/^[a-z]+\| /m);
    return text.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
  }

  test("each starts the installer in its own mode, and the walls are the same", () => {
    const rename = directives("rename");
    const lifecycle = directives("lifecycle");
    expect(rename).toHaveLength(lifecycle.length);
    expect(rename.map((line, i) => [line, lifecycle[i]!]).filter(([a, b]) => a !== b)).toEqual([
      ["Description=Rename of %i", "Description=Turning off, on or removing %i"],
      [
        "ExecStart=/usr/local/bin/bun /usr/local/lib/sitesolide/installer.js --rename %n",
        "ExecStart=/usr/local/bin/bun /usr/local/lib/sitesolide/installer.js --lifecycle %n",
      ],
    ]);
  });

  test("bin/deploy-installer.sh installs what the source renders for each", () => {
    const script = readFileSync(join(REPO, "bin", "deploy-installer.sh"), "utf8");
    expect(script).toContain('bash "$REPO_ROOT/infra/render-unit.sh" "$VARIANTS_SOURCE" rename > "$RENAME_SOURCE"');
    expect(script).toContain('bash "$REPO_ROOT/infra/render-unit.sh" "$VARIANTS_SOURCE" lifecycle > "$LIFECYCLE_SOURCE"');
  });
});
