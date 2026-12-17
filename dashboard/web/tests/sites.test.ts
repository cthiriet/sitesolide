import { describe, expect, test } from "bun:test"
import {
  siteAccess,
  siteAddress,
  serviceState,
  computeCpuShare,
  serviceSummaryOf,
  siteWeight,
  memoryReading,
} from "../src/lib/sites"
import { rowClickOutcome } from "../src/lib/rows"
import type { Click } from "../src/lib/pages"
import { scheduledService, service, site, siteService } from "./factory"

const MO = 1024 ** 2
const DAY = 24 * 3600_000
const NOW = 1_800_000_000_000

describe("main address", () => {
  const name = "agency.test"

  test("a project that serves no page says so beside its address", () => {
    expect(siteAddress(site({ headless: true }))).toEqual({
      href: "https://calendar.test-zone.invalid",
      text: "calendar.test-zone.invalid",
      note: { text: "Runs in the background, serves no page", warn: false },
    })
  })

  test("with no domain, the preview address alone", () => {
    expect(siteAddress(site())).toEqual({
      href: "https://calendar.test-zone.invalid",
      text: "calendar.test-zone.invalid",
      note: null,
    })
  })

  test("a domain that is active and routed becomes the main link, the preview address moves below", () => {
    const address = siteAddress(site({ domain: { name, aliases: [], active: true, route: true } }))
    expect(address.href).toBe("https://agency.test")
    expect(address.note).toEqual({ text: "calendar.test-zone.invalid", warn: false })
  })

  test("a domain declared but not activated is pending", () => {
    const address = siteAddress(site({ domain: { name, aliases: [], active: false, route: false } }))
    expect(address.href).toBe("https://calendar.test-zone.invalid")
    expect(address.note).toEqual({ text: "Pending: agency.test", warn: false })
  })

  /** Active but not routed, the domain does not answer: the link stays on the preview address, which does. */
  test("a domain that is active but not routed raises an alert and does not become the link", () => {
    const address = siteAddress(site({ domain: { name, aliases: [], active: true, route: false } }))
    expect(address.href).toBe("https://calendar.test-zone.invalid")
    expect(address.note).toEqual({ text: "agency.test not routed", warn: true })
  })

  test("a domain that is routed but no longer active raises an alert too", () => {
    const address = siteAddress(site({ domain: { name, aliases: [], active: false, route: true } }))
    expect(address.note).toEqual({ text: "agency.test routed, not active", warn: true })
  })
})

describe("a site's door", () => {
  const portal = (wanted: boolean, installed: boolean) => ({ wanted, installed, exemptions: ["/callbacks/*"] })
  const lock = (closed: boolean, code: string | null) => ({
    closed,
    code,
    url: code === null ? null : `https://a.test-zone.invalid/?key=${code}`,
  })

  test("a code in effect on a closed site is shown with its link", () => {
    expect(siteAccess(site({ lock: lock(true, "K7PM4Q") }))).toEqual({
      kind: "code",
      code: "K7PM4Q",
      url: "https://a.test-zone.invalid/?key=K7PM4Q",
    })
  })

  test("a code asked for and none on the server is a disagreement", () => {
    expect(siteAccess(site({ lock: lock(true, null) }))).toMatchObject({ kind: "mismatch", key: "lock-without-code" })
  })

  test("a restricted site is shown with its public paths", () => {
    expect(siteAccess(site({ portal: portal(true, true) }))).toEqual({ kind: "portal", exemptions: ["/callbacks/*"] })
  })

  test("neither a code nor a restriction: public", () => {
    expect(siteAccess(site())).toEqual({ kind: "open" })
  })

  /** The worst possible state: the owner believes the site closed, Caddy serves it in the clear. */
  test("a portal requested but missing from the block is an anomaly, before everything else", () => {
    expect(siteAccess(site({ portal: portal(true, false), lock: lock(true, "K7PM4Q") }))).toEqual({
      kind: "mismatch",
      key: "portal-absent",
      label: "Restricted in sitesolide.json, public on the server",
    })
  })

  test("every disagreement has its key and its label", () => {
    expect(siteAccess(site({ portal: portal(false, true) }))).toMatchObject({
      key: "portal-extra",
      label: "Restricted on the server, public in sitesolide.json",
    })
    expect(siteAccess(site({ lock: lock(false, "K7PM4Q") }))).toMatchObject({
      key: "code-without-lock",
      label: "A code on the server, none in sitesolide.json",
    })
    expect(siteAccess(site({ lock: lock(true, null) }))).toMatchObject({
      key: "lock-without-code",
      label: "A code in sitesolide.json, none on the server",
    })
  })
})

describe("a service's state", () => {
  test("an active service is running", () => {
    expect(serviceState(site())).toEqual({ tone: "ok", label: "Running" })
  })

  test("a static site serves files, without judgement", () => {
    expect(serviceState(site({ type: "static", service: null }))).toEqual({ tone: "neutral", label: "Static files" })
  })

  test("a folder with no manifest and no unit has no service to judge", () => {
    expect(serviceState(site({ type: "no-manifest", service: null }))).toEqual({ tone: "neutral", label: "No manifest" })
  })

  /** The anchor of a project whose every service is scheduled: it runs nothing, and stays active to keep their timers armed. */
  test("an anchor that stays active reads Scheduled, never Running nor Down", () => {
    expect(serviceState(site({ service: service({ subState: "exited" }) }))).toEqual({ tone: "ok", label: "Scheduled" })
  })

  /** As in the server's discrepancies: any app that is not running is an error. */
  test("an app that is not running is in error, and the word says how", () => {
    expect(serviceState(site({ service: null }))).toEqual({ tone: "error", label: "Down" })
    expect(serviceState(site({ service: service({ active: "failed", subState: "failed" }) }))).toEqual({
      tone: "error",
      label: "Down",
    })
    expect(serviceState(site({ service: service({ active: "inactive", subState: "dead" }) }))).toMatchObject({ label: "Down" })
    expect(serviceState(site({ service: service({ active: "activating", subState: "auto-restart" }) }))).toEqual({
      tone: "error",
      label: "Restarting",
    })
    expect(serviceState(site({ service: service({ active: "activating", subState: "start" }) }))).toMatchObject({
      tone: "error",
      label: "Starting",
    })
    expect(serviceState(site({ service: service({ active: "deactivating", subState: "stop" }) }))).toMatchObject({
      label: "Stopping",
    })
  })
})

describe("a service's summary", () => {
  test("a static site has no service, and that is not a failure", () => {
    expect(serviceSummaryOf(site({ type: "static", service: null }), NOW)).toEqual({ kind: "static" })
  })

  test("an app with no loaded unit is stopped", () => {
    expect(serviceSummaryOf(site({ service: null }), NOW)).toEqual({
      kind: "stopped",
      state: "not loaded",
      restarts: null,
    })
  })

  test("a folder with no manifest and no unit has nothing to show", () => {
    expect(serviceSummaryOf(site({ type: "no-manifest", service: null }), NOW)).toEqual({ kind: "none" })
  })

  test("a downed service shows its state and its restarts", () => {
    expect(serviceSummaryOf(site({ service: service({ active: "activating", restarts: 7 }) }), NOW)).toEqual({
      kind: "stopped",
      state: "activating",
      restarts: "7 restarts",
    })
  })

  test("an active service shows its memory over its ceiling, its CPU share and its uptime", () => {
    const summary = serviceSummaryOf(
      site({
        service: service({ memory: 61 * MO, peak: 88 * MO, limit: 256 * MO, since: NOW - 13 * DAY, cpuShare: 3.4 }),
      }),
      NOW,
    )
    expect(summary).toEqual({
      kind: "active",
      memory: "61 of 256 MB",
      percent: 24,
      level: "normal",
      cpu: "3% CPU",
      since: "up 13d",
      restarts: null,
      services: null,
      next: null,
    })
  })

  test("with no ceiling, the memory alone and no bar", () => {
    expect(serviceSummaryOf(site({ service: service({ memory: 61 * MO, limit: null }) }), NOW)).toMatchObject({
      memory: "61 MB",
      percent: null,
    })
  })

  test("with no measured CPU share and no date, nothing is written rather than a zero", () => {
    expect(serviceSummaryOf(site({ service: service({ since: null, cpuShare: null }) }), NOW)).toMatchObject({
      cpu: null,
      since: null,
    })
  })

  test("the restarts are counted, singular as well as plural", () => {
    expect(serviceSummaryOf(site({ service: service({ restarts: 4 }) }), NOW)).toMatchObject({
      restarts: "4 restarts",
    })
    expect(serviceSummaryOf(site({ service: service({ restarts: 1 }) }), NOW)).toMatchObject({
      restarts: "1 restart",
    })
  })

  /** The bar follows the service's thresholds: the peak warns, the current memory alarms. */
  test("the bar is capped at one hundred and takes the service's level", () => {
    expect(serviceSummaryOf(site({ service: service({ memory: 300 * MO, limit: 256 * MO }) }), NOW)).toMatchObject({
      percent: 100,
      level: "critical",
    })
    expect(
      serviceSummaryOf(site({ service: service({ memory: 120 * MO, peak: 210 * MO, limit: 256 * MO }) }), NOW),
    ).toMatchObject({ level: "warn" })
  })

  test("a tiny share of a core is not rounded to zero", () => {
    expect(computeCpuShare(0.3)).toBe("<1%")
    expect(computeCpuShare(0)).toBe("0%")
    expect(computeCpuShare(142.6)).toBe("143%")
  })
})

describe("click on a row", () => {
  const click = (partial: Partial<Click> = {}): Click => ({
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    ...partial,
  })

  test("a plain click opens the card inside the page", () => {
    expect(rowClickOutcome(click(), false, "")).toBe("page")
  })

  test("Cmd, Ctrl and the middle button open a new tab, as on a link", () => {
    expect(rowClickOutcome(click({ metaKey: true }), false, "")).toBe("tab")
    expect(rowClickOutcome(click({ ctrlKey: true }), false, "")).toBe("tab")
    expect(rowClickOutcome(click({ button: 1 }), false, "")).toBe("tab")
  })

  test("a click on a link, a button or a field belongs to it", () => {
    expect(rowClickOutcome(click(), true, "")).toBeNull()
    expect(rowClickOutcome(click({ button: 1 }), true, "")).toBeNull()
    expect(rowClickOutcome(click({ defaultPrevented: true }), false, "")).toBeNull()
  })

  /** Selecting an address or a number to copy it must not leave the page. */
  test("a click that ends a text selection does not navigate", () => {
    expect(rowClickOutcome(click(), false, "cms.test-zone.invalid")).toBeNull()
  })

  test("the right click, Shift and Alt do nothing", () => {
    expect(rowClickOutcome(click({ button: 2 }), false, "")).toBeNull()
    expect(rowClickOutcome(click({ shiftKey: true }), false, "")).toBeNull()
    expect(rowClickOutcome(click({ altKey: true }), false, "")).toBeNull()
  })
})

describe("a project of several services in the inventory", () => {
  const MB = 1024 ** 2
  const running = (memory: number, limit: number, cpuShare: number) =>
    service({ memory: memory * MB, peak: memory * MB, limit: limit * MB, cpuShare })

  test("its figures are the sum of its services, and their count is said", () => {
    const summary = serviceSummaryOf(
      site({
        service: running(47, 256, 1),
        services: [
          siteService({ name: "web", unit: "lab", main: true, port: 3050, listening: true, service: running(47, 256, 1) }),
          siteService({ name: "api", unit: "lab.api", port: 3051, listening: true, routes: ["/v1/*"], service: running(38, 256, 1) }),
          siteService({ name: "worker", unit: "lab.worker", port: 3052, listening: true, internal: true, service: running(237, 768, 2) }),
        ],
      }),
      NOW,
    )
    expect(summary).toMatchObject({ kind: "active", memory: "322 MB of 1.3 GB", cpu: "4% CPU", services: "3 services", next: null })
  })

  /** An idle scheduled service has no memory to read: counting it would blank the whole project's figures. */
  test("a scheduled service between two runs neither blanks nor weighs on the sum, a running one weighs what it weighs", () => {
    const web = siteService({ name: "web", unit: "shop", main: true, service: running(47, 256, 1) })
    const queue = siteService({ name: "queue", unit: "shop.queue", kind: "worker", internal: true, service: running(30, 256, 1) })
    const idle = scheduledService(NOW, { unit: "shop.sync" })
    expect(serviceSummaryOf(site({ service: running(47, 256, 1), services: [web, queue, idle] }), NOW)).toMatchObject({
      memory: "77 of 512 MB",
      cpu: "2% CPU",
      services: "3 services",
    })
    const busy = scheduledService(NOW, { unit: "shop.sync", service: running(100, 512, 50) })
    expect(serviceSummaryOf(site({ service: running(47, 256, 1), services: [web, queue, busy] }), NOW)).toMatchObject({
      memory: "177 MB of 1.0 GB",
      cpu: "52% CPU",
    })
  })

  test("a worker that is down still makes the sum unknown, as any service that runs for good", () => {
    const web = siteService({ name: "web", unit: "shop", main: true, service: running(47, 256, 1) })
    const down = siteService({ kind: "worker", internal: true, service: service({ active: "failed", memory: null }) })
    expect(serviceSummaryOf(site({ service: running(47, 256, 1), services: [web, down] }), NOW)).toMatchObject({ memory: "-" })
  })

  test("a project whose every service is scheduled weighs nothing between runs, and says when the next one comes", () => {
    const anchor = service({ subState: "exited", memory: null, peak: null, limit: null, cpuShare: null })
    const reports = site({
      service: anchor,
      services: [
        scheduledService(NOW, { name: "weekly", unit: "reports.weekly" }, { next: NOW + 3 * DAY }),
        scheduledService(NOW, { name: "daily", unit: "reports.daily" }, { next: NOW + 5 * 3600_000 }),
      ],
    })
    expect(serviceSummaryOf(reports, NOW)).toMatchObject({
      kind: "active",
      memory: null,
      percent: null,
      cpu: null,
      services: "2 services",
      next: "next run in 5h",
    })
    expect(serviceState(reports)).toEqual({ tone: "ok", label: "Scheduled" })
  })

  /** What the Memory sort orders by: the sum the summary writes, in bytes. */
  test("its weight is the same sum, and nothing while its main unit is not running", () => {
    const web = siteService({ name: "web", unit: "shop", main: true, service: running(47, 256, 1) })
    const queue = siteService({ name: "queue", unit: "shop.queue", kind: "worker", internal: true, service: running(30, 256, 1) })
    expect(siteWeight(site({ service: running(47, 256, 1), services: [web, queue] }))).toMatchObject({ counted: 2, memory: 77 * MB, limit: 512 * MB })
    expect(siteWeight(site({ service: service({ active: "failed" }) }))).toMatchObject({ counted: 0, memory: null })
    expect(siteWeight(site({ type: "static", service: null }))).toMatchObject({ counted: 0, memory: null })
  })

  test("a single service keeps its own figures, with no count", () => {
    expect(serviceSummaryOf(site(), NOW)).toMatchObject({ kind: "active", services: null })
  })
})

describe("a service's memory reading", () => {
  const MB = 1024 ** 2

  test("the tooltip says the figure leaves the file cache out, and that the peak is the highest seen", () => {
    expect(memoryReading(47 * MB, 60 * MB, 256 * MB, true, true)).toEqual({
      percent: 18,
      level: "normal",
      text: "47 of 256 MB",
      title: "47 MB of its 256 MB limit, 18%, reclaimable file cache excluded; highest seen 60 MB, 23%",
    })
    expect(memoryReading(40 * MB, null, null, false, true).title).toBe("40 MB, reclaimable file cache excluded, no memory limit")
  })

  test("a figure the collector could not split is MemoryCurrent, and claims nothing about the cache", () => {
    expect(memoryReading(250 * MB, null, 256 * MB).title).toBe("250 MB of its 256 MB limit, 98%")
  })

  test("a project's weight leaves the cache out only when every service counted does", () => {
    const web = siteService({ name: "web", unit: "shop", main: true, service: service({ memory: 47 * MB }) })
    const queue = (workingSet: boolean) =>
      siteService({ name: "queue", unit: "shop.queue", kind: "worker", internal: true, service: service({ memory: 30 * MB, workingSet }) })
    expect(siteWeight(site({ service: service({ memory: 47 * MB }), services: [web, queue(true)] })).workingSet).toBe(true)
    expect(siteWeight(site({ service: service({ memory: 47 * MB }), services: [web, queue(false)] })).workingSet).toBe(false)
  })
})
