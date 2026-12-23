import { afterAll, describe, expect, test } from "bun:test";
import type { Tracked } from "../src/alerts";
import { alertUrl, backupHeartbeatRequest, crashRequest, deliver, heartbeatFails, heartbeatRequest } from "../src/notify";

const ZONE = "test-zone.invalid";
const T0 = Date.UTC(2026, 9, 4, 12, 0, 0);

function tracked(status: Tracked["status"], severity: Tracked["severity"], summary: string, label = summary): Tracked {
  return { kind: "site", label, severity, slug: null, status, streak: 0, since: T0, summary };
}

describe("the heartbeat's address", () => {
  test("absent is silence, not a problem", () => {
    expect(alertUrl("HEARTBEAT_URL", undefined)).toEqual({ url: null, problem: null });
    expect(alertUrl("HEARTBEAT_URL", "  ")).toEqual({ url: null, problem: null });
  });

  test("a refused address is named by its variable, never quoted", () => {
    const secret = "hc-ping-token-that-must-not-leak";
    const notUrl = alertUrl("HEARTBEAT_URL", secret);
    expect(notUrl.url).toBeNull();
    expect(notUrl.problem).toBe("HEARTBEAT_URL is not a URL");
    const wrong = alertUrl("HEARTBEAT_URL", `ftp://${secret}.example/`);
    expect(wrong.problem).toBe("HEARTBEAT_URL must be an https URL");
    const plain = alertUrl("HEARTBEAT_URL", `http://hc-ping.test-zone.invalid/${secret}`);
    expect(plain).toEqual({ url: null, problem: "HEARTBEAT_URL must be an https URL" });
    expect(JSON.stringify([notUrl, wrong, plain])).not.toContain(secret);
  });

  test("an https address passes; plain http only on the loopback, and only when allowed", () => {
    expect(alertUrl("HEARTBEAT_URL", " https://hc-ping.test-zone.invalid/0b1c ").url).toBe("https://hc-ping.test-zone.invalid/0b1c");
    for (const loopback of ["http://127.0.0.1:8080/ping", "http://[::1]:8080/ping", "http://localhost:8080/ping"]) {
      expect(alertUrl("HEARTBEAT_URL", loopback, true).url).toBe(loopback);
      expect(alertUrl("HEARTBEAT_URL", loopback).url).toBeNull();
    }
    expect(alertUrl("HEARTBEAT_URL", "http://hc.test-zone.invalid/ping", true).url).toBeNull();
  });
});

describe("the backups' heartbeat", () => {
  const url = "https://hc-ping.test-zone.invalid/b4c0";
  const backup = (status: Tracked["status"], summary: string): Tracked => ({ ...tracked(status, "warning", summary), kind: "backup" });

  test("follows the backup check alone, and says why", () => {
    const caddy = { ...tracked("down", "critical", "Caddy is inactive"), kind: "caddy" as const };
    const ok = backupHeartbeatRequest(url, { caddy, backup: backup("ok", "The last backup run finished 5 min ago, 3 projects") });
    expect([ok.url, ok.init.body]).toEqual([url, "ok: The last backup run finished 5 min ago, 3 projects"]);
    const down = backupHeartbeatRequest(url, { backup: backup("down", "The last backup run failed for shop, 2 min ago") });
    expect([down.url, down.init.body]).toEqual([`${url}/fail`, "down: The last backup run failed for shop, 2 min ago"]);
  });

  test("no backup status is a failure: the address was set to hear of the backups", () => {
    expect(backupHeartbeatRequest(url, {}).url).toBe(`${url}/fail`);
  });
});

describe("the heartbeat's request", () => {
  const url = "https://hc-ping.test-zone.invalid/5a7f";

  test("all clear: the URL itself, and how many checks passed", () => {
    const checks = {
      caddy: { ...tracked("ok", "critical", "Caddy is active (running)"), kind: "caddy" as const },
      memory: { ...tracked("failing", "warning", "x"), kind: "memory" as const },
    };
    const { url: target, init } = heartbeatRequest(url, checks, ZONE);
    expect(target).toBe(url);
    expect(init.body).toBe("ok: 2 checks pass");
    expect(heartbeatFails(checks, ZONE)).toBe(false);
  });

  test("the platform down: /fail, and everything that is down, the platform's first", () => {
    const checks = {
      "site:a": tracked("recovering", "critical", "https://a.test-zone.invalid/ answered 200"),
      caddy: { ...tracked("down", "critical", "Caddy is inactive (dead), result success"), kind: "caddy" as const },
      backup: { ...tracked("down", "warning", "The last backup run finished 30 h ago, more than 26 h"), kind: "backup" as const },
      memory: { ...tracked("ok", "warning", "40% of memory available"), kind: "memory" as const },
    };
    const { url: target, init } = heartbeatRequest(url, checks, ZONE);
    expect(target).toBe(`${url}/fail`);
    expect((init.body as string).split("\n")).toEqual([
      "down: 3 of 4 checks",
      "DOWN Caddy is inactive (dead), result success",
      "DOWN https://a.test-zone.invalid/ answered 200",
      "WARNING The last backup run finished 30 h ago, more than 26 h",
    ]);
  });

  test("each platform-wide check fails it: Caddy, a disk, the memory, the monitor's blindness, the bare domain, the dashboard", () => {
    const platform: Record<string, Tracked> = {
      caddy: { ...tracked("down", "critical", "Caddy is failed (failed)"), kind: "caddy" },
      "disk:/": { ...tracked("down", "critical", "/ is 93% full, 5.2 GB free"), kind: "disk" },
      memory: { ...tracked("down", "warning", "4% of memory available"), kind: "memory" },
      monitor: { ...tracked("down", "warning", "The monitor could not run fully: systemctl list-units: timed out"), kind: "monitor" },
      [`site:${ZONE}`]: tracked("down", "critical", `https://${ZONE}/ answered 502`, ZONE),
      [`site:dashboard.${ZONE}`]: tracked("down", "critical", `https://dashboard.${ZONE}/ answered 502`, `dashboard.${ZONE}`),
    };
    for (const [id, check] of Object.entries(platform)) {
      expect([id, heartbeatFails({ [id]: check }, ZONE)]).toEqual([id, true]);
      expect(heartbeatRequest(url, { [id]: check }, ZONE).url).toBe(`${url}/fail`);
    }
  });

  test("where projects may listen, critical once the second block is open, fails it; a warning before does not", () => {
    // The heartbeat is the one channel that pages.
    const critical = { ...tracked("down", "critical", "Port 21000 (site-old) listened on in the second block"), kind: "binds" as const };
    expect(heartbeatFails({ listeners: critical }, ZONE)).toBe(true);
    expect(heartbeatRequest(url, { listeners: critical }, ZONE).url).toBe(`${url}/fail`);
    expect(heartbeatFails({ binds: { ...critical, severity: "warning" } }, ZONE)).toBe(false);
  });

  test("one project down, however long, never fails it: the dead man's switch must stay armed", () => {
    const checks = {
      [`site:shop.${ZONE}`]: { ...tracked("down", "critical", `https://shop.${ZONE}/ answered 502`, `shop.${ZONE}`), slug: "shop" },
      "unit:shop.service": { ...tracked("down", "critical", "shop.service is failed (failed)", "shop.service"), kind: "unit" as const, slug: "shop" },
      [`site:www.${ZONE}`]: tracked("ok", "critical", `https://www.${ZONE}/ answered 200`, `www.${ZONE}`),
      backup: { ...tracked("down", "warning", "The last backup run failed for shop, 2 h ago"), kind: "backup" as const },
    };
    expect(heartbeatFails(checks, ZONE)).toBe(false);
    const { url: target, init } = heartbeatRequest(url, checks, ZONE);
    expect(target).toBe(url);
    expect((init.body as string).split("\n")).toEqual([
      "ok for the platform: 3 of 4 checks down, none of them platform-wide",
      "DOWN shop.service is failed (failed)",
      `DOWN https://shop.${ZONE}/ answered 502`,
      "WARNING The last backup run failed for shop, 2 h ago",
    ]);
  });

  test("/fail goes on the path, before a query string, whatever the trailing slash", () => {
    const checks = { caddy: { ...tracked("down", "critical", "Caddy is failed (failed)"), kind: "caddy" as const } };
    expect(heartbeatRequest("https://hc.test-zone.invalid/ping/5a7f/?create=1", checks, ZONE).url).toBe(
      "https://hc.test-zone.invalid/ping/5a7f/fail?create=1",
    );
    expect(crashRequest("https://hc.test-zone.invalid/ping/5a7f", "ENOSPC").url).toBe("https://hc.test-zone.invalid/ping/5a7f/fail");
    expect(crashRequest("https://hc.test-zone.invalid/ping/5a7f", "ENOSPC").init.body).toBe("the monitor failed: ENOSPC");
  });
});

/**
 * The deliveries themselves, against a local server standing in for
 * healthchecks.io: what arrives is what was built, and an address never shows
 * in what the monitor reports.
 */
describe("delivery", () => {
  const received: Array<{ path: string; type: string | null; body: string }> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    routes: {
      "/ping/:check": {
        POST: async (req) => {
          received.push({ path: new URL(req.url).pathname, type: req.headers.get("content-type"), body: await req.text() });
          return new Response("OK");
        },
      },
      "/ping/:check/fail": {
        POST: async (req) => {
          received.push({ path: new URL(req.url).pathname, type: req.headers.get("content-type"), body: await req.text() });
          return new Response("OK");
        },
      },
      "/broken": () => new Response("no", { status: 500 }),
      "/slow": async () => {
        await Bun.sleep(1000);
        return new Response("late");
      },
    },
  });
  const base = `http://127.0.0.1:${server.port}`;
  afterAll(() => server.stop(true));

  test("the heartbeat arrives on /fail with its body, as plain text", async () => {
    received.length = 0;
    const checks = { caddy: { ...tracked("down", "critical", "Caddy is inactive (dead), result success"), kind: "caddy" as const } };
    expect(await deliver(heartbeatRequest(`${base}/ping/5a7f`, checks, ZONE), 5000)).toEqual({ ok: true });

    expect(received.map((request) => request.path)).toEqual(["/ping/5a7f/fail"]);
    expect(received[0]!.type).toBe("text/plain; charset=utf-8");
    expect(received[0]!.body).toBe("down: 1 of 1 checks\nDOWN Caddy is inactive (dead), result success");
  });

  test("a refusal, a closed port and a timeout are reasons, never the address", async () => {
    const secretPath = "/broken";
    const refused = await deliver({ url: `${base}${secretPath}`, init: { method: "POST", body: "x" } }, 5000);
    expect(refused).toEqual({ ok: false, reason: "HTTP 500" });

    const closed = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
    const closedUrl = `http://127.0.0.1:${closed.port}/ping/secret-token`;
    closed.stop(true);
    const unreachable = await deliver({ url: closedUrl, init: { method: "POST", body: "x" } }, 5000);
    expect(unreachable.ok).toBe(false);
    if (!unreachable.ok) {
      expect(unreachable.reason).not.toContain("secret-token");
      expect(unreachable.reason).not.toContain("127.0.0.1");
    }

    const late = await deliver({ url: `${base}/slow`, init: { method: "POST", body: "x" } }, 200);
    expect(late).toEqual({ ok: false, reason: "TimeoutError" });
  });
});
