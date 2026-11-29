# Contributing

## How the repository is laid out

| Path | What it holds |
|---|---|
| `bin/` | The CLI and the deployment scripts. Runs from any directory, on any project. |
| `infra/` | The Caddy configuration and the systemd units of the services that serve the others. |
| `api/` | The shared service, deliberately tiny: the `ask` endpoint for on-demand TLS, and preview locks. |
| `dashboard/` | The dashboard, the steward that writes secrets as root, and the gatekeeper that touches Caddy. |
| `portal/` | The sign-in in front of restricted sites: the owner's passkey or password, and guests' password access. Who may open which site is the steward's, in `dashboard/`. |
| `monitor/` | Every minute, Caddy, the sites over HTTPS, units, disk, certificates and backups, and the alerts when one goes down. |
| `egress/` | The egress proxy: the hosts each project may reach. |
| `docs/` | Install guide, concepts, manifest reference, commands, secrets. |
| `examples/` | Three projects to deploy as they are: a static site, a Bun app, and a worker with a scheduled run. |
| `skills/` | The skill an agent loads to deploy a project with a token. |
| `install.sh`, `deploy.sh` | The one-line install of the CLI, and the deployment with bash and curl alone. |

The screenshots in `docs/assets/screenshots/`, the README's among them, come
from the dashboard's page bench, in its showcase mode, with fictitious sites,
and the door page's from `portal/src/page.ts`; `docs/assets/README.md` says
how each is framed:

```bash
cd dashboard && bun run build
BENCH_SHOWCASE=1 bun scripts/page-bench.ts   # http://localhost:4322, password: demo
```

## Running the tests

Bun runs them. Each directory carries its own development dependencies, so a
fresh clone starts with `bun install` in the one you are working in:

```bash
bun install      # in the directory you are about to touch
```

Then:

```bash
bin/test.sh      # every service, plus the tools in bin/
bun test         # the current directory only
bun run check    # tests, then type checking
```

`bin/test.sh` walks `api/`, `dashboard/`, `portal/`, `monitor/`, `egress/`
and `bin/`, and installs the dependencies a folder lacks. It adds one check
`check` does not: `bin/deprecations.ts` reports deprecated APIs. `tsc --noEmit` says nothing about those, a deprecation is a
suggestion diagnostic that only the language service produces, the one your
editor consults.

The dashboard's backup tests run restic itself, on its local backend: install
it once (`brew install restic`, `apt-get install restic`); without it, those
tests are skipped and say so.

The tests need no machine. Everything that would talk to a server is faked: a
directory that stands in for `/srv/sites`, an `ssh` that only answers commands
it recognises and refuses everything else, and a hostname that resolves nowhere.
Two barriers, on purpose, a forgotten write is refused, and it would have been
aimed at a name that does not exist.

A project's deployment is tried on both sides of the API: the CLI in front
of a local fake of the dashboard (`bin/tests/cli-remote.test.ts`), and the
dashboard's installer in front of a fake host
(`dashboard/tests/installer-*.test.ts`), which covers the ports it chooses,
the units, the Caddy block put back when Caddy refuses it, and the secrets a
store lacks. `deploy` over SSH lays the platform's components alone, and its
end-to-end tests deploy `bin/tests/e2e/projects/component`, shaped as the
dashboard: see [bin/tests/e2e/README.md](bin/tests/e2e/README.md).

## The dashboard's page

Bun alone builds it: `dashboard/web/scripts/build.ts` writes the script, the
stylesheet and the pages into `dashboard/public/`.

```bash
cd dashboard
bun run build        # borrowed modules, web/ dependencies, then the page
bun run web:dev      # builds again at every change under web/src
bun run page-bench   # serves the build on http://localhost:4322, password: demo
```

`dashboard/scripts/visual/` proves that a change to the build draws the same
page. It captures every state as a PNG and as its DOM, then compares two sets.
It drives Chrome, `/usr/bin/google-chrome` or the path in `CHROME`:

```bash
cd dashboard
DASHBOARD_GALLERY=1 SITESOLIDE_BUILD_VERSION=capture bun run build
bun scripts/visual/capture.ts --out /tmp/captures/before
# change the build, then build again the same way
bun scripts/visual/capture.ts --out /tmp/captures/after
bun scripts/visual/compare.ts /tmp/captures/before /tmp/captures/after
```

## Building the binary

`sitesolide` ships as one executable per platform, which needs neither Bun nor
a clone on the workstation. `bin/build.ts` builds them with
`bun build --compile`:

```bash
bun bin/build.ts                          # every platform into dist/, version dev
bun bin/build.ts --version v0.3.0         # what the release workflow runs for a tag
bun bin/build.ts --target bun-darwin-arm64 --out /tmp/out
```

The CLI has no dependency at run time: `bun install` in `bin/` only fetches
what reads its types.

Each binary embeds the Bun runtime and the kit: the scripts of `bin/`, the
sources of the components they build and upload, and `infra/`, packed into one
archive it unpacks on first use into `~/.cache/sitesolide/<version>-<hash>/`.
The kit is what git knows in those folders, minus the tests and the
documentation; `LEFT_OUT` in `bin/build.ts` says why each stays out. A script
that starts reading a new file only needs that file committed, and
`bin/tests/cli-kit.test.ts` fails when a path a script names is missing from
the kit.

The CLI never finds a script from its own location, which inside a binary is a
file system nothing else can read: `kitRoot()` and `kitEnv()` from
`bin/cli/kit.ts` give the folder and the environment, the repository and
nothing in a checkout. The scripts keep calling `bun`: in a binary, the kit's
`.bin/bun` is the binary itself, run with `BUN_BE_BUN=1`.

The components arrive built. `bin/build.ts` runs, in a copy of the kit's
sources, the `build` of every manifest that has one (the dashboard's
interface and its borrowed modules, the portal's borrowed modules), packs what
it produced, and drops `build` from the manifests it packs, so that deploying
them from the kit needs neither the network nor a build. The dashboard's `web/`
stays out, its output standing in for it.

The unpacked kit is read-only, a cache every run of the release shares. Each
run checks it, file by file, against the hashes its binary carries before
running anything from it, and unpacks again a kit that differs. A
command run in one of its components works on a writable copy
(`kitComponent()`, `workingFolder()`), a script that uploads from it sends a
writable copy (rsync carries modes), and the scripts skip the borrow step a
kit has already done (`sitesolide_borrow` in `bin/config.sh`). To delete the
cache by hand: `chmod -R u+w ~/.cache/sitesolide`, then `rm -rf` it.

On macOS the build signs the darwin binaries again, ad hoc, which is why the
release workflow, `.github/workflows/release.yml`, runs there. On every `v*`
tag a job whose token only reads runs `bin/test.sh` and builds; a second
job, the only one that may write, runs none of the repository's code nor
npm's, attests the four binaries, `SHA256SUMS`, `install.sh` and `deploy.sh`
(`actions/attest-build-provenance`), and publishes them on the tag's release,
titled by the tag alone. It never overwrites a release that already carries
files.
Cross-compiling fetches the Bun runtime of each target once, and the
dashboard's build its packages, so a build needs the network. Cutting a
release, its notes' format included, is
[.agents/skills/release/SKILL.md](.agents/skills/release/SKILL.md).

## What has to be tested

What decides, what validates, what refuses:

- input that came from a visitor, including the cases that are rejected
- path resolution, where a `..` must never escape the directory
- authorisation rules, the `ask` endpoint for on-demand TLS above all
- the cache policy, which must stay identical to the Caddyfile's

Static HTML and Tailwind layout are not tested.

## Writing testable code

A pure function needs no server. Decisions live in `src/`, and `server.ts` only
wires them onto routes. Anything that depends on time or on the disk takes its
clock or its path as a parameter rather than reading it itself.

## Never write to real data

`src/config.ts` freezes `DATA_DIR` at first import. Setting the variable inside
a test file is too late if another file already loaded the configuration, and
the tests would then write into the live database. The redirection belongs in
`tests/setup.ts`, preloaded by `bunfig.toml`, and the tests concerned check at
the top of the file that it happened.

## Bun

The whole repository runs on Bun, with no Node and no third-party bundler.
Before writing Bun code, read the page that covers it from
<https://bun.com/llms.txt> rather than trusting memory: the APIs move, and
yesterday's good practice is often replaced by a built-in primitive.

Prefer a native Bun API to a dependency or a Node equivalent, `Bun.file`,
`Bun.serve` and its `routes` object, `bun:sqlite`, `Bun.password`, `Bun.$`.

**The trap**: the official documentation still uses deprecated APIs, `db.exec`
first among them. `bin/deprecations.ts` is the judge of last resort.

## SQLite

SQLite's defaults come from a time when caution beat throughput, and **they do
not survive the connection closing**: a `PRAGMA` set once applies to that
connection only. Every database in this repository is opened through an
`openDatabase` function that applies them, never a bare `new Database`.

| Setting | Value | What it changes |
|---|---|---|
| `busy_timeout` | `10000` | wait ten seconds for a lock rather than returning `SQLITE_BUSY` |
| `journal_mode` | `WAL` | readers no longer block writers |
| `journal_size_limit` | `67108864` | truncates the `-wal` after checkpoint, 64 MB ceiling |
| `synchronous` | `NORMAL` | no `fsync` per commit, safe under WAL |
| `foreign_keys` | `ON` | without it, declared foreign keys are never checked |
| `temp_store` | `MEMORY` | temporary sorts and indexes in memory |
| `cache_size` | `-16000` | 16 MB cache ceiling, against 2 MB by default |

**Order matters: `busy_timeout` first.** The connection has to know how to wait
for a lock before the journal mode changes, or it fails on the spot if another
connection switches to WAL at that instant.

`synchronous = NORMAL` is the one setting that trades something away: a service
or kernel crash corrupts nothing, but a power cut can lose the last committed
transactions. That is the right trade for a contact form, not for accounting
data.

The tests check that a connection really carries these settings, by reading
every `PRAGMA` back: `tests/database.test.ts` in `portal/` and `egress/`,
`tests/backup-rules.test.ts` in `dashboard/`. Without that net, a
lost setting only shows up the day the database slows down.

## CSS

Tailwind CSS v4, configured from the stylesheet. **Do not create a
`tailwind.config.js`**, it no longer applies.

```css
@import "tailwindcss";

@theme {
  --color-ink: #0e1726;
  --font-sans: "Archivo", "Helvetica Neue", Arial, sans-serif;
}
```

Hand-written CSS is allowed only for what utilities cannot express, and only
inside the stylesheet, `dashboard/web/src/styles/global.css` for the
dashboard: `@theme` tokens, `@utility` for a repeated pattern,
`@layer base` for bare elements, and `@keyframes`.

## Commits

Directly on `main`, no branches: a single author deploying from a workstation,
and what runs in production has to be what `main` contains.

A short title naming the subject, then a body explaining the reason for the
change rather than its content, which the diff already shows.

## Production has no safety net

One VM serves everything. There is no staging, no second machine, no automatic
recovery. What breaks production breaks every site at once.

**`caddy stop` and `caddy start` are forbidden on that machine.** They post to
the admin API on `127.0.0.1:2019`, that is to say to the running instance,
whatever `--config` you pass. A `caddy stop --config /tmp/test.caddy` stops
production. It happened once: 23 minutes of downtime, and the journal showed
nothing wrong, since from Caddy's point of view the shutdown was orderly.

| What you want | The command |
|---|---|
| Apply a configuration | `sudo systemctl reload caddy` |
| Start, restart, stop | `sudo systemctl <verb> caddy` |
| Stop a test instance | `pkill -f` on its command line |
| Check a configuration | `bin/deploy-caddy.sh`, which loads the environment the way systemd does |

Nothing is tried out on the machine that serves the sites. A configuration, a
port, an image: all of it is checked on the workstation first.
