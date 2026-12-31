import { describe, expect, test } from "bun:test";
import {
  describeRuns,
  eventFor,
  forEachLine,
  formatEvent,
  runsOf,
  type OutputEvent,
} from "../cli/output";

/** What `--json` prints, one event per line, and what `deploy` says a project runs. */
describe("events", () => {
  test("one line each, whatever the message carries", () => {
    const event: OutputEvent = { type: "file", name: "shop.service", content: "[Unit]\nDescription=Shop\n" };
    const line = formatEvent(event);
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual(event);
  });

  test("a human line is read for its kind: step, planned, warning, information", () => {
    expect(eventFor("-> build (bun run build)")).toEqual({ type: "step", message: "build (bun run build)" });
    expect(eventFor("   [dry-run] rsync -a --delete public/ x:/srv/sites/x/public/")).toEqual({
      type: "planned",
      message: "rsync -a --delete public/ x:/srv/sites/x/public/",
    });
    expect(eventFor("   !! cannot read the manifests: the loopback's project set was left as it is")).toEqual({
      type: "warning",
      message: "cannot read the manifests: the loopback's project set was left as it is",
      details: [],
    });
    expect(eventFor("   present  /etc/sitesolide/shop.env")).toEqual({ type: "info", message: "present  /etc/sitesolide/shop.env" });
  });

  test("a blank line only spaced the human output out", () => {
    expect(eventFor("")).toBeNull();
    expect(eventFor("   ")).toBeNull();
  });
});

describe("a stream read line by line", () => {
  test("chunks cut anywhere, inside a line or inside a character, give back the lines", async () => {
    const bytes = new TextEncoder().encode("first line\nsecond, Zürich\r\nlast without a break");
    const chunks = [bytes.slice(0, 3), bytes.slice(3, 21), bytes.slice(21)];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    const lines: string[] = [];
    await forEachLine(stream, (line) => lines.push(line));
    // Data, not prose: the accented word proves a character split across
    // two chunks comes back whole.
    expect(lines).toEqual(["first line", "second, Zürich", "last without a break"]);
  });

  test("with a limit, a line too long is never held whole nor handed over, and reading resumes after it", async () => {
    const long = "x".repeat(50);
    const text = `short\n${long}\nafter\n${long}`;
    const bytes = new TextEncoder().encode(text);
    // In chunks of 7 bytes: the long line arrives in pieces, none of them ending it.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
        controller.close();
      },
    });
    const lines: string[] = [];
    let overflows = 0;
    await forEachLine(stream, (line) => lines.push(line), { length: 20, onOverflow: () => overflows++ });
    expect(lines).toEqual(["short", "after"]);
    expect(overflows).toBe(2);
  });
});

describe("what deploy says a project runs", () => {
  test("a project that only serves is named as it always was", () => {
    expect(describeRuns(false, { servers: 0, workers: 0, scheduled: 0 })).toBe("static");
    expect(describeRuns(true, { servers: 1, workers: 0, scheduled: 0 })).toBe("service");
    expect(describeRuns(true, { servers: 3, workers: 0, scheduled: 0 })).toBe("3 services");
  });

  test("workers and scheduled services are counted on their own", () => {
    expect(describeRuns(true, { servers: 2, workers: 1, scheduled: 1 })).toBe("2 services, 1 worker, 1 scheduled");
    expect(describeRuns(true, { servers: 1, workers: 2, scheduled: 0 })).toBe("1 service, 2 workers");
    expect(describeRuns(true, { servers: 0, workers: 1, scheduled: 3 })).toBe("1 worker, 3 scheduled");
    expect(describeRuns(true, { servers: 0, workers: 0, scheduled: 2 })).toBe("2 scheduled");
  });

  test("the counts, by kind", () => {
    expect(runsOf([{ kind: "server" }, { kind: "scheduled" }, { kind: "worker" }, { kind: "scheduled" }])).toEqual({ servers: 1, workers: 1, scheduled: 2 });
    expect(runsOf([])).toEqual({ servers: 0, workers: 0, scheduled: 0 });
  });
});
