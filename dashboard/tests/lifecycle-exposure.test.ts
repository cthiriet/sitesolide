/**
 * The zone's wildcard serves /srv/sites/<slug>/public to anyone as soon as no
 * /etc/caddy/sites/<slug>.caddy exists (bin/tests/remove-wildcard.test.ts, in
 * a real Caddy). A removal from the dashboard reloads Caddy without the block
 * before it deletes the folder: it may not leave a restricted site's public/ where the wildcard
 * serves it, even for the seconds in between.
 */
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fragmentIsProtected } from "../borrowed/portal";
import { readManifest } from "../borrowed/manifest";
import { runLifecycle } from "../src/installer/lifecycle";
import { file, hostOf, stageBundle, ZONE } from "./installer-bench";
import { runPipeline } from "../src/installer/pipeline";
import { APP, createBench, DEPLOYMENT, NOW, PUBLIC, lifecycleHost } from "./lifecycle-bench";

test("a removal sets a restricted app's public/ aside before the reload that drops its door", async () => {
  const b = createBench();
  stageBundle(b, DEPLOYMENT, [file("app/server.ts", "Bun.serve({})"), file("public/index.html", "<h1>restricted</h1>")]);
  const deployed = await runPipeline(hostOf(b), { deployment: DEPLOYMENT, slug: "oldsite", requestedAt: NOW, token: { id: "aaaaaaaaaaaa", email: "" }, scope: PUBLIC, creating: true, manifest: JSON.stringify({ ...APP, portal: true }) }, { zone: ZONE, runFolder: b.run });
  expect(deployed.ok).toBe(true);
  b.events.length = 0;
  expect(readManifest(readFileSync(join(b.sites, "oldsite", "sitesolide.json"), "utf8")).manifest!.portal).toBe(true);
  expect(fragmentIsProtected(readFileSync(join(b.blocks, "oldsite.caddy"), "utf8"))).toBe(true);
  const host = lifecycleHost(b);
  const seen: string[] = [];
  const reload = host.machine.reloadCaddy;
  host.machine.reloadCaddy = async (ms) => {
    const answer = await reload(ms);
    seen.push(`reload: block in service ${existsSync(join(b.blocks, "oldsite.caddy"))}, public/index.html on disk ${existsSync(join(b.sites, "oldsite", "public", "index.html"))}`);
    return answer;
  };
  const probe = host.machine.probe;
  let probesAfterReload = 0;
  host.machine.probe = async (...args) => {
    if (seen.length > 0) probesAfterReload++;
    return probe(...args);
  };
  const outcome = await runLifecycle(host, { slug: "oldsite", action: "remove", requestedAt: Date.now(), actor: "owner" }, { zone: ZONE });
  expect(outcome).toEqual({ ok: true });
  expect(seen[0]).toBe("reload: block in service false, public/index.html on disk false");
  expect(existsSync(join(b.sites, "oldsite"))).toBe(false);
});
