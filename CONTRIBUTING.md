# Contributing

## How the repository is laid out

| Path | What it holds |
|---|---|
| `bin/` | The CLI and the deployment scripts. |
| `infra/` | The Caddy configuration and the systemd units of the platform. |
| `api/` | The shared service. It authorises on-demand TLS certificates and generates the preview locks. |
| `dashboard/` | The dashboard, the steward that writes secrets as root, and the gatekeeper that changes Caddy. |
| `portal/` | The sign-in page of the restricted sites. |
| `monitor/` | The checks that run every minute, and the alerts. |
| `egress/` | The egress proxy, which limits the hosts that each project can reach. |
| `docs/` | The user documentation. |
| `examples/` | Three projects that you can deploy without a change. |
| `skills/` | The skill that an agent loads to deploy a project with a token. |
| `.agents/skills/` | The skills for work on this repository, such as a release. |
| `install.sh`, `deploy.sh` | The installer of the CLI, and a deployment with only bash and curl. |

[docs/assets/README.md](docs/assets/README.md) explains the logo and the
screenshot.

## Running the tests

You need [Bun](https://bun.com). Each directory has its own development
dependencies. Install them in the directory that you change:

```bash
bun install
```

Then run the tests:

```bash
bin/test.sh      # from the root: every service, and the tools in bin/
bun test         # the current directory only
bun run check    # the current directory: tests, then type checking
```

`bin/test.sh` installs missing dependencies. It also runs
`bin/deprecations.ts`, which reports deprecated APIs. `tsc --noEmit` does not
report them.

The backup tests of the dashboard use restic. Install it with
`brew install restic` or `apt-get install restic`. Without restic, these tests
are skipped.

The tests need no machine. They use a temporary directory for `/srv/sites`, a
fake `ssh` that refuses unknown commands, and a hostname that does not resolve.

Two groups of tests cover the deployment of a project:

- `bin/tests/cli-remote.test.ts` runs the CLI against a fake dashboard.
- `dashboard/tests/installer-*.test.ts` runs the installer against a fake host.

`deploy` over SSH installs only the platform components. Its end-to-end tests
are in [bin/tests/e2e/](bin/tests/e2e/README.md).

## The dashboard's page

`dashboard/web/scripts/build.ts` builds the page with Bun and writes it to
`dashboard/public/`.

```bash
cd dashboard
bun run build        # the page and its dependencies
bun run web:dev      # builds again after each change in web/src
bun run page-bench   # serves the page at http://localhost:4322, password: demo
```

If you change the build, make sure that the page stays the same. The scripts in
`dashboard/scripts/visual/` capture every state of the page and compare two
sets. They use `/usr/bin/google-chrome`, or the path in `CHROME`:

```bash
cd dashboard
DASHBOARD_GALLERY=1 SITESOLIDE_BUILD_VERSION=capture bun run build
bun scripts/visual/capture.ts --out /tmp/captures/before
# change the build, then run the same build command again
bun scripts/visual/capture.ts --out /tmp/captures/after
bun scripts/visual/compare.ts /tmp/captures/before /tmp/captures/after
```

## Building the binary

`bin/build.ts` makes one executable for each platform. The executable needs
neither Bun nor a clone of the repository.

```bash
bun bin/build.ts                          # every platform into dist/, version dev
bun bin/build.ts --version v0.3.0         # the command of the release workflow
bun bin/build.ts --target bun-darwin-arm64 --out /tmp/out
```

The build needs the network. On macOS, it also signs the macOS binaries.

Each binary contains the Bun runtime and the kit. The kit contains the scripts
of `bin/`, the built components and `infra/`. On first use, the binary unpacks
the kit into `~/.cache/sitesolide/`.

- If a script reads a new file, commit that file. The kit contains only files
  that git tracks.
- Do not find a script from the location of the CLI. Use `kitRoot()` and
  `kitEnv()` from `bin/cli/kit.ts`.
- Do not write into the kit. It is read-only. Use `kitComponent()` or
  `workingFolder()`, which give a writable copy.

The comments in `bin/build.ts` and `bin/cli/kit.ts` give the details. To make a
release, follow [.agents/skills/release/SKILL.md](.agents/skills/release/SKILL.md).

## What has to be tested

Test the code that decides, validates or refuses:

- the input of a visitor, with the cases that the code rejects
- path resolution: a `..` must never leave the directory
- authorisation rules, above all the `ask` endpoint for on-demand TLS.

Do not test static HTML or the Tailwind layout.

## Writing testable code

Put decisions in `src/`, in pure functions. A pure function needs no server.
`server.ts` only connects these functions to routes. If a function depends on
time or on the disk, give it the clock or the path as a parameter.

## Never write to real data

`src/config.ts` reads `DATA_DIR` once, at the first import. Set `DATA_DIR` in
`tests/setup.ts`, which `bunfig.toml` preloads. If you set it in a test file, the
tests can write to the live database. At the top of a test file that uses the
database, check that `DATA_DIR` is the test directory.

## Bun

The repository uses Bun only, without Node and without another bundler. Prefer
a Bun API to a dependency or a Node API. Examples are `Bun.file`, `Bun.serve`
with `routes`, `bun:sqlite`, `Bun.password` and `Bun.$`.

Before you write Bun code, read the applicable page from
<https://bun.com/llms.txt>. The Bun documentation still uses some deprecated
APIs, such as `db.exec`. `bin/deprecations.ts` finds them.

## SQLite

A `PRAGMA` applies to one connection, and most of these settings are lost when
it closes. Open each database of the platform with an `openDatabase` function,
which applies them. Do not use `new Database` directly.

| Setting | Value | Effect |
|---|---|---|
| `busy_timeout` | `10000` | Waits ten seconds for a lock before it returns `SQLITE_BUSY`. |
| `journal_mode` | `WAL` | Readers do not block writers. |
| `journal_size_limit` | `67108864` | Limits the `-wal` file to 64 MB after a checkpoint. |
| `synchronous` | `NORMAL` | Does not call `fsync` for each commit. This is safe with WAL. |
| `foreign_keys` | `ON` | Checks the declared foreign keys. |
| `temp_store` | `MEMORY` | Keeps temporary sorts and indexes in memory. |
| `cache_size` | `-16000` | Limits the cache to 16 MB. The default is 2 MB. |

**Set `busy_timeout` first.** Without it, the change to WAL fails if another
connection holds a lock.

With `synchronous = NORMAL`, a crash of the service or of the kernel does not
corrupt the database. A power cut can lose the last transactions. Do not use this
setting for accounting data.

Tests read the settings back for the portal, the egress proxy and the backups.
No test does this for `dashboard/src/database.ts`.

## CSS

The dashboard uses Tailwind CSS v4, configured in the stylesheet. **Do not
create a `tailwind.config.js`.** Tailwind v4 does not read it by default.

```css
@import "tailwindcss";

@theme {
  --color-ink: #0e1726;
  --font-sans: "Archivo", "Helvetica Neue", Arial, sans-serif;
}
```

Write CSS by hand only when a utility cannot do the work. Put it in
`dashboard/web/src/styles/global.css`:

- `@theme` for tokens
- `@utility` for a repeated pattern
- `@layer base` for elements without a class
- `@keyframes` for animations.

## Commits

The maintainer commits directly on `main`, without branches. Production must
run what `main` contains.

Write a short title that names the subject. In the body, give the reason for the
change. The diff already shows its content.

## Production has no safety net

One machine serves every site. There is no staging and no second machine. Do not
test on that machine. Test each configuration on your workstation first.

**Never run `caddy stop` or `caddy start` on that machine.** They act on the
running Caddy, even with another `--config`. They can stop every site.

| Task | Command |
|---|---|
| Apply a configuration | `sudo systemctl reload caddy` |
| Start, restart or stop Caddy | `sudo systemctl <verb> caddy` |
| Stop a test instance | `pkill -f` with its command line |
| Check a configuration | `bin/deploy-caddy.sh` |
