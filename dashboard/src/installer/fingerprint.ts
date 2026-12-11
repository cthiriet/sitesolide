/**
 * Content fingerprints in the names of a site's public files, for a manifest
 * that asks for them with `"fingerprint": true`.
 *
 * `styles.css` becomes `styles.4f3a9c2b.css`, and every page, stylesheet and
 * script that names it follows. What the rename buys is the cache: a name
 * that designates one content forever can be kept a year by every browser
 * (the Caddyfile's `@fingerprinted`), and a changed file still reaches the
 * visitor, since it arrives under a name they never saw. Without it, a
 * stylesheet is revalidated on every visit, and an image replaced under the
 * same name stays frozen in the browsers that already had it.
 *
 * Run as `installer.js --fingerprint <directory>`, by the installer, under
 * the project's own account, in the same kind of transient unit as the
 * extraction: no network, nothing of /srv but the staging directory. It works
 * on the staged `public/`, after the extraction and before anything is
 * served, so the project's repository and the workstation keep plain names,
 * and one rule serves deployments by the CLI and by deploy.sh alike.
 *
 * The site's origins come on standard input, never as arguments (see
 * ProjectRun in bin/cli/unit.ts): `{ "origins": ["https://shop.example.com"] }`.
 * It prints one line of JSON, the summary or the refusal, and exits 0 or 1.
 */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

export type FingerprintOutcome = { ok: true; files: number } | { ok: false; reason: string };

/**
 * The extensions that get a fingerprint. HTML is not among them, and the
 * whole scheme turns on that: a page keeps its name to stay reachable by its
 * URL, and it is the page, revalidated on every visit, that brings the new
 * names of everything else.
 */
const FINGERPRINTED = new Set([".css", ".js", ".mjs", ".jpg", ".jpeg", ".png", ".webp", ".avif", ".svg", ".ico", ".gif", ".woff", ".woff2"]);

/** Files whose text is read to rewrite the references they carry. */
const CARRIERS = new Set([".css", ".js", ".mjs"]);

/**
 * A name that already carries a fingerprint, from a build that lays its own:
 * left as it is, rather than fingerprinted a second time. The same shape as
 * the Caddyfile's `@fingerprinted`, eight hexadecimal digits before the
 * extension.
 */
const ALREADY = /\.[0-9a-f]{8}\.[a-z0-9]+$/;

/** What an origin may be: https, a host name, nothing after it. */
const ORIGIN_SHAPE = /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * Eight hexadecimal digits: four billion values, where a site holds a few
 * dozen files. A collision would need two different files of the same path
 * to fall on the same value, which no site of this size will see.
 */
export function fingerprint(content: Uint8Array | string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 8);
}

/**
 * `shop/photo.jpg` and `4f3a9c2b` give `shop/photo.4f3a9c2b.jpg`. Before the
 * extension, not after it: the server still derives the MIME type from the
 * extension, and Caddy still recognises the file.
 */
export function fingerprintedName(path: string, value: string): string {
  const extension = extname(path);
  return `${path.slice(0, path.length - extension.length)}.${value}${extension}`;
}

/**
 * Replaces in `text` each path of `table` by its fingerprinted name.
 *
 * Longest first: `/a/b.css.map` would otherwise see its prefix `/a/b.css`
 * rewritten first. A delimiter is required on both sides, so that
 * `/photo.jpg` rewrites neither `/photo.jpg.bak` nor `/old-photo.jpg`. Before
 * the path: a quote, the parenthesis of `url(`, a space, or the comma of a
 * `srcset`. After it: the same, plus the `?` of a query and the `#` of an
 * anchor, left in place.
 *
 * One pattern for the whole table, its alternatives longest first, and one
 * pass over the text: a pattern and a pass per path took seconds on a site of
 * a few thousand files. The new name is inserted by a function, never as a
 * replacement string, in which a `$&` or a `$1` of a file's name would expand.
 */
export function rewriteReferences(text: string, table: Map<string, string>): string {
  if (table.size === 0) return text;
  const paths = [...table.keys()].sort((a, b) => b.length - a.length);
  const escaped = paths.map((path) => path.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
  const pattern = new RegExp(String.raw`(["'(\s,])(` + escaped.join("|") + String.raw`)(?=["')\s,?#])`, "g");
  return text.replace(pattern, (_, before: string, path: string) => `${before}${table.get(path)!}`);
}

/**
 * The same paths again, behind each of the site's origins, so that absolute
 * references follow the rename too.
 *
 * An Open Graph tag must carry an absolute URL, and in
 * `https://shop.example.com/photo.jpg` what precedes `/photo.jpg` is a
 * letter, which rewriteReferences does not take for a delimiter: without
 * this, the reference kept the old name and pointed at a file that no longer
 * exists, an empty share card found out the day someone shares the page.
 * The absolute form is the longer one, so rewriteReferences, longest first,
 * replaces it before the bare path could be rewritten inside it.
 */
export function withOrigins(table: Map<string, string>, origins: string[]): Map<string, string> {
  const extended = new Map(table);
  for (const origin of origins) for (const [before, after] of table) extended.set(origin + before, origin + after);
  return extended;
}

/** The regular files under `root`, as paths relative to it; never a link followed. */
function filesUnder(root: string, below = ""): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(root, below), { withFileTypes: true })) {
    const path = below === "" ? entry.name : join(below, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(root, path));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

/**
 * Lays the fingerprints in `folder`, in place, and returns the table of
 * renames, original path to new one, both from the site's root.
 *
 * Three passes, and their order is what makes the result right. Media cite
 * nobody: they are renamed first. Stylesheets and scripts may cite media,
 * so their references are rewritten BEFORE their own fingerprint is taken,
 * which would otherwise describe a stale content. HTML comes last, and only
 * cites.
 */
export function fingerprintFolder(folder: string, origins: string[] = []): Map<string, string> {
  const files = filesUnder(folder).filter((path) => FINGERPRINTED.has(extname(path).toLowerCase()) || extname(path).toLowerCase() === ".html");
  const table = new Map<string, string>();
  const cited = () => withOrigins(table, origins);
  const renamed = (path: string) => FINGERPRINTED.has(extname(path).toLowerCase()) && !ALREADY.test(path);

  const rename = (path: string, content: Uint8Array | string) => {
    const name = fingerprintedName(path, fingerprint(content));
    renameSync(join(folder, path), join(folder, name));
    table.set(`/${path}`, `/${name}`);
  };

  // 1. Media, which cite nobody.
  for (const path of files.filter((path) => renamed(path) && !CARRIERS.has(extname(path).toLowerCase()))) {
    rename(path, readFileSync(join(folder, path)));
  }
  // 2. Stylesheets and scripts, rewritten, then fingerprinted. One that
  // already carries a fingerprint is rewritten all the same: it may cite a
  // medium renamed above.
  for (const path of files.filter((path) => CARRIERS.has(extname(path).toLowerCase()))) {
    const text = rewriteReferences(readFileSync(join(folder, path), "utf8"), cited());
    writeFileSync(join(folder, path), text);
    if (renamed(path)) rename(path, text);
  }
  // 3. HTML, which keeps its name and receives every reference.
  for (const path of files.filter((path) => extname(path).toLowerCase() === ".html")) {
    writeFileSync(join(folder, path), rewriteReferences(readFileSync(join(folder, path), "utf8"), cited()));
  }
  return table;
}

/**
 * The origins a site's pages may cite themselves under: its preview address,
 * then its own domain and that domain's aliases, active or not yet, since a
 * page written for its domain cites it before the switch.
 */
export function siteOrigins(manifest: { slug: string; domain?: { name: string; aliases?: string[] } }, zone: string): string[] {
  const hosts = [`${manifest.slug}.${zone}`];
  if (manifest.domain !== undefined) hosts.push(manifest.domain.name, ...(manifest.domain.aliases ?? []));
  return hosts.map((host) => `https://${host.toLowerCase()}`);
}

/** Reads `{ "origins": [...] }`, refusing anything but https origins. */
export function readOrigins(text: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const origins = (parsed as { origins?: unknown } | null)?.origins;
  if (!Array.isArray(origins) || origins.length > 64) return null;
  return origins.every((origin) => typeof origin === "string" && ORIGIN_SHAPE.test(origin)) ? (origins as string[]) : null;
}

/** The fingerprint mode: the origins on standard input, the summary on standard output. */
export async function fingerprintMain(directory: string | undefined, input: ReadableStream<Uint8Array>): Promise<number> {
  const answer = (outcome: FingerprintOutcome): number => {
    console.log(JSON.stringify(outcome));
    return outcome.ok ? 0 : 1;
  };
  if (directory === undefined) return answer({ ok: false, reason: "usage: installer.js --fingerprint <directory>" });
  const origins = readOrigins(await new Response(input).text());
  if (origins === null) return answer({ ok: false, reason: "the origins on standard input are not { \"origins\": [https origins] }" });
  try {
    const stat = lstatSync(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return answer({ ok: false, reason: "the public directory is not a plain directory" });
    return answer({ ok: true, files: fingerprintFolder(directory, origins).size });
  } catch (error) {
    return answer({ ok: false, reason: (error as Error).message });
  }
}
