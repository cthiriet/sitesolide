/**
 * The HTML document every page of the build is written as: its head, its two
 * inline scripts, and the element the application is mounted in. Strings
 * only: scripts/build.ts fills in the title, the stylesheet, the script and
 * the markup of the shell, and writes one file per address.
 *
 * Every page is a file, `site/secrets/index.html` for `/site/secrets/`: Caddy
 * serves public/ through `file_server`, with no rewrite, which serves a
 * directory's index and redirects `/sites` to `/sites/`. The page is served
 * without ever waking Bun and carries no data: all the state arrives through
 * /api/*, behind the session, so nothing sensitive can end up in a file Caddy
 * serves in the clear. The pages differ by their title and by the path handed
 * to the application, nothing else: between two pages, the application
 * navigates by itself, with no reload.
 */
import { LEGACY_PATHS, MACHINE_PAGES, SECTIONS } from "./lib/pages"

/** A file of the build: the address that serves it, and its title before JavaScript. */
export type DocumentEntry = { path: string; title: string }

/**
 * The title from before JavaScript: the application replaces it as soon as
 * it knows the verdict, through `documentTitle` in lib/pages.ts, which
 * follows the same format. The home page, a site's Overview, whose site the
 * build does not know, and the older addresses, which open another page,
 * say the product's name alone.
 */
function titleOf(path: string, title: string): string {
  return path === "/" || path === "/site/" ? "sitesolide" : `${title} · sitesolide`
}

/** Every file the build writes, older addresses included: one per path lib/pages.ts knows. */
export const DOCUMENTS: readonly DocumentEntry[] = [
  ...MACHINE_PAGES.map((entry) => ({ path: entry.path, title: titleOf(entry.path, entry.title) })),
  ...SECTIONS.map((entry) => ({ path: entry.path, title: titleOf(entry.path, entry.title) })),
  ...Object.keys(LEGACY_PATHS).map((path) => ({ path, title: "sitesolide" })),
]

/**
 * The pattern gallery, `/gallery/`: every shared component of the dashboard
 * drawn with fictitious rows inside the real shell, for whoever builds a
 * screen on them. Built only when asked, `DASHBOARD_GALLERY=1 bun run build`,
 * for the page bench: never part of what is deployed.
 */
export const GALLERY_DOCUMENT: DocumentEntry = { path: "/gallery/", title: "Patterns · sitesolide" }

/**
 * The logo's mark, as a data URI rather than a file: the Caddyfile's shared
 * snippet serves .svg files as immutable for a year, and a favicon frozen
 * for a year can no longer be corrected. Carried by the HTML, it revalidates
 * with it. The block fills the whole square here, without margin, so the
 * slits stay visible at sixteen pixels. It is the landing page's favicon,
 * byte for byte: a petrol gradient, the light one, or the dark one when
 * the browser is dark, since the deep end of the light gradient would sink
 * into a dark tab strip. The logo in the page is drawn otherwise, see
 * components/logo.tsx.
 */
export const FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Cstyle%3E.a%7Bstop-color:%23138896%7D.b%7Bstop-color:%230a5560%7D@media (prefers-color-scheme:dark)%7B.a%7Bstop-color:%235cc8d3%7D.b%7Bstop-color:%232c98a4%7D%7D%3C/style%3E%3Cdefs%3E%3ClinearGradient id='f' x1='1' y1='1' x2='31' y2='31' gradientUnits='userSpaceOnUse'%3E%3Cstop offset='0' class='a'/%3E%3Cstop offset='1' class='b'/%3E%3C/linearGradient%3E%3C/defs%3E%3Cpath d='M7.32 1H24.68A6.32 6.32 0 0 1 31 7.32V9.92H11.11A1.42 1.42 0 0 0 11.11 12.76H31V24.68A6.32 6.32 0 0 1 24.68 31H7.32A6.32 6.32 0 0 1 1 24.68V22.08H20.89A1.42 1.42 0 0 0 20.89 19.24H1V7.32A6.32 6.32 0 0 1 7.32 1Z' fill='url(%23f)'/%3E%3C/svg%3E"

/**
 * The theme is set before the first render, rather than in a React effect:
 * a switch after the fact would show as a white flash on every opening.
 *
 * A choice made through the theme button is remembered under the key
 * `theme`, `light` or `dark`, and wins over the system. Without it, the page
 * follows the system for as long as it stays open, a dashboard being able to
 * sit for hours in a tab while the workstation goes dark at nightfall.
 * Clearing the key brings back the system, and a choice made in another tab
 * is picked up here through the `storage` event. `localStorage` can throw on
 * mere access: the page then follows the system.
 *
 * `color-scheme` is set inline so that native controls follow from the first
 * render; the rule in styles/global.css is now only the fallback.
 *
 * This script cannot import lib/theme.ts. It repeats its key, its validation
 * and its resolution, and tests/theme.test.ts runs it against them.
 *
 * The script is inline, which assumes that this project's Caddy block sets
 * no Content-Security-Policy on scripts; the day it sets one, this script
 * will need a hash.
 */
export const THEME_SCRIPT = `
      ;(() => {
        const root = document.documentElement
        const dark = window.matchMedia("(prefers-color-scheme: dark)")
        const choice = () => {
          try {
            const value = window.localStorage.getItem("theme")
            return value === "light" || value === "dark" ? value : null
          } catch {
            return null
          }
        }
        const apply = () => {
          const theme = choice() ?? (dark.matches ? "dark" : "light")
          root.classList.toggle("dark", theme === "dark")
          root.style.colorScheme = theme
        }
        apply()
        dark.addEventListener("change", apply)
        window.addEventListener("storage", (event) => {
          if (event.key === "theme" || event.key === null) apply()
        })
      })()
    `

/**
 * The sidebar's collapsed state is read before the first render too: the
 * page served by Caddy shows a skeleton of the shell while the session is
 * being checked, and its column must already have the right width, otherwise
 * it would jump from 16 to 3 rem when React arrives.
 *
 * A second script rather than an addition to the first, which
 * tests/theme.test.ts runs on its own. It repeats the key and the value from
 * lib/sidebar.ts, and tests/sidebar.test.ts runs it against them. A storage
 * that throws leaves the sidebar expanded.
 */
export const SIDEBAR_SCRIPT = `
      ;(() => {
        try {
          if (window.localStorage.getItem("sidebar-collapsed") === "1") {
            document.documentElement.setAttribute("data-sidebar-collapsed", "1")
          }
        } catch {}
      })()
    `

/** The inline scripts, in the order the head carries them. */
export const INLINE_SCRIPTS: readonly string[] = [THEME_SCRIPT, SIDEBAR_SCRIPT]

/** The body's classes. Written whole, here: Tailwind generates a class it reads in a source. */
export const BODY_CLASS = "bg-background text-foreground min-h-svh antialiased"

/**
 * The element the application is mounted in, and hydrated from: it carries
 * the path of the served file, and `display: contents`, so that the shell's
 * elements are laid out as the body's own children.
 */
export const ROOT_ID = "root"

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")

/**
 * The document of one page.
 *
 * `markup` is the shell as React renders it before the session is known,
 * which the script then hydrates: the page shows its skeleton from the HTML
 * alone. The script is a module, fetched while the document is parsed (the
 * `modulepreload` in the head) and run once it is.
 */
export function renderDocument(page: { title: string; path: string; markup: string; stylesheet: string; script: string }): string {
  return [
    `<!DOCTYPE html><html lang="en"><head>`,
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width">`,
    `<meta name="robots" content="noindex, nofollow">`,
    `<link rel="icon" href="${FAVICON}">`,
    `<title>${escape(page.title)}</title>`,
    ...INLINE_SCRIPTS.map((script) => `<script>${script}</script>`),
    `<link rel="stylesheet" href="${escape(page.stylesheet)}">`,
    `<link rel="modulepreload" href="${escape(page.script)}">`,
    `</head><body class="${BODY_CLASS}">`,
    `<div id="${ROOT_ID}" data-path="${escape(page.path)}" style="display:contents">${page.markup}</div>`,
    `<script type="module" src="${escape(page.script)}"></script>`,
    `</body></html>`,
  ].join("")
}
