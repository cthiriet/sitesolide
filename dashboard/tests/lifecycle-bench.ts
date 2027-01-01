/**
 * The bench of the runs that change a project as a whole, turning it off, on,
 * removing it: the installer's bench, a project deployed on it for real by
 * the pipeline.
 */
import { afterEach, expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { InstallRequest, Scope } from "../src/control/protocol";
import { runPipeline } from "../src/installer/pipeline";
import { createLifecycleHost } from "../src/installer/lifecycle-host";
import { commandsOf, createBench as newBench, file, hostOf, stageBundle, ZONE, type Bench, type BenchOptions } from "./installer-bench";

export const DEPLOYMENT = "0123456789abcdef01234567";
export const NOW = Date.now();
export const PUBLIC: Scope = { slugs: [], create: true, outbound: false, domain: true, public: true };
export const APP = { slug: "oldsite", port: 3035, start: "/usr/local/bin/bun run server.ts", publicDir: "public", secrets: ["STRIPE_SECRET_KEY"] };
export const FILES = [file("app/server.ts", "Bun.serve({})"), file("public/index.html", "<h1>oldsite</h1>")];

const benches: Bench[] = [];
afterEach(() => {
  for (const bench of benches.splice(0)) bench.cleanup();
});

/** The bench, cleaned up after the test. */
export function createBench(options: BenchOptions = {}): Bench {
  const bench = newBench(options);
  benches.push(bench);
  return bench;
}

export async function deploy(bench: Bench, manifest: object = APP): Promise<void> {
  stageBundle(bench, DEPLOYMENT, FILES);
  const request: InstallRequest = {
    deployment: DEPLOYMENT,
    slug: (manifest as { slug: string }).slug,
    requestedAt: NOW,
    token: { id: "aaaaaaaaaaaa", email: "ada@test-zone.invalid" },
    scope: PUBLIC,
    creating: true,
    manifest: JSON.stringify(manifest),
  };
  const outcome = await runPipeline(hostOf(bench), request, { zone: ZONE, runFolder: bench.run });
  expect(outcome.ok).toBe(true);
  bench.events.length = 0;
}

/** The bench's own /run/sitesolide-backup, laid as the units lay it. */
export function backupRunFolderOf(bench: Bench): string {
  const folder = join(bench.root, "run-backup");
  mkdirSync(folder, { recursive: true });
  return folder;
}

export function lifecycleHost(bench: Bench, options: { backupLockWaitMs?: number } = {}) {
  const installer = hostOf(bench);
  return createLifecycleHost({
    installer,
    sitesDir: bench.sites,
    secretsFolder: bench.secrets,
    storePreviousFolder: bench.previous,
    accountsFile: join(bench.root, "passwd"),
    domainTableFile: join(bench.root, "domaines.map"),
    systemctl: commandsOf(bench).systemctl,
    backupRunFolder: backupRunFolderOf(bench),
    backupLockStepMs: 10,
    ...options,
  });
}

