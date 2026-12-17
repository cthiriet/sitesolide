/**
 * Fake sites, discrepancies and accesses for the tests, complete by default:
 * each test only states what it examines.
 */
import type {
  LogEntry,
  Discrepancy,
  FileView,
  PortalView,
  ProjectView,
  StoreFileView,
  StoreVariableView,
  StoreView,
  Service,
  ServiceView,
  Site,
  SiteService,
} from "../src/lib/types"

export function service(partial: Partial<Service> = {}): Service {
  return {
    unit: "calendar",
    loaded: true,
    active: "active",
    subState: "running",
    memory: 64 * 1024 * 1024,
    workingSet: true,
    peak: 88 * 1024 * 1024,
    cgroupPeak: 120 * 1024 * 1024,
    limit: 256 * 1024 * 1024,
    restarts: 0,
    since: null,
    cpuTotal: null,
    cpuShare: null,
    ...partial,
  }
}

export function site(partial: Partial<Site> = {}): Site {
  return {
    slug: "calendar",
    description: null,
    type: "app",
    address: "calendar.test-zone.invalid",
    headless: false,
    platform: false,
    domain: null,
    lock: { closed: false, code: null, url: null },
    portal: { wanted: false, installed: false, exemptions: [] },
    port: 3040,
    listening: true,
    service: service(),
    services: [],
    bytes: 22 * 1024 * 1024,
    deployed: null,
    publicDir: null,
    network: { outbound: false, egress: [] },
    links: [],
    secrets: [],
    ...partial,
  }
}

/** One process of a project: a public server taking every path left, unless the test says otherwise. */
export function siteService(partial: Partial<SiteService> = {}): SiteService {
  return {
    name: "web",
    unit: "calendar",
    kind: "server",
    main: false,
    port: null,
    listening: null,
    routes: null,
    internal: false,
    service: service(),
    schedule: null,
    backup: null,
    ...partial,
  }
}

/**
 * A scheduled service as the snapshot carries it: its timer active
 * (waiting), its last run a success an hour before `now`, its next one in a
 * quarter of an hour.
 */
export function scheduledService(now: number, partial: Partial<SiteService> = {}, schedule: Partial<NonNullable<SiteService["schedule"]>> = {}): SiteService {
  return siteService({
    name: "sync",
    unit: "calendar.sync",
    kind: "scheduled",
    internal: true,
    service: service({ unit: "calendar.sync", active: "inactive", subState: "dead", memory: null, cpuShare: null }),
    schedule: {
      expression: "hourly",
      timeout: "1h",
      timer: "calendar.sync.timer",
      timerState: { loaded: true, active: "active", subState: "waiting" },
      lastTrigger: now - 3600_000,
      next: now + 15 * 60_000,
      lastRun: { at: now - 3600_000 + 30_000, ok: true, result: "success", status: 0, failure: null },
      ...schedule,
    },
    ...partial,
  })
}

export function discrepancy(severity: Discrepancy["severity"], slug: string | null = "calendar", message = "m", label = "Issue"): Discrepancy {
  return { slug, severity, label, message }
}

/** One of the platform's own files, the portal's by default: the only flat files the steward lists. */
export function secretFile(partial: Partial<FileView> = {}): FileView {
  return {
    name: "portal.env",
    state: "managed",
    reason: null,
    expected: "site-portal:site-portal 0600",
    variables: ["OIDC_CLIENT_SECRET"],
    passwords: [],
    modifiedAt: 1_800_000_000_000,
    previous: false,
    restartPending: false,
    ...partial,
  }
}

export function secretService(partial: Partial<ServiceView> = {}): ServiceView {
  return { unit: "portal.service", state: "active", subState: "running", startedAt: null, ...partial }
}

export function portalView(partial: Partial<PortalView> = {}): PortalView {
  return { requested: false, installed: false, modifiable: true, reason: null, ...partial }
}

/** The portal, which has no store and lists its own file; a project with a store passes `store` and no `files`. */
export function secretProject(partial: Partial<ProjectView> = {}): ProjectView {
  return { slug: "portal", service: secretService(), files: [secretFile()], portal: portalView(), store: null, ...partial }
}

/** A project's store as the steward lists it to the owner: managed, read by its unit, nothing pending. */
export function storeView(partial: Partial<StoreView> = {}): StoreView {
  return {
    slug: "cms",
    exists: true,
    state: "managed",
    reason: null,
    variables: [],
    missing: [],
    files: [],
    build: [],
    public: [],
    unitReadsStore: true,
    modifiedAt: 1_800_000_000_000,
    restartPending: false,
    previous: false,
    may: { write: true, reveal: true, restore: true },
    ...partial,
  }
}

export function storeVariable(partial: Partial<StoreVariableView> = {}): StoreVariableView {
  return { name: "ADMIN_TOKEN", source: "store", declared: true, ...partial }
}

export function storeFile(partial: Partial<StoreFileView> = {}): StoreFileView {
  return { name: "gcp.json", state: "set", declared: true, reason: null, bytes: 2_300, modifiedAt: 1_800_000_000_000, restartPending: false, ...partial }
}

export function logEntry(partial: Partial<LogEntry> = {}): LogEntry {
  return {
    a: 1_800_000_000_000,
    operation: "set",
    result: "ok",
    actor: "owner",
    member: null,
    slug: "cms",
    file: "store",
    variable: "CMS_TOKEN",
    detail: null,
    ...partial,
  }
}
