/**
 * A stand-in for 1Password's `op` CLI, first on a PATH of its own: the tests
 * never reach the real one, whose vault is the owner's. It answers `op read
 * --no-newline op://...` alone, with the value it was given or with the
 * failure it was told to say, and records each call's arguments, so that a
 * test can prove `op` ran, or that it never did.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type FakeOp = {
  /** The folder holding `op`, to put first on a PATH. */
  folder: string;
  /** A PATH with that folder first, then `rest`. */
  path: (rest?: string) => string;
  /** The arguments of each call, one line per call. */
  calls: () => string[];
};

/** A shell word, single quoted. */
function quoted(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function fakeOp(answer: { value: string } | { failure: string }): FakeOp {
  const folder = mkdtempSync(join(tmpdir(), "fake-op-"));
  mkdirSync(folder, { recursive: true });
  const log = join(folder, "calls.log");
  const answering =
    "value" in answer
      ? `printf '%s' ${quoted(answer.value)}`
      : `echo ${quoted(answer.failure)} >&2\necho '[ERROR] a second line nobody needs' >&2\nexit 1`;
  const script = `#!/bin/sh
printf '%s\\n' "$*" >> ${quoted(log)}
if [ "$1" != read ] || [ "$2" != --no-newline ] || [ "$#" != 3 ]; then
  echo "[ERROR] the fake op answers read --no-newline <reference> alone" >&2
  exit 2
fi
case "$3" in
  op://*) ;;
  *) echo "[ERROR] not a secret reference" >&2; exit 2 ;;
esac
${answering}
`;
  writeFileSync(join(folder, "op"), script);
  chmodSync(join(folder, "op"), 0o755);
  return {
    folder,
    path: (rest = "/usr/bin:/bin") => `${folder}:${rest}`,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line !== "") : []),
  };
}
