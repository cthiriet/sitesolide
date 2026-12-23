# The manifest

`sitesolide.json`, at the root of a project, is the project's only
configuration file. Commit it in your repository. Each deployment puts a copy
at the root of the project on the machine.

An unknown key is refused, never ignored. An ignored typo on `portal` could
leave open a site that its author believes is restricted.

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

A job that runs every night and serves no page:

```json
{
  "slug": "nightly",
  "services": {
    "sync": { "start": "/usr/local/bin/bun run sync.ts", "schedule": "daily" }
  }
}
```

A project that declares `start` or `services` is an **app**. It gets a systemd
unit and a Caddy block. A project without either is a **static site**: Caddy
serves its folder, and no process runs.

You can use any language. `start` runs your server, and the server listens on
`port`. Examples: `/usr/bin/node server.js`, the `uvicorn` of a virtualenv
under `/srv/sites/<slug>/app/.venv`, or a Go binary built on your workstation.
Declare a process that does not listen, or that runs at set times, under
[`services`](#services).

## Every key

### `slug` (required)

The project's name. It becomes:

- a DNS label, `<slug>.<zone>`;
- a directory, `/srv/sites/<slug>`;
- a system account, `site-<slug>`;
- for an app, a systemd unit.

To change it, rename the project on the machine. See
[docs/commands.md](commands.md#renaming-a-project).

Use lowercase letters, digits and hyphens, 63 characters at most. Do not start
or end with a hyphen.

These names are refused: `landing`, `machine`, `public`, `www`, `systemd-*`,
`sitesolide-*`, and the names of system services such as `caddy`, `ssh`,
`cron` and `nftables`. `isSystemName` in `bin/cli/manifest.ts` has the full
list.

`deploy` also stops if systemd already has a unit of that name that belongs to
something else. `--force` does not change this.

### `formerSlugs`

Do not write this key by hand. It holds the project's earlier names, 20 at
most, the most recent last. A rename writes it on the machine, and `deploy`
copies it into your repository.

If you deploy a checkout that still has an earlier name as its `slug`, the
deployment goes to the renamed project. It also corrects the checkout's
`sitesolide.json`. No other project can take a name listed here. See
[docs/commands.md](commands.md#renaming-a-project).

### `description`

One line that `systemctl status` and the dashboard show. The default is
`Project <slug>`. Control characters and a backslash at the end are refused.

### `source`

The path of the code, when the code is not beside the manifest. It is relative
to the folder that holds `sitesolide.json`. An absolute path is refused.

```json
{ "slug": "mini-lab", "source": "../../mini-lab", "services": { ... } }
```

Use it when the code's repository must contain nothing about its deployment.
Keep the manifest in your sites repository and run `sitesolide deploy` there.
The build, `exclude`, `publicDir` and the upload all start from `source`.

In your sites repository, which `sites` names in `config.json`, `source` can
point anywhere. In any other repository, it must point inside that repository,
with links resolved.

### `publicDir`

The directory that Caddy serves, relative to the project: `public`, `dist` or
`build/public`, for example. A project with neither `start` nor `services`
must have one. Requests for these files do not reach the service.

`publicDir` must stay inside the repository that holds the manifest, with
links resolved, unless the manifest is in your sites repository. It must not
contain a link or a special file: `deploy` refuses them.

### `fingerprint`

`true` puts a fingerprint of the content in the name of each public file.
Browsers then keep the file for a year, and get a new version as soon as it
changes. Without this key, files keep the names that your build gave them.

```json
{ "slug": "blog", "build": "bun run build", "publicDir": "public", "fingerprint": true }
```

For example, `styles.css` becomes `styles.4f3a9c2b.css`. The machine renames
the files during the deployment, and updates the pages, stylesheets and
scripts that name them. Your repository keeps the plain names.

- **Renamed**: `.css`, `.js`, `.mjs`, `.jpg`, `.jpeg`, `.png`, `.webp`,
  `.avif`, `.svg`, `.ico`, `.gif`, `.woff` and `.woff2`. HTML files keep their
  names. So does a file whose name already has eight hexadecimal digits before
  its extension.
- **Updated**: references from the site's root, such as `/styles.css`, in
  quotes, in `url(...)` or in a `srcset`. Absolute references to the preview
  address, the domain or an alias are updated too.
- **Not updated**: a relative reference, such as `styles.css`, and a name that
  a script builds at run time. Write references from the root.

`fingerprint` needs `publicDir`. The platform's own components refuse it.

### `storage`

The name of one folder of `publicDir` whose files stay on the machine between
deployments. Use it for large files that seldom change, such as PDFs. Without
this key, each deployment sends the whole of `publicDir` in one archive:
100 MiB compressed, 512 MiB extracted and 20,000 entries at most, code
included.

```json
{ "slug": "library", "publicDir": "public", "storage": "files" }
```

The site serves `public/files/` at `/files/`, with the same access as the
project. `deploy` sends only the new and changed files, and the machine checks
the SHA-256 of each one. A file removed from the folder is removed from the
site at the next deployment.

If the folder is larger than one archive, `deploy` runs several deployments. A
new or changed file is absent from the site until its own deployment ends. If
a run stops, run `deploy` again: it continues. `sitesolide deploy --dry-run`
shows how many files and deployments remain.

Limits:

- 2 GiB and 20,000 files in the folder;
- 5,000 files in one archive;
- for each file, 96 MiB less the compressed size of the rest of the project.

Rules:

- The name is a folder directly inside `publicDir`. Use letters, digits, `.`,
  `_` and `-`, 64 characters at most, with a letter or a digit first.
- `storage` needs `publicDir`. It is refused with `fingerprint`.
- Only the `sitesolide` CLI can send it. `deploy.sh` refuses it.
- A link or a special file in the folder is refused.
- A file named `.sitesolide-storage.json` is refused: the machine keeps its
  list of files under that name.

### `build`

A command that runs on your workstation before the upload, such as
`bun run build`. The machine has no compiler and no build tools.

The build gets a clean environment:

- the variables that locate tools, such as `PATH`, `HOME`, `LANG`, `CI`,
  `LC_*` and `XDG_*`;
- the project's [`env`](#env), with its placeholders replaced;
- the names under [`secrets.build`](#secrets), from whoever deploys.

It never gets a variable that starts with `SITESOLIDE_`. It does not inherit
`NODE_ENV`: set it in `env`. It does not inherit `SSH_AUTH_SOCK`: if the build
gets a private dependency over SSH, name it under `secrets.build`. See
[secrets.md](secrets.md#build-secrets) for the full list.

`deploy --dry-run` shows the build and does not run it. To run it too, add
`--build`.

### `install`

A command that runs on the machine after the upload, such as
`bun install --production`. Use it only for dependencies that you cannot build
on your workstation.

It runs in `app/`, as the project's account, `site-<slug>`. It has:

- 1G of memory and 15 minutes at most;
- a temporary `HOME`;
- no port to listen on;
- no access to other projects or to `/etc/sitesolide`.

The token that deploys decides what it can reach:

- **A token with outbound network**, such as the owner's: public addresses and
  DNS. Never the loopback, multicast, link-local addresses (the cloud's
  metadata service, 169.254.169.254, is one) or the private ranges that
  [`network`](#network) lists.
- **Any other token**: the package registries only, over HTTPS, through the
  egress proxy. They are those of npm, PyPI, crates.io, Go and RubyGems. The
  proxy must run on the machine. A git dependency, or a binary from GitHub or
  another host, fails. Deploy with a token that has outbound network, or move
  the step into `build`.

Package managers also run the lifecycle scripts of the project and of the
dependencies they trust. These scripts run as the project's account too.

Move a step into `build` if it writes outside `app/`, needs root, or uses a
tool installed in `HOME`.

### `start`

The command that systemd runs. Use an absolute path: the unit has a minimal
`PATH`.

```json
"start": "/usr/local/bin/bun run server.ts"
```

- The first character must be a letter, a digit, `/`, `.` or `_`. systemd
  reads `+`, `!`, `@`, `-`, `:` and `|` as instructions, so they are refused.
- A line break or a backslash at the end is refused.
- Quotes and `$PORT` have their systemd meaning. A `%` reaches the program as
  it is.
- For a file of [`secrets.files`](#secrets), write
  `${CREDENTIALS_DIRECTORY}/files_<name>`. `{credentials}` is refused.

**The site must answer at `/`.** At the end, `deploy` requests
`https://<slug>.<zone>/`. The deployment succeeds only on a 200, or on the 401
of a preview code or of the portal. A redirect or a 404 fails it, even if
other paths work.

- An app without `routes` receives `/` and must answer it, even if `publicDir`
  has an `index.html`.
- For an app with `routes`, or a static site, `/` comes from `publicDir`,
  which needs an `index.html`.
- A project that serves no page has its own answer. See
  [A project that serves no page](#a-project-that-serves-no-page).
- `deploy` repeats the request for 30 seconds if it gets a 502, 503 or 504, to
  give the app time to start.

If this check fails for an app, Caddy goes back to its previous configuration.
The files of a static site stay in place.

**The service must continue to run.** `deploy` checks each server and worker
after the restart, and again ten seconds later. The deployment fails if one
stopped or if systemd restarted it. `sitesolide logs` shows why.

### `port`

The TCP port on which a server listens on the loopback. Caddy sends requests
to it, and the service gets it as `PORT`. There are two blocks: 3000 to 3099,
and 21000 to 29999. A worker and a scheduled service have no port.

**Without `port`, `deploy` chooses one** and writes it into
`sitesolide.json`. Commit the file. `deploy` keeps the port that the machine
already gives the service. If there is none, it takes the lowest free port,
from the first block first.

`deploy` also chooses a port for each public service under `services` that
declares none. An internal service without a port is a worker and gets none,
unless the machine already gives that service a port. The commands that use
SSH refuse a manifest without a port until `deploy` has written it.

These ports are refused:

- a port that another project on the machine declares;
- 3000, 3001, 3022 and 3026, which the platform uses;
- every port outside the two blocks.

An nftables rule reserves the two blocks, so that no project can reach the
port of another.

**The second block must be open.** A deployment refuses a port of 21000 to
29999 until the owner has opened that block on the machine. The refusal names
what is missing. See
[upgrading.md](upgrading.md#a-second-block-of-service-ports).

**Listen only on the declared port.** The unit refuses every other port,
except [`publicPorts`](#publicports) and port 0. A refused bind fails with
`EPERM`. For a second port, declare a second service or use a Unix socket. Do
not listen on port 0: another project can reach the port that the kernel
gives.

systemd applies these limits only if `systemctl --version` lists
`+BPF_FRAMEWORK`. Without it, systemd ignores them and shows no error.

### `publicPorts`

A list of TCP ports on which the service listens for clients outside the
machine, without Caddy. An SSH server is an example. Write it at the top level
beside `start`, or in an entry of `services`.

```json
{
  "slug": "shell",
  "start": "/usr/local/bin/bun run server.ts",
  "port": 3021,
  "network": "outbound",
  "publicPorts": [2222]
}
```

- Each port is a whole number from 1024 to 65535, outside the two blocks of
  [`port`](#port). 2019, 3128 and 3129 are refused.
- Only one project on the machine can declare a given port.
- The project needs `"network": "outbound"`. Without it, no client outside the
  machine can connect.
- A scheduled service cannot declare `publicPorts`.

**Only the owner changes them.** A deployment that changes `publicPorts` needs
the owner's token for every project. Any token can deploy an unchanged list.

**Open the firewall by hand.** sitesolide does not open it. The owner runs
`ufw allow 2222/tcp`, or `ufw limit 2222/tcp` to slow down password guessing.

**The service must authenticate its clients.** The other accounts of the
machine can also connect to a public port.

### `routes`

The paths that go to the service. Caddy serves everything else from
`publicDir`.

```json
"routes": ["/api/*", "/webhook/*"]
```

A path starts with `/` and contains letters, digits and `._~/*%-`. A path
under `/_portal` is refused.

Without this key, every request that is not for a file in `publicDir` goes to
the service. With it, `/` comes from `publicDir` unless a route covers it. So
`publicDir` needs an `index.html`: a 404 at `/` fails the deployment. See
[`start`](#start).

### `services`

Use `services` for several processes, or for a process that is not a web
server. Each entry has a name and a `start`. Its other keys are optional:
`port`, `publicPorts`, `routes`, `internal`, `memory`, `cpu`, `env`, `backup`,
`schedule` and `timeout`.

There are three kinds of service:

| Kind | Declares | Runs |
|---|---|---|
| server | `port`, or neither `internal` nor `schedule` | permanently, and listens on its port. With `"internal": true`, only the project's other services reach it |
| worker | `"internal": true`, and no `port` | permanently, and does not listen: a queue consumer or a bot, for example |
| scheduled | `schedule` | at set times, and stops at the end of each run |

```json
"services": {
  "web":    { "start": "/srv/sites/lab/app/.venv/bin/python -m lab.web --port 3050", "port": 3050 },
  "api":    { "start": "/srv/sites/lab/app/.venv/bin/python -m lab.api --port 3051", "port": 3051, "routes": ["/v1/*"] },
  "worker": { "start": "/srv/sites/lab/app/.venv/bin/python -m lab.worker", "internal": true, "memory": "1G", "cpu": "50%" },
  "digest": { "start": "/srv/sites/lab/app/.venv/bin/python -m lab.digest", "schedule": "Mon..Fri 08:00", "timeout": "15m" }
}
```

- **Names.** Use lowercase letters, digits and hyphens, 32 characters at most,
  with a letter first. A systemd unit type, such as `socket` or `timer`, is
  refused.
- **Units.** The first server or worker gets the main unit, `<slug>.service`.
  The others get `<slug>.<name>.service`. A restart of the main unit restarts
  all the servers and workers. For a scheduled service, see
  [Scheduled services](#scheduled-services).
- **Routes.** A service with `routes` gets those paths. The service without
  `routes` gets the other paths, except the files of `publicDir`. Two services
  with overlapping routes are refused. Without `publicDir`, exactly one public
  service must have no `routes`.
- **`internal`.** Caddy never reaches the service. A worker must declare it. A
  scheduled service is always internal. An internal service cannot have
  `routes`.
- **Ports.** Each server has its own port, and gets it as `PORT`. `deploy`
  chooses the port of a public server that declares none. An internal server
  must declare its port. See [`port`](#port).
- **Calls between services.** The services of a project reach each other on
  `127.0.0.1:<port>`. Other projects cannot. If the machine's loopback rule is
  too old for this, `deploy` stops and tells you to run
  `bin/deploy-loopback.sh close`.
- **`memory`, `cpu` and `env`.** A service's own `memory` and `cpu` replace
  the project's. Its `env` is added to the project's, and has priority if a
  name is in both.
- **`backup`.** Declare it on a service that keeps a database server's files
  in the data folder. See
  [A service's backup command](#a-services-backup-command). A scheduled
  service cannot have one.

With `services`, the keys `start`, `port`, `publicPorts` and `routes` are
refused at the top level. All the services share the other keys, such as
`install`, `secrets`, `network`, `egress` and `exclude`.

Declare a worker or a scheduled service under `services` even if it is alone.
A single `start` is always a server.

For Python, create the virtualenv on the machine with `install`, and make `uv`
use the system's Python. The service cannot read a Python that `uv` downloads.

```json
"install": "/usr/local/bin/uv sync --frozen --no-dev --compile-bytecode --python-preference only-system"
```

#### Workers

A worker runs permanently and does not listen. Its unit has three differences
from a server's:

- **Restarts.** systemd restarts a worker that fails after 2 seconds, then
  waits longer after each failure, up to 5 minutes. A deployment or a restart
  resets this delay. The monitor reports a worker that fails in a loop.
- **Processor.** When the processor is busy, a worker gets a fifth of a site's
  share (`CPUWeight=20` against 100).
- **Tasks.** A worker can have 512 processes and threads at most.

To stop a worker, systemd sends SIGTERM, then kills it 90 seconds later. On
SIGTERM, finish the current step and exit. See
[examples/background/worker.ts](../examples/background/worker.ts). A worker
that stops within ten seconds of a deployment fails it. See
[`start`](#start).

#### Scheduled services

```json
"digest": { "start": "/srv/sites/lab/app/.venv/bin/python -m lab.digest", "schedule": "Mon..Fri 08:00", "timeout": "15m" }
```

A timer, `<slug>.<name>.timer`, starts the service at the times of its
`schedule`.

**`schedule`** is a systemd calendar expression, as in `OnCalendar=`:

| `schedule` | Runs |
|---|---|
| `hourly` | at the start of every hour |
| `daily` | every day at midnight |
| `*:0/15` | every 15 minutes, at :00, :15, :30 and :45 |
| `Mon..Fri 08:00` | on weekdays at 08:00 |
| `*-*-* 06:30 Europe/Paris` | every day at 06:30, Paris time |

Without a time zone, the machine's applies. It is UTC on most cloud images.
The expression is one line, without `%` or a backslash. The deployment stops
if systemd cannot read it. To see its next run on a workstation with systemd,
run `systemd-analyze calendar "Mon..Fri 08:00"`.

**`timeout`** is the maximum time of one run: `90s`, `15m` or `2h`, for
example. The default is one hour, and the maximum is one day. systemd stops a
run that exceeds it, and the run counts as failed.

- **Missed times.** If the machine was off at a scheduled time, the service
  runs once at boot.
- **Overlap.** If a run is still in progress at the next time, that next run
  is skipped.
- **Failures.** A failed run is not repeated. The service stays `failed` until
  the next run. The monitor reports it, and also a timer that stopped. See
  [monitor/README.md](../monitor/README.md).
- **Deployments.** A deployment does not start a run. A deployment or a
  restart restarts a run that is in progress.
- **Limits.** A scheduled service has the account, data, secrets and network
  of its project, and the processor and task limits of a worker. It cannot
  have `port`, `routes` or `backup`.

`sitesolide status` shows the schedule, the last run and the next run.
`sitesolide logs` shows the output of the runs.

If every service of a project is scheduled, its main unit, `<slug>.service`,
runs nothing. It stays active and starts the timers.

#### A project that serves no page

A project serves no page if all its services are internal or scheduled and it
has no `publicDir`. Its address answers a 200 with one line:

```text
This project runs in the background and serves no page.
```

The portal or a preview code can still close this address. `domain` is refused
for such a project.

#### What fits on the machine, and what does not

A background service shares the processor, the memory, the disk and the IP
address of the machine with every site. It cannot read the other projects, but
it can slow them down.

**What fits**: light work that mostly waits, such as a queue consumer, a chat
bot, an agent that calls a model, or a small synchronization. Keep its data in
the data folder, in SQLite for example: the hourly backup copies it.

**What does not fit:**

- **A headless browser.** The unit blocks the sandbox that Chromium needs. A
  page also uses hundreds of megabytes and a full core.
- **Heavy computing**, such as video encoding, large builds or a model on the
  processor. It slows every site down for as long as it runs.
- **Mass email from the machine.** The machine has one IP address for every
  site, and mass email can put it on blocklists. Use the API of a mail
  provider, through [`egress`](#egress).

### `env`

Environment variables for every service and for the build. This file is
committed, so never put a secret here. Put a secret's name under
[`secrets`](#secrets), and its value on the machine.

```json
"env": { "NODE_ENV": "production", "VITE_STRIPE_KEY": "pk_live_51Hx", "PUBLIC_URL": "https://{slug}.{zone}" }
```

`deploy` replaces three placeholders: `{slug}`, `{zone}` and `{contact}`. Use
them so that the manifest does not name your machine.

A name has uppercase letters, digits and `_`, with a letter first. A value has
no space, quote, backslash or line break. A `%` reaches the service as it is.

- **The build** gets the project's `env`, but not a service's own `env` or a
  name that starts with `SITESOLIDE_`.
- **A static site** can declare `env` only if it has a `build`.

These are refused:

- `PORT`, `DATA_DIR`, `PUBLIC_DIR` and `UNSAVED_DIR`, which the deployment
  sets;
- a name that is also under `secrets`;
- a name that looks like a secret: `*_KEY`, `*_SECRET`, `*_TOKEN`,
  `*_PASSWORD`, `*_PASSWD` or `*_CREDENTIALS`. A name with a framework's
  public prefix is accepted: `NEXT_PUBLIC_`, `NUXT_PUBLIC_`, `EXPO_PUBLIC_`,
  `REACT_APP_`, `VITE_`, `PUBLIC_` or `GATSBY_`;
- a value that starts like a provider's secret key, such as `sk_`, `ghp_`,
  `AKIA` or `sst_`. `SECRET_VALUE_PREFIXES` in `bin/cli/variables.ts` has the
  full list. `pk_live` and `pk_test` are accepted;
- `{credentials}`. A service reads its secret files at
  `$CREDENTIALS_DIRECTORY/files_<name>`.

### `headers`

HTTP headers that Caddy adds to the answers of an app. A static site refuses
this key.

```json
"headers": { "X-Robots-Tag": "noindex, nofollow" }
```

A project has `noindex` on its preview address by default. Its own domain does
not.

- A name has letters, digits and hyphens, 128 characters at most, with a letter
  first.
- A value is printable ASCII, without `"`, `\`, `{`, `}`, `$` or a backtick.
- `X-Robots-Tag` is refused if the project has a `domain`: it would also hide
  the domain from search engines.

```json
"headers": { "Content-Security-Policy": "default-src 'self'; img-src 'self' data:" }
```

**Frames.** Caddy does not add `X-Frame-Options` to a public site. If your app
has its own sign-in and no other site must show it in a frame, add:

```json
"headers": { "Content-Security-Policy": "frame-ancestors 'self'", "X-Frame-Options": "SAMEORIGIN" }
```

A restricted site does not need this. The portal refuses frames from another
origin. See [portal/README.md](../portal/README.md).

### `exclude`

Files and directories of the code that `deploy` does not send.

```json
"exclude": ["node_modules", "data", "tests"]
```

An entry is a name, a path or a pattern such as `*.log`. `exclude` applies to
the code, not to `publicDir`.

`deploy` never sends `.git` or a file whose name starts with `.env`, at any
depth, from the code or from `publicDir`. It also removes
them from the machine's `public/`, and Caddy answers 404 for these names.

For an app, `deploy` stops if it finds `node_modules`, `.venv`, `venv` or
`__pycache__` at the root of the code and `exclude` does not name it.
Dependencies built on another system can prevent the service from starting.

### `memory`

The maximum memory of a service: a number followed by `K`, `M` or `G`, such as
`256M` or `1G`. The default is 256M. A number without a unit is refused.

The owner's token for every project has no limit here. Any other token can ask
for 1G at most per service, and 6 services at most. See
[access.md](access.md#what-a-tokens-project-may-not-do).

### `cpu`

The maximum processor time of a service, as a share of one core: `50%` is half
a core and `200%` is two cores. The maximum is `6400%`. There is no limit by
default.

```json
"cpu": "50%"
```

At the top level, it applies to each service. A service's own `cpu` replaces
it. The limit applies even when the processor is free. A static site refuses
this key.

### `network`

- `localhost` (default): the service reaches the loopback only. It has no DNS.
- `outbound`: the service also reaches public addresses. A token needs the
  permission for outbound network.

To call only a few hosts, use [`egress`](#egress) instead of `outbound`.

`outbound` never reaches multicast, link-local addresses (the cloud's metadata
service, 169.254.169.254, is one) or the private ranges: 10.0.0.0/8,
172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10 and fc00::/7. To reach a private
range, see [`privateNetworks`](#privatenetworks).

With `outbound`, the machine must use a public DNS resolver or
systemd-resolved at 127.0.0.53. A resolver on a private or link-local address,
as on GCP or AWS, does not answer. [docs/upgrading.md](upgrading.md) gives the
fix.

### `privateNetworks`

Private ranges that an `outbound` project can reach, such as a provider's
private network.

```json
"network": "outbound",
"privateNetworks": ["10.0.1.0/24"]
```

- Write each range with its prefix, IPv4 or IPv6, 16 at most. The address must
  be the network's own: `10.0.1.0/24`, not `10.0.1.5/24`.
- Each range must be inside 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16,
  100.64.0.0/10 or fc00::/7. Link-local addresses and `fd00:ec2::254` are
  refused.
- Only the owner's token for every project can deploy this key.
- The project's `install` does not reach these ranges.
- The key is refused without `"network": "outbound"`, and on a static site.

### `egress`

The only hosts that the service can reach outside the machine.

```json
"egress": ["api.anthropic.com", "*.slack.com", "db.example.com:8443"]
```

The service calls them through the egress proxy. The deployment sets
`HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`, in uppercase and lowercase, and
`env` cannot set them. Bun's `fetch`, curl, Go and Python use these variables.
Node's built-in `fetch` does not: see
[egress/README.md](../egress/README.md#which-clients-go-through-it).

- Write host names, not addresses, 64 at most.
- `*.example.com` matches each subdomain, but not `example.com`. A wildcard
  needs two labels after it. Do not use one on a domain where anyone can get a
  subdomain, such as `*.github.io`.
- Without a port, an entry opens 443 and 80. With a port, it opens that port
  only.
- The proxy refuses a host that points to the machine, to a private network or
  to the cloud's metadata service.

A token needs the permission for outbound network. The key is refused with
`"network": "outbound"`, and on a static site. The deployment stops if the
egress proxy is not installed on the machine. A change applies at the
service's next connection.

### `secrets`

The names of the project's secrets, never their values. The values are on the
machine. See [secrets.md](secrets.md) to set them.

The short form lists variables:

```json
"secrets": ["ADMIN_TOKEN", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]
```

The long form also takes files and build secrets. Each list is optional:

```json
"secrets": {
  "runtime": ["POSTGRES_PASSWORD"],
  "files": ["gcp.json", "tls.key"],
  "build": ["CMS_TOKEN"]
}
```

- **`runtime`**, or the short form: variables that each service and backup
  command gets when it starts. A name has letters, digits and `_`, 128
  characters at most, and does not start with a digit. Reserved names are
  refused, such as `PATH`, `LD_*`, `NODE_*`, `PORT`, `DATA_DIR` and
  `PASSWORD_HASH`. So is a name that `env` sets. With a backup command,
  `BACKUP_*` is refused too.
- **`files`**: files that each service and backup command reads at
  `$CREDENTIALS_DIRECTORY/files_<name>`, 32 at most. A name has letters,
  digits, `.`, `_` and `-`, 64 characters at most, with a letter or a digit
  first and no `..`.
- **`build`**: variables that only the build gets. They come from the
  environment of whoever deploys, then from
  `~/.config/sitesolide/secrets/<zone>/<slug>.env`. These names are refused:
  `SITESOLIDE_*`, a name that each build already gets, such as `PATH`, and a
  name that `env` sets. This list needs a `build`.

A static site accepts `build` only.

If a runtime secret has no value, `deploy` asks for it at a terminal, or shows
a warning. The deployment continues. See
[secrets.md](secrets.md#deploy-never-waits-on-a-runtime-secret). If a build
secret has no value, the deployment stops before the upload.

`sitesolide detect` finds the names in your code that look like secrets and
writes them here. It never writes a value.

The projects `dashboard` and `portal` refuse this key.

### `domain`

The project's own domain. [domains.md](domains.md) gives the procedure.

```json
"domain": { "name": "example.com", "aliases": ["www.example.com"], "active": true }
```

- **`name`**: the domain.
- **`aliases`**: optional other names. The `www` of a second level domain is
  added automatically.
- **`active`**: do not write it by hand. `sitesolide domain --activate` and
  `sitesolide domain --deactivate` write it and rebuild the domain table.
  Caddy gets a certificate only for a domain in this table.

A deployment never switches a domain. The machine keeps its value of `active`.
On an active domain, only the owner's token for every project can add a name.
A deployment with any other token is refused.

When the domain is active:

- An app redirects its other names to `name` and keeps the path.
- A static site serves the same files on each name.
- The domain has the same general access as the preview.

When the domain is not active, each of its names answers 404. An app deployed
with an old release can continue to answer until its certificate expires. To
correct this, deploy it again.

These are refused:

- a name that another project on the machine declares, active or not;
- a domain or an alias under the zone, because the wildcard covers it;
- a domain for a project that serves no page;
- a domain on a tailnet-only installation, where no certificate authority can
  reach the machine. See
  [setup.md](setup.md#a-tailnet-only-installation---tailnet-only);
- a domain deployed by a token without the *Declare a domain* permission.

**The bare domain** is the zone itself. Any project can declare it, a static
site or an app:

```json
"domain": { "name": "example.com" }
```

Here, `example.com` is the zone. Then run `sitesolide domain --activate`. Its
certificate comes at the first visit. Its `www` redirects to it and keeps the
path. Until a project has it, the bare domain answers 404.

### `lock`

Do not write this key by hand. It says that the site's general access is
*Anyone with the code*, on its preview and on its domain. Set it in the site's
*Access* section, or run `sitesolide lock` in the project's folder. The next
`sitesolide deploy` writes the key here: commit it. The code stays on the
machine. On a machine that does not have the project yet, a deployment cannot
set a code: the site is Public, `deploy` removes the key and warns you. Run
`sitesolide lock` then. `lock` and `portal` cannot be used together.

### `disabled`

Do not write this key by hand. It says that the project is turned off: its
services are stopped, and each address says that it is off. The machine keeps
everything else. `sitesolide disable` and the dashboard write it, and
`sitesolide enable` removes it. A project that is off refuses `deploy`, a
rename and a change of general access. See
[docs/commands.md](commands.md#turning-a-project-off-and-deleting-it).

### `portal` and `portalExempt`

```json
"portal": true,
"portalExempt": ["/webhook/*"]
```

`portal` makes the project's general access Restricted: Caddy asks the portal
before each request. The value is `true`, or the key is absent. A static site
refuses it.

`portalExempt` lists the paths that anyone can open. Use it for signed
webhooks, for example. The app must protect these paths itself. A path is
exact, such as `/callbacks/state`, or ends with `/*` after a named folder, such
as `/webhook/*`. `/`, `/*`, `/a*`, `/*.json` and `/hooks/*/state` are refused.
A token needs the permission to deploy public sites.

**Who can open the site** is not in the manifest. The owner can, and so can the
project's guests and its agents, each with an agent key. Give access in the
dashboard's *Access* section or with `sitesolide share`. See
[commands.md](commands.md#access-to-a-project).

**The service learns who came in** from the headers of each request that went
through the portal:

| Header | Value |
|---|---|
| `X-Sitesolide-Role` | `admin` for the owner, `visitor` for a guest, `agent` for an agent key |
| `X-Sitesolide-Agent` | the name of the agent key, with the role `agent` only |

Caddy removes each `X-Sitesolide-*` header that a visitor sends to an app, on
exempted paths too. So a restricted service can trust these headers. A
public service gets none. To read them in a Bun service, see
[portal/README.md](../portal/README.md#who-came-in-the-identity-headers).

Caddy also removes the `Sitesolide-Key` header, which carries the agent key. A
site deployed before agent keys refuses each key until you deploy it again.
See [upgrading.md](upgrading.md#agent-keys).

**The machine is the source of truth** for a deployed project. To change its
general access, use the dashboard's *Access* section. `sitesolide deploy`
writes the machine's value into your manifest: commit it. No command changes
the machine's value from the manifest.

### `backup`

```json
"backup": false
```

The machine saves the `data/` folder of each app every hour. You restore it
from the dashboard's *Backups* section. See [backups.md](backups.md).

`false` leaves the folder out, not the deployed code. Use it for a cache, or for data that you keep
elsewhere. `true` is refused: without the key, the data is saved. A static
site refuses this key.

The other possible value is an object, a
[backup command](#a-services-backup-command).

### `unsaved`

```json
"unsaved": true
```

A second folder for the services, `/srv/sites/<slug>/unsaved`, that no
snapshot copies. The services get its path as `UNSAVED_DIR` and write there as
in `DATA_DIR`. Use it for large files that you also keep elsewhere, such as
videos.

- **Never saved.** If the machine's disk is lost, these files are lost.
- **Not changed by a restore.** A restore changes `data/` only. If a database
  in `data/` lists the files of `unsaved/`, the app must handle the
  differences after a restore.
- **Kept without the key.** If you remove the key, the services lose access to
  the folder. Its files stay until `sitesolide remove`.

`true` is the only value. A static site refuses this key. `env` and `secrets`
cannot set `UNSAVED_DIR`.

### A service's backup command

The hourly snapshot copies files and SQLite databases correctly. It cannot copy
the files of a database server, such as PostgreSQL or MongoDB, while the
server runs. Declare how to save them:

```json
"postgres": {
  "start": "/bin/sh /srv/sites/shop/app/postgres.sh",
  "port": 3081,
  "internal": true,
  "backup": { "folder": "postgres", "command": "/bin/sh /srv/sites/shop/app/postgres-backup.sh" }
}
```

- **`folder`**: the folder that the database server uses, relative to `data/`,
  such as `postgres` or `db/main`. It cannot be `data/` itself, or contain `.`
  or `..`. The snapshot does not copy its files. Two services cannot declare
  the same folder, or one inside the other.
- **`command`**: runs just before the copy. **It must put in `$BACKUP_DIR`, an
  empty folder, a consistent copy from which the service can start.** It must
  exit with 0. The snapshot saves this copy as `data/<folder>`, and a restore
  puts it back there.

With a single `start`, write the object at the top level:
`"backup": { "folder": "index", "command": "/srv/sites/search/app/snapshot" }`.
With `services`, write it in the service's entry. There, the top level accepts
`false` only, which turns off each service's command.

**Write the command** as you write `start`: one program with an absolute path,
and its arguments. A lone `;` is refused. The accepted escapes are `\\`, `\"`,
`\'`, `\s`, `\n` and `\t`. For anything more, use a script. Never write a
secret as `$NAME` in the command: its value would show in the list of
processes. Let the program read it from its environment.

**The command runs** as the project's account, in `app/`, with its service's
folders, environment and secrets, plus `BACKUP_DIR`. `env` cannot set
`BACKUP_DIR`.

- **Network**: the loopback only. It can call its own service. It cannot
  listen on a port.
- **Time**: 20 minutes at most. All the projects share 25 minutes.
- **Memory**: the service's `memory`, plus 128 MiB.
- **Disk**: the command stops if the disk reaches the backups' reserve.
- **Secret files**: `${CREDENTIALS_DIRECTORY}/files_<name>`. `{credentials}` is
  refused.
- **`unsaved/`**: the command does not get `UNSAVED_DIR` and cannot read this
  folder.

If the database server writes its own snapshot, let it write into its data
folder. Then the command copies the result into `$BACKUP_DIR` and removes the
original. Do not use a rename: the two folders are on different mounts.

**A failure.** If the command fails, exceeds its time or leaves nothing, the
project's snapshot fails. The dashboard shows it. The command's output is in
`journalctl -u sitesolide-backup`. The snapshot also fails if a PostgreSQL or a
MongoDB runs in the data folder without a backup command. The machine does not
recognize other database servers: declare a command for them too.

The copy that a restore makes of the current data does not run the command. The
services are stopped, so it copies the files.

`deploy` stops if the machine's loopback rule is too old for a backup command.
Run `bin/deploy-loopback.sh close`. It shows a warning if the backup component
is too old and would ignore the command. Run `sitesolide upgrade`.

#### PostgreSQL

This recipe is tested on Debian 13 with PostgreSQL 17, by
`dashboard/scripts/postgres-backup-proof.sh`. The project has its own database
cluster, on the loopback. `pg_basebackup` saves it.

1. On the machine, once, as root, install PostgreSQL without Debian's shared
   cluster:

   ```bash
   sudo apt install postgresql-common
   sudo sed -i 's/^#\? *create_main_cluster.*/create_main_cluster = false/' /etc/postgresql-common/createcluster.conf
   sudo apt install postgresql-17
   pg_lsclusters    # lists none
   ```

2. Write the manifest:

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

3. Before the first start, run
   `sitesolide secrets generate POSTGRES_PASSWORD`. Both services read this
   password. The web service reaches the database at `127.0.0.1:3081`.

4. Add `postgres.sh`, which creates the cluster in `data/postgres` at the
   first start. It uses no Unix socket and no shared memory segment, because
   the unit does not permit them.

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

5. Add `postgres-backup.sh`, the backup command:

   ```sh
   #!/bin/sh
   set -eu
   export PGPASSWORD="$POSTGRES_PASSWORD"
   exec /usr/lib/postgresql/17/bin/pg_basebackup -h 127.0.0.1 -p "$PORT" -U app --no-password \
     -D "$BACKUP_DIR" -X stream -c fast
   ```

`-X stream` adds to the copy the WAL that PostgreSQL writes during the copy.
PostgreSQL needs it to start. `-c fast` makes the checkpoint start at once. Do
not keep a tablespace outside the cluster's folder: the copy does not contain
links. After a restore, PostgreSQL writes `consistent recovery state reached`
in its journal.

#### Other databases

A backup command works for any database server whose own tool makes a copy from
which it can start. Only the PostgreSQL recipe is tested. For another server,
write the command, then test it with a restore before you rely on it.
