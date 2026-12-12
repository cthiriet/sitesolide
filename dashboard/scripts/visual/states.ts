/**
 * The states scripts/visual/capture.ts captures: which bench, which address,
 * and what to do on the page before the picture. The list follows the last
 * section of web/DESIGN.md.
 */

/** 20 November 2026, 10:00 UTC: the date of the bench and of the page. */
export const NOW = 1795168800000;

export const WIDTHS = [1440, 1024, 390] as const;
export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

/**
 * A step before the picture. A selector is narrowed by the element's
 * accessible words: its `aria-label`, its `title` or its text.
 */
export type Step =
  | ["click", selector: string, label?: string]
  | ["hover", selector: string, label?: string]
  | ["key", key: "Enter" | "Escape" | "Tab" | "ArrowDown", times?: number]
  /** A letter with Ctrl held. */
  | ["chord", letter: string]
  | ["type", text: string]
  | ["wait", selector: string, label?: string]
  | ["gone", selector: string]
  /** Types the bench's password when the page asks to unlock, and goes on when it does not. */
  | ["unlock"]
  /** A localStorage key written, then the page reloaded. */
  | ["store", key: string, value: string];

export type State = {
  name: string;
  url: string;
  steps?: Step[];
  /** The widths the state exists at; every width when absent. */
  widths?: number[];
  /**
   * `signed-out`: with no session. `pending`: /api/* never answers, the page
   * stays on the shell it shows while the session is being checked.
   * `static`: the page's scripts never arrive, what is left is the HTML as
   * the build wrote it, with its inline scripts run.
   */
  mode?: "signed-out" | "pending" | "static";
};

export type Variant = { name: string; env: Record<string, string>; states: State[] };

const DESKTOP = [1440, 1024];
const PHONE = [390];

/** Every file the build writes, by the address that serves it. */
const FILES = [
  "/",
  "/activity/",
  "/tokens/",
  "/server/",
  "/site/",
  "/site/services/",
  "/site/secrets/",
  "/site/access/",
  "/site/backups/",
  // The older addresses, lib/pages.ts.
  "/sites/",
  "/secrets/",
  "/guests/",
  "/team/",
  "/people/",
  "/members/",
  "/connectors/",
  "/site/guests/",
  "/site/sharing/",
  "/site/members/",
  "/site/audience/",
  "/gallery/",
];

const slugOf = (path: string) => (path === "/" ? "home" : path.replace(/^\/|\/$/g, "").replaceAll("/", "-"));

/** The parameter that carries the site, for the addresses that take one. */
function withSite(path: string, slug: string): string {
  if (path.startsWith("/site/")) return `${path}?s=${slug}`;
  if (path === "/sites/" || path === "/secrets/" || path === "/guests/") return `${path}?site=${slug}`;
  return path;
}

/** The nine pages, a site's sections on `slug`. */
function pages(slug: string): State[] {
  return FILES.slice(0, 9).map((path) => ({ name: slugOf(path), url: withSite(path, slug) }));
}

const DEFAULT: State[] = [
  // Before the session.
  { name: "signin", url: "/", mode: "signed-out" },
  { name: "signin-focus", url: "/", mode: "signed-out", steps: [["key", "Tab", 2]] },
  { name: "signin-refused", url: "/", mode: "signed-out", steps: [["click", "input[type=password]"], ["type", "wrong"], ["key", "Enter"], ["wait", "[role=alert]"]] },
  // What the build wrote, before any script of the page.
  ...FILES.map((path): State => ({ name: `static-${slugOf(path)}`, url: withSite(path, "cms"), mode: "static" })),
  // The shell while the session is being checked.
  ...FILES.map((path): State => ({ name: `pending-${slugOf(path)}`, url: withSite(path, "cms"), mode: "pending" })),
  { name: "pending-home-collapsed", url: "/", mode: "pending", widths: DESKTOP, steps: [["store", "sidebar-collapsed", "1"]] },

  // The pages.
  ...pages("cms"),
  ...FILES.slice(9, 20).map((path): State => ({ name: `legacy-${slugOf(path)}`, url: withSite(path, "cms") })),
  { name: "gallery", url: "/gallery/" },
  { name: "overview-playground", url: "/site/?s=playground" },
  { name: "services-playground", url: "/site/services/?s=playground" },
  { name: "services-mailer", url: "/site/services/?s=mailer" },
  { name: "services-hiring", url: "/site/services/?s=hiring" },
  { name: "overview-mailer", url: "/site/?s=mailer" },
  { name: "overview-reports", url: "/site/?s=reports" },
  { name: "overview-hiring", url: "/site/?s=hiring" },
  { name: "overview-launch", url: "/site/?s=launch" },
  { name: "overview-unknown", url: "/site/?s=nothing-here" },
  { name: "secrets-builder", url: "/site/secrets/?s=builder" },
  { name: "secrets-dashboard", url: "/site/secrets/?s=dashboard" },
  { name: "access-launch", url: "/site/access/?s=launch" },
  { name: "access-brand", url: "/site/access/?s=brand" },
  { name: "access-dashboard", url: "/site/access/?s=dashboard" },
  { name: "backups-builder", url: "/site/backups/?s=builder" },
  { name: "home-search", url: "/?q=cal" },
  { name: "home-search-nothing", url: "/?q=zzzz" },

  // The shell.
  { name: "sidebar-collapsed", url: "/", widths: DESKTOP, steps: [["click", "[data-slot=sidebar-menu-button]", "Collapse sidebar"]] },
  { name: "sidebar-collapsed-site", url: "/site/?s=cms", widths: DESKTOP, steps: [["store", "sidebar-collapsed", "1"]] },
  { name: "sidebar-collapsed-tooltip", url: "/", widths: DESKTOP, steps: [["store", "sidebar-collapsed", "1"], ["hover", "[data-slot=sidebar-menu-button]", "Activity"], ["wait", "[data-slot=tooltip-content]"]] },
  { name: "theme-switched", url: "/", widths: DESKTOP, steps: [["click", "[data-slot=sidebar-menu-button]", " mode"]] },
  { name: "focus-keyboard", url: "/", steps: [["key", "Tab", 3]] },
  { name: "focus-keyboard-table", url: "/", steps: [["key", "Tab", 14]] },

  // Each kind of popup.
  { name: "popover", url: "/", steps: [["click", "[data-slot=popover-trigger]", "About Sites"], ["wait", "[data-slot=popover-content]"]] },
  { name: "tooltip", url: "/", steps: [["hover", "[data-slot=tooltip-trigger]", "Certificate error"], ["wait", "[data-slot=tooltip-content]"]] },
  { name: "menu-row", url: "/", widths: DESKTOP, steps: [["click", "[data-slot=dropdown-menu-trigger]", "Actions for careers"], ["wait", "[data-slot=dropdown-menu-content]"]] },
  { name: "menu-sort", url: "/", widths: DESKTOP, steps: [["click", "[data-slot=dropdown-menu-trigger]", "Sort:"], ["wait", "[data-slot=dropdown-menu-content]"]] },
  { name: "menu-facet", url: "/", widths: DESKTOP, steps: [["click", "[data-slot=dropdown-menu-trigger]", "Access:"], ["wait", "[data-slot=dropdown-menu-content]"]] },
  { name: "menu-facet-keyboard", url: "/", widths: DESKTOP, steps: [["click", "[data-slot=dropdown-menu-trigger]", "Kind:"], ["wait", "[data-slot=dropdown-menu-content]"], ["key", "ArrowDown", 2]] },
  { name: "menu-more", url: "/", widths: PHONE, steps: [["click", "[data-slot=dropdown-menu-trigger]", "More"], ["wait", "[data-slot=dropdown-menu-content]"]] },
  { name: "menu-switcher", url: "/site/?s=cms", steps: [["click", "[data-slot=dropdown-menu-trigger]", "cms"], ["wait", "[data-slot=dropdown-menu-content]"]] },
  { name: "menu-export", url: "/activity/", steps: [["click", "[data-slot=dropdown-menu-trigger]", "Export"], ["wait", "[data-slot=dropdown-menu-content]"]] },
  { name: "sheet-activity", url: "/activity/", steps: [["click", "button", "Refused pastebin.com:443"], ["wait", "[data-slot=sheet-content]"]] },
  { name: "sheet-token", url: "/tokens/", steps: [["click", "button", "Laptop"], ["wait", "[data-slot=sheet-content]"]] },
  { name: "sheet-service", url: "/site/services/?s=playground", steps: [["click", "button", "api, Server"], ["wait", "[data-slot=sheet-content]"]] },
  { name: "sheet-filters", url: "/", widths: PHONE, steps: [["click", "button", "Filter"], ["wait", "[data-slot=sheet-content]"]] },
  { name: "dialog-unlock", url: "/tokens/", steps: [["click", "button", "New token"], ["wait", "[data-slot=dialog-content]"]] },
  { name: "backups-details", url: "/site/backups/?s=cms", steps: [["click", "button", "Details"]] },

  // What an unlock opens. Each of these writes to the bench: they come last.
  { name: "dialog-new-token", url: "/tokens/", steps: [["click", "button", "New token"], ["unlock"], ["wait", "[data-slot=dialog-content]"]] },
  { name: "dialog-rename", url: "/site/?s=cms", steps: [["click", "button", "Rename"], ["unlock"], ["wait", "[data-slot=dialog-content]"]] },
  { name: "secrets-unlocked", url: "/site/secrets/?s=cms", steps: [["click", "button", "Set DATABASE_KEY"], ["unlock"], ["wait", "[data-slot=dialog-content]"]] },
  { name: "select", url: "/site/secrets/?s=cms", steps: [["click", "button", "Set DATABASE_KEY"], ["unlock"], ["click", "button", "Generate on the server"], ["click", "[data-slot=select-trigger]"], ["wait", "[data-slot=select-content]"]] },
  { name: "alert-remove-guest", url: "/site/access/?s=cms", steps: [["click", "button", "Remove client@example.org"], ["unlock"], ["wait", "[data-slot=alert-dialog-content]"]] },
  { name: "alert-revoke-token", url: "/tokens/", steps: [["click", "[data-slot=dropdown-menu-trigger]", "Actions for Laptop"], ["click", "[role=menuitem]", "Revoke"], ["unlock"], ["wait", "[data-slot=alert-dialog-content]"]] },
];

const REFUSED: State = { name: "signin-unavailable", url: "/", mode: "signed-out", steps: [["click", "input[type=password]"], ["type", "demo"], ["key", "Enter"], ["wait", "[role=alert]"]] };

/** The pages a variant changes, on the site that shows it. */
const variant = (name: string, env: Record<string, string>, slug = "cms", more: State[] = []): Variant => ({ name, env, states: [...pages(slug), ...more] });

export const VARIANTS: Variant[] = [
  { name: "default", env: {}, states: DEFAULT },
  variant("empty", { BENCH_EMPTY: "1" }),
  variant("fresh", { BENCH_FRESH: "1" }, "dashboard"),
  variant("fresh-platform-down", { BENCH_FRESH: "1", BENCH_PLATFORM_DOWN: "1" }, "portal"),
  variant("platform-down", { BENCH_PLATFORM_DOWN: "1" }, "portal"),
  variant("stale", { BENCH_STALE: "1" }),
  // With no steward nobody signs in: the password is checked through it. What is left to see is the refusal.
  { name: "no-steward", env: { BENCH_NO_STEWARD: "1" }, states: [REFUSED] },
  variant("no-portal", { BENCH_NO_PORTAL: "1" }),
  { name: "no-steward-no-portal", env: { BENCH_NO_STEWARD: "1", BENCH_NO_PORTAL: "1" }, states: [REFUSED] },
  variant("no-egress", { BENCH_NO_EGRESS: "1" }),
  variant("no-backups", { BENCH_NO_BACKUPS: "1" }),
  variant("old-steward", { BENCH_OLD_STEWARD: "1" }),
  variant("showcase", { BENCH_SHOWCASE: "1" }),
  variant("alerting-none", { BENCH_ALERTING: "none" }),
  variant("alerting-empty", { BENCH_ALERTING: "empty" }, "cms", [
    { name: "guide-heartbeat", url: "/server/", steps: [["click", "button", "Set up (Heartbeat)"], ["unlock"], ["wait", "[data-slot=dialog-content]"]] },
    // The toast stays seven seconds: long enough for its picture.
    { name: "toast", url: "/", steps: [["click", "button", "Setup guide options"], ["click", "[role=menuitem]", "Hide the setup guide"], ["wait", "button[aria-label=Dismiss]"]] },
  ]),
  variant("alerting-failed", { BENCH_ALERTING: "failed" }),
  // A tailnet-only server: Tailscale's mark beside the zone and beside a site's address.
  variant("tailnet-only", { SITESOLIDE_TAILNET_ONLY: "1" }),
];
