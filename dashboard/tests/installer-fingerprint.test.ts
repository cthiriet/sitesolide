import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprint, fingerprintedName, fingerprintFolder, readOrigins, rewriteReferences, siteOrigins, withOrigins } from "../src/installer/fingerprint";

/**
 * What goes out under which name. A mistake here does not break loudly: it
 * leaves a reference pointing at a file that is not there, and a visitor gets
 * the page without its stylesheet, with nothing said at deploy time.
 */

const REPO = join(import.meta.dir, "..", "..");
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A throwaway public folder holding `files`. */
function publicFolder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "fingerprint-"));
  folders.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe("fingerprint", () => {
  test("the same content always gives the same value, a byte of difference changes it", () => {
    expect(fingerprint("body { color: red }")).toBe(fingerprint("body { color: red }"));
    expect(fingerprint("a")).not.toBe(fingerprint("b"));
    expect(fingerprint("anything")).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("fingerprintedName", () => {
  test("before the extension, the folder kept, a dotted name losing only its last extension", () => {
    expect(fingerprintedName("styles.css", "4f3a9c2b")).toBe("styles.4f3a9c2b.css");
    expect(fingerprintedName("shop/photo.jpg", "aabbccdd")).toBe("shop/photo.aabbccdd.jpg");
    expect(fingerprintedName("card.v2.png", "11223344")).toBe("card.v2.11223344.png");
  });
});

describe("rewriteReferences", () => {
  const table = new Map([["/styles.css", "/styles.4f3a9c2b.css"]]);

  test("in quotes, in url(), with a query or an anchor left in place, every occurrence", () => {
    expect(rewriteReferences(`<link href="/styles.css">`, table)).toBe(`<link href="/styles.4f3a9c2b.css">`);
    expect(rewriteReferences("background: url(/styles.css)", table)).toBe("background: url(/styles.4f3a9c2b.css)");
    expect(rewriteReferences(`href="/styles.css?v=1"`, table)).toBe(`href="/styles.4f3a9c2b.css?v=1"`);
    expect(rewriteReferences(`<link href="/styles.css"><link href="/styles.css">`, table).match(/4f3a9c2b/g)).toHaveLength(2);
  });

  test("never a path the reference is only a suffix or a prefix of", () => {
    expect(rewriteReferences(`href="/vendor/styles.css"`, table)).toBe(`href="/vendor/styles.css"`);
    expect(rewriteReferences(`href="/styles.css.map"`, table)).toBe(`href="/styles.css.map"`);
  });

  test("the longest path first", () => {
    const two = new Map([
      ["/a.css", "/a.11111111.css"],
      ["/shop/a.css", "/shop/a.22222222.css"],
    ]);
    expect(rewriteReferences(`href="/shop/a.css"`, two)).toBe(`href="/shop/a.22222222.css"`);
  });

  test("a name carrying $& or $1 is written as it is, never expanded", () => {
    const dollars = new Map([
      ["/a$&.png", "/a$&.12345678.png"],
      ["/b$1.png", "/b$1.87654321.png"],
    ]);
    expect(rewriteReferences(`<img src="/a$&.png"> url(/b$1.png)`, dollars)).toBe(`<img src="/a$&.12345678.png"> url(/b$1.87654321.png)`);
  });

  test("references side by side, each with its own delimiters", () => {
    const two = new Map([
      ["/a.png", "/a.11111111.png"],
      ["/b.png", "/b.22222222.png"],
    ]);
    expect(rewriteReferences(`srcset="/a.png 1x,/b.png 2x" "/b.png"`, two)).toBe(`srcset="/a.11111111.png 1x,/b.22222222.png 2x" "/b.22222222.png"`);
  });
});

describe("withOrigins", () => {
  test("each entry again behind each origin, the table received left as it was", () => {
    const table = new Map([["/photo.jpg", "/photo.abcd1234.jpg"]]);
    const extended = withOrigins(table, ["https://shop.test-zone.invalid", "https://example.com"]);
    expect(extended.get("/photo.jpg")).toBe("/photo.abcd1234.jpg");
    expect(extended.get("https://example.com/photo.jpg")).toBe("https://example.com/photo.abcd1234.jpg");
    expect(extended.get("https://shop.test-zone.invalid/photo.jpg")).toBe("https://shop.test-zone.invalid/photo.abcd1234.jpg");
    expect(table.size).toBe(1);
  });
});

describe("fingerprintFolder", () => {
  test("HTML keeps its name, everything it cites is renamed, and every cited path exists", () => {
    const root = publicFolder({
      "index.html": `<link href="/styles.css"><script src="/main.js"></script><img src="/shop/photo.jpg">`,
      "styles.css": "body{color:red}",
      "main.js": "console.log(1)",
      "shop/photo.jpg": "bytes",
    });
    fingerprintFolder(root);
    const names = readdirSync(root);
    expect(names).toContain("index.html");
    expect(names.find((name) => name.endsWith(".css"))).toMatch(/^styles\.[0-9a-f]{8}\.css$/);
    expect(names.find((name) => name.endsWith(".js"))).toMatch(/^main\.[0-9a-f]{8}\.js$/);
    const html = readFileSync(join(root, "index.html"), "utf8");
    for (const path of [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]!)) {
      expect(Bun.file(join(root, path.slice(1))).size).toBeGreaterThan(0);
    }
  });

  test("a stylesheet citing an image is fingerprinted AFTER its rewriting", () => {
    // Otherwise its fingerprint would describe a content no longer its own.
    const root = publicFolder({ "index.html": `<link href="/styles.css">`, "styles.css": "body{background:url(/back.png)}", "back.png": "bytes" });
    fingerprintFolder(root);
    const sheet = readdirSync(root).find((name) => name.endsWith(".css"))!;
    const css = readFileSync(join(root, sheet), "utf8");
    expect(css).toMatch(/url\(\/back\.[0-9a-f]{8}\.png\)/);
    expect(sheet).toBe(fingerprintedName("styles.css", fingerprint(css)));
  });

  test("an unchanged content keeps its name from one deployment to the next, a changed one does not", () => {
    const files = { "index.html": `<link href="/styles.css">`, "styles.css": "body{color:red}" };
    expect([...fingerprintFolder(publicFolder(files))]).toEqual([...fingerprintFolder(publicFolder(files))]);
    const changed = fingerprintFolder(publicFolder({ ...files, "styles.css": "body{color:blue}" }));
    expect(changed.get("/styles.css")).not.toBe(fingerprintFolder(publicFolder(files)).get("/styles.css"));
  });

  test("a file of another type keeps its name: robots.txt is cited by a fixed name", () => {
    const root = publicFolder({ "index.html": "", "robots.txt": "User-agent: *", "llms.txt": "# site" });
    expect(fingerprintFolder(root).size).toBe(0);
    expect(readdirSync(root).sort()).toEqual(["index.html", "llms.txt", "robots.txt"]);
  });

  test("a name the build already fingerprinted is not fingerprinted twice, and still follows a renamed image", () => {
    const root = publicFolder({ "index.html": `<link href="/styles.0badc0de.css">`, "styles.0badc0de.css": "a{background:url(/back.png)}", "back.png": "bytes" });
    const table = fingerprintFolder(root);
    expect(readdirSync(root)).toContain("styles.0badc0de.css");
    expect(table.has("/styles.0badc0de.css")).toBe(false);
    expect(readFileSync(join(root, "styles.0badc0de.css"), "utf8")).toMatch(/url\(\/back\.[0-9a-f]{8}\.png\)/);
  });

  test("an absolute reference behind any of the site's origins follows; the relative one too", () => {
    // An Open Graph tag must be absolute, and in https://example.com/share.png
    // what precedes /share.png is a letter, not a delimiter.
    const root = publicFolder({
      "share.png": "PNG",
      "index.html": `<meta property="og:image" content="https://example.com/share.png"><meta name="x" content="https://shop.test-zone.invalid/share.png"><img src="/share.png">`,
    });
    fingerprintFolder(root, ["https://shop.test-zone.invalid", "https://example.com"]);
    const html = readFileSync(join(root, "index.html"), "utf8");
    expect(html).toMatch(/content="https:\/\/example\.com\/share\.[0-9a-f]{8}\.png"/);
    expect(html).toMatch(/content="https:\/\/shop\.test-zone\.invalid\/share\.[0-9a-f]{8}\.png"/);
    expect(html).toMatch(/src="\/share\.[0-9a-f]{8}\.png"/);
    expect(html).not.toContain("/share.png");
  });
});

describe("siteOrigins and readOrigins", () => {
  test("the preview address, then the domain and its aliases", () => {
    expect(siteOrigins({ slug: "shop" }, "test-zone.invalid")).toEqual(["https://shop.test-zone.invalid"]);
    expect(siteOrigins({ slug: "shop", domain: { name: "example.com", aliases: ["www.example.com"] } }, "test-zone.invalid")).toEqual([
      "https://shop.test-zone.invalid",
      "https://example.com",
      "https://www.example.com",
    ]);
  });

  test("only https origins with a host name and nothing after it", () => {
    expect(readOrigins(JSON.stringify({ origins: ["https://example.com"] }))).toEqual(["https://example.com"]);
    expect(readOrigins(JSON.stringify({ origins: [] }))).toEqual([]);
    for (const refused of ["http://example.com", "https://example.com/", "https://example.com/x", "https://exa mple.com", "javascript:x"]) {
      expect(readOrigins(JSON.stringify({ origins: [refused] }))).toBeNull();
    }
    expect(readOrigins("not json")).toBeNull();
    expect(readOrigins(JSON.stringify({}))).toBeNull();
  });
});

describe("installer.ts --fingerprint, the mode the project's account runs", () => {
  async function runMode(directory: string, input: string): Promise<{ code: number; outcome: unknown }> {
    const child = Bun.spawn([process.execPath, join(REPO, "dashboard", "installer.ts"), "--fingerprint", directory], { stdin: new TextEncoder().encode(input), stdout: "pipe", stderr: "pipe" });
    const output = await new Response(child.stdout).text();
    return { code: await child.exited, outcome: JSON.parse(output.trim().split("\n").pop()!) };
  }

  test("renames in the folder and says how many files", async () => {
    const root = publicFolder({ "index.html": `<link href="/styles.css">`, "styles.css": "a{}" });
    expect(await runMode(root, JSON.stringify({ origins: ["https://shop.test-zone.invalid"] }))).toEqual({ code: 0, outcome: { ok: true, files: 1 } });
    expect(readFileSync(join(root, "index.html"), "utf8")).toMatch(/href="\/styles\.[0-9a-f]{8}\.css"/);
  });

  test("origins that are not https origins: refused, nothing renamed", async () => {
    const root = publicFolder({ "index.html": "", "styles.css": "a{}" });
    const ran = await runMode(root, JSON.stringify({ origins: ["file:///etc"] }));
    expect(ran.code).toBe(1);
    expect(ran.outcome).toMatchObject({ ok: false });
    expect(readdirSync(root).sort()).toEqual(["index.html", "styles.css"]);
  });
});
