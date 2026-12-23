/**
 * bin/probe.ts: what the deploy scripts read of a site after a change.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { probe } from "../probe";

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/slow") await Bun.sleep(500);
    if (path === "/moved") return Response.redirect("/", 301);
    return new Response("", { status: path === "/closed" ? 401 : 200 });
  },
});
const base = `http://127.0.0.1:${server.port}`;
afterAll(() => server.stop(true));

describe("the status of an address", () => {
  test("is what it answers, a redirect not followed", async () => {
    expect(await probe(`${base}/`, false)).toBe("200");
    expect(await probe(`${base}/closed`, false)).toBe("401");
    expect(await probe(`${base}/moved`, false)).toBe("301");
  });

  test("is 000 when nothing answers, or too late", async () => {
    expect(await probe("http://127.0.0.1:1/", false)).toBe("000");
    expect(await probe(`${base}/slow`, false, 50)).toBe("000");
  });

  test("is all the script prints", async () => {
    const run = Bun.spawn([process.execPath, join(import.meta.dir, "..", "probe.ts"), `${base}/closed`], { stdout: "pipe" });
    expect(await new Response(run.stdout).text()).toBe("401");
    expect(await run.exited).toBe(0);
  });
});
