import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A unit that starts a service must hand it every setting that service refuses
 * to start without.
 *
 * Nothing said so until now, and two units were short of one. The collector
 * read the zone as `SITESOLIDE_ZONE ?? "<the author's zone>"` and its unit
 * passed no variable at all, so that literal was not a fallback but the value
 * production ran on. The gatekeeper's two units never carried the zone either, and the
 * gatekeeper throws without it. Neither shows up in a test that runs the code
 * with an environment of its own making: only the unit file says what the
 * machine will really hand over.
 *
 * Read from the source rather than declared here: a list to keep up to date is
 * a list that goes stale, and this one would go stale exactly when a new
 * setting is added, which is when it is needed.
 */
const REPO_ROOT = join(import.meta.dir, "..", "..");

/**
 * Each unit, and the entry point its ExecStart runs once deployed. A unit
 * installed under several names is one source, `*.service.in`, and a variant:
 * what infra/render-unit.sh prints for it is what the machine carries.
 */
const UNITS: ReadonlyArray<readonly [unit: string, entryPoint: string, variant?: string]> = [
  ["infra/gatekeeper/sitesolide-gatekeeper@.service.in", "dashboard/src/gatekeeper/main.ts", "on"],
  ["infra/gatekeeper/sitesolide-gatekeeper@.service.in", "dashboard/src/gatekeeper/main.ts", "off"],
  ["infra/gatekeeper/sitesolide-gatekeeper@.service.in", "dashboard/src/gatekeeper/main.ts", "code"],
  ["infra/gatekeeper/sitesolide-gatekeeper@.service.in", "dashboard/src/gatekeeper/main.ts", "renew"],
  ["infra/collector/sitesolide-collector.service", "dashboard/collector.ts"],
  ["infra/steward/sitesolide-steward.service", "dashboard/steward.ts"],
  ["infra/installer/sitesolide-installer@.service", "dashboard/src/installer/main.ts"],
  ["infra/installer/sitesolide-rename-lifecycle@.service.in", "dashboard/src/installer/main.ts", "rename"],
  ["infra/installer/sitesolide-rename-lifecycle@.service.in", "dashboard/src/installer/main.ts", "lifecycle"],
  ["api/deploy/sitesolide-api.service", "api/src/config.ts"],
  ["infra/monitor/sitesolide-monitor.service", "monitor/src/config.ts"],
  ["infra/egress/sitesolide-egress.service", "egress/src/config.ts"],
  ["infra/backup/sitesolide-backup.service", "dashboard/src/backup/config.ts"],
  ["infra/backup/sitesolide-restore@.service", "dashboard/src/backup/config.ts"],
];

/**
 * The variables a source reads with no usable default: `env.X` bare, or with a
 * `?? ""` that the next line turns into a refusal. A default that names a
 * path or a port is the opposite case, the unit has nothing to say about it.
 */
function requiredVariables(source: string): Set<string> {
  const required = new Set<string>();
  for (const line of source.split("\n")) {
    for (const match of line.matchAll(/(?:process\.)?env\.([A-Z][A-Z0-9_]*)/g)) {
      const name = match[1]!;
      const after = line.slice(match.index + match[0].length);
      const fallback = after.match(/^\s*\?\?\s*(.+?)(?:[,;)]|$)/);
      if (fallback !== null && !/^(""|''|`\s*`)$/.test(fallback[1]!.trim())) continue;
      // Tested against undefined or the empty string, then given a value of
      // its own: optional, the unit has nothing to hand over.
      if (/===\s*(undefined|""|'')/.test(line) && /\?/.test(line)) continue;
      // No `??` at all, or one falling back on the empty string that the next
      // line turns into a refusal: the value has to come from outside.
      required.add(name);
    }
  }
  return required;
}

/** What the unit hands over: its own `Environment=`, plus any `EnvironmentFile=`. */
function providedVariables(unit: string): { names: Set<string>; files: string[] } {
  const names = new Set<string>();
  const files: string[] = [];
  for (const line of unit.split("\n")) {
    const direct = line.match(/^Environment=([A-Z][A-Z0-9_]*)=/);
    if (direct !== null) names.add(direct[1]!);
    const file = line.match(/^EnvironmentFile=-?(.+)$/);
    if (file !== null) files.push(file[1]!.trim());
  }
  return { names, files };
}

/**
 * The settings `/etc/caddy/sitesolide.env` carries. It is written on the
 * machine, not committed, so its content is read from the script that writes
 * it: that script is the only thing that decides what is in there.
 */
function zoneEnvFileVariables(): Set<string> {
  const script = readFileSync(join(REPO_ROOT, "bin", "deploy-caddy.sh"), "utf8");
  const names = new Set<string>();
  for (const match of script.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)) names.add(match[1]!);
  // The heredoc that lands in the file writes them interpolated, so pick up
  // the assignments made to the shell too.
  for (const match of script.matchAll(/\b(SITESOLIDE_[A-Z0-9_]+)=/g)) names.add(match[1]!);
  return names;
}

/**
 * The settings `/etc/sitesolide-installer.env` carries, read from the script
 * that writes it, bin/deploy-installer.sh, for the same reason.
 */
function installerEnvFileVariables(): Set<string> {
  const script = readFileSync(join(REPO_ROOT, "bin", "deploy-installer.sh"), "utf8");
  return new Set([...script.matchAll(/printf '([A-Z][A-Z0-9_]*)=%s/g)].map((match) => match[1]!));
}

/** The unit as it is installed: the file itself, or its variant of a source written once. */
function installedUnit(unitFile: string, variant: string | undefined): string {
  if (variant === undefined) return readFileSync(unitFile, "utf8");
  const run = Bun.spawnSync(["bash", join(REPO_ROOT, "infra", "render-unit.sh"), unitFile, variant], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`infra/render-unit.sh refused ${variant} of ${unitFile}: ${run.stderr.toString()}`);
  return run.stdout.toString();
}

/** What systemd puts in every service's environment itself: no unit hands it over. */
const SET_BY_SYSTEMD = new Set(["INVOCATION_ID"]);

describe("a unit hands over what its service demands", () => {
  const zoneEnvFile = zoneEnvFileVariables();
  const installerEnvFile = installerEnvFileVariables();

  for (const [unitPath, entryPath, variant] of UNITS) {
    test(`${unitPath}${variant === undefined ? "" : `, ${variant},`} starts ${entryPath}`, () => {
      const unitFile = join(REPO_ROOT, unitPath);
      const entryFile = join(REPO_ROOT, entryPath);
      expect(existsSync(unitFile)).toBe(true);
      expect(existsSync(entryFile)).toBe(true);

      const required = requiredVariables(readFileSync(entryFile, "utf8"));
      const { names, files } = providedVariables(installedUnit(unitFile, variant));

      const missing = [...required].filter((name) => {
        if (names.has(name) || SET_BY_SYSTEMD.has(name)) return false;
        // A variable of the zone file counts as handed over as soon as the
        // unit loads that file.
        if (files.includes("/etc/caddy/sitesolide.env") && zoneEnvFile.has(name)) return false;
        if (files.includes("/etc/sitesolide-installer.env") && installerEnvFile.has(name)) return false;
        return true;
      });

      expect({ unit: unitPath, missing }).toEqual({ unit: unitPath, missing: [] });
    });
  }

  test("the table names every unit of the repository", async () => {
    // Added a unit and not its line here, and the check above would simply not
    // run on it, which is the failure mode this whole file exists against.
    const listed = new Set(UNITS.map(([unit]) => unit));
    const found: string[] = [];
    for await (const path of new Bun.Glob("**/*.{service,service.in}").scan({ cwd: REPO_ROOT })) {
      if (path.includes("node_modules") || path.startsWith(".claude/")) continue;
      found.push(path);
    }
    // The loopback unit runs nft with a file, no service of ours and no
    // setting to hand over.
    // The steward's relay to the portal runs systemd's own proxy, configured on
    // its command line: no service of ours either.
    const exempt = new Set([
      "infra/loopback/sitesolide-loopback.service",
      "infra/steward/sitesolide-portal-relay.service",
    ]);
    expect(found.filter((path) => !listed.has(path) && !exempt.has(path))).toEqual([]);
    expect(found.length).toBeGreaterThan(0);
    // And every variant a source carries: one left out would not be checked either.
    for (const source of found.filter((path) => path.endsWith(".in"))) {
      const carried = new Set([...readFileSync(join(REPO_ROOT, source), "utf8").matchAll(/^([a-z]+)\| /gm)].map((match) => match[1]!));
      const checked = UNITS.filter(([unit]) => unit === source).map(([, , variant]) => variant);
      expect({ source, checked: checked.sort() }).toEqual({ source, checked: [...carried].sort() });
    }
  });
});

test("the steward receives the zone, which names the landing's directory", () => {
  // Read in dashboard/src/config.ts rather than in steward.ts, so the table
  // above does not see it: without it, the landing's folder is no site to the
  // steward, and its files never showed in the dashboard.
  const unit = readFileSync(join(REPO_ROOT, "infra", "steward", "sitesolide-steward.service"), "utf8");
  expect(providedVariables(unit).files).toContain("/etc/caddy/sitesolide.env");
  const config = readFileSync(join(REPO_ROOT, "dashboard", "src", "config.ts"), "utf8");
  expect(config).toContain("process.env.SITESOLIDE_ZONE");
});

