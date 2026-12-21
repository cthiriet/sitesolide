/**
 * The access registry: per project, its guests, each a password access,
 * and its agent keys, each a key a script or an AI agent sends.
 * Held by the steward in `/var/lib/sitesolide-steward/access.json`, root
 * 0600, written atomically.
 *
 * **The registry is the steward's**, for the reason the tokens' is: one the
 * dashboard or the portal could write would let either of them let anyone
 * in. The steward reads it at every decision, so an access taken away holds
 * from the next request, and writes the portal's projection after every
 * change (projectionOf), which the portal reads again as soon as it changes.
 *
 * **A registry of before is read.** One written while people signed in with
 * a company account also named people and domains with a role, and who could
 * create projects: those are left out as it is read, and go from the file at
 * its next change. Its password accesses are kept as they stand.
 *
 * Pure: the registry comes in as a value, a new one goes out; the clock is a
 * parameter. Reading and writing the file are system.ts's.
 */
import { encodeProjection, isAccessId, isAgentName, PROJECTION_MAX_BYTES, PROJECTION_VERSION, readProjection, WHO_MAX, type AgentKey, type PasswordGrant, type Projection, type SiteAccess } from "../../borrowed/access";
import { cleanGuest } from "../../borrowed/email";
import { isValidSlug } from "../../borrowed/manifest";
import { MAX_AGENTS, MAX_ENTRIES, REGISTRY_MAX_BYTES, type AgentView, type EntryView } from "./protocol";

/** A password access as the registry keeps it: the identifier its cookie carries, the hash, the expiry. */
export type PasswordRecord = { id: string; hash: string; expiresAt: number | null };

export type Entry = {
  /** `alice@acme.com`, or the name an access was given under before the registry. */
  who: string;
  by: string;
  createdAt: number;
  updatedAt: number;
  password: PasswordRecord;
};

/**
 * An agent key as the registry keeps it: the SHA-256 of the key alone, never
 * the key. Its name is unique on its project.
 */
export type AgentRecord = {
  /** 16 characters of base64url, like a password access's identifier. */
  id: string;
  /** The name the owner gave it (isAgentName), sent to the site. */
  name: string;
  /** SHA-256 of the key, in hexadecimal. */
  hash: string;
  expiresAt: number | null;
  by: string;
  /** When this key was drawn: a key given again under the same name is a new key. */
  createdAt: number;
};

export type Registry = {
  version: 1;
  /** By slug, each project's entries, sorted by `who`. */
  projects: Record<string, Entry[]>;
  /**
   * By slug, each project's agent keys, sorted by name. Absent when there
   * are none, so that a registry without agent keys is written as before.
   */
  agents?: Record<string, AgentRecord[]>;
};

export const EMPTY_REGISTRY: Registry = { version: 1, projects: {} };

export type Refusal = { refusal: string; code?: "invalid" | "out-of-scope" | "not-found" };

/** A registry read, and how many entries of before it left out: people and domains with a role, who could create projects. */
export type Read = { registry: Registry; leftOut: number };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isDate = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

const HASH = /^[0-9a-f]{64}$/;
/**
 * A name carried over from an access given before the registry: printable
 * ASCII, a line at most. Bounded like any `who`, by an email's own length,
 * the bound the portal's projection reads with (borrowed/access.ts): one
 * bound everywhere, so that nothing this registry accepts makes the
 * projection unreadable.
 */
const LEGACY_NAME = new RegExp(`^[\\x20-\\x7e]{1,${WHO_MAX}}$`);
/** Who acted: `owner`, and before the owner alone did, `migration`, an email, a token. */
const BY = /^(owner|migration|token:[A-Za-z0-9_-]{1,64}|[^\s]{1,254})$/;

/** A name or an email, cleaned by the portal's own rules (borrowed/email.ts); or the refusal. */
export function readWho(value: unknown): string | Refusal {
  if (typeof value !== "string") return { refusal: "who: a name or an email, like alice or alice@acme.com", code: "invalid" };
  const text = value.trim();
  if (text.length > WHO_MAX) return { refusal: `who: ${WHO_MAX} characters at most, the longest an email address may be`, code: "invalid" };
  if (text.startsWith("@")) return { refusal: `${text.slice(0, 80)}: a whole domain is given access no more, name its people one by one`, code: "invalid" };
  const who = cleanGuest(text);
  if (who !== null) return who;
  return { refusal: `${JSON.stringify(text).slice(0, 80)} is neither a name, like alice, nor an email, like alice@acme.com`, code: "invalid" };
}

// --- the file ----------------------------------------------------------------------

function readPassword(value: unknown): PasswordRecord | null {
  if (!isObject(value)) return null;
  const { id, hash, expiresAt } = value;
  if (!isAccessId(id) || typeof hash !== "string" || !HASH.test(hash)) return null;
  if (expiresAt !== null && !isDate(expiresAt)) return null;
  return { id, hash, expiresAt };
}

/** An agent key, or null when it does not read. */
function readAgent(value: unknown): AgentRecord | null {
  if (!isObject(value)) return null;
  const { id, name, hash, expiresAt, by, createdAt } = value;
  if (!isAccessId(id) || !isAgentName(name) || typeof hash !== "string" || !HASH.test(hash)) return null;
  if (expiresAt !== null && !isDate(expiresAt)) return null;
  if (typeof by !== "string" || !BY.test(by) || !isDate(createdAt)) return null;
  return { id, name, hash, expiresAt, by, createdAt };
}

/** The agent keys of every project, or why they do not read. A registry of before has none. */
function readAgents(value: unknown): Record<string, AgentRecord[]> | { unreadable: string } {
  if (value === undefined) return {};
  if (!isObject(value)) return { unreadable: "access.json: its agent keys do not have the expected shape" };
  const agents: Record<string, AgentRecord[]> = {};
  for (const [slug, keys] of Object.entries(value)) {
    if (!isValidSlug(slug) || !Array.isArray(keys)) return { unreadable: `access.json: the agent keys of ${JSON.stringify(slug).slice(0, 70)} do not have the expected shape` };
    const read: AgentRecord[] = [];
    const seen = new Set<string>();
    for (const one of keys) {
      const agent = readAgent(one);
      if (agent === null) return { unreadable: `access.json: an agent key of ${slug} does not have the expected shape` };
      if (seen.has(agent.name)) return { unreadable: `access.json names the agent ${agent.name} twice on ${slug}` };
      seen.add(agent.name);
      read.push(agent);
    }
    if (read.length > 0) agents[slug] = sortAgents(read);
  }
  return agents;
}

/** An entry, `left-out` for a person or a domain of before, with a role and no password; null when it does not read. */
function readEntry(value: unknown): Entry | "left-out" | null {
  if (!isObject(value)) return null;
  const { who, role, by, createdAt, updatedAt, password } = value;
  if (typeof who !== "string" || typeof by !== "string" || !BY.test(by) || !isDate(createdAt) || !isDate(updatedAt)) return null;
  // A registry of before carried `role` on every entry: a password access was `visitor`.
  if (role !== undefined && role !== "visitor" && password !== undefined) return null;
  if (password === undefined) return "left-out";
  const record = readPassword(password);
  if (record === null || !LEGACY_NAME.test(who) || who.startsWith("@")) return null;
  return { who, by, createdAt, updatedAt, password: record };
}

/**
 * The registry's file, read and judged whole. A file that does not read is
 * not guessed at: every guest is refused until a human looks, the safe
 * failure for a list of who may open what.
 */
export function readRegistry(text: string): Read | { unreadable: string } {
  let object: unknown;
  try {
    object = JSON.parse(text);
  } catch {
    return { unreadable: "access.json is not JSON" };
  }
  if (!isObject(object) || object.version !== 1 || !isObject(object.projects)) {
    return { unreadable: "access.json does not have the expected shape" };
  }
  let leftOut = Array.isArray(object.creators) ? object.creators.length : 0;
  const projects: Record<string, Entry[]> = {};
  for (const [slug, entries] of Object.entries(object.projects)) {
    if (!isValidSlug(slug) || !Array.isArray(entries)) return { unreadable: `access.json: ${JSON.stringify(slug).slice(0, 70)} does not have the expected shape` };
    const read: Entry[] = [];
    const seen = new Set<string>();
    for (const value of entries) {
      const entry = readEntry(value);
      if (entry === null) return { unreadable: `access.json: an entry of ${slug} does not have the expected shape` };
      if (entry === "left-out") {
        leftOut++;
        continue;
      }
      if (seen.has(entry.who)) return { unreadable: `access.json names ${entry.who} twice on ${slug}` };
      seen.add(entry.who);
      read.push(entry);
    }
    if (read.length > 0) projects[slug] = sortEntries(read);
  }
  const agents = readAgents(object.agents);
  if ("unreadable" in agents) return { unreadable: agents.unreadable as string };
  return { registry: withAgentTable({ version: 1, projects }, agents), leftOut };
}

export function encodeRegistry(registry: Registry): string {
  return `${JSON.stringify(registry, null, 2)}\n`;
}

/** Sorted by `who`, the order the file and the projection keep. */
export function sortEntries(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) => (a.who < b.who ? -1 : a.who > b.who ? 1 : 0));
}

/** Sorted by name, the order the file and the projection keep. */
export function sortAgents(agents: AgentRecord[]): AgentRecord[] {
  return [...agents].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The agent keys in slug order, the table left out when it is empty. */
function withAgentTable(registry: Registry, agents: Record<string, AgentRecord[]>): Registry {
  const rest: Registry = { version: registry.version, projects: registry.projects };
  const slugs = Object.keys(agents).filter((slug) => agents[slug]!.length > 0).sort();
  if (slugs.length === 0) return rest;
  return { ...rest, agents: Object.fromEntries(slugs.map((slug) => [slug, agents[slug]!])) };
}

// --- reading -----------------------------------------------------------------------

export function entriesOf(registry: Registry, slug: string): Entry[] {
  return Object.hasOwn(registry.projects, slug) ? registry.projects[slug]! : [];
}

export function findEntry(registry: Registry, slug: string, who: string): Entry | null {
  return entriesOf(registry, slug).find((entry) => entry.who === who) ?? null;
}

export function agentsOf(registry: Registry, slug: string): AgentRecord[] {
  return registry.agents !== undefined && Object.hasOwn(registry.agents, slug) ? registry.agents[slug]! : [];
}

export function findAgent(registry: Registry, slug: string, name: string): AgentRecord | null {
  return agentsOf(registry, slug).find((agent) => agent.name === name) ?? null;
}

/** An agent key as it is shown: never the key, its hash nor its identifier. */
export function agentView(agent: AgentRecord, now: number): AgentView {
  return { name: agent.name, by: agent.by, createdAt: agent.createdAt, expiresAt: agent.expiresAt, expired: agent.expiresAt !== null && agent.expiresAt <= now };
}

/** By name: the order a list shows. */
export function agentViews(agents: AgentRecord[], now: number): AgentView[] {
  return sortAgents(agents).map((agent) => agentView(agent, now));
}

/** Does the project hold anyone at all, a guest or an agent key? */
export function holdsAny(registry: Registry, slug: string): boolean {
  return entriesOf(registry, slug).length > 0 || agentsOf(registry, slug).length > 0;
}

/** An entry as it is shown, never its password's hash nor its identifier. */
export function entryView(entry: Entry, now: number): EntryView {
  const { expiresAt } = entry.password;
  return { who: entry.who, by: entry.by, createdAt: entry.createdAt, updatedAt: entry.updatedAt, expiresAt, expired: expiresAt !== null && expiresAt <= now };
}

/** By name: the order a list shows. */
export function entryViews(entries: Entry[], now: number): EntryView[] {
  return sortEntries(entries).map((entry) => entryView(entry, now));
}

// --- changing ----------------------------------------------------------------------

/** The projects in slug order, as the file keeps them: a list read from it never depends on the order of changes. */
function withEntries(registry: Registry, slug: string, entries: Entry[]): Registry {
  const next = { ...registry.projects };
  if (entries.length === 0) delete next[slug];
  else next[slug] = sortEntries(entries);
  const projects: Record<string, Entry[]> = {};
  for (const key of Object.keys(next).sort()) projects[key] = next[key]!;
  return { ...registry, projects };
}

export type Put = { registry: Registry; entry: Entry; change: "add" | "none" };

/**
 * A password access given. Asked again for the same guest, it keeps its
 * password, which only removing it and giving it anew replaces: `password`
 * is drawn by the caller for a new one alone.
 */
export function putEntry(registry: Registry, slug: string, who: string, by: string, now: number, password: () => PasswordRecord): Put | Refusal {
  const entries = entriesOf(registry, slug);
  const found = entries.find((entry) => entry.who === who) ?? null;
  if (found !== null) return { registry, entry: found, change: "none" };
  if (entries.length >= MAX_ENTRIES) return { refusal: `${MAX_ENTRIES} guests at most on one project`, code: "invalid" };
  const entry: Entry = { who, by, createdAt: now, updatedAt: now, password: password() };
  return { registry: withEntries(registry, slug, [...entries, entry]), entry, change: "add" };
}

/** A project's agent keys set, the table kept in slug order. */
function withAgents(registry: Registry, slug: string, agents: AgentRecord[]): Registry {
  return withAgentTable(registry, { ...(registry.agents ?? {}), [slug]: sortAgents(agents) });
}

export type AgentPut = { registry: Registry; agent: AgentRecord; change: "add" | "replace" };

/**
 * An agent key given. Unlike a password access, asked again for the same
 * name it replaces the key: a key is shown once and nobody can read it
 * back, so the one way to a key that is lost is a new one, and the old one
 * stops at once. `agent` is drawn by the caller, the key with it.
 */
export function putAgent(registry: Registry, slug: string, name: string, by: string, now: number, agent: () => Omit<AgentRecord, "name" | "by" | "createdAt">): AgentPut | Refusal {
  const agents = agentsOf(registry, slug);
  const found = agents.find((one) => one.name === name) ?? null;
  if (found === null && agents.length >= MAX_AGENTS) return { refusal: `${MAX_AGENTS} agent keys at most on one project: remove one first`, code: "invalid" };
  const record: AgentRecord = { ...agent(), name, by, createdAt: now };
  const others = agents.filter((one) => one.name !== name);
  return { registry: withAgents(registry, slug, [...others, record]), agent: record, change: found === null ? "add" : "replace" };
}

export function removeAgent(registry: Registry, slug: string, name: string): { registry: Registry; agent: AgentRecord } | Refusal {
  const agents = agentsOf(registry, slug);
  const found = agents.find((one) => one.name === name);
  if (found === undefined) return { refusal: `${slug} has no agent key named ${name}`, code: "not-found" };
  return { registry: withAgents(registry, slug, agents.filter((one) => one.name !== name)), agent: found };
}

export function removeEntry(registry: Registry, slug: string, who: string): { registry: Registry; entry: Entry } | Refusal {
  const entries = entriesOf(registry, slug);
  const found = entries.find((entry) => entry.who === who);
  if (found === undefined) return { refusal: `${who} has no access to ${slug}`, code: "not-found" };
  return { registry: withEntries(registry, slug, entries.filter((entry) => entry.who !== who)), entry: found };
}

/**
 * A project removed from the machine: its entries go with it, so that a
 * project created later under the same name starts from nobody. Returns
 * what was dropped; the registry unchanged when there was nothing.
 */
export function forgetProject(registry: Registry, slug: string): { registry: Registry; dropped: Entry[]; droppedAgents: AgentRecord[] } {
  const dropped = entriesOf(registry, slug);
  const droppedAgents = agentsOf(registry, slug);
  if (dropped.length === 0 && droppedAgents.length === 0) return { registry, dropped, droppedAgents };
  return { registry: withAgents(withEntries(registry, slug, []), slug, []), dropped, droppedAgents };
}

/**
 * A project renamed on the machine: its entries move to the new slug, so
 * that the same guests open it under the new name, and the portal's
 * projection, by host, follows. Whatever the new name held, left by a
 * removal that stopped half way, is replaced. Returns how many moved.
 */
export function renameProject(registry: Registry, from: string, to: string): { registry: Registry; moved: number } {
  const entries = entriesOf(registry, from);
  const agents = agentsOf(registry, from);
  if (!holdsAny(registry, from) && !holdsAny(registry, to)) return { registry, moved: 0 };
  const entriesMoved = withEntries(withEntries(registry, from, []), to, entries);
  return { registry: withAgents(withAgents(entriesMoved, from, []), to, agents), moved: entries.length + agents.length };
}

// --- the portal's projection ---------------------------------------------------------

/**
 * Does this registry, and the projection made from it, read back whole? The
 * steward asks before it writes either: a registry it could not read again
 * would refuse everyone at the next request, and a projection the portal
 * could not read would close every restricted site to its guests. Their
 * shape, and their size in bytes, which each is read with a bound on. A
 * change that would write either is refused instead, and nothing is
 * written. Null: both read.
 */
export function readsBack(registry: Registry, projection: Projection): string | null {
  const text = encodeRegistry(registry);
  if (Buffer.byteLength(text) > REGISTRY_MAX_BYTES) return `access.json would pass the ${REGISTRY_MAX_BYTES / 1024 / 1024} MB it is read with`;
  const again = readRegistry(text);
  if ("unreadable" in again) return again.unreadable;
  const portalText = encodeProjection(projection);
  if (Buffer.byteLength(portalText) > PROJECTION_MAX_BYTES) return `the portal's projection would pass the ${PROJECTION_MAX_BYTES / 1024 / 1024} MB it is read with`;
  const portal = readProjection(portalText);
  if ("unreadable" in portal) return portal.unreadable;
  return null;
}

/**
 * What the portal reads: every project's password accesses and agent keys
 * by host, the address Caddy announces for it, each with its hash and
 * expiry. Projects
 * not deployed are carried too: the portal is asked only for a site it
 * guards, and a site deployed later finds its guests already there.
 */
export function projectionOf(registry: Registry, hostOf: (slug: string) => string | null, now: number): Projection {
  const sites: Record<string, SiteAccess> = {};
  const slugs = [...new Set([...Object.keys(registry.projects), ...Object.keys(registry.agents ?? {})])].sort();
  for (const slug of slugs) {
    const host = hostOf(slug);
    if (host === null) continue;
    const passwords: PasswordGrant[] = entriesOf(registry, slug).map((entry) => ({ id: entry.password.id, who: entry.who, hash: entry.password.hash, expiresAt: entry.password.expiresAt }));
    const agents: AgentKey[] = agentsOf(registry, slug).map((agent) => ({ id: agent.id, name: agent.name, hash: agent.hash, expiresAt: agent.expiresAt }));
    sites[host] = { slug, passwords, agents };
  }
  return { version: PROJECTION_VERSION, writtenAt: now, sites };
}
