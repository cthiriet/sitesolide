#!/usr/bin/env bun
/**
 * Builds the dashboard's page into ../public, the manifest's `publicDir`:
 * the platform sends it with its own rsync and Caddy serves it without ever
 * waking Bun. This `web/` directory never goes up to the VM, neither React
 * nor any of its dependencies.
 *
 *   bun scripts/build.ts            # once
 *   bun scripts/build.ts --watch    # and again at every change under src/
 *
 * Bun is the only tool. Three things are written:
 *
 * - the script, `bun build` of src/main.tsx: one minified file, React and
 *   the whole application in it;
 * - the stylesheet, src/styles/global.css through Tailwind's own compiler
 *   (`@tailwindcss/node`, the scanner of `@tailwindcss/oxide`), the way its
 *   bundler plugins call it, then minified by its `optimize`; the font files
 *   the stylesheet names are copied beside it;
 * - one `index.html` per address of src/document.ts, each holding the shell
 *   React renders before the session is known, which the script hydrates.
 *
 * A file under `_assets/` is named after its content, `name.<8 hex>.ext`:
 * the Caddyfile's `@fingerprinted` matcher, `\.[0-9a-f]{8}\.(css|js|mjs)$`,
 * then serves it as immutable for a year, and a changed file arrives all the
 * same since it changes name. tests/build.test.ts holds the names to that
 * matcher.
 *
 * Static output: every piece of state arrives through /api/*, behind the
 * session. The output directory is emptied on every build: it holds only
 * what that build produces, and the deployment's rsync runs with --delete.
 *
 * DASHBOARD_GALLERY=1 adds the pattern gallery, `/gallery/`, for the page
 * bench: never part of what is deployed.
 */
import { existsSync, mkdirSync, rmSync, watch } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { compile, optimize } from "@tailwindcss/node"
import { Scanner } from "@tailwindcss/oxide"

const WEB = resolve(import.meta.dir, "..")
const SOURCES = join(WEB, "src")
const STYLESHEET = join(SOURCES, "styles", "global.css")

/** Where the built files other than the pages go, under the output directory. */
const ASSETS = "_assets"

/**
 * What the page says it was built from, in the sidebar's footer. A release
 * hands its tag in SITESOLIDE_BUILD_VERSION, which bin/build.ts sets for the
 * builds it runs: those run in a staged copy of the kit, no git checkout, and
 * the variable is the only source there. A checkout asks git, and only when
 * the repository's root is itself one, so that git never answers for some
 * other repository holding the folder; the commit is described from the
 * nearest tag, `-dirty` when the tree has changes. Anything else says `dev`.
 * `sitesolide deploy` hands a project's build no SITESOLIDE_ variable, so a
 * checkout deployed by the release binary still names its own commit.
 */
export function buildVersion(): string {
  const handed = Bun.env.SITESOLIDE_BUILD_VERSION
  if (handed !== undefined && handed !== "") return handed
  const root = resolve(WEB, "..", "..")
  if (!existsSync(join(root, ".git"))) return "dev"
  const described = Bun.spawnSync(["git", "-C", root, "describe", "--tags", "--always", "--dirty"], { stdout: "pipe", stderr: "ignore" })
  const version = described.stdout.toString().trim()
  return described.exitCode === 0 && version !== "" ? version : "dev"
}

/**
 * A file's name with the fingerprint of its content before the extension:
 * `shell.css` becomes `shell.4f3a9c2b.css`. Eight lowercase hexadecimal
 * digits of its SHA-256, the form the Caddyfile's matcher freezes.
 */
export function fingerprinted(name: string, content: Uint8Array | string): string {
  const dot = name.lastIndexOf(".")
  const hash = new Bun.CryptoHasher("sha256").update(content).digest("hex").slice(0, 8)
  return `${name.slice(0, dot)}.${hash}${name.slice(dot)}`
}

type Written = { path: string; content: Uint8Array | string }

/** The script of an entry point, bundled whole and minified. */
async function bundle(entry: string, version: string): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    minify: true,
    splitting: false,
    define: {
      // Read by src/lib/version.ts.
      SITESOLIDE_BUILD_VERSION: JSON.stringify(version),
      "process.env.NODE_ENV": JSON.stringify("production"),
    },
  })
  if (!result.success || result.outputs.length !== 1) {
    throw new AggregateError(result.logs, `bun build failed for ${entry}`)
  }
  return await result.outputs[0]!.text()
}

/**
 * The fonts' packages offer each face as WOFF2 and, behind it, as WOFF. Every
 * browser that runs this page reads WOFF2, so the second file is never
 * fetched: its source is dropped, and the file is then not copied.
 */
export function woff2Only(css: string): string {
  return css.replace(/,\s*url\([^)]*\.woff\)\s*format\((['"])woff\1\)/g, "")
}

/**
 * The stylesheet, and the files it names. Tailwind reads the sources the
 * stylesheet declares (`source(none)` and `@source` in global.css: src/ and
 * nothing else), inlines the imported stylesheets and rewrites their `url()`
 * relative to global.css; each file so named is copied under its
 * fingerprinted name, and the `url()` rewritten to it.
 */
export async function stylesheet(): Promise<{ css: string; files: Written[] }> {
  const base = dirname(STYLESHEET)
  const compiler = await compile(await Bun.file(STYLESHEET).text(), { base, shouldRewriteUrls: true, onDependency: () => {} })
  // The sources to scan, as Tailwind's own bundler plugins derive them.
  const root = compiler.root === "none" ? [] : compiler.root === null ? [{ base: WEB, pattern: "**/*", negated: false }] : [{ ...compiler.root, negated: false }]
  const scanner = new Scanner({ sources: [...root, ...compiler.sources] })
  const built = woff2Only(compiler.build(scanner.scan()))

  const files = new Map<string, Written>()
  const names = new Map<string, string>()
  for (const [, , quoted] of built.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) {
    const target = quoted!
    if (/^(data:|https?:|\/|#)/.test(target) || names.has(target)) continue
    const path = resolve(base, target)
    const content = new Uint8Array(await Bun.file(path).arrayBuffer())
    const name = fingerprinted(path.slice(path.lastIndexOf("/") + 1), content)
    names.set(target, `/${ASSETS}/${name}`)
    files.set(name, { path: join(ASSETS, name), content })
  }
  const linked = built.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (whole, _quote, target: string) => (names.has(target) ? `url(${names.get(target)})` : whole))
  return { css: optimize(linked, { minify: true }).code, files: [...files.values()] }
}

/**
 * The shell of each page, as React renders it before the session is known:
 * `DataProvider` shows its `wait` until /api/session answers, and that is
 * all a render outside a browser reaches. The modules are imported here,
 * after the version is set, since src/lib/version.ts reads it when loaded.
 */
async function shells(version: string, gallery: boolean): Promise<{ path: string; title: string; markup: string; entry: "application" | "gallery" }[]> {
  Object.assign(globalThis, { SITESOLIDE_BUILD_VERSION: version })
  const { createElement } = await import("react")
  const { renderToString } = await import("react-dom/server")
  const { Application } = await import("../src/components/application")
  const { DOCUMENTS, GALLERY_DOCUMENT } = await import("../src/document")
  const pages = DOCUMENTS.map((page) => ({ ...page, markup: renderToString(createElement(Application, { path: page.path })), entry: "application" as const }))
  if (!gallery) return pages
  const { GalleryApplication } = await import("../src/components/gallery")
  return [...pages, { ...GALLERY_DOCUMENT, markup: renderToString(createElement(GalleryApplication)), entry: "gallery" as const }]
}

export type Build = { out: string; version: string; files: string[]; milliseconds: number }

/** Builds the page into `out`, emptied first. */
export async function build(options: { out?: string; gallery?: boolean; version?: string } = {}): Promise<Build> {
  const started = performance.now()
  const out = resolve(options.out ?? join(WEB, "..", "public"))
  const gallery = options.gallery ?? Bun.env.DASHBOARD_GALLERY === "1"
  const version = options.version ?? buildVersion()

  const entries = { application: join(SOURCES, "main.tsx"), ...(gallery ? { gallery: join(SOURCES, "gallery", "main.tsx") } : {}) }
  const [scripts, styles, pages] = await Promise.all([
    Promise.all(Object.entries(entries).map(async ([name, entry]) => [name, await bundle(entry, version)] as const)),
    stylesheet(),
    shells(version, gallery),
  ])

  const written: Written[] = [...styles.files]
  const stylesheetUrl = `/${ASSETS}/${fingerprinted("shell.css", styles.css)}`
  written.push({ path: stylesheetUrl.slice(1), content: styles.css })
  const scriptUrls = new Map<string, string>()
  for (const [name, code] of scripts) {
    const url = `/${ASSETS}/${fingerprinted(`${name}.js`, code)}`
    scriptUrls.set(name, url)
    written.push({ path: url.slice(1), content: code })
  }

  const { renderDocument } = await import("../src/document")
  for (const page of pages) {
    written.push({
      path: join(page.path.slice(1), "index.html"),
      content: renderDocument({ title: page.title, path: page.path, markup: page.markup, stylesheet: stylesheetUrl, script: scriptUrls.get(page.entry)! }),
    })
  }

  // Everything is ready before the directory is touched: a bench serving it
  // sees the old build, then the new one.
  rmSync(out, { recursive: true, force: true })
  for (const file of written) {
    mkdirSync(dirname(join(out, file.path)), { recursive: true })
    await Bun.write(join(out, file.path), file.content)
  }
  return { out, version, files: written.map((file) => file.path).sort(), milliseconds: Math.round(performance.now() - started) }
}

/**
 * Builds again at every change under src/, each time in a process of its
 * own: the shells are rendered from the modules as they are on disk, which a
 * process that had already imported them would not read again.
 */
async function watchAndBuild() {
  const once = () => Bun.spawn(["bun", import.meta.path], { cwd: WEB, stdout: "inherit", stderr: "inherit" }).exited
  let running = false
  let again = false
  const run = async () => {
    if (running) {
      again = true
      return
    }
    running = true
    do {
      again = false
      await once()
    } while (again)
    running = false
  }
  let timer: Timer | undefined
  watch(SOURCES, { recursive: true }, () => {
    clearTimeout(timer)
    timer = setTimeout(() => void run(), 80)
  })
  await run()
  console.log(`watching ${SOURCES}: reload the page after a build`)
}

if (import.meta.main) {
  if (process.argv.includes("--watch")) await watchAndBuild()
  else {
    try {
      const done = await build()
      console.log(`${new Date().toLocaleTimeString("en-GB")} built ${done.files.length} files in ${done.milliseconds} ms, version ${done.version}, into ${done.out}`)
    } catch (error) {
      console.error(error)
      process.exit(1)
    }
  }
}
