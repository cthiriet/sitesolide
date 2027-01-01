/**
 * `disabled` is the machine's to write, when its owner turns the project off:
 * a token's deployment that carried it would leave the site serving while the
 * dashboard, refresh, the gatekeeper and Turn off all believed it off. And a
 * project's new name goes only to a token that may deploy it.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDisabledBlock } from "../borrowed/fragment";
import { readManifest } from "../borrowed/manifest";
import { fixedRefusal } from "../src/gatekeeper/rules";
import { runLifecycle } from "../src/installer/lifecycle";
import { finalManifest } from "../src/installer/pipeline";
import { ZONE } from "./installer-bench";
import { APP, createBench, deploy, PUBLIC, lifecycleHost } from "./lifecycle-bench";

test("finalManifest drops a token's disabled: true", () => {
  const out = finalManifest(
    { deployment: "0123456789abcdef01234567", slug: "oldsite", requestedAt: Date.now(), token: { id: "aaaaaaaaaaaa", email: null }, scope: PUBLIC, creating: true, manifest: JSON.stringify({ ...APP, disabled: true }) } as never,
    new Map(),
  );
  expect(out.manifest.disabled).toBeUndefined();
});

test("deployed with disabled: true by a token, the machine still reads the site as on, and its owner can turn it off", async () => {
  // The bench's probe answers the 503 of a site whose block in service is a disabled one.
  const b = createBench({
    probe: (host, _path, bench) => (isDisabledBlock(bench.served.get(host.slice(0, -(ZONE.length + 1))) ?? null) ? { code: 503, door: false, body: "" } : null),
  });
  await deploy(b, { ...APP, disabled: true });
  const manifest = readManifest(readFileSync(join(b.sites, "oldsite", "sitesolide.json"), "utf8")).manifest!;
  expect(manifest.disabled).toBeUndefined();
  // Its own block, not the block of a site off: it serves.
  const block = readFileSync(join(b.blocks, "oldsite.caddy"), "utf8");
  expect(isDisabledBlock(block)).toBe(false);
  expect(block).toContain("reverse_proxy");
  expect(fixedRefusal("oldsite", manifest) ?? "").not.toContain("turned off");
  const off = await runLifecycle(lifecycleHost(b), { slug: "oldsite", action: "disable", requestedAt: Date.now(), actor: "owner" }, { zone: ZONE });
  expect(off).toEqual({ ok: true });
});

test("formerSlugs, which a removed rename wrote, changes nothing: the project deploys, and its old name is free", () => {
  const renamed = { slug: "crm-v2", formerSlugs: ["crm"], publicDir: "public" };
  const machine = new Map([["crm-v2", `${JSON.stringify(renamed)}\n`]]);
  const final = (manifest: { slug: string }, creating: boolean) =>
    finalManifest({ deployment: "0123456789abcdef01234567", slug: manifest.slug, requestedAt: Date.now(), token: { id: "aaaaaaaaaaaa", email: null }, scope: PUBLIC, creating, manifest: JSON.stringify(manifest) } as never, machine).manifest.slug;
  expect(final(renamed, false)).toBe("crm-v2");
  expect(final({ slug: "crm-v2", publicDir: "public" } as { slug: string }, false)).toBe("crm-v2");
  expect(final({ slug: "crm", publicDir: "public" } as { slug: string }, true)).toBe("crm");
});
