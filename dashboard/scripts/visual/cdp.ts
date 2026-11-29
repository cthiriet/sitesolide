/**
 * Headless Chrome driven over the DevTools protocol, from Bun and with no
 * dependency: what scripts/visual/capture.ts needs and nothing more. One
 * browser, one WebSocket, and a session per tab (`flatten`), each tab in a
 * browser context of its own so that cookies and localStorage never leak
 * from one capture to the next.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = process.env.CHROME ?? "/usr/bin/google-chrome";

type Pending = { resolve: (value: any) => void; reject: (reason: Error) => void; method: string };
type Listener = (params: any) => void;

export type Browser = {
  send: (method: string, params?: object, sessionId?: string) => Promise<any>;
  on: (sessionId: string, listener: (method: string, params: any) => void) => void;
  off: (sessionId: string) => void;
  close: () => Promise<void>;
};

/** A port nothing listens on, asked of the kernel. */
export function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}

/**
 * Starts Chrome with a throwaway profile. The flags are the ones that keep
 * two runs identical: a scale factor of one, no LCD text, sRGB, scrollbars
 * hidden, English, and no first-run or background work.
 */
export async function launch(): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), "visual-chrome-"));
  const port = freePort();
  const chrome = Bun.spawn(
    [
      CHROME,
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--no-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-extensions",
      "--disable-sync",
      "--disable-gpu",
      "--disable-lcd-text",
      // A tile painted again in part did not always match one painted whole.
      "--disable-partial-raster",
      "--disable-skia-runtime-opts",
      "--num-raster-threads=1",
      "--disable-font-subpixel-positioning",
      "--font-render-hinting=none",
      "--force-color-profile=srgb",
      "--force-device-scale-factor=1",
      "--hide-scrollbars",
      "--lang=en-US",
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore", env: { ...process.env, TZ: "UTC", LANG: "en_US.UTF-8", LANGUAGE: "en_US" } },
  );

  let endpoint: string | undefined;
  for (let attempt = 0; attempt < 100 && endpoint === undefined; attempt++) {
    try {
      const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as { webSocketDebuggerUrl: string };
      endpoint = version.webSocketDebuggerUrl;
    } catch {
      await Bun.sleep(100);
    }
  }
  if (endpoint === undefined) {
    chrome.kill();
    throw new Error(`Chrome did not open its DevTools port: ${CHROME}`);
  }

  const socket = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("DevTools socket refused"));
  });

  let next = 0;
  const pending = new Map<number, Pending>();
  const listeners = new Map<string, (method: string, params: any) => void>();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data as string);
    if (message.id !== undefined) {
      const waiting = pending.get(message.id);
      if (waiting === undefined) return;
      pending.delete(message.id);
      if (message.error !== undefined) waiting.reject(new Error(`${waiting.method}: ${message.error.message}`));
      else waiting.resolve(message.result);
      return;
    }
    if (message.sessionId !== undefined) listeners.get(message.sessionId)?.(message.method, message.params);
  };

  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = ++next;
        pending.set(id, { resolve, reject, method });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
      }),
    on: (sessionId, listener) => void listeners.set(sessionId, listener),
    off: (sessionId) => void listeners.delete(sessionId),
    close: async () => {
      socket.close();
      chrome.kill();
      await chrome.exited;
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

export type ConsoleEntry = { kind: "console" | "exception" | "log"; level: string; text: string };

export type Tab = {
  send: (method: string, params?: object) => Promise<any>;
  /** Evaluates an expression in the page, awaiting a promise, and returns its value. */
  evaluate: <T = unknown>(expression: string) => Promise<T>;
  /** What the page wrote to its console since the last call, and empties it. */
  drainConsole: () => ConsoleEntry[];
  /** The number of requests in flight. */
  inFlight: () => number;
  /** Forgets the requests of a page that was left: one held back never reports its end. */
  forgetRequests: () => void;
  /** The requests started since the last call, and empties the list. */
  drainRequests: () => string[];
  /** Hands one protocol event of this tab to a listener. */
  on: (method: string, listener: (params: any) => void) => void;
  close: () => Promise<void>;
};

/** A tab in a browser context of its own. */
export async function openTab(browser: Browser): Promise<Tab> {
  const { browserContextId } = await browser.send("Target.createBrowserContext", { disposeOnDetach: true });
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (method: string, params: object = {}) => browser.send(method, params, sessionId);

  let entries: ConsoleEntry[] = [];
  let requests: string[] = [];
  const flying = new Set<string>();
  const handlers: Record<string, Listener> = {
    "Runtime.consoleAPICalled": (params) => {
      const text = (params.args as { value?: unknown; description?: string }[])
        .map((arg) => (arg.value !== undefined ? String(arg.value) : (arg.description ?? "")))
        .join(" ");
      entries.push({ kind: "console", level: params.type, text });
    },
    "Runtime.exceptionThrown": (params) => {
      const details = params.exceptionDetails;
      entries.push({ kind: "exception", level: "error", text: details.exception?.description ?? details.text });
    },
    "Log.entryAdded": (params) => {
      entries.push({ kind: "log", level: params.entry.level, text: `${params.entry.text} ${params.entry.url ?? ""}`.trim() });
    },
    "Network.requestWillBeSent": (params) => {
      flying.add(params.requestId);
      requests.push(`${params.request.method} ${params.request.url}`);
    },
    "Network.loadingFinished": (params) => void flying.delete(params.requestId),
    "Network.loadingFailed": (params) => void flying.delete(params.requestId),
  };
  browser.on(sessionId, (method, params) => handlers[method]?.(params));

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Network.enable");

  return {
    send,
    evaluate: async (expression) => {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails !== undefined) {
        throw new Error(`evaluate: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}\n${expression.slice(0, 200)}`);
      }
      return result.result.value;
    },
    drainConsole: () => {
      const drained = entries;
      entries = [];
      return drained;
    },
    inFlight: () => flying.size,
    forgetRequests: () => flying.clear(),
    drainRequests: () => {
      const drained = requests;
      requests = [];
      return drained;
    },
    on: (method, listener) => void (handlers[method] = listener),
    close: async () => {
      browser.off(sessionId);
      await browser.send("Target.closeTarget", { targetId }).catch(() => {});
      await browser.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
    },
  };
}

/** A click of the left button at a point of the viewport. */
export async function clickAt(tab: Tab, x: number, y: number) {
  await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await tab.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await tab.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

export async function moveTo(tab: Tab, x: number, y: number) {
  await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
}

const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Escape: { code: "Escape", keyCode: 27 },
  Tab: { code: "Tab", keyCode: 9 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
};

/** A key pressed and released, the way a keyboard does it: focus then shows its ring. */
export async function press(tab: Tab, key: keyof typeof KEYS & string) {
  const { code, keyCode, text } = KEYS[key]!;
  await tab.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, ...(text === undefined ? {} : { text }) });
  await tab.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode });
}

export async function type(tab: Tab, text: string) {
  await tab.send("Input.insertText", { text });
}
