import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build, fingerprinted, woff2Only, type Build } from "../scripts/build"
import { BODY_CLASS, DOCUMENTS, INLINE_SCRIPTS } from "../src/document"
import { LEGACY_PATHS, MACHINE_PAGES, SECTIONS } from "../src/lib/pages"

/**
 * The Caddyfile's matcher for a name that carries a fingerprint, read from
 * the file itself: a build whose names it does not match is served
 * `no-cache`, one round trip per file at every opening, and nothing else
 * would say so.
 */
const CADDYFILE = await Bun.file(new URL("../../../infra/caddy/Caddyfile", import.meta.url)).text()
const MATCHER = CADDYFILE.match(/^\s*@fingerprinted path_regexp (\S+)$/m)?.[1] ?? ""
const FINGERPRINTED = new RegExp(MATCHER)
/** The extensions the Caddyfile freezes whatever the name, fonts among them. */
const IMMUTABLE = (CADDYFILE.match(/^\s*@immutable path (.+)$/m)?.[1] ?? "").split(/\s+/).map((pattern) => pattern.replace("*", ""))

describe("fingerprinted names", () => {
  test("the Caddyfile's matcher is found, and is the one this build was written against", () => {
    expect(MATCHER).toBe("\\.[0-9a-f]{8}\\.(css|js|mjs)$")
    expect(IMMUTABLE).toContain(".woff2")
  })

  test("a name carries eight lowercase hexadecimal digits of its content before the extension", () => {
    expect(fingerprinted("shell.css", "a")).toBe("shell.ca978112.css")
    expect(fingerprinted("application.js", "a")).toBe("application.ca978112.js")
    expect(fingerprinted("application.js", "b")).not.toBe(fingerprinted("application.js", "a"))
    expect(fingerprinted("ibm-plex-mono-latin-400-normal.woff2", new Uint8Array([1, 2, 3]))).toMatch(/^ibm-plex-mono-latin-400-normal\.[0-9a-f]{8}\.woff2$/)
  })

  test("the matcher freezes them, and not a name hashed otherwise", () => {
    expect(FINGERPRINTED.test(`/_assets/${fingerprinted("shell.css", "a")}`)).toBe(true)
    expect(FINGERPRINTED.test(`/_assets/${fingerprinted("application.js", "a")}`)).toBe(true)
    // What the build wrote before: base64url, which the matcher never froze.
    expect(FINGERPRINTED.test("/_assets/application.4I-waSTu.js")).toBe(false)
    expect(FINGERPRINTED.test("/_assets/shell.CMWnPpvI.css")).toBe(false)
  })
})

describe("fonts", () => {
  test("only the WOFF2 source of a face is kept", () => {
    const face = "@font-face{src:url(./files/a.woff2) format('woff2'), url(./files/a.woff) format('woff');unicode-range:U+0-FF}"
    expect(woff2Only(face)).toBe("@font-face{src:url(./files/a.woff2) format('woff2');unicode-range:U+0-FF}")
    const variable = "@font-face{src:url(./files/b.woff2) format('woff2-variations')}"
    expect(woff2Only(variable)).toBe(variable)
  })
})

describe("the build", () => {
  let out: string
  let done: Build
  const read = (path: string) => Bun.file(join(out, path)).text()

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "dashboard-web-build-"))
    done = await build({ out, gallery: false, version: "v9.9.9-test" })
  })
  afterAll(() => rmSync(out, { recursive: true, force: true }))

  test("writes one index.html per address, older addresses included, and no other page", () => {
    const expected = [...MACHINE_PAGES.map((entry) => entry.path), ...SECTIONS.map((entry) => entry.path), ...Object.keys(LEGACY_PATHS)]
    const pages = done.files.filter((file) => file.endsWith(".html")).map((file) => `/${file.replace(/index\.html$/, "")}`)
    expect(pages.sort()).toEqual(expected.sort())
    expect(pages).toHaveLength(20)
    expect(DOCUMENTS).toHaveLength(20)
  })

  test("everything else is under _assets, each name frozen by the Caddyfile", () => {
    const others = done.files.filter((file) => !file.endsWith(".html"))
    expect(readdirSync(out).sort()).toEqual([...new Set(done.files.map((file) => file.split("/")[0]!))].sort())
    for (const file of others) {
      expect(file.startsWith("_assets/")).toBe(true)
      const frozen = FINGERPRINTED.test(`/${file}`) || IMMUTABLE.some((extension) => file.endsWith(extension))
      expect({ file, frozen }).toEqual({ file, frozen: true })
      // Every file carries its fingerprint, fonts too, so that a changed one changes name.
      expect(file).toMatch(/\.[0-9a-f]{8}\.(css|js|woff2)$/)
    }
    expect(others.filter((file) => file.endsWith(".js"))).toHaveLength(1)
    expect(others.filter((file) => file.endsWith(".css"))).toHaveLength(1)
    expect(others.some((file) => file.endsWith(".woff"))).toBe(false)
  })

  test("a page names files the build wrote, and carries its path, its title and the shell", async () => {
    for (const page of DOCUMENTS) {
      const html = await read(join(page.path.slice(1), "index.html"))
      const named = [...html.matchAll(/(?:href|src)="(\/_assets\/[^"]+)"/g)].map((found) => found[1]!.slice(1))
      expect(named).toHaveLength(3)
      for (const file of named) expect(done.files).toContain(file)
      expect(html).toContain(`<link rel="modulepreload" href="/${named[1]}">`)
      expect(html).toContain(`<script type="module" src="/${named[1]}"></script>`)
      expect(html).toContain(`<title>${page.title}</title>`)
      expect(html).toContain(`<div id="root" data-path="${page.path}" style="display:contents"><div`)
      expect(html).toContain(`<body class="${BODY_CLASS}">`)
      for (const script of INLINE_SCRIPTS) expect(html).toContain(`<script>${script}</script>`)
      // The shell before the session: a skeleton and the live region, no data.
      expect(html).toContain('data-slot="skeleton"')
      expect(html).toContain('role="status"')
    }
  })

  test("the stylesheet names the fonts the build copied, and holds the classes of the document", async () => {
    const css = await read(done.files.find((file) => file.endsWith(".css"))!)
    const fonts = [...css.matchAll(/url\(([^)]+)\)/g)].map((found) => found[1]!).filter((url) => !url.startsWith("data:"))
    expect(fonts.length).toBeGreaterThan(0)
    for (const url of fonts) expect(done.files).toContain(url.slice(1))
    expect(done.files.filter((file) => file.endsWith(".woff2")).sort()).toEqual([...new Set(fonts)].map((url) => url.slice(1)).sort())
    // A minifier may put a class in a list of selectors: it is looked for as a selector, not as a rule's start.
    for (const name of BODY_CLASS.split(" ")) expect({ name, styled: new RegExp(`[},]\\.${name}[{,]`).test(css) }).toEqual({ name, styled: true })
  })

  test("the script carries the version it was built from, and React's production build", async () => {
    const script = await read(done.files.find((file) => file.endsWith(".js"))!)
    expect(script).toContain("v9.9.9-test")
    expect(script).not.toContain("react-dom.development")
    expect(script).not.toContain("SITESOLIDE_BUILD_VERSION")
  })

  test("the gallery is built only when asked", async () => {
    expect(done.files.some((file) => file.startsWith("gallery/"))).toBe(false)
    const folder = mkdtempSync(join(tmpdir(), "dashboard-web-gallery-"))
    try {
      const withGallery = await build({ out: folder, gallery: true, version: "v9.9.9-test" })
      expect(withGallery.files).toContain("gallery/index.html")
      expect(withGallery.files.filter((file) => file.endsWith(".js"))).toHaveLength(2)
      expect(await Bun.file(join(folder, "gallery/index.html")).text()).toContain("<title>Patterns · sitesolide</title>")
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
