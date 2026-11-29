#!/usr/bin/env bun
/**
 * Compares two sets of captures written by scripts/visual/capture.ts, state
 * by state: the PNG, identical or by how many pixels it differs and where;
 * the DOM, identical or its diff; what the console said.
 *
 *   bun scripts/visual/compare.ts <before> <after> [--unwrap] [--report <file>]
 *
 * `--unwrap` is for two builds that load the same page differently. It
 * compares the DOM with three things set aside, and says so with their
 * count: the element that holds the application (`<astro-island>` in one
 * build, `<div id="root">` in the other, both `display: contents`), whose
 * children are compared in its place; the elements that load the page
 * (`<script>`, `<link rel="stylesheet">`, `<link rel="modulepreload">`); and
 * the one `<style>` that gives the island its `display: contents`. Nothing of
 * that is set aside in the pictures, which are compared whole either way.
 *
 * Exits non-zero on any difference, and on any capture one of the sets
 * could not take cleanly.
 */
import { join, resolve } from "node:path";
import { decode, diffPixels, type PixelDiff } from "./png";
import type { Capture } from "./capture";

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith("--")));
const reportAt = args.includes("--report") ? args[args.indexOf("--report") + 1] : undefined;
const folders = args.filter((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--report");
if (folders.length !== 2) {
  console.error("usage: bun scripts/visual/compare.ts <before> <after> [--unwrap] [--report <file>]");
  process.exit(2);
}
const [BEFORE, AFTER] = folders.map((folder) => resolve(folder)) as [string, string];
const UNWRAP = flags.has("--unwrap");

type Index = { captures: Capture[] };
const load = async (folder: string) => new Map(((await Bun.file(join(folder, "index.json")).json()) as Index).captures.map((one) => [one.key, one]));
const before = await load(BEFORE);
const after = await load(AFTER);

// --- The pictures ----------------------------------------------------------------

async function pixelDiff(key: string): Promise<PixelDiff> {
  const [a, b] = await Promise.all([BEFORE, AFTER].map(async (folder) => decode(new Uint8Array(await Bun.file(join(folder, `${key}.png`)).arrayBuffer()))));
  return diffPixels(a!, b!);
}

// --- The DOM ---------------------------------------------------------------------

const indentOf = (line: string) => line.length - line.trimStart().length;
const WRAPPERS = [/^<astro-island /, /^<div id="root" style="display: ?contents;?">$/];
const LOADERS = [/^<script[ >]/, /^<link [^>]*rel="(stylesheet|modulepreload)"/];
const ISLAND_STYLE = /^<style>$/;
const ISLAND_RULE = /^"astro-island,astro-slot,astro-static-slot\{display:contents\}"$/;

const setAside = new Map<string, number>();
const note = (what: string) => setAside.set(what, (setAside.get(what) ?? 0) + 1);

/** The DOM with the application's holder replaced by its children and the loading elements removed. */
function unwrap(dom: string): string {
  const out: string[] = [];
  const lines = dom.split("\n");
  // The indents of the holders we are inside of: their descendants move up a level each.
  const holders: number[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const indent = indentOf(line);
    const text = line.trimStart();
    while (holders.length > 0 && text !== "" && indent <= holders[holders.length - 1]!) holders.pop();
    if (WRAPPERS.some((one) => one.test(text))) {
      note(`holder ${text.replace(/ (props|opts|uid|component-url|renderer-url|prefix|component-export)="(\\.|[^"\\])*"/g, "").replace(/ ssr=""/, "")}`);
      holders.push(indent);
      continue;
    }
    const next = lines[index + 1];
    const hasText = next !== undefined && indentOf(next) > indent && next.trimStart().startsWith('"');
    if (LOADERS.some((one) => one.test(text))) {
      note(`loader ${text.startsWith("<script") ? (/ src=/.test(text) ? "<script src>" : "<script> inline") : text.replace(/href="[^"]*"/, 'href="..."')}`);
      if (hasText) index++;
      continue;
    }
    if (ISLAND_STYLE.test(text) && hasText && ISLAND_RULE.test(next!.trimStart())) {
      note("the island's <style> astro-island,astro-slot,astro-static-slot{display:contents}");
      index++;
      continue;
    }
    out.push(line.slice(2 * holders.length));
  }
  return out.join("\n");
}

async function domDiff(key: string): Promise<string | null> {
  const [one, two] = await Promise.all([BEFORE, AFTER].map((folder) => Bun.file(join(folder, `${key}.dom`)).text()));
  const a = UNWRAP ? unwrap(one!) : one!;
  const b = UNWRAP ? unwrap(two!) : two!;
  if (a === b) return null;
  const folder = join(process.env.TMPDIR ?? "/tmp", `visual-compare-${process.pid}`);
  await Bun.write(join(folder, "before.dom"), a);
  await Bun.write(join(folder, "after.dom"), b);
  const diff = Bun.spawnSync(["diff", "-U1", join(folder, "before.dom"), join(folder, "after.dom")], { stdout: "pipe" });
  await Bun.$`rm -rf ${folder}`.quiet();
  return diff.stdout.toString().split("\n").slice(2).join("\n");
}

// --- The comparison ---------------------------------------------------------------

type Result = { key: string; problem?: string; pixels?: PixelDiff; dom?: string; console?: string };

const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
const results: Result[] = [];
let compared = 0;
let samePictures = 0;
let sameDoms = 0;

for (const key of keys) {
  const a = before.get(key);
  const b = after.get(key);
  if (a === undefined || b === undefined) {
    results.push({ key, problem: `only in ${a === undefined ? "the second" : "the first"} set` });
    continue;
  }
  const unclean = [a, b].map((one, index) => (one.error !== undefined ? `${index === 0 ? "first" : "second"} set: ${one.error}` : !one.settled ? `${index === 0 ? "first" : "second"} set: never settled` : !one.stable ? `${index === 0 ? "first" : "second"} set: unstable` : null)).filter((one) => one !== null);
  if (unclean.length > 0) {
    results.push({ key, problem: unclean.join("; ") });
    if (a.png === "" || b.png === "") continue;
  }
  compared++;
  const result: Result = { key };
  if (a.png === b.png) samePictures++;
  else result.pixels = await pixelDiff(key);
  const dom = a.dom === b.dom && !UNWRAP ? null : await domDiff(key);
  if (dom === null) sameDoms++;
  else result.dom = dom;
  const said = (one: Capture) => JSON.stringify(one.console);
  if (said(a) !== said(b)) result.console = `first: ${said(a)}\nsecond: ${said(b)}`;
  if (result.pixels !== undefined || result.dom !== undefined || result.console !== undefined) results.push(result);
}

const stateOf = (key: string) => key.slice(0, key.lastIndexOf("/"));
const states = new Set(keys.map(stateOf));
const pictures = results.filter((one) => one.pixels !== undefined);
const doms = results.filter((one) => one.dom !== undefined);
const consoles = results.filter((one) => one.console !== undefined);
const problems = results.filter((one) => one.problem !== undefined);
const pixels = pictures.reduce((sum, one) => sum + one.pixels!.pixels, 0);
const noisy = [...before.values(), ...after.values()].filter((one) => one.console.some((entry) => entry.kind !== "log")).length;

for (const one of results) {
  console.log(`\n${one.key}`);
  if (one.problem !== undefined) console.log(`  not compared cleanly: ${one.problem.slice(0, 400)}`);
  if (one.pixels !== undefined) console.log(`  picture: ${one.pixels.pixels} pixels differ${one.pixels.box === "" ? "" : `, within ${one.pixels.box}`}${one.pixels.sizes === undefined ? "" : ` (${one.pixels.sizes})`}`);
  if (one.dom !== undefined) console.log(`  DOM:\n${one.dom.split("\n").slice(0, 24).map((line) => `    ${line.slice(0, 260)}`).join("\n")}`);
  if (one.console !== undefined) console.log(`  console:\n${one.console.split("\n").map((line) => `    ${line.slice(0, 600)}`).join("\n")}`);
}

console.log("");
console.log(`${BEFORE}\n${AFTER}`);
console.log(`${states.size} states, ${keys.length} captures, ${compared} compared`);
console.log(`pictures: ${samePictures} identical, ${pictures.length} differ, ${pixels} pixels in all`);
console.log(`DOM: ${sameDoms} identical, ${doms.length} differ${UNWRAP ? " (holder and loading elements set aside)" : ""}`);
console.log(`console: ${consoles.length} captures say something else; ${noisy} captures of the two sets carry a console error, a warning or an exception`);
if (problems.length > 0) console.log(`${problems.length} captures were not taken cleanly by one of the sets`);
if (UNWRAP) {
  console.log("set aside in the DOM, with the number of times:");
  for (const [what, count] of [...setAside].sort()) console.log(`  ${count} x ${what.slice(0, 300)}`);
}

if (reportAt !== undefined) {
  await Bun.write(reportAt, JSON.stringify({ before: BEFORE, after: AFTER, states: states.size, captures: keys.length, compared, picturesIdentical: samePictures, picturesDiffering: pictures.length, pixels, domIdentical: sameDoms, domDiffering: doms.length, consoleDiffering: consoles.length, problems: problems.length, setAside: Object.fromEntries(setAside), results }, null, 1));
}
process.exit(results.length === 0 ? 0 : 1);
