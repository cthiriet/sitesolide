# The manifest

`sitesolide.json`, at the root of a project, is the only configuration file a
project has. It is committed in your repository and dropped as-is at the root of
the project on the machine, where the domain table and the lock generator read
it back.

An unknown key is refused, never ignored. A typo on `portal` or `lock` would
deploy an open site its author believes is closed.

## The smallest ones

A static site:

```json
{ "slug": "blog", "publicDir": "public" }
```

An app:

```json
{
  "slug": "api",
  "port": 3030,
  "start": "/usr/local/bin/bun run server.ts",
  "publicDir": "public"
}
```

A job that runs every night, and serves no page:

```json
{
  "slug": "nightly",
  "services": {
    "sync": { "start": "/usr/local/bin/bun run sync.ts", "schedule": "daily" }
  }
}
```

`start` is what decides: a project that declares one, or `services`, is an
app and gets a systemd unit and a Caddy block; a project without either is a
folder Caddy serves directly, and costs nothing at rest.

The language does not matter. `start` is whatever runs your server, as long as
it listens on `port`: `/usr/bin/node server.js`, the `uvicorn` of a virtualenv
under `/srv/sites/<slug>/app/.venv`, a Go binary built on your workstation. A
process that listens on nothing, a worker, or one that runs at set times, a
scheduled service, is declared under [`services`](#services).

## Every key

### `slug` (required)

The project's name, and the only one it has. It becomes a DNS label
(`<slug>.<zone>`), a directory (`/srv/sites/<slug>`), a system account
(`site-<slug>`) and, for an app, a systemd unit. It changes with a rename, on
the machine, which moves all of that: see
[docs/commands.md](commands.md#renaming-a-project).

Lowercase letters, digits and hyphens, not starting or ending with a hyphen, 63
characters at most. `landing` is refused, a name the machine keeps for
itself. `machine` too: the backups keep the machine's own state, its secrets
among them, under that name.

So are the names of the services the machine runs, `caddy`, `ssh`, `cron`,
`nftables` and the others `isSystemName` lists in `bin/cli/manifest.ts`, every
`systemd-*` and `sitesolide-*`, `www`, which sends to the bare domain, and
`public`: Caddy roots a host at `/srv/sites/<first label>/public`, and a host
whose first label is empty, `.<zone>`, at `/srv/sites//public`, which is
`/srv/sites/public`, the folder of a project of that name, its manifest and
its code served from there past its portal or its code. A unit laid
in `/etc/systemd/system` under such a name would replace the system's own, which
lives in `/lib/systemd/system`. For the names no list foresees, `deploy` asks
systemd itself before writing anything, and stops when it already knows a unit of
that name that deploy did not write and that does not serve
`/srv/sites/<slug>`. `--force` does not lift that refusal.

### `formerSlugs`

Not written by hand. The names the project had before it was renamed, 20 at
most, the most recent last: the machine writes it when the project is renamed, from the
dashboard or with `sitesolide rename`, and `deploy` makes the repository
follow, as for `lock`. A deployment from a checkout that still carries one of
these names as its `slug` goes to the renamed project and rewrites its
`sitesolide.json`, rather than create the project again under its old name.
No other project may take a name listed here. See
[docs/commands.md](commands.md#renaming-a-project).

### `description`

One line, shown by `systemctl status` and in the dashboard. Without it, the unit
says `Project <slug>`. No control character, and no backslash at the end, which
systemd would read as a line continuation; a `%` is written as `%%`, so systemd
shows it as it is.

### `source`

Where the code lives, when it is not beside the manifest: a path relative to the
folder holding `sitesolide.json`.

```json
{ "slug": "mini-lab", "source": "../../mini-lab", "services": { ... } }
```

For a repository that should carry nothing about its deployment, an open-source
project for instance: the manifest stays in your sites repository, and
`sitesolide deploy` runs from there. The build, the exclusions, `publicDir` and
the upload all start from `source`; general access changed from the dashboard
is still written back into the manifest, where it lives. Never absolute, which would name
the workstation that wrote it.

From your sites repository, the one `sites` names in `config.json`, `source` may
lead anywhere. A manifest found anywhere else, a repository you just cloned, may
only point inside the repository that holds it, links resolved: a `source` of
`../../.ssh` would otherwise have its build run there and the folder uploaded.

### `publicDir`

The directory whose contents Caddy serves directly, relative to the project.
`public`, `dist`, `build/public`, whatever your build produces. A project with
neither `start` nor `services` must have one; there would be nothing to serve
otherwise.

These files never wake the service, which is why a static site costs no memory.

Like `source`, it stays inside the repository holding the manifest, links
resolved, unless that manifest is in your sites repository: validation
refuses a `..`, but a link is none, and a cloned `public` linked to
`../../.ssh` would have the workstation's keys sent and served to anyone.
Inside it, a link that leads out of the folder, to an absolute path or by
climbing out, is refused too, before anything is sent: Caddy follows links on
the machine, and `robots.txt -> /etc/caddy/cloudflare.env` would serve the
zone's DNS token. Where a link lands is judged as the kernel resolves it,
segment by segment, every link met on the way followed from where it stands,
never by reading `..` off its text: `a/b/c/d/up/../../../../etc` stays inside
as text, and climbs out through `up -> ../../../..`. A loop lands nowhere,
and is refused as well. A link that stays inside the folder is refused too:
the archive carries no link and no special file, in `publicDir` or in the
code.

### `fingerprint`

`true` puts a content fingerprint in the name of each public file, so that
browsers can keep it for a year and still get a new version the moment it
changes. `styles.css` goes out as `styles.4f3a9c2b.css`, `logo.png` as
`logo.1d07e5a3.png`, and every page, stylesheet and script that cites them is
rewritten to follow. Absent, files keep the names your build gave them.

```json
{ "slug": "blog", "build": "bun run build", "publicDir": "public", "fingerprint": true }
```

The machine's installer does it, on the files it received and before any of
them is served: your repository and your workstation keep plain names, and
there is nothing to add to the build. Why it matters is the cache: a page is
revalidated on every visit, a fingerprinted name is kept a year (Caddy's
`@fingerprinted`), and without fingerprints a stylesheet costs a round trip
per visit while an image replaced under the same name stays stale in the
browsers that already had it.

What it renames: `.css`, `.js`, `.mjs`, and images and fonts (`.jpg`,
`.jpeg`, `.png`, `.webp`, `.avif`, `.svg`, `.ico`, `.gif`, `.woff`,
`.woff2`). HTML keeps its name, since that is the address visitors reach.
A name that already carries eight hexadecimal digits before its extension is
left alone.

What it rewrites: references written from the site's root, `/styles.css`,
in quotes, `url(...)` or a `srcset`, and the same references written
absolute behind the site's preview address or its domain and aliases
(`https://example.com/share.png` in an Open Graph tag). A relative
reference, `styles.css` without its slash, and a name built by a script at
run time are not seen: write them from the root. It needs `publicDir`, and
deployments through the API: the platform's own components, deployed over
SSH, refuse it.

### `storage`

The name of one folder of `publicDir` whose files stay on the machine from
one deployment to the next: documents, PDFs, an offline copy of a site,
whatever is large and seldom changes. Absent, the whole of `publicDir`
travels at every deployment, in an archive of 100 MiB at most, compressed.

```json
{ "slug": "library", "publicDir": "public", "storage": "files" }
```

`public/files/` is still a folder of the site, served at `/files/` like the
rest, with the same access as the project: nothing is added to the machine,
no second address and no other folder. What changes is the deployment.
`sitesolide deploy` hashes the folder, asks the machine which files it
already holds, and sends only the new and the changed ones; the machine's
installer checks the SHA-256 of each file it receives, and refuses the
deployment when one differs, and keeps the others where they are, without
copying them. A file removed from the folder is removed from the
site at the next deployment, as anywhere else in `publicDir`.

A folder bigger than one archive goes up in several deployments, one after
the other, which `deploy` runs by itself and says: the site is replaced at
each, and the folder is whole after the last. Until then, a new or changed
file whose deployment has not run yet is absent from the site. A run cut in
the middle is taken up where it stopped by the next `deploy`. The bounds:
2 GiB and 20,000 files in the folder, 5,000 files in one archive, and each
file's size, uncompressed, must fit in what one archive has left: 96 MiB,
less the rest of the project, compressed.

`sitesolide deploy --dry-run` says how many files would leave and in how
many deployments.

The name is a plain folder name, directly inside `publicDir`: letters,
digits, `.`, `_` and `-`, a letter or a digit first, 64 characters at most.
It needs `publicDir`, does not go with `fingerprint`, whose renaming the
folder's files must not undergo, and travels with the `sitesolide` CLI
alone: `deploy.sh` refuses a manifest that declares it. A link or a special
file in the folder is refused; `.git` and every `.env*` file stay behind, as
everywhere. The machine keeps the list of what the folder holds in
`.sitesolide-storage.json`, inside it, which answers 403: a file of that
name in the folder is refused.

### `build`

A command run on your workstation before anything is sent. Typically
`bun run build`, `npm run build`, a Tailwind compilation.

It runs locally on purpose: the machine has no toolchain, no `node_modules` and
no compiler, and does not need any.

It runs with a clean environment, never with your whole one: from your environment, only what locates things and the
toolchains (`PATH`, `HOME`, `USER`, `SHELL`, `TERM`, `LANG`, `TZ`, `TMPDIR`,
`CI`, `BUN_INSTALL`, `NVM_DIR`, `GOPATH`, `CARGO_HOME`, `JAVA_HOME` and their
kin, every `LC_*` and `XDG_*`); then the project's
[`env`](#env), its placeholders replaced; then the names of
[`secrets.build`](#secrets), taken from whoever deploys. Never a variable
whose name starts with `SITESOLIDE_`: a token exported as `SITESOLIDE_TOKEN`
never reaches the folder's code. `NODE_ENV`
is not inherited either: the manifest sets it, and a workstation's
`development` must not reach a production build. Nor is `SSH_AUTH_SOCK`: the
SSH agent it names holds the keys that log into your server, and the build is
the folder's own code; one that fetches a private dependency over SSH names
it under `secrets.build`. The full list, and where a
build secret is read, is in [secrets.md](secrets.md#build-secrets).

`deploy --dry-run` shows it and does not run it: it is the folder's own code, and
a dry run is what an agent tries first on a folder it may have just cloned.
`--dry-run --build` runs it too, to check what it produces.

### `install`

A command run on the machine after the code arrives, typically
`bun install --production`. Only for dependencies that cannot be built
elsewhere; anything platform-independent belongs in `build`.

It runs in `app/` as the project's own account, `site-<slug>`, in a transient
unit with the walls of its service: none of the machine's ports to listen on,
its system calls and no other, the processes of other accounts hidden,
nothing of `/srv` but `app/`, nothing of `/etc/sitesolide`, a throwaway
`HOME`, 1G of memory and fifteen minutes at most.

What it reaches follows the token that deploys it:

- **a token allowed outbound network**, the owner's among them: the outside,
  but never the loopback, the cloud's metadata service (169.254.169.254 and
  the rest of link-local), multicast, nor the private ranges (10/8,
  172.16/12, 192.168/16, 100.64/10, fc00::/7). systemd-resolved's stub,
  127.0.0.53, is let through for DNS;
- **any other token**: the package registries alone, through the egress
  proxy, its HTTP clients pointed at it by `HTTPS_PROXY` and `HTTP_PROXY`:
  npm's (Bun, npm, pnpm, Yarn), PyPI's, crates.io's, Go's module proxy and
  RubyGems, over HTTPS. A git dependency, a binary a package downloads from
  GitHub or another host, fails there: deploy it with a token allowed
  outbound network, or move the step into `build`. The egress proxy must run
  on the machine. A package manager runs lifecycle scripts, the
package's own and those of the dependencies it trusts, and they run there too,
never with the rights of the account that deploys. A step that writes outside
`app/`, needs root, or relies on a tool installed into `HOME` fails: it belongs
in `build`, or the tool on the machine.

### `start`

What systemd runs. An absolute path: the unit has a minimal `PATH` and nothing
to search.

```json
"start": "/usr/local/bin/bun run server.ts"
```

It is written into the unit's `ExecStart=`, and must start with the program
itself: a letter, a digit, `/`, `.` or `_` first. systemd reads a leading `+`,
`!`, `@`, `-`, `:` or `|` as an instruction, `+` and `!` as "run as root", and
these are refused, as a line break or a trailing backslash is. Quotes and
`$PORT` keep their systemd meaning; a `%` is written as `%%`, so it reaches the
program as it is. A file of [`secrets.files`](#secrets) is named
`${CREDENTIALS_DIRECTORY}/files_<name>` there, which systemd expands;
`{credentials}` is refused, being no placeholder.

**The site's root has to answer.** `deploy` ends by requesting
`https://<slug>.<zone>/`, and only a 200 counts, or the 401 of a locked
preview or of the portal. A 404 at `/` most often means nothing is served at
all, so it fails the deployment, even for an app whose other paths work: one
that answers only `/api/*`, say. For an app, the Caddy step then puts the
previous configuration back, and its block stays out; a static site's files stay in place, and the failure is reported.
Serve something at `/` that answers 200. An app without `routes` receives `/`
itself, even beside a `publicDir` holding an `index.html`, and must answer it;
with `routes`, or for a static site, `/` comes from `publicDir`, which then
needs its `index.html`. A redirect does not count either: `/` itself must
answer. A project that serves no page answers a line of its own there, see
[A project that serves no page](#a-project-that-serves-no-page). An app that
warms up before it listens is given time: a 502, 503 or 504, Caddy saying the
app does not answer yet, is asked again for up to thirty seconds, and any
other answer is judged at once.

**And it has to keep running.** A process that starts and falls at once looks
started to systemd for that instant. `deploy` reads every service that runs
for good, servers and workers, right after their restart and again once ten
seconds have passed, and fails, naming each, when one is no longer active or
was restarted by systemd meanwhile: `sitesolide logs` says why. The wait runs
beside the Caddy step and the check over HTTPS, and adds ten seconds to a
deployment at most.

### `port`

The loopback port the service listens on, in one of two blocks: 3000 to
3099, or 21000 to 29999. Caddy reverse-proxies to it, and the unit hands it
to the service as `PORT`. A worker and a scheduled service listen on
nothing, declare none and are given none, see [`services`](#services).

Leave it out and `deploy` picks one: the lowest the machine's other projects
leave free, in the first block while one is left there, then in the second,
or the one the machine already gives this project. It writes it
into `sitesolide.json` and says so; commit it, so that every later deployment
keeps it. Only a project with a single `start` gets one this way; the other
commands refuse a manifest without a port until `deploy` has written it.

A port another project declares on the machine is refused, measured before the
build and again under the Caddy lock, just before the manifest is deposited, so
that two deployments running side by side cannot both take it. So are 3000 and
3001, the landing's and the shared service's, and the platform's own, 3022 for
the dashboard and 3026 for the portal, whether they are deployed yet or
not.

Those blocks are not arbitrary: a nftables rule reserves them to Caddy and
root, so no service can reach another one. Outside them, a service would be
reachable by every other project on the machine, which is why a port between
them, 3100 to 20999, is refused as well. A project of several processes
declares a port for each service that listens, see [`services`](#services).

**Why two blocks, and why there.** The first was the only one: with the
platform's own ports taken, it held fewer than a hundred servers, and a
project with a database takes two, so a machine ran out of ports long before
it ran out of memory. The second adds nine thousand. It does not start right
after 3099: Caddy's admin API sits on 2019 and the egress proxy on 3128 and
3129, each outside the blocks on purpose, with rules of their own. It ends
below 32768, where Linux's ephemeral ports begin, so that no
outgoing connection ever takes one of its ports as its source.

**A port of the second block needs a machine that has opened it.** A
deployment refuses one, before anything is pushed, until the
machine's loopback rule refuses other accounts on that block, every
project's unit there denies it as systemd has the unit loaded, the backups
and the installer carry this release's bind lines, and the kernel hands
none of its ports out by itself; the refusal names what is missing, and the
owner's steps are in
[upgrading.md](upgrading.md#a-second-block-of-service-ports). The first block
works as before on every machine.

**A service listens on its declared port alone.** The rule judges who connects,
not who listens: Caddy connects to whoever listens on a port of the blocks, and
another project's account connects to whoever listens anywhere on the
loopback. The unit therefore refuses the service every port but its own
(`SocketBindAllow=`, `SocketBindDeny=`, ending with `SocketBindDeny=1-65535`).
A worker and a scheduled service listen on none of them, nor does a backup
command; a port the service declares in [`publicPorts`](#publicports) is let
through too. A bind refused there fails with `EPERM`: a server that opened a
second port or UDP on its own, a worker that listened, and a database on its
default port, declare a service of their own, with its own `port`, or listen
on a Unix socket. Port 0 stays allowed, so a program that listens on a port the
kernel picks can still be reached by another account. systemd applies these
lines only when it is built with `+BPF_FRAMEWORK`, which `systemctl --version`
lists; without it, it ignores them without a word.

### `publicPorts`

A list of TCP ports the service listens on for clients outside the machine,
not through Caddy: an SSH server, for one. It sits at the top level of a
single-service manifest or in each entry of `services`, and the unit lets each
one through (`SocketBindAllow=tcp:<port>`, after the service's own), where
every other port stays refused.

```json
{
  "slug": "shell",
  "start": "/usr/local/bin/bun run server.ts",
  "port": 3021,
  "network": "outbound",
  "publicPorts": [2222]
}
```

Each port is a whole number from 1024 to 65535, outside the blocks of the
services' ports, not 2019, 3128 or 3129, different from the service's own
`port`, and declared once on the machine: no other project declares it, as a
`port` or as a `publicPorts`. The project needs `"network": "outbound"`:
otherwise `IPAddressDeny=any` refuses every client outside the machine, and
only the machine's other accounts could connect. A scheduled service declares
none.

**Only the owner changes them.** Opening a port to the outside is the decision
of the machine's owner. A deployment whose `publicPorts` differ from the
manifest already on the machine, on any service, is refused unless it comes
from the owner: the owner's token, which covers every project. An unchanged
list deploys with any token.

**sitesolide does not open the firewall.** `publicPorts` only lets the service
bind the port. The owner opens it by hand, `ufw allow 2222/tcp`, or `ufw limit`
to slow down guessing.

**What it does not protect.** The loopback rule guards the blocks of the
services' ports and nothing else, so the machine's other accounts can connect
to a public port too, on loopback. The service must authenticate its clients,
as an SSH server does.

### `routes`

The paths that go to the service; everything else is served from `publicDir`
without waking it.

```json
"routes": ["/api/*", "/webhook/*"]
```

Each one goes into a Caddy `path` matcher: a path starting with `/`, made of
letters, digits and `._~/*%-`, never under `/_portal`, which the portal owns.

Without this key, everything that is not a file on disk goes to the service.
With it, only these paths do. Use it when most of the site is static and only a
form or a webhook is dynamic. `/` is then served from `publicDir` unless a
route covers it, so `publicDir` needs its `index.html`: a 404 at the root fails
the deployment, see [`start`](#start).

### `services`

Several processes instead of one `start`, or a process that is not a web
server: a web front, the API it calls, a worker behind them, a digest sent
every morning. Each entry names a service and takes `start`, and optionally
`port`, `publicPorts`, `routes`, `internal`, `memory`, `cpu`, `env`, `backup`,
`schedule` and `timeout`.

What an entry declares makes it one of three kinds:

| Kind | Declares | Runs |
|---|---|---|
| server | `port` | for good, listening on its port, for Caddy, or for its siblings alone when `internal` |
| worker | `"internal": true`, and no `port` | for good, listening on nothing: a queue's consumer, a bot holding a connection, an agent |
| scheduled | `schedule` | at the times it names, each run to its end; between two runs nothing runs |

```json
"services": {
  "web":    { "start": "/srv/sites/lab/app/.venv/bin/python -m lab.web --port 3050", "port": 3050 },
  "api":    { "start": "/srv/sites/lab/app/.venv/bin/python -m lab.api --port 3051", "port": 3051, "routes": ["/v1/*"] },
  "worker": { "start": "/srv/sites/lab/app/.venv/bin/python -m lab.worker", "internal": true, "memory": "1G", "cpu": "50%" },
  "digest": { "start": "/srv/sites/lab/app/.venv/bin/python -m lab.digest", "schedule": "Mon..Fri 08:00", "timeout": "15m" }
}
```

- **Units.** The first service that runs for good, a server or a worker, keeps
  the project's unit, `<slug>.service`; the others are
  `<slug>.<name>.service`, so a name is lowercase letters, digits and
  hyphens, a letter first, 32 characters at most, and never a systemd unit
  type such as `socket` or `timer`. They start with the main one
  and follow it when it stops or restarts, so restarting the project from the
  dashboard restarts all of them; a scheduled service follows it its own way,
  see [Scheduled services](#scheduled-services).
- **Routes.** A service with `routes` gets those paths. The one without takes
  every other path, or, next to a `publicDir`, every path that is not a file
  there. Two services whose routes could match the same request are refused,
  and without a `publicDir` exactly one public service must take the rest,
  when there is one: a project with none serves no page, see
  [A project that serves no page](#a-project-that-serves-no-page).
- **`internal`.** Caddy never reaches the service; only the project's other
  services do. A worker says it, and a scheduled service is internal whether
  it says it or not: neither takes `routes`.
- **Ports.** In 3000 to 3099 or 21000 to 29999, one per server, the second
  block on a machine that has opened it (see [`port`](#port)); a worker and a
  scheduled service declare none, and are given no `PORT`. The loopback rule lets each
  project reach its own ports and nobody else's, so a service calls its
  siblings on `127.0.0.1:<port>`, a worker as a server does, and a neighbour
  cannot. A rule laid before this existed has no room for that: `deploy`
  refuses before pushing anything, and says to lay the current one with
  `bin/deploy-loopback.sh close`.
- **`memory`, `cpu` and `env`.** A service's own `memory` and `cpu` replace
  the project's; its `env` is added to the project's, and wins on a shared
  name. `PORT` is each server's own.
- **`backup`.** A service that keeps a server database in the data folder,
  PostgreSQL or MongoDB, declares the folder it keeps live and the command
  that saves it consistently: see [A service's backup command](#a-services-backup-command).
  Never a scheduled service, which keeps nothing live between its runs.

`start`, `port`, `publicPorts` and `routes` are then refused at the top level. `install`,
`secrets`, `network`, `egress`, `exclude` and the directories
stay the project's, shared by every service. A worker or a scheduled service
is declared under `services` even alone: the single `start` is always a
server.

A Python project installs its virtualenv on the machine with `install`. Tell
`uv` to use the system's Python: one it downloads lives under the deployment
account's home, which `ProtectHome` hides from the service, and the virtualenv
would point at nothing.

```json
"install": "/usr/local/bin/uv sync --frozen --no-dev --compile-bytecode --python-preference only-system"
```

#### Workers

A worker runs for good and listens on nothing. Its unit is a server's, with
three differences, all for the sites that share the machine with it:

- **It comes back, more and more slowly.** systemd restarts it however long it
  keeps failing, 2 seconds after the first failure, then longer after each
  further one, up to 5 minutes; a deployment or a restart starts the count
  again. A worker that dies at once on an outside
  API's error would otherwise call that API, and pay for it, every two
  seconds. The monitor reports one crashing in a loop, as it does any
  project's unit.
- **It yields the processor to the sites.** `CPUWeight=20`, against 100 for
  every site, gives a busy site five times the worker's share when the
  processor is contended, and changes nothing when it is not.
- **It is bounded.** `TasksMax=512` caps its processes and threads together,
  against a pool that grows without end.

systemd stops it with SIGTERM, at a deployment, a restart from the dashboard
or a stop, and kills it if it is still there a minute and a half later. A
worker that handles SIGTERM finishes the step in progress and exits cleanly,
as [examples/background/worker.ts](../examples/background/worker.ts) does. One
that falls within ten seconds of a deployment fails it, see [`start`](#start).

#### Scheduled services

```json
"digest": { "start": "/srv/sites/lab/app/.venv/bin/python -m lab.digest", "schedule": "Mon..Fri 08:00", "timeout": "15m" }
```

A timer of its own, `<slug>.<name>.timer`, starts the service at the times its
`schedule` names; each run goes to its end, and between two runs nothing runs
and nothing is spent.

**`schedule`** is a systemd calendar expression, what a timer's `OnCalendar=`
takes:

| `schedule` | Runs |
|---|---|
| `hourly` | at the top of every hour |
| `daily` | every day at midnight |
| `*:0/15` | every quarter of an hour, at :00, :15, :30 and :45 |
| `Mon..Fri 08:00` | on weekdays at eight in the morning |
| `*-*-* 06:30 Europe/Paris` | every day at half past six, Paris time, through its changes of hour |

The times are the machine's, UTC on most cloud images, unless the
expression names a time zone. The manifest only checks that the expression is
safe to write into the timer: one line, no `%`, no backslash. Whether it is a
time is systemd's to say, so the machine's installer asks `systemd-analyze
calendar` before anything is written, and stops on a schedule systemd does
not read, naming it. On a workstation that has systemd,
`systemd-analyze calendar "Mon..Fri 08:00"` prints the next time it names.

**`timeout`** is how long one run may take before systemd stops it: `90s`,
`15m`, `2h`, a day at most, an hour when absent. A run that hung would
otherwise hold its unit for good, and the timer, which never starts a service
still running, would skip every run after it. A run stopped for its time
counts as failed.

- **A missed time runs at boot.** A time that passed while the machine was
  down runs once, as soon as it is back (`Persistent=true`).
- **A run never overlaps the previous one.** A time that comes while the
  previous run is still going is skipped; the next one runs as usual.
- **A run starts on time.** systemd does not shift it to group it with others
  (`AccuracySec=1s`).
- **A failed run is not retried.** The service is `inactive` after a run that
  succeeded, `active` during one, and `failed` after one that failed, until
  the next: the time its schedule names next runs it again. The monitor
  reports a failed run as a warning until a run succeeds, and a timer that
  stopped as an outage: see [monitor/README.md](../monitor/README.md).
- **A deployment runs nothing.** It lays the timer and restarts it, and the
  first run is the next time the schedule names. A deployment, or a restart
  from the dashboard, restarts a run in progress, on the new code, and never
  starts one that was not going: systemd passes a restart on to the units that
  hang on the main one as a try-restart.
- **The walls of its siblings.** The same account, data folder, secrets,
  network, `env`, `memory` and `cpu`, and the same lower share of the
  processor and bound on tasks as a worker. No `port`, no `routes`, no
  `backup`: the hourly snapshot copies its data as files.

`sitesolide status` shows its schedule, when it last ran and how that ended,
and when it runs next; `sitesolide logs` shows its runs beside the project's
other services.

**A project whose every service is scheduled** has no service that runs for
good to be known by. Its main unit, `<slug>.service`, is then an anchor: it
runs nothing, as the project's account and with no network, stays active once
started, and wants the timers, so that they start at boot and after a
deployment, and its restart restarts them. The dashboard, the steward and the
monitor find the project by that unit, as they find any other.

#### A project that serves no page

A project whose services are all internal, workers, scheduled services or
internal servers, and that has no `publicDir`, serves no page. Its address
still answers, a 200 with one line:

```text
This project runs in the background and serves no page.
```

rather than an empty page that looks served and is not. The address is kept
on purpose: the deployment's check over HTTPS, the Caddy step and the
gatekeeper ask every project's address, and the portal and a preview code
close it as they close any other. `domain` is refused on such a project: a
domain would be certified only to answer that line.

#### What fits on the machine, and what does not

A background service shares the machine with every site: its processor, its
memory, its disk and its one address. The walls of its unit keep it from
reading the sites, not from slowing them down.

**What fits** is light work, mostly spent waiting on someone else's API: a
queue's consumer, a bot holding a connection to a chat, an agent calling a
model, a sync that pulls a few hundred records every quarter of an hour, a
report sent each morning through a mail provider. It keeps what it needs in
its data folder, SQLite above all, which the hourly snapshot copies
consistently.

**What does not belong on the machine that serves the sites:**

- **A headless browser.** Chromium sandboxes itself with user namespaces and
  a setuid helper, which the unit's confinement refuses
  (`RestrictNamespaces`, `NoNewPrivileges`): it fails to start, or runs with
  its own sandbox turned off, rendering pages from anywhere on the machine
  that serves every site. It also takes hundreds of megabytes and a core per
  page.
- **Heavy computing**: video encoding, a model run on the processor, large
  builds. The lower share of the processor lets the sites go first when they
  compete, but a job that keeps every core busy for an hour still slows every
  site for that hour, and `cpu` only makes the job last longer.
- **Mass email sent from the machine itself.** The machine has one address,
  every site's. Mail sent in bulk from it puts that address on blocklists,
  and the hosting provider acts on abuse complaints against the machine, not
  against one project: every site pays for one project's newsletter. A mail
  provider's API, reached through `egress`, keeps that reputation off the
  machine.

### `env`

Environment variables for every service and for the build: what anyone may
read. Never a secret: this file is committed. A secret's name goes under
[`secrets`](#secrets), its value on the server.

```json
"env": { "NODE_ENV": "production", "VITE_STRIPE_KEY": "pk_live_51Hx", "PUBLIC_URL": "https://{slug}.{zone}" }
```

Three markers are replaced at deploy time: `{slug}`, `{zone}` and `{contact}`.
They are what let a committed manifest avoid naming your machine.

A name is uppercase letters, digits and `_`, a letter first. `PORT`,
`DATA_DIR`, `PUBLIC_DIR` and `UNSAVED_DIR` are set by the deployment and refused.

- **The build receives the project's `env`**, never a service's own, and
  never a name starting with `SITESOLIDE_`, which reaches the services alone.
  A static site may declare `env` once it has a `build`; without `start` nor
  `build`, nothing reads it, and it is refused.
- **A name that announces a secret is refused**, `*_KEY`, `*_SECRET`,
  `*_TOKEN`, `*_PASSWORD`, `*_PASSWD`, `*_CREDENTIALS`, unless it starts with
  a framework's public prefix, which the framework publishes to every visitor
  anyway: `NEXT_PUBLIC_`, `NUXT_PUBLIC_`, `EXPO_PUBLIC_`, `REACT_APP_`,
  `VITE_`, `PUBLIC_`, `GATSBY_`. `NEXT_PUBLIC_STRIPE_KEY` passes,
  `STRIPE_KEY` does not. The platform imposes no prefix of its own.
- **A value that starts like a provider's secret key is refused**, whatever
  its name: `sk_`, `sk-proj-`, `sk-ant-`, `rk_`, `whsec_`, `ghp_`,
  `github_pat_`, `glpat-`, `xox`, `AKIA`, `ASIA`, `sst_`, `npm_`, `SG.`,
  `hf_` and the others `SECRET_VALUE_PREFIXES` lists in
  `bin/cli/variables.ts`. `pk_live` and `pk_test`, publishable by design, pass. This guards
  against a slip; the boundary is that the server never returns a value.
- **`{credentials}` is refused**: it is not a placeholder, nothing replaces
  it. A service reads its files at `$CREDENTIALS_DIRECTORY/files_<name>`, see
  [`secrets`](#secrets).
- A name set in `env` may not be listed under `secrets` too: a name lives in
  one place.

A value is one word for systemd: no space, quote, backslash or line break.
`Environment=` splits on spaces and unquotes, so `"x DATA_DIR=/elsewhere"`
would set a second variable; such a value is refused rather than half applied.
A `%` is written as `%%` and reaches the service as it is.

### `headers`

HTTP headers added by Caddy for this app, in its own Caddy block. A static
site has none: Caddy's shared blocks serve it, and add no project's headers,
so the key is refused there rather than ignored.

```json
"headers": { "X-Robots-Tag": "noindex, nofollow" }
```

A project under the zone carries `noindex` by default until it moves to its own
domain, so that a preview never competes with the real site in search results.

Each value is written between double quotes in the project's Caddy block, so
it is printable ASCII without `"`, `\`, `{`, `}`, `$` or a backtick: Caddy
reads those as syntax, and `{$NAME}` or `{env.NAME}` as its own environment,
which would serve its secrets to every visitor. What real headers use stays
allowed: the single quotes, semicolons, colons, slashes and spaces of a
`Content-Security-Policy`, the parentheses of a `Permissions-Policy`, the angle
brackets of a `Link`. A name is letters, digits and dashes, starting with a
letter, 128 characters at most. `X-Robots-Tag` is refused beside `domain`:
it would apply to the project's own domain too, which must stay indexed.

```json
"headers": { "Content-Security-Policy": "default-src 'self'; img-src 'self' data:" }
```

**Framing is the app's choice.** Caddy adds no `X-Frame-Options` to a public
site, since an owner may embed one elsewhere on purpose, and a static site
could not take it back. An app that holds a session of its own and is never
meant to be shown in another site's frame says so:

```json
"headers": { "Content-Security-Policy": "frame-ancestors 'self'", "X-Frame-Options": "SAMEORIGIN" }
```

A protected site needs nothing here: the portal refuses its frames from
another origin, and no page frames its sign-in page nor a preview's door page
(see [portal/README.md](../portal/README.md)).

### `exclude`

Directories the upload leaves behind, on top of `.git` and the manifest.

```json
"exclude": ["node_modules", "data", "tests"]
```

`.git` and every file whose name starts with `.env` never leave, at any depth,
from the code nor from `publicDir`, whatever this list says: a history's
`.git/config` may carry a token, and a `.env` holds secrets by convention. The
deploy also removes them from the machine's `public/` when an earlier
deployment left them there, and Caddy answers 404 for those names in every
folder it serves.

`node_modules` matters: dependencies built on macOS, poured onto a Linux
machine, give a service that does not start, after erasing the one that worked.
The deploy refuses to run if it finds one on disk that you have not excluded.

### `memory`

The memory ceiling, as systemd's `MemoryMax` takes it: a number followed by
`K`, `M` or `G`, `256M`, `1G`. Defaults to 256M. A bare number would be read
as bytes, so it is refused.

### `cpu`

The processor ceiling, as systemd's `CPUQuota` takes it: a share of one core,
`50%` for half of one, `200%` for two whole cores, `6400%` at most.

```json
"cpu": "50%"
```

None by default: a service takes what the processor has free. At the top
level it is every service's; a service's own, under `services`, replaces it.
A worker and a scheduled service already yield the processor to the sites
when it is contended, see [Workers](#workers); `cpu` caps a service even when
it is not, for work that would otherwise take every core for as long as it
lasts. Refused on a static site, where nothing runs.

### `network`

- `localhost` (default): the service can only reach the loopback. Outbound
  connections and DNS are blocked.
- `outbound`: the service can reach the network, and keeps the loopback. Never
  the cloud's metadata service (169.254.169.254 and the rest of link-local),
  multicast, nor the private ranges a provider's network and the hosts around
  the machine use: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10,
  fc00::/7. See [`privateNetworks`](#privatenetworks) for a project that must
  reach one of them.

The blocking also cuts DNS, whose resolvers are external. A service that needs
to call an API, a mail provider, a payment processor, needs `outbound`, or,
better, [`egress`](#egress) with the hosts it calls.

With `outbound`, the machine's resolver must be reachable: a public one, or
systemd-resolved's stub on the loopback, 127.0.0.53. A resolver in a private
or link-local range, GCP's 169.254.169.254 or an AWS VPC's, answers nothing
behind these walls; [docs/upgrading.md](upgrading.md) says how to put the stub
in front of it.

### `privateNetworks`

Private ranges an `outbound` project reaches again: a database on the
provider's private network, another machine of yours.

```json
"network": "outbound",
"privateNetworks": ["10.0.1.0/24"]
```

- **Ranges, prefix included**, IPv4 or IPv6, the address the network's own:
  `10.0.1.0/24`, never `10.0.1.5/24`. At most 16.
- **Inside the private ranges alone**: 10.0.0.0/8, 172.16.0.0/12,
  192.168.0.0/16, 100.64.0.0/10, fc00::/7. Link-local, where the cloud's
  metadata service answers, never opens, nor AWS's fd00:ec2::254.
- **The owner's decision**: only the owner's own token deploys a manifest
  that carries it; any other token, whatever its permissions, is refused.
- **The service alone**: the project's `install` never reaches them.

Refused without `"network": "outbound"`, and on a static site.

### `egress`

The hosts the service may reach, and no others.

```json
"egress": ["api.anthropic.com", "*.slack.com", "db.example.com:8443"]
```

The unit keeps the default network, the loopback alone, and points the
service's HTTP clients at the egress proxy (`HTTPS_PROXY`, `HTTP_PROXY`, in
both cases, and `NO_PROXY` for the loopback), which lets these hosts through
and refuses the rest with a sentence naming the host. Bun's `fetch`, curl, Go
and Python read those variables by themselves; Node's built-in `fetch` does
not, see [egress/README.md](../egress/README.md#which-clients-go-through-it).

- **Host names, never addresses**, 64 at most. Lowercase or not, with or without the final
  dot, international names in either form: they are compared in their ASCII
  form.
- **`*.example.com`** matches every subdomain, never `example.com` itself,
  which is listed on its own when wanted. A wildcard needs two labels after it.
  Over a domain where anyone gets a subdomain, `*.github.io`, it opens
  everything hosted there.
- **Ports**: 443 and 80 without one; any other is written in the entry, and
  then that port alone.
- **Every address a host resolves to is checked** by the proxy: one that points
  inside the machine or a private network, or at the cloud's metadata service,
  is refused.

Refused next to `"network": "outbound"`, which already reaches everything, and
on a static site, where nothing runs. The deployment refuses a project that
declares it, before pushing anything, while the egress proxy is not installed
on the machine. A change to the list applies at the service's next connection.
`HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`, in both spellings, then belong to
the deployment, and `env` may not set them.

### `secrets`

The names of the project's secrets, never their values, which live on the
server. Who may read each kind back, and how a value is set, is in
[secrets.md](secrets.md).

The short form, a list of variable names, for an app:

```json
"secrets": ["ADMIN_TOKEN", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]
```

The long form, when a file or a build secret is needed, each list optional:

```json
"secrets": {
  "runtime": ["POSTGRES_PASSWORD"],
  "files": ["gcp.json", "tls.key"],
  "build": ["CMS_TOKEN"]
}
```

- **`runtime`**, or the short form: variables every service and backup
  command of the project receives at start, from the project's store,
  `/etc/sitesolide/projects/<slug>/env`. Each a variable name, letters,
  digits and `_`, not starting with a digit, 128 characters at most; listed
  once; never a name systemd or the runtime reserves (`PATH`, `LD_*`,
  `NODE_*`, `PORT`, `DATA_DIR`...), never `PASSWORD_HASH`, never a name `env`
  sets, and, beside a backup command, never a `BACKUP_*`.
- **`files`**: files read whole, each at `$CREDENTIALS_DIRECTORY/files_<name>`
  in every service and backup command. A name is a letter or a digit, then
  letters, digits, `.`, `_` and `-`, 64 characters at most, no `..`; 32 at
  most.
- **`build`**: variables the build alone receives, taken from whoever deploys:
  their environment, else `~/.config/sitesolide/secrets/<zone>/<slug>.env`. Never a
  `SITESOLIDE_*` name, a name every build inherits already (`PATH`, `HOME`...),
  or one `env` sets. Refused without `build`: nothing would read them.

A static site, with neither `start` nor `services`, has no service to read a
runtime secret: `runtime`, `files` and the short form are refused there, and
`build` alone is accepted. A name the store lacks never stops a deployment:
`deploy` asks for it at a terminal and warns otherwise, see
[secrets.md](secrets.md#deploy-never-waits-on-a-runtime-secret). A missing
build secret does, before anything is sent.

`sitesolide detect` writes the names the code reads that look like secrets
under `secrets`, never a value, and those of a static site's build under
`secrets.build`.

`dashboard` and `portal` declare no secret: `/etc/sitesolide/dashboard.env` and
`/etc/sitesolide/portal.env` hold their password hashes, the first read by the
steward, the second by the portal's unit, and `secrets` is refused for them.

### `domain`

The project's own domain, once it has one.

```json
"domain": { "name": "example.com", "aliases": ["www.example.com"], "active": true }
```

A tailnet-only installation (`setup --tailnet-only`) refuses `domain` at
deployment: no certificate authority reaches the machine, so the domain could
never get a certificate. The project is served at `<slug>.<zone>`, under the
wildcard. See [setup.md](setup.md#a-tailnet-only-installation---tailnet-only).

`active` is written by `sitesolide domain --activate`, not by hand: that command
also rebuilds the domain table, and without that step the certificate would
never be authorised nor the domain served. `sitesolide domain --deactivate`
writes `false` and takes the domain out of the table, which stops the
certificate's renewal, the `ask` endpoint refusing a name the table does not
carry, and the domain answering: a static site's at once, with a plain 404,
and an app's at once too once its block is this release's, a 404 with
`X-Sitesolide-Domain: inactive <zone>` on every name, whatever certificate
Caddy still holds. An app whose block predates it keeps answering until that
certificate expires, which the command says: `sitesolide deploy` writes the
current block. A token's deployment never switches it: the machine's
value stands, whatever the manifest says, and only for the names it already
covered, a new name or alias staying inactive until the owner activates it;
on a domain switched on, a token's deployment that adds a name is refused,
since it would switch the whole domain off. A domain under the served zone is refused, the wildcard
already covers it, and so is a domain for a project that serves no page, see
[A project that serves no page](#a-project-that-serves-no-page).

**The bare domain** is the zone itself, and a project declares it as it would
any domain, a static site or an app:

```json
"domain": { "name": "example.com" }
```

where `example.com` is the zone `sitesolide init` was given, then
`sitesolide domain --activate`. It is served as a customer domain is: a
static site's by Caddy's shared block for customer domains, which also sends
`Strict-Transport-Security` there, an app's by its own block. Its certificate
is obtained on demand at the first visit, over HTTP-01 or TLS-ALPN-01. Its `www`
answers a permanent redirect to it, the path kept, from the wildcard block,
or from the app's own block for an app; it serves nothing of its own. One
project holds it at a time, as any name. Until one does, the bare domain
answers 404.

The domain is the site's address once it is active, with its aliases and the
`www` of a second level domain, which the table adds by itself. An app's
other names answer with a permanent redirect to `name`, the path kept: its
block sends them there. A static site has no block of its own, and Caddy's
shared block for customer domains serves the same files on every one of its
names, which open and close with the site alike. An alias in the served zone is
refused, and so is a name, an alias or their `www` that another project on
the machine declares, active or not: a name belongs to one project. It opens as the preview does,
Restricted or with a code alike: the domain closes with the site, and
`sitesolide domain --activate` on a closed site checks that what Caddy serves
closes it too.

### `lock`

Not written by hand. It says the site is closed behind a code, its preview and
its own domain alike, its general access *Anyone with the code*, and the
machine is its source of truth, as for
`portal`: the site's *Access* section in the dashboard, or `sitesolide lock`
in its folder, sets it on the machine with the code, and the next `sitesolide
deploy` writes it here, to commit. The code itself lives on the machine and
never enters the repository. `lock` and `portal` never go together.

### `disabled`

Not written by hand. The project is turned off on the machine: its services
stopped, every address answering that it is off, everything else kept. The
dashboard and `sitesolide disable` write it, `sitesolide enable` takes it
away; while it is there, `deploy` refuses, as do a change of general access
and a rename. See [docs/commands.md](commands.md#turning-a-project-off-and-deleting-it).

### `portal` and `portalExempt`

```json
"portal": true,
"portalExempt": ["/webhook/*"]
```

`portal` makes the project's general access Restricted: Caddy asks the portal
before every request. It is `true` or absent, and only an app takes it: a
static site is refused. `portalExempt` lists the paths that stay open to anyone,
guarded by the app alone: signed webhooks, mostly, which carry their own proof
and have no cookie. A path is exact, `/callbacks/state`, or everything under a
folder, `/webhook/*`: a star is accepted nowhere but in a final `/*` after a
named folder, so `/a*`, `/*.json` and `/hooks/*/state` are refused, as `/` and
`/*` are.

**Who gets in** is not in the manifest: the owner, with a passkey or the
owner's password, and the project's guests with password access, given from
the dashboard's *Access* section or with `sitesolide share`
([commands.md](commands.md#access-to-a-project)). **The service learns who
came in** from one request header the generated block sets on every request
that went through the portal:

| Header | Value |
|---|---|
| `X-Sitesolide-Role` | `admin` for the owner, `visitor` for a guest with password access |

The block takes any `X-Sitesolide-*` header the visitor sends off every request
first, exempted paths included, and their underscore spellings, so a protected
service can trust the role. A public service gets none: its
block, and its customer domain's, take them off too, so it is never handed a
stranger's `X-Sitesolide-Role: admin`. Reading it in a Bun service:
[portal/README.md](../portal/README.md#who-came-in-the-identity-headers).

**For a deployed project the machine is the source of truth.** General access
is set in the dashboard's *Access* section; `sitesolide deploy` reads what the
machine carries and rewrites the local manifest, which you then commit. Every command
refuses to contradict it: a repository that reopened a site the dashboard closed
would be the worst possible failure.

### `backup`

```json
"backup": false
```

Every app's `data/` folder is snapshotted by the machine every hour, once the
backup component is installed (see
[dashboard/src/backup/README.md](../dashboard/src/backup/README.md)), and can be
restored from the dashboard's *Backups* section. `false` keeps it out: a folder
that only holds a cache, or a copy of something kept elsewhere, need not take
room on the backups disk every hour.

`false` is the only value that keeps the data out: absent already means backed
up, and `true` would be a second way of writing it. A static site has no data
folder, so the key is refused there. The other value is an object, a
service's backup command, below.

### `unsaved`

```json
"unsaved": true
```

A second folder for the services, `/srv/sites/<slug>/unsaved`, beside
`data/`, which no snapshot ever copies. Its path is in `UNSAVED_DIR`; the
services write there as in `DATA_DIR`, under the same account and walls. For
large files kept elsewhere too, videos for one: in `data/`, each would cost
the backups disk about its size again, and the bucket's upload as much.

- **Never saved**: a run copies `data/` alone. A file there exists once, on
  the machine's disk: lost with it.
- **Never touched by a restore**: a restore swaps `data/` alone. A database
  restored to an hour ago meets `unsaved/` as it is now: what it names that
  was written since is there, what it no longer names stays until the app
  removes it. An app that keeps an index of `unsaved/` in `data/` reconciles
  the two.
- **Kept when the key goes away**: the unit no longer binds it, its files stay
  on the disk until `sitesolide remove` takes the whole project.

`true` is its only value, the absence saying no, and it needs a service:
a static site has nothing to write in it. `UNSAVED_DIR` is the deployment's,
as `DATA_DIR` is: neither `env` nor a secret may set it.

### A service's backup command

The hourly snapshot copies every file of `data/` as it is, and every SQLite
database consistently. A server database is neither: PostgreSQL, MongoDB and
their kin write their files continuously, and a copy taken file by file while
they run reports success and restores a cluster that does not start, or starts
corrupt. A service that keeps one in the data declares how it is saved:

```json
"postgres": {
  "start": "/bin/sh /srv/sites/shop/app/postgres.sh",
  "port": 3081,
  "internal": true,
  "backup": { "folder": "postgres", "command": "/bin/sh /srv/sites/shop/app/postgres-backup.sh" }
}
```

- **`folder`**, relative to `data/`: the folder this service keeps live. The
  snapshot never archives its files. A name or a path of names, `postgres` or
  `db/main`, with no `..`, no `.` and no empty part; never the data folder
  itself, so a cluster lives in a folder of its own, not straight in
  `DATA_DIR`. Two services cannot declare the same folder, nor one inside the
  other.
- **`command`**, run just before the copy. **Its contract: leave in
  `$BACKUP_DIR`, an empty folder, a consistent copy that the service can start
  from as `folder`.** Exit 0 and a non-empty `$BACKUP_DIR` are required.
  The archive then holds that copy under `data/<folder>`, and a restore puts
  it back in place of the live folder, 0700 and the project's, as it was made.

The command follows the rules of `start`: it starts with the program, an
absolute path, never a prefix systemd reads as root, and `$NAME` is expanded
from its environment, by systemd, into the command line. A secret is
therefore read by the program from its environment, as the script below
does, never written as `$NAME` in the command, where its value would show in
the list of processes. It is one program and its arguments, quotes keeping
spaces in a word: no lone `;`, no escape but `\\`, `\"`, `\'`, `\s`, `\n` and
`\t`. Anything more belongs in a script, as in the recipe below.

It runs as the project's account, `site-<slug>`, in the walls of its service:
the same `app/` and `public/` read-only and `data/` writable, the same working
directory, `app/`, and its service's environment, `PORT`, `DATA_DIR`,
`PUBLIC_DIR` and `env` with its placeholders replaced, plus `BACKUP_DIR`,
which `env` may not set beside a backup command. Its secrets arrive as its
service's do, read by systemd as root: the project's store, and its files at `${CREDENTIALS_DIRECTORY}/files_<name>`, the folder
itself hidden from it. `CREDENTIALS_DIRECTORY` is expanded on its command
line like any `$NAME`, and `{credentials}` is refused there, no placeholder. It reaches the loopback alone, whatever `network` says: enough to
talk to its service on its port, which the machine's loopback rule lets a
project's account do for its own ports and nobody else's; never the egress
proxy's variables. It listens on none of the machine's ports, its service's
included, which its service holds. It shares the project's time in the run with the copy,
its share of a 25-minute window, 20 minutes at most, has its service's
`memory` and 128 MiB more for the program that runs it, and is stopped when
the disk comes down to the backup component's reserve. `$BACKUP_DIR` is on
disk, never in memory, under `/var/cache/sitesolide-backup/`. Its removal is
tried once the snapshot is over, for a few seconds; what it leaves, the next
run removes before the command runs again, whatever modes the command left.

The command may print what it likes: its last lines go to the journal, and
only how it exits decides. A server whose snapshot is written by the server
itself, through its own API, cannot write into `$BACKUP_DIR`, which the
service, read-only outside its data, does not reach: it writes into its data
folder, and the command copies the result into `$BACKUP_DIR`, then removes
it. A copy, not a rename, the two folders being different mounts.

A command that fails, runs past its time or leaves nothing fails that
project's snapshot, and says so in the dashboard and in the status file the
monitor reads; what it printed goes to the backup component's journal,
`journalctl -u sitesolide-backup`, never to the status file. The snapshot a
restore takes of the data it replaces runs no command: the services are
stopped, and the live folder is saved as its files.

A running PostgreSQL or MongoDB found in the data that no service declares
fails the snapshot, rather than archiving files that may not restore, and the
status says to declare this key. Any other server needs it just the same; the
backup component only knows how to recognise those two.

**In the form with one `start`**, the project's own `backup` takes the object,
as `start` and `port` are its single service's own:
`"backup": { "folder": "index", "command": "/srv/sites/search/app/snapshot" }`.
Under `services`, the top level keeps `false` alone, which refuses every
service's command.

A project that declares a backup command reaches its own ports through the
machine's loopback rule, like a project of several services: `deploy`
refuses it on a machine whose rule predates the project set, and says to lay
it again with `bin/deploy-loopback.sh close`. It also warns when the
machine's backup component predates backup commands, which it would then
ignore, the live folder still copied as files: `sitesolide upgrade` brings
it up to date.

#### PostgreSQL

Tested end to end by `dashboard/scripts/postgres-backup-proof.sh`, on Debian 13
and PostgreSQL 17: a snapshot taken while rows are written, restored by the
backup component, and PostgreSQL started on it with every row committed
before the backup, `pg_amcheck` finding no corruption. Its own cluster,
reached on the loopback, saved by `pg_basebackup`, whose plain copy with its
WAL PostgreSQL starts on as it is.

On the machine, once, as root: PostgreSQL's binaries without the shared
cluster Debian would create and start on port 5432 for everyone.

```bash
sudo apt install postgresql-common
sudo sed -i 's/^#\? *create_main_cluster.*/create_main_cluster = false/' /etc/postgresql-common/createcluster.conf
sudo apt install postgresql-17
pg_lsclusters    # lists none
```

The manifest:

```json
"services": {
  "web": { "start": "/usr/local/bin/bun run server.ts", "port": 3080 },
  "postgres": {
    "start": "/bin/sh /srv/sites/shop/app/postgres.sh",
    "port": 3081,
    "internal": true,
    "memory": "512M",
    "backup": { "folder": "postgres", "command": "/bin/sh /srv/sites/shop/app/postgres-backup.sh" }
  }
},
"secrets": ["POSTGRES_PASSWORD"]
```

`POSTGRES_PASSWORD` is drawn on the server before the first start,
`sitesolide secrets generate POSTGRES_PASSWORD`, and nobody needs to know it:
both services read it from the project's store. The web service reaches the
database at `127.0.0.1:3081`.

`postgres.sh`, the service: the cluster in `data/postgres`, made at the first
start, TCP on the loopback only, no unix socket and no shared memory segment,
which the service's private `/dev` does not have.

```sh
#!/bin/sh
set -eu
PG_MAJOR=17
BIN="/usr/lib/postgresql/$PG_MAJOR/bin"
if [ ! -x "$BIN/postgres" ]; then
  echo "PostgreSQL $PG_MAJOR is not installed on this machine (apt install postgresql-$PG_MAJOR)" >&2
  exit 1
fi
PGDATA="$DATA_DIR/postgres"
if [ ! -s "$PGDATA/PG_VERSION" ]; then
  umask 077
  pwfile="$DATA_DIR/.initdb-pw"
  printf '%s' "$POSTGRES_PASSWORD" > "$pwfile"
  "$BIN/initdb" -D "$PGDATA" -U app --pwfile="$pwfile" -A scram-sha-256 -E UTF8 --no-locale
  rm -f "$pwfile"
  echo "CREATE DATABASE app;" | "$BIN/postgres" --single -D "$PGDATA" -c dynamic_shared_memory_type=mmap postgres > /dev/null
fi
if [ "$(cat "$PGDATA/PG_VERSION")" != "$PG_MAJOR" ]; then
  echo "The cluster in $PGDATA is PostgreSQL $(cat "$PGDATA/PG_VERSION"), not $PG_MAJOR: upgrade it with pg_upgrade first" >&2
  exit 1
fi
exec "$BIN/postgres" -D "$PGDATA" \
  -c listen_addresses=127.0.0.1 -c port="$PORT" -c unix_socket_directories='' \
  -c dynamic_shared_memory_type=mmap -c shared_buffers=128MB -c max_connections=40
```

`postgres-backup.sh`, its backup command: the superuser that `initdb` made has
the replication right, and the `pg_hba.conf` it wrote lets it in from
`127.0.0.1` with its password.

```sh
#!/bin/sh
set -eu
export PGPASSWORD="$POSTGRES_PASSWORD"
exec /usr/lib/postgresql/17/bin/pg_basebackup -h 127.0.0.1 -p "$PORT" -U app --no-password \
  -D "$BACKUP_DIR" -X stream -c fast
```

`-X stream` puts the WAL written during the copy into it, which is what makes
it start; `-c fast` asks for the checkpoint at once rather than waiting for
the next. The cluster keeps no tablespace outside its folder: the copy leaves
links out. Restored, PostgreSQL replays the copy's WAL at its first start and
says `consistent recovery state reached` in its journal.

#### Other databases

The contract above is generic: any server whose own tool leaves a copy it can
start from fits it, MongoDB with its own dump or snapshot tool, a search
engine with its snapshot command. Only the PostgreSQL recipe has been tested
here; write and test a command for any other, a restore included, before
trusting it.
