#!/usr/bin/env bun
/**
 * Captures every state of the dashboard's page, as a PNG and as its DOM, for
 * the build in `public/` (or `--public <folder>`): the proof that a change to
 * how the page is built did not change what it draws.
 *
 *   cd dashboard
 *   DASHBOARD_GALLERY=1 SITESOLIDE_BUILD_VERSION=capture bun run build
 *   bun scripts/visual/capture.ts --out /tmp/captures/before
 *   ...change the build, build again the same way...
 *   bun scripts/visual/capture.ts --out /tmp/captures/after
 *   bun scripts/visual/compare.ts /tmp/captures/before /tmp/captures/after
 *
 * The build must carry the gallery and a fixed version, as above: the
 * sidebar's footer shows the version, which otherwise names the commit.
 *
 * The states are in states.ts: every page on the default bench, the bench's
 * variants, the gallery, sign-in, the shell before the session is known, the
 * page as served before any script runs, and each kind of popup open. Each
 * is taken at 1440, 1024 and 390 px, in light and in dark.
 *
 * One job per variant, width and theme, each with a page bench and a Chrome
 * of its own: what one job writes to its bench (a sign-in and an unlock are
 * audit rows) is never read by another, and the states of a job always run in
 * the same order.
 *
 * What makes two runs of one build byte-identical:
 * - the bench's fixed-time mode (BENCH_NOW) and the same date in the page;
 * - animations and transitions ended at once, no caret (page.ts);
 * - a page is captured once its fonts are in, no request is in flight, and
 *   its DOM and size have stood still for three samples in a row;
 * - the picture is the viewport, or viewports down the page (see `shoot`);
 * - Chrome with a scale factor of one, no LCD text, sRGB, in UTC and English;
 * - a port per job, always the same.
 * Each capture is taken twice, a moment apart: a state whose two images
 * differ is retried, then listed as unstable in the index, never dropped.
 *
 *   --out <folder>      where the captures go (emptied first)
 *   --public <folder>   the build to serve, public/ by default
 *   --only <regexp>     only the captures whose `variant/state/width-theme` matches
 *   --jobs <n>          how many jobs run at once, 5 by default
 *
 * Exits non-zero when a state failed, never settled, or stayed unstable.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { clickAt, launch, moveTo, openTab, press, type, type ConsoleEntry, type Tab } from "./cdp";
import { installed } from "./page";
import { decode, diffPixels, encode, stack, type Image } from "./png";
import { NOW, THEMES, VARIANTS, WIDTHS, type State, type Step, type Theme, type Variant } from "./states";

const DASHBOARD = resolve(import.meta.dir, "..", "..");

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const out = option("out");
if (out === undefined) {
  console.error("usage: bun scripts/visual/capture.ts --out <folder> [--public <folder>] [--only <regexp>] [--jobs <n>]");
  process.exit(2);
}
const OUT = resolve(out);
const PUBLIC = resolve(option("public") ?? join(DASHBOARD, "public"));
const ONLY = option("only") === undefined ? null : new RegExp(option("only")!);
const JOBS = Number(option("jobs") ?? 5);
const FIRST_PORT = Number(process.env.VISUAL_FIRST_PORT ?? 14000);

export type Capture = {
  key: string;
  png: string;
  dom: string;
  width: number;
  height: number;
  /** The console's errors and warnings, uncaught exceptions, and the browser's own log (a failed request). */
  console: ConsoleEntry[];
  /** Why the state could not be reached, when it could not. */
  error?: string;
  settled: boolean;
  stable: boolean;
  /** What differed between the last two images of an unstable state. */
  moving?: string;
};

type Job = { variant: Variant; width: number; theme: Theme; port: number; states: State[] };

const keyOf = (variant: Variant, state: State, width: number, theme: Theme) => `${variant.name}/${state.name}/${width}-${theme}`;

const jobs: Job[] = [];
{
  let index = 0;
  for (const variant of VARIANTS) {
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        // The port depends on the job's place in the full list, not on --only.
        const port = FIRST_PORT + 2 * index++;
        const states = variant.states.filter((state) => (state.widths === undefined || state.widths.includes(width)) && (ONLY === null || ONLY.test(keyOf(variant, state, width, theme))));
        if (states.length > 0) jobs.push({ variant, width, theme, port, states });
      }
    }
  }
}

const sha256 = (bytes: Uint8Array | string) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

const children = new Set<{ kill: (signal?: number | NodeJS.Signals) => void }>();
const closers = new Set<() => Promise<void>>();
async function abort() {
  for (const child of children) child.kill("SIGTERM");
  await Promise.all([...closers].map((close) => close().catch(() => {})));
  process.exit(130);
}
process.on("SIGINT", () => void abort());
process.on("SIGTERM", () => void abort());

async function startBench(job: Job) {
  const log = Bun.file(join(OUT, "logs", `${job.variant.name}-${job.width}-${job.theme}.log`));
  const bench = Bun.spawn(["bun", "scripts/page-bench.ts"], {
    cwd: DASHBOARD,
    env: { ...process.env, ...job.variant.env, BENCH_NOW: String(NOW), BENCH_PORT: String(job.port), BENCH_PUBLIC: PUBLIC, TZ: "UTC" },
    stdout: log,
    stderr: log,
  });
  children.add(bench);
  const base = `http://localhost:${job.port}`;
  for (let attempt = 0; attempt < 200; attempt++) {
    if (bench.exitCode !== null) throw new Error(`the bench of ${job.variant.name} exited: see ${log.name}`);
    try {
      const answer = await fetch(`${base}/api/session`);
      if (answer.status !== 502) return { bench, base };
    } catch {}
    await Bun.sleep(100);
  }
  bench.kill();
  throw new Error(`the bench of ${job.variant.name} did not answer on ${base}`);
}

/** Waits until the page stands still; false when it never did. */
async function settle(tab: Tab, state: State, limit = 15_000): Promise<boolean> {
  const end = performance.now() + limit;
  let last = "";
  let same = 0;
  while (performance.now() < end) {
    let sample: string;
    try {
      sample = await tab.evaluate<string>(`document.readyState === "complete" && globalThis.__visual ? __visual.signature() : "loading"`);
    } catch {
      sample = "navigating";
    }
    // A shell held before its session keeps its requests in flight on purpose.
    const quiet = state.mode === "pending" || tab.inFlight() === 0;
    if (quiet && sample !== "loading" && sample !== "navigating" && sample === last) same++;
    else same = 0;
    last = sample;
    if (same >= 2) return true;
    await Bun.sleep(80);
  }
  return false;
}

async function waitFor(tab: Tab, expression: string, what: string, limit = 10_000) {
  const end = performance.now() + limit;
  while (performance.now() < end) {
    try {
      if (await tab.evaluate<boolean>(`Boolean(${expression})`)) return;
    } catch {}
    await Bun.sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function locate(tab: Tab, selector: string, label?: string): Promise<{ x: number; y: number }> {
  // The element may still be on its way: a menu's items, a dialog's field.
  await waitFor(tab, `globalThis.__visual && __visual.find(${JSON.stringify(selector)}, ${JSON.stringify(label ?? null)})`, `${selector}${label === undefined ? "" : ` "${label}"`}`, 6_000).catch(() => {});
  const found = await tab.evaluate<{ x: number; y: number; error?: string }>(`__visual.locate(${JSON.stringify(selector)}, ${JSON.stringify(label ?? null)})`);
  if (found.error !== undefined) throw new Error(found.error);
  return found;
}

async function perform(tab: Tab, state: State, step: Step) {
  switch (step[0]) {
    case "click": {
      const { x, y } = await locate(tab, step[1], step[2]);
      await clickAt(tab, x, y);
      break;
    }
    case "hover": {
      const { x, y } = await locate(tab, step[1], step[2]);
      // Two moves: a pointer that arrives, as a tooltip expects, rather than one that appears.
      await moveTo(tab, x - 2, y - 2);
      await moveTo(tab, x, y);
      break;
    }
    case "key":
      for (let count = step[2] ?? 1; count > 0; count--) await press(tab, step[1]);
      break;
    case "chord":
      await tab.send("Input.dispatchKeyEvent", { type: "keyDown", key: step[1], code: `Key${step[1].toUpperCase()}`, windowsVirtualKeyCode: step[1].toUpperCase().charCodeAt(0), modifiers: 2 });
      await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key: step[1], code: `Key${step[1].toUpperCase()}`, windowsVirtualKeyCode: step[1].toUpperCase().charCodeAt(0), modifiers: 2 });
      break;
    case "type":
      await type(tab, step[1]);
      break;
    case "wait":
      await waitFor(tab, `__visual.find(${JSON.stringify(step[1])}, ${JSON.stringify(step[2] ?? null)})`, `${step[1]}${step[2] === undefined ? "" : ` "${step[2]}"`}`);
      break;
    case "gone":
      await waitFor(tab, `!__visual.find(${JSON.stringify(step[1])}, null)`, `${step[1]} to go`);
      break;
    case "unlock": {
      // The unlock dialog, by its title: other dialogs hold a password field too.
      const title = `__visual.find("[data-slot=dialog-title]", "Unlock")`;
      const asked = await waitFor(tab, title, "the unlock", 600).then(() => true, () => false);
      if (!asked) break;
      await type(tab, "demo");
      await press(tab, "Enter");
      await waitFor(tab, `!${title}`, "the unlock to close");
      break;
    }
    case "store":
      await tab.evaluate(`localStorage.setItem(${JSON.stringify(step[1])}, ${JSON.stringify(step[2])})`);
      await tab.send("Page.reload");
      break;
  }
  await settle(tab, state);
}

/** The viewport as it stands. */
async function viewport(tab: Tab): Promise<Uint8Array> {
  const { data } = await tab.send("Page.captureScreenshot", { format: "png" });
  return Buffer.from(data, "base64");
}

/**
 * The picture of a state. One with steps is the viewport where the steps
 * left it: what is open is read where it opened. A plain page is taken
 * whole, as viewports put one under the other, each half a viewport further
 * down than the one before: a row the sticky header or the phone's tabs
 * cover in one is in the clear in the next. Chrome's own capture beyond the
 * viewport is not used: it lays the page out again, and two of them in a row
 * did not always agree.
 */
async function shoot(tab: Tab, state: State): Promise<{ png: Uint8Array; width: number; height: number }> {
  const { width, height, view } = await tab.evaluate<{ width: number; height: number; view: number }>(`__visual.size()`);
  if ((state.steps ?? []).length > 0 || height <= view) return { png: await viewport(tab), width, height: view };
  const pieces: Image[] = [];
  const last = height - view;
  for (let top = 0; ; top = Math.min(top + Math.floor(view / 2), last)) {
    await tab.evaluate(`(async () => { scrollTo({ left: 0, top: ${top}, behavior: "instant" }); await __visual.frames(2) })()`);
    pieces.push(decode(await viewport(tab)));
    if (top >= last) break;
  }
  await tab.evaluate(`(async () => { scrollTo({ left: 0, top: 0, behavior: "instant" }); await __visual.frames(2) })()`);
  const whole = stack(pieces);
  return { png: encode(whole), width: whole.width, height: whole.height };
}

async function signIn(tab: Tab, base: string, state: State) {
  await tab.send("Page.navigate", { url: `${base}/` });
  await waitFor(tab, `globalThis.__visual && __visual.find("input[type=password]", null)`, "the sign-in form");
  await settle(tab, state);
  const { x, y } = await locate(tab, "input[type=password]");
  await clickAt(tab, x, y);
  await type(tab, "demo");
  await press(tab, "Enter");
  await waitFor(tab, `document.querySelector("[data-slot=sidebar-wrapper]") && !document.querySelector("input[type=password]")`, "the shell after sign-in");
}

async function runJob(job: Job): Promise<Capture[]> {
  const { bench, base } = await startBench(job);
  const browser = await launch();
  closers.add(browser.close);
  const captures: Capture[] = [];
  try {
    const tab = await openTab(browser);
    await tab.send("Emulation.setDeviceMetricsOverride", { width: job.width, height: job.width < 768 ? 844 : 900, deviceScaleFactor: 1, mobile: false });
    await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: job.theme }] });
    await tab.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    await tab.send("Emulation.setLocaleOverride", { locale: "en-US" });
    await tab.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: installed(NOW) });

    // What a paused request becomes, by the state's mode: a script that never
    // arrives, or an API that never answers.
    let mode: State["mode"];
    tab.on("Fetch.requestPaused", (params) => {
      if (mode === "static") void tab.send("Fetch.failRequest", { requestId: params.requestId, errorReason: "Aborted" }).catch(() => {});
    });

    let signedIn = false;
    for (const state of job.states) {
      const key = keyOf(job.variant, state, job.width, job.theme);
      const capture: Capture = { key, png: "", dom: "", width: 0, height: 0, console: [], settled: false, stable: false };
      const began = performance.now();
      try {
        mode = state.mode;
        await tab.send("Fetch.disable");
        if (state.mode === "signed-out") {
          await tab.send("Network.clearBrowserCookies");
          signedIn = false;
        } else if (!signedIn && state.mode !== "static") {
          await signIn(tab, base, state);
          signedIn = true;
        }
        if (state.mode === "static") await tab.send("Fetch.enable", { patterns: [{ urlPattern: "*/_assets/*.js*" }] });
        if (state.mode === "pending") await tab.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/*" }] });

        await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
        await tab.send("Page.navigate", { url: "about:blank" });
        tab.drainConsole();
        tab.forgetRequests();
        await tab.send("Page.navigate", { url: base + state.url });
        await waitFor(tab, `location.href !== "about:blank" && document.readyState === "complete" && globalThis.__visual`, "the page to load");
        capture.settled = await settle(tab, state);
        for (const step of state.steps ?? []) await perform(tab, state, step);
        capture.settled = (await settle(tab, state)) && capture.settled;

        const dom = await tab.evaluate<string>(`__visual.serialize()`);
        // Twice, a moment apart: what still moves is not a capture.
        let shot = await shoot(tab, state);
        for (let attempt = 0; attempt < 4 && !capture.stable; attempt++) {
          await Bun.sleep(250);
          await settle(tab, state);
          const again = await shoot(tab, state);
          capture.stable = Buffer.compare(shot.png, again.png) === 0;
          if (!capture.stable) {
            const moved = diffPixels(decode(shot.png), decode(again.png));
            capture.moving = `${moved.pixels} pixels${moved.box === "" ? "" : `, within ${moved.box}`}${moved.sizes === undefined ? "" : ` (${moved.sizes})`}`;
          }
          shot = again;
        }
        await Bun.write(join(OUT, `${key}.png`), shot.png);
        await Bun.write(join(OUT, `${key}.dom`), dom);
        capture.png = sha256(shot.png);
        capture.dom = sha256(dom);
        capture.width = shot.width;
        capture.height = shot.height;
      } catch (error) {
        capture.error = error instanceof Error ? error.message : String(error);
      }
      // A static page's script was refused on purpose, and the browser says so.
      capture.console = tab.drainConsole().filter((entry) => (entry.kind !== "console" || entry.level === "error" || entry.level === "warning") && state.mode !== "static");
      await tab.evaluate(`try { localStorage.clear(); sessionStorage.clear() } catch {}`).catch(() => {});
      captures.push(capture);
      if (process.env.VISUAL_VERBOSE === "1") console.log(`  ${key} ${Math.round(performance.now() - began)} ms${capture.settled ? "" : " unsettled"}${capture.stable ? "" : " unstable"}${capture.error === undefined ? "" : ` ${capture.error}`}`);
    }
    await tab.close();
  } finally {
    closers.delete(browser.close);
    await browser.close();
    bench.kill("SIGTERM");
    await bench.exited;
    children.delete(bench);
  }
  return captures;
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "logs"), { recursive: true });

const started = performance.now();
const all: Capture[] = [];
const queue = [...jobs];
let done = 0;
async function worker() {
  for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
    const label = `${job.variant.name} ${job.width} ${job.theme}`;
    try {
      const captures = await runJob(job);
      all.push(...captures);
      const bad = captures.filter((one) => one.error !== undefined || !one.settled || !one.stable).length;
      console.log(`[${++done}/${jobs.length}] ${label}: ${captures.length} captures${bad === 0 ? "" : `, ${bad} not clean`}`);
    } catch (error) {
      console.log(`[${++done}/${jobs.length}] ${label}: FAILED ${error instanceof Error ? error.message : error}`);
      for (const state of job.states) {
        all.push({ key: keyOf(job.variant, state, job.width, job.theme), png: "", dom: "", width: 0, height: 0, console: [], error: `job failed: ${error}`, settled: false, stable: false });
      }
    }
  }
}
await Promise.all(Array.from({ length: Math.min(JOBS, jobs.length) }, worker));

all.sort((a, b) => (a.key < b.key ? -1 : 1));
await Bun.write(join(OUT, "index.json"), JSON.stringify({ now: NOW, public: PUBLIC, captures: all }, null, 1));

const failed = all.filter((one) => one.error !== undefined);
const unsettled = all.filter((one) => one.error === undefined && !one.settled);
const unstable = all.filter((one) => one.error === undefined && !one.stable);
const noisy = all.filter((one) => one.console.some((entry) => entry.kind !== "log"));
const states = new Set(all.map((one) => one.key.slice(0, one.key.lastIndexOf("/"))));
console.log("");
console.log(`${all.length} captures of ${states.size} states in ${((performance.now() - started) / 1000).toFixed(0)} s, in ${OUT}`);
for (const [title, list] of [["could not be reached", failed], ["never settled", unsettled], ["unstable (two images a moment apart differ)", unstable], ["console errors, warnings or exceptions", noisy]] as const) {
  if (list.length === 0) continue;
  console.log(`${list.length} ${title}:`);
  for (const one of list.slice(0, 60)) console.log(`  ${one.key}${one.error === undefined ? "" : `: ${one.error.slice(0, 300)}`}${title.startsWith("unstable") ? `: ${one.moving}` : ""}${title.startsWith("console") ? `: ${one.console.find((entry) => entry.kind !== "log")!.text.slice(0, 300)}` : ""}`);
}
process.exit(failed.length + unsettled.length + unstable.length === 0 ? 0 : 1);
