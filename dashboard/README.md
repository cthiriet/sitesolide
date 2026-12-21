# dashboard

What the machine actually runs, at `dashboard.<zone>`, behind the owner's passkeys, on two
levels. **The machine**: *Sites*, the home page, with the state of the machine,
the discrepancies between what the repositories ask for and what the machine
does, the only part of the dashboard that teaches you something, and the list
of sites, where the platform's own projects, the dashboard and the portal,
are listed under *Platform* and elsewhere only while they have an
issue or a restart pending; *Activity*, the audit of the whole machine, every component's in one
log; *Tokens*, the tokens that deploy without SSH, and what they did. **A site**: *Overview*,
*Services*, *Secrets*, *Access* and *Backups*, everything that concerns that
site and only it, *Access* saying who may open it. Nobody but the owner signs
in to the dashboard: a guest opens a site and nothing more, see [Access](#access).

**Few writes, and each one is a decision.** One
machine serves every site, with no staging and no automatic recovery: what
touches their shared configuration stays in the workstation's scripts, under the
eyes of whoever runs them. A few exceptions, and in each the dashboard only
relays to a component that judges for itself what it accepts:

- **who may open a site**, a site's *Access*: its guests with password
  access. The steward keeps the one registry, judges every change by its
  rules, and writes the projection the portal reads; the dashboard never
  touches the portal's decisions. A token never gives anyone access;
- **the secrets of every deployed project** in `/etc/sitesolide`, each app's
  store and the platform's own files, and the restart of its service, the
  *Secrets* section. The steward, a root daemon, decides, and reads a value
  back to the owner alone; a token with *Manage secrets* sets, generates and
  removes any name of its project's store through the control API, never
  reading one, see [Secrets by token](#secrets-by-token);
- **a project's general access, Public, Restricted or Anyone with the code,
  and a new code**, in its *Access* section, the only buttons in the dashboard
  that reload Caddy. The steward asks the gatekeeper, a root one-shot that
  draws the code, validates, reloads, probes every site and restores at the
  slightest discrepancy;
- **a project renamed, its address with it**, *Rename* on its *Overview*,
  the owner's, unlocked. The steward starts the rename, a root one-shot,
  `sitesolide-rename@<slug>`, that moves everything the slug names, reloads
  Caddy, probes every site and puts everything back at the first failure;
  then it moves its own registries, guests and tokens, to the
  new name. See [docs/commands.md](../docs/commands.md#renaming-a-project);
- **a project turned off, on, or deleted**, in the "..." of its *Overview*,
  the owner's, unlocked, the slug retyped to delete it. The steward starts
  `sitesolide-lifecycle@<slug>`, a root one-shot that stops its services and
  lays the block that says it is off, or puts its own back, or removes it
  as `sitesolide remove` does, then lets go of its guests and token. See
  [docs/commands.md](../docs/commands.md#turning-a-project-off-and-deleting-it);
- **a deployment by a token**, the control API under `/api/v1/` and the
  *Tokens* page. The steward judges every token and starts the installer, a
  root one-shot that deploys one project as `sitesolide deploy` would. See
  [The control API](#the-control-api);
- **a project's data, put back as a snapshot had it**, the *Backups* section.
  The steward starts a restore one-shot, which saves the current data first,
  swaps the folders and puts them back if the service does not come back. See
  [src/backup/README.md](src/backup/README.md).

## The web service does not read the machine

That is the architectural point, and it fits in one drawing:

```
sitesolide-collector.timer  ->  collector.js (root)  ->  /srv/sites/dashboard/data/state.json
                                                                   | 0600 site-dashboard
                                                    server.ts (site-dashboard, confined)
```

The service exposed to the web has no read privileges at all: its unit is the
one `bin/cli/unit.ts` generates for any project, without a single directive
fewer, `/srv` replaced by an empty mount where only its own directories are
bound back in. A compromise therefore yields nothing beyond what the page was
already showing, plus what the steward grants an unlocked session.

This detour is not excess caution, it is the only path:

- removing the unit's confinement would weaken it for **every** project, the
  generator being shared;
- `/etc/caddy/locks-codes.json` is `0600` and owned by the deployment account. A
  mount does not get around Unix permissions: a privileged reader is needed for
  the lock codes either way.

**The file dropped holds the raw reading, not the finished snapshot.**
`collector.ts` reads and interprets nothing; all the judgement lives in
`src/state.ts`, which the unprivileged service runs when it displays. The
privileged component stays as stupid as possible, and a display rule that
changes is fixed by an ordinary `sitesolide deploy`, without touching what runs
as root.

**What runs as root is not in the dashboard's tree.** `collector.ts` and what it
imports are built into one file by `bin/deploy-collector.sh` and installed
`root:root 0644` as `/usr/local/lib/sitesolide/collector.js`, its fingerprint
checked, like the steward's and the monitor's. It used to run from
`/srv/sites/dashboard/app/`, which every deployment of the dashboard rewrites,
its `install` phase included as `site-dashboard`: anything that could write
there ran as root within the minute. The copy of `collector.ts` a deployment
still carries into `app/` is run by nothing. Its unit keeps four capabilities,
`CAP_DAC_READ_SEARCH` to read the projects' folders, the lock codes and the
monitor's status, `CAP_DAC_OVERRIDE` and `CAP_CHOWN` to write the snapshot into
`data/` and hand it to `site-dashboard`, and `CAP_SYS_PTRACE`, without which
`ss -p` names no other account's process; the whole system is read-only but
`data/` (`ProtectSystem=strict`), and the stores, the steward's state and the
DNS provider's token are hidden from it.

**A project cannot hold the snapshot back.** Measuring a project's size is the
one reading a project can make long: a tree of millions of names or hard links,
a mount that no longer answers. Each `du` gets 5 seconds, all of them 20
together, well inside the unit's 45; one that does not finish is killed and
that project's size reads as unknown, and once the 20 seconds are spent the
projects left are not measured at all. The snapshot is written either way.

**A service's memory is its working set.** MemoryCurrent counts the page
cache of every file the service read, which the kernel charges to its cgroup
and takes back only when it needs room: a service serving a few hundred
megabytes of files sits at its MemoryMax while holding a tenth of it. The
collector reads `inactive_file` from the unit's cgroup v2 `memory.stat`
beside systemd's properties, and `src/state.ts` subtracts it, as Kubernetes
and cAdvisor do; when it does not read, MemoryCurrent stands. MemoryPeak
counts the cache too, so the peak that warns is the highest working set a
pass saw since the unit started, carried from snapshot to snapshot like the
CPU counters: a sample once a minute, which misses a shorter spike. systemd's
own peak is shown only where no pass saw the run, said to include the cache,
and never warns.

**A size is measured at a deployment, then once a quarter of an hour.** `du`
over every folder was most of what a pass cost, every minute. A pass carries a
project's size over from the previous snapshot, and measures it again when the
manifest's date moved, when its size was unknown, or when the project's
fifteen minutes turned, each project at its own moment of the quarter
(`src/sizes.ts`). What a project writes into its own folder between two
deployments therefore shows up to fifteen minutes and one pass late, on the
dashboard's pages alone: the disk is read whole at every pass, and the monitor
reads it on its own. Every unit is asked of systemd in one `systemctl show`,
and memory, disk and processors are read from `/proc/meminfo`, `statfs` and
the runtime, so that a pass with nothing to measure starts three processes,
`systemctl` once and `ss` twice.

## Root writes into a directory it does not own

**Root writes the snapshot in a directory site-dashboard owns**: a link put
at the name it writes would have root overwrite, and hand over to that
account, any file it can write. So it goes through the steward's
`writeAtomically`: a temporary file of an unguessable name created by
`O_EXCL | O_NOFOLLOW`, its mode and owner set on the open descriptor, then a
rename onto `state.json`, which replaces a link without following it. Root
reads back from there too, the previous snapshot, `state.json`, for the
processor rates: opened without following a link, only if it is a regular
file with a single name, 32 MiB at most, anything else starting the rates
again from blank. A link there had root parse the file it pointed to into the
reading, and a named pipe held the collector at every pass, so that the
snapshot was never written again.

## The monitor's status, read back the same way

The monitor ([../monitor/README.md](../monitor/README.md)) runs every minute
as its own system account, `sitesolide-monitor`, and leaves
`/var/lib/sitesolide-monitor/status.json`, in a `0700` directory only that
account and root reach. The collector carries it into the reading, the
`monitor` field, but not as it stands: the directory belongs to the monitor's
account, so the file is opened without following a link, only if it is a small
regular file with a single name owned by the directory's owner, then parsed and
written anew from the fields [src/monitor.ts](src/monitor.ts) knows; anything
else takes its place as the reason it was refused, shown as a warning. That
module then turns what is down
into discrepancies: a site that does not answer over HTTPS, a certificate about
to expire, a failed backup sit among the home page's Issues, linked to their
site. A project's units, the disk and the memory are left out, the page judging
them already, a worker, a scheduled service and its timer included; a status
older than five minutes shows as "Monitor silent", never as the present. No monitor installed, no field, nothing shown.

## A store's missing names, from the steward

The collector never reads a store: `/etc/sitesolide` is the steward's. What a
project's manifest declares and its store lacks, a runtime name with no value
or a declared file absent or empty, comes instead from the steward's own
listing, `GET /projects`, which the dashboard already reads with the session
alone for the Secrets section and which carries names, never a value. The
state route asks for those names alone, `GET /projects/missing`: every open
tab polls it every thirty seconds, and the listing reads each app's unit, one
`systemctl show` per app, for a state the snapshot does not show, where the
names need the manifests and the stores' folders only, and no process. The
answer is the listing's, cut down by the same functions, and opens nothing the
listing did not; a steward that predates the route answers 404 and the listing
is read as before. The state route reads it beside the collector's reading,
two seconds at most, and adds one discrepancy per site, "Secret not set" or "2 secrets not set"
(`withMissingSecrets` in [src/state.ts](src/state.ts), from
[src/secrets/missing.ts](src/secrets/missing.ts)), by the rule and the
severity of `bin/cli/store-protocol.ts`, which the page's Secrets and
`sitesolide deploy` go by too. A warning, as `sitesolide deploy` words it: the service
starts without the value, and one that cannot is down, which the snapshot
already says as an error. A steward that does not answer leaves the snapshot
as the collector wrote it, and the Secrets section says it is unreachable.

## A project's services

A project may run several processes, `services` in its manifest: servers on
their port, workers that run for good and listen on nothing, scheduled
services that a timer starts at the times their `schedule` names. The
collector reads every unit the manifest generates, by the name
`bin/cli/unit.ts` gives it (`unitNames`), never by rank: `<slug>` the main
one, the first service that runs for good, `<slug>.<name>` each other,
and `<slug>.<name>.timer` the timer of a scheduled one, keyed apart from its
service. A scheduled service is read with how its last run ended (`Result`,
`ExecMainStatus`, its start and exit), its timer with whether it is armed and
when it last and next fires. When every service is scheduled, the main unit
is an anchor that runs nothing and stays `active (exited)` to keep the
timers armed: the page reads it *Scheduled*.

`src/state.ts` judges them as they run. Between two runs a scheduled
service is inactive, which is its normal state, never *Down*; a failed last
run is a warning naming the service, when and how ("Service sync: last run
failed 2 h ago (exit code 1)"); a timer that is not active is an error, the
schedule having stopped; a worker that is not active is an error, as any
service. A project with services, none public, and no `publicDir` serves no
page: its address answers a line saying so, and the page says it beside the
address rather than present it as a site.

## Who talks to whom

A site's Services section draws its services on a canvas, and the lines
between them come from two places.

**What the machine saw.** At each pass the collector runs `ss -tnpH state
established` and keeps the client end of every connection that reaches a port
listening on the loopback, counted by the unit of the process holding it,
which `/proc/<pid>/cgroup` names: `caddy.service` reaching a site's port,
`lab.api.service` reaching `lab.db`'s, a service reaching the egress proxy
on 3128. Only root may ask `ss` the process of
every socket, which is why the collector reads it. A link not open at a
pass is remembered from the previous reading, closed, for a week: a call
that comes and goes between two passes shows once a pass falls on it, and
stays. `src/links.ts` reads the lines and decides what they say; the
collector, as for everything else, only hands them over. The previous
reading's links sit in the dashboard's own directory, which its account
owns: each is checked, its unit a name systemd would write, its port and
dates bounded, before it is kept.

**What the manifest declares.** `src/state.ts` puts the links under each
site: a sibling's port named on the loopback in a service's `env` or its
`start`, `http://127.0.0.1:3049`, declares a link from that service; one
named in the project's `env`, which every service receives, declares it from
each. A link another site's service opened is none of this site's business,
and one opened by a process that is none of its services reads as
*Another process*, named no further. A reading from a collector older than
this carries no links: the page then says the map holds what the manifest
declares alone.

## Passkeys

The owner signs in with a passkey, and unlocks with a fresh one. Once a
passkey exists, **the dashboard's password neither signs in nor unlocks**:
the service answers `403 passkey-only` to a password sign-in, and the
steward refuses a password unlock. The password below stays the way in on a
machine that has no passkey yet, and the break-glass once root has removed
the last one.

**The first passkey**, and one after every passkey was lost, comes from root:
`sitesolide passkey link`, over the owner's SSH, asks the steward's owner
socket for a link, `https://dashboard.<zone>/#passkey=<secret>`. It lives
fifteen minutes, works once, a new one replacing it, and the steward keeps
its hash alone, in memory. The secret is in the fragment, which the browser
never sends to a server: the page reads it, runs the registration, and the
steward checks the link before it writes the passkey; the dashboard then
opens an owner's session. The next ones are added from the *Server* page,
during an unlock. The page asks for a second one, on another device or a
security key, as long as there is one: with a single passkey lost, root's
link is the way back.

**The steward verifies every ceremony**, never the dashboard's service,
which the Internet reaches: were it to verify, whoever took it over could
also write a key of their own and unlock the secrets with it. The registry
is root's, `/var/lib/sitesolide-steward/passkeys.json`, `0600`: each
passkey's credential id, public key, algorithm, name, dates and signature
counter, never a private key, which stays in the authenticator. Public keys
need integrity, not secrecy. The steward lays a projection of it for the
portal, the ids and public keys alone, in
`/etc/sitesolide-portal/passkeys.json`, `root:site-portal 0640`, written
again on every change and at startup. See
[portal/README.md](../portal/README.md#the-owners-passkey) for what the
portal does with it.

| Measure | Detail |
|---|---|
| Relying party | the zone, `<zone>`, so that one passkey serves the dashboard and the portal's sign-in page |
| Origin | `https://dashboard.<zone>` and nothing else: a hosted site of the zone, taken over, can make the owner's browser prompt for the zone's passkey, but what it gets back names its own origin and is refused. The portal accepts its own origin alone |
| User verification | required, at sign-in, unlock and registration: an authenticator that only saw a touch is refused |
| Challenge | 32 random bytes, two minutes, once, bound to what it is for (sign-in, unlock, registration) and, for a registration, to the live unlock or root's link |
| Algorithms | ES256, EdDSA and RS256; attestation `none`, discoverable credentials, the same user handle on every passkey |
| Counter | a signature counter that goes backwards is a cloned authenticator, refused; one that stays at zero, as synced passkeys do, is not judged |
| Rate limiting | per client, as Caddy saw it (the last `X-Forwarded-For` entry, an IPv6 address by its /64): twenty challenges and ten verifications a minute each, with no cap for everyone together, which a few dozen addresses would reach and the owner with them. An unlock and a registration, carried by the owner's session or root's link, are counted apart from every address and keep their challenges in a table of their own: a flood neither spends nor evicts them. Sign-in challenges share one table of ten thousand, the oldest evicted past it. Refusals are journaled, thirty a minute at most |
| Removal | from the *Server* page during an unlock, the last one refused there; it closes the owner's other sessions. `sitesolide passkey remove <id>` removes any, the last one included |
| A registry that does not read | counts as passkeys present: the password stays refused, and nobody signs in with a passkey until root repairs it |
| Journal | `passkey.add`, `passkey.remove`, `passkey.link`, `passkey.signin`, `passkey.signin_failed`, and `unlock` with `passkey` as its detail |

The steward's routes, on the dashboard's socket: `GET /passkeys`,
`POST /passkeys/challenge`, `POST /passkeys/signin`,
`POST /passkeys/register`, `DELETE /passkeys/credential` with the live
unlock, and `POST /unlock` with `{ challengeId, credential }`. On the owner's
socket, root's: `GET /passkeys`, `POST /passkeys/link` and
`DELETE /passkeys/credential`. [src/passkeys/protocol.ts](src/passkeys/protocol.ts)
gives their bodies.

**The dashboard's service keeps one flag** in `reglages`, `owner_passkeys`:
set once a passkey exists, it keeps the password refused while the steward
does not answer. A steward from before passkeys answers `404`, and the
password signs in as before: an upgrade in the wrong order locks nobody out.

## The password

The owner's way in until a first passkey is registered, and again once
root has removed the last one: see [Passkeys](#passkeys). On a new machine,
the script draws it, shows it once, and prints its argon2id
hash:

```bash
bun run fingerprint
```

Twenty-four characters from an alphabet of 56 without `I`, `l`, `O`, `o`, `0` or
`1`, by rejection and not by modulo: 56 does not divide 256, and a modulo would
make the first characters come up more often than the last.
[src/password.ts](src/password.ts) says so and
[tests/password.test.ts](tests/password.test.ts) checks it against a fixed byte
sequence. The draw is verified against its own hash before being announced: a
hash that did not verify its password would otherwise only be discovered on the
first refused sign-in, the only copy of the right one being lost by then.

Store it immediately, it cannot be recovered. The hash comes out alone on
standard output: `bin/dashboard-password.sh` runs this script and puts that hash
on the machine, in `/etc/sitesolide/dashboard.env` as `root:root 0600`, without
writing it anywhere on the way.

`--typed` hashes a password you have already chosen. It is then typed without
echo and never passed as an argument, which would land in the shell history and
in the process list. The machine holds only the hash, never the password, and
the dashboard's service is handed neither: see below.

**After that it changes from the dashboard**, in the `dashboard` site's
*Secrets*: *Change password* on `PASSWORD_HASH`, the current password retyped, a
new one drawn by the steward the same way and shown once, or chosen. **That
password also unlocks every site's secrets**, checked a second time by the
steward rather than by the service. The steward re-reads the hash on every
attempt, and it verifies the sign-in too (`POST /signin` on its socket,
[src/password-check.ts](src/password-check.ts)): a new password counts at once
for both, and the old one stops signing in without a restart. The change
closes every other session of the owner's on the spot, the one it was made
from staying open. The sign-in failures are counted by the dashboard, per
client, and again by the steward, for the client the dashboard names and with
the same backoff, in memory: a restart of the dashboard forgets its count, not
the steward's. The steward adds neither the unlock's counter nor a journal
line for them, which would hand a stranger the owner's unlock, and runs the
verification in the queue its unlock and *Change password* share, one
argon2id at a time. A steward from before the client's name refuses it, and
is asked again without it.

**The service holds no hash.** It faces the internet with no privilege, and a
hash in its environment was one a compromise of it read, to crack offline
with neither rate limiting nor log. Its unit names no file of
`/etc/sitesolide`, and it verifies nothing itself: a steward that does not
answer, or one from before `/signin`, verifies nothing, and the sign-in says
it is unavailable. For the two things it used the hash for besides, it asks
the steward once at its start, `GET /signin/state`
([src/password-state.ts](src/password-state.ts)): whether a password is
configured, and a fingerprint of the hash, the SHA-256 of its text, which
gives no test of a guessed password since the salt is inside what it hides.
The database keeps that fingerprint from one start to the next, as it
always did: when it differs, the password changed while the service was not
looking, by `bin/dashboard-password.sh --replace` for instance, and the
sessions opened before this start close
([tests/rotation.test.ts](tests/rotation.test.ts),
[tests/password-state.test.ts](tests/password-state.test.ts)).

Until the steward has answered, down or from before the route, nothing says
whether the password changed: a session opened before this start is not
honoured meanwhile, without being closed, the steward is asked again every
two seconds, and the session comes back with its answer. A session opened
since the start is honoured, the steward having verified its password or
its passkey. So a dashboard restarted while the steward is down signs the
owner out until the steward is back, where it used to open on the snapshot:
the price of not leaving a stolen session alive past the password change
meant to end it. Whether a password is configured reads as yes until then,
so the page does not announce a missing hash for a steward that restarts.

The rest of what guards it:

| Measure | Detail |
|---|---|
| Session | 32-byte token, kept **hashed** in the database, `__Host-` cookie, `HttpOnly`, `SameSite=Strict`, seven days, closed after twelve hours without a request. A row of a person's, from when people signed in with a company account, reads as no session and is purged at the next sign-in |
| Rate limiting | after 3 failures, 5 s doubling up to an hour, **per client**, as Caddy saw it (the last `X-Forwarded-For` entry, an IPv6 address by its /64), forgotten after a day. A global counter let anyone lock the owner out by failing on purpose; changing address to try more passwords is what the twenty-four random characters, and passkeys after them, answer |
| `Origin` | compared to the literal `PUBLIC_URL`, on sign-in, sign-out, every change of access and every non-`GET` secrets route, general access included. Behind Caddy, `req.url` announces `127.0.0.1:3022` and cannot serve as a reference. With `SameSite=Strict` it stands in for a CSRF token: `src/sessions.ts` says why a token would add nothing |
| Sign-in body | read piece by piece, 8 KiB at most, `413 too-large` past it, a longer announced length refused unread: the one body read before there is a session, by anyone who writes the Origin, which a script does. Read whole, a hundred megabytes of it took the service past its `MemoryMax` of 128M, and the owner's dashboard with it |
| Framing | `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` on every answer, from the manifest's `headers`. `SameSite` and the Origin do not stop a page on a sibling subdomain, the same site to a browser, from showing the dashboard in a frame and having the owner click through it |
| With no hash | the steward says so, the service says so in its log, the page under its form, and the steward refuses every password. It never opens |

**What this password does not protect.** The dashboard shows the lock codes,
which are not cryptographic secrets: they live in clear text in the Caddy
fragment because Caddy compares them in clear text, a fragment root's and
Caddy's group's alone, and `api/src/locks.ts` says at the top what that
implies. A secret's value, on the other hand, is shown only to the owner,
after unlocking, in its site's *Secrets*.

**`public/` carries no data**, and that is structural: Caddy serves it directly,
without ever waking Bun, as for any `publicDir`. The fragment routes only
`/api/*` to this service, so all state sits behind the session.

## The page

`web/` holds the page: React 19, Base UI, shadcn/ui components and Tailwind 4,
built by Bun alone. `web/scripts/build.ts` bundles the application with
`bun build`, compiles the stylesheet with Tailwind's own compiler, and writes
one `index.html` per address, each holding the shell React renders before the
session is known. The build drops the page into `../public`, the manifest's
`publicDir`, and **`web/` is excluded from the rsync**: neither React nor any
of its dependencies go up to the machine, which receives only HTML, CSS and
JavaScript. The production surface does not grow by one executable byte.

A built file is named after its content, `application.4f3a9c2b.js`: the
Caddyfile freezes such a name for a year, and the pages, which revalidate,
name the new file after a release.

To work on it, two terminals: `bun run web:dev` rebuilds `public/` at every
change under `web/src`, in under a second, and `bun run page-bench` serves it on
fictitious data; reload the page to see the change. There is no hot reload.

The page renders no data at build time: it calls `/api/*` once open, which is
the only way to put content behind a session while Caddy serves the files in the
clear. The one thing written into it is the release it was built from, at the
foot of the sidebar: the tag a release build hands it, `git describe` from a
checkout, see `web/scripts/build.ts`. A new release therefore changes the page,
and `sitesolide upgrade` redeploys the dashboard each time, which keeps that
line the release the machine was last upgraded to. Its design rules, tokens, primitives, vocabulary and layout, are in
[web/DESIGN.md](web/DESIGN.md).

## Secrets

**The machine is the source of truth.** `/etc/sitesolide` is the production
vault: each app's store, `projects/<slug>/`, holds the variables and the
files its services receive at start, and the platform's own files sit flat
beside the stores: the dashboard's and the portal's password hashes, the
monitor's alerting, the backups' bucket. The dashboard manages the stores for
**every deployed project**, and the platform's files from the dashboard's and
the portal's own *Secrets*, and the steward reads a value back to the owner
alone. No copy waits on the workstation: see
[../docs/secrets.md](../docs/secrets.md).

### What the page shows

In a site's *Secrets*, for an app with a store, one list. At the top, the
restart pending and *Restart service*, and a banner while a unit of the
project does not read the store yet: deploy or refresh it. Then the declared
names the store holds no value for, each with *Set* and *Generate*, and the
declared files it lacks, each with *Upload*; then:

- **Variables**: each name, whether the store holds a value for it, and
  whether the manifest declares it; *Set*, a write-only dialog where the value is
  typed and never pre-filled, *Generate*, its format and size, *Replace* over
  a name already set, confirmed since the old value stops working at the
  next restart, and *Remove*, the steward's refusal shown as it words it;
- **Files**: each one's state, declared or not, the path the service reads,
  `$CREDENTIALS_DIRECTORY/files_<name>`, to copy, *Upload*, read in the
  browser and sent base64, and *Remove*; its size to the owner alone;
- **Build, kept by whoever deploys**: the names under `secrets.build`, with
  no action: the machine never holds them;
- **Public, from the repository**: `env` as written in `sitesolide.json`,
  read only;
- *Restore previous version*, for the owner, a dry run first
  that lists the names which would appear and disappear.

**Only the owner, unlocked, has *Reveal***, the value shown for thirty
seconds; nobody else has a control that reads one. The dashboard and the
portal, which keep their own files flat, show each of them: the expected
owner and mode, and the states *Restart pending*, *Unmanaged* and *Missing*.
Then that site's activity. Changing site or section unmounts the rows, and
with them any revealed value. **Without unlocking, no values, and no
change.** A write pressed while locked asks for the password first, then
goes on; after that, for ten minutes, the header saying *Unlocked, 9 min*,
the owner may also:

- from one of these files, show a value for thirty seconds, copy it, set or
  remove a variable; *Generate* in its dialog draws 32 bytes in base64url;
- on a `PASSWORD_HASH`, *Change password*, and nothing else;
- create one of them that is missing, empty and with no previous version:
  one the steward kept under that name from an earlier file is dropped
  first;
- restore the previous version of a file, when the steward accepts;
- restart the service and read the verdict; *Save & restart* chains the write
  and the restart.

*Activity*, at machine level, lists these operations among every other
component's audit, unlocks included, with no values at all: see
[The audit](#the-audit). A revealed value is masked again after
thirty seconds, on locking, when the tab goes to the background, or when the
page is left.

### The steward decides, the dashboard relays

```
browser
   |  session, Origin
   v
server.ts          site-dashboard, confined, no privileges
   |  HTTP over /run/sitesolide-steward/secretaire.sock
   |  directory 0750 root:site-dashboard, socket 0660
   v
steward.js         root, hardened sitesolide-steward.service
   |-- reads  /srv/sites/*/sitesolide.json               the projects, and their secrets
   |-- lists  /etc/sitesolide                            the files present, by name
   |-- reads  /etc/sitesolide/dashboard.env              the hash, root:root 0600
   |-- writes /etc/sitesolide/projects/<slug>/           each app's store: env, files/<name>
   |-- writes /etc/sitesolide/<file>                     atomic write, the platform's own files
   |-- keeps  /var/lib/sitesolide-steward/precedents/    the previous version, projects/<slug>/ for a store
   |-- writes /var/lib/sitesolide-steward/journal.jsonl  with no values at all
   |-- writes /var/lib/sitesolide-steward/access-log.jsonl  the changes of access, kept 180 days
   |-- reads  /etc/caddy/sites/<slug>.caddy              whether the portal is in front of it
   |-- reads  /var/lib/sitesolide-backup/backup.db       the index of the snapshots, the audit: never restic
   |-- writes /var/lib/sitesolide-backup/requests/       a restore request, consumed by the one-shot
   |-- keeps  /var/lib/sitesolide-steward/access.json    each project's guests, see Access
   |-- writes /etc/sitesolide-portal/access.json         the projection the portal decides from
   |-- asks   /run/sitesolide-portal-relay/portal.sock   the portal's admin API: what it decides from
   `-- runs   systemctl reset-failed | restart | show <unit>
              systemctl start sitesolide-gatekeeper-<on|off>@<slug>
              systemctl start --no-block sitesolide-restore@<slug>
```

**The dashboard judges no secret rule.** It checks the origin, the session and
the shape of the body, adds the token it holds, and relays. The steward's
refusal goes straight back to the page, which shows it under the field
concerned: a rule copied into the relay or into the page would diverge from the
steward's without protecting anything, since the steward is the one that writes.
Unlike the collector, the judgement cannot live in the unprivileged service,
which would bypass it: the steward itself runs the pure modules of
`src/secrets/`, tested without a machine.

**A Unix socket rather than a port.** The loopback rule reserves the services'
ports, 3000 to 3099 and 21000 to 29999, to Caddy and root, and has only one
exception, the portal. A socket is
guarded by its directory's permissions, with no second nftables exception, and
the dashboard's unit opens it exactly as `bin/cli/unit.ts` generates it, without
one extra directive. No peer identity can be read from it, `requestIP` returning
`null`: the permissions are the only guard.

**The socket never exists with the wrong permissions.** Bun creates it according
to the umask, setting none, and changing its permissions afterwards leaves a
window, the bench saw it 85 times in ten restarts. The steward therefore
creates it under a temporary name, gives it the `site-dashboard` group and mode
`0660`, then renames it: the known name only appears with its permissions.

**Its code does not live in `app/`**, which every `sitesolide deploy`
replaces. For a root daemon that writes secrets, updating stays a deliberate act:
`bin/deploy-steward.sh` builds `steward.ts` into one file with
`bun build --target=bun`, installs it as `root:root 0644` under
`/usr/local/lib/sitesolide/`, places the unit and restarts only it. **A rule
changed in `src/secrets/` only counts in production after that script**: a
`sitesolide deploy` updates only the relay and the page.

**The unit is hardened**: read-only system outside `/etc/sitesolide` and its own
directories, no IP addresses at all, capabilities reduced to `CAP_CHOWN` and
`CAP_DAC_READ_SEARCH`, `MemoryMax=192M`: one argon2id verification and one
read of the history at a time, with the margin measured in the unit's
comment.

### Unlocking

- **With a passkey, a fresh assertion**, the user verified, which the steward
  checks against its registry, as a sign-in but for the purpose `unlock`:
  the password then unlocks nothing. See [Passkeys](#passkeys). *Change
  password*, which asks for the owner's proof again on top of the unlock,
  takes a fresh assertion then too, and refuses the password. The page no
  longer offers it for the dashboard's and the portal's own passwords, which
  it shows as the break-glass alone: they come back once root removes every
  passkey (`sitesolide passkey remove`).
- **Without one, the password is the dashboard's**, retyped, and **checked by the steward**
  against `PASSWORD_HASH` in `/etc/sitesolide/dashboard.env`, re-read on every
  attempt. The dashboard's service checks only its shape.
- **`dashboard.env` belongs to root**, `0600`, and the dashboard's service is
  not handed it: it can neither read nor rewrite the hash that opens every
  secret, and that no longer rests on `ProtectSystem=strict` alone. **The
  steward refuses a hash that does not belong to root**: nobody unlocks then.
- **A fixed ten-minute token**, which use does not extend, the owner's
  alone: unlocking from another of their sessions replaces it. The steward
  keeps only its hash.
- **The token never goes to the browser.** The dashboard's service keeps it in
  memory, attached to the session's hash, and forgets it on sign-out,
  where it revokes it, as on its own restart: you unlock again, nothing more.
- **Rate limiting**, taken from sign-in: three failures, then 5 s doubling
  up to an hour, global to the owner's one password, **held on disk**, so
  that it survives a steward restart; *Change password* counts its attempts
  there like an unlock.
- **One argon2id verification at a time**, new hashes included. Each costs about
  65 MiB: on the bench two at once got the service killed at 128 MiB and three
  at 192, raising `MemoryMax` only moving the threshold.

### The scope: every deployed project

A project is a directory under `/srv/sites`, static or app, the landing
included. The steward re-reads the manifests on every request, and brings
two sources together:

- **an app's store**, `/etc/sitesolide/projects/<slug>/`, for every app but
  the dashboard and the portal: see [A project's store](#a-projects-store);
- **the platform's own files**, flat in `/etc/sitesolide`, attached by a
  fixed table and never by a name or a manifest: `dashboard.env`, and
  `dashboard-monitor.env` and `dashboard-backup.env` once present, to the
  dashboard; `portal.env` to the portal. The dashboard's and the portal's
  units read their `<slug>.env` without their manifests declaring it.

No other file of `/etc/sitesolide` is any site's: one a hand-made service
reads stays on the machine, listed nowhere and never written. The owner of
`dashboard.env`, `dashboard-monitor.env` and `dashboard-backup.env` is root,
that of `portal.env` is `site-portal`, and the mode is `0600`. A file that
does not match is listed as unmanaged, with the command that repairs it.

### A project's store

Every app but the dashboard and the portal has one: the variables its services receive at start, and the files they read
whole. The manifest lists names under `secrets`, `secrets.files` and
`secrets.build`; the user's side of it is in
[../docs/secrets.md](../docs/secrets.md).

```
/etc/sitesolide/projects/                     root:root 0700
/etc/sitesolide/projects/<slug>/              root:root 0700
/etc/sitesolide/projects/<slug>/env           root:root 0600   EnvironmentFile=
/etc/sitesolide/projects/<slug>/files/        root:root 0700   LoadCredential=files:..., always there
/etc/sitesolide/projects/<slug>/files/<name>  root:root 0600   $CREDENTIALS_DIRECTORY/files_<name>
/var/lib/sitesolide-steward/precedents/projects/<slug>/   the previous env and files, one each
```

- **Root's alone.** PID 1 reads `env` with `EnvironmentFile=`, and hands the files over with `LoadCredential=`, a private
  copy owned by the service's account, `0400`; every service sees
  `/etc/sitesolide` as a folder it can neither list nor read
  (`InaccessiblePaths=`). No `site-<slug>` account is needed to hold a store,
  so the owner, or a token that may create the project, fills one before the
  first deployment.
- **`files/` is always there** while a unit of the project may start: a
  missing folder fails every start with 243/CREDENTIALS, logged by systemd as
  "Protocol error". `sitesolide deploy`, `sitesolide refresh` and the
  installer lay the three folders before any unit and any restart, the
  steward on the first write; no route removes `files/` or the project's
  folder, only a file inside, and `sitesolide remove` deletes the store once
  the units are gone. A folder that is a link, or not a folder root owns,
  refuses every write and stops a deploy before anything is laid: the
  installer's `store-refused`. Folders that cannot be laid at all stop it
  too, `store-failed`, nothing served. A missing secret never stops a
  deployment: the installer logs the declared names and files the store
  lacks, and the deployment's `missingSecrets` lists them.
- **Bounds inside systemd's.** A value 8 KiB, `env` 256 KiB; a file's name
  letters, digits, `.`, `_` and `-`, starting with a letter or a digit, 64
  characters, no `..`; 64 KiB a file, 32 files and 512 KiB in all, and, as a
  second lock, systemd's own budget for a unit's credentials, sizes plus
  `files_<name>` ids within 1 MiB and 256 pages, past which every start
  fails with 243.
- **Atomic, with one previous version.** `env` and a file are written through
  a temporary in the same folder, a dot file `LoadCredential=` skips, then
  renamed: a service starting mid-write loads the old one or the new one. The
  previous version of each is kept before every write, dropped when the
  store is made afresh and on removal.

**Who may do what**, on every surface:

| | Owner, dashboard unlocked | Owner, SSH | Token, *Manage secrets* |
|---|---|---|---|
| list names and states | yes | yes | yes |
| read a value back | **yes** | no | no |
| set, generate, remove a variable; set or remove a file | yes | yes | yes |
| restore the previous variables | yes | yes | no |
| the store of a slug not deployed | yes | yes | when it may create the slug |

A token without *Manage secrets*, a static site and the platform's
projects get none of it; the dashboard and the portal keep their own files,
managed through the routes of the platform's files. An owner's token without
`public` writes the store of a project restricted on the machine, as before,
or of one it is creating.

| Socket | Routes |
|---|---|
| dashboard's, the owner's | `GET /store?slug=`; `PUT` and `DELETE /store/variable`, `PATCH /store`, `POST /store/generate`, `PUT` and `DELETE /store/file`, `POST /store/restore`, each with `token`, the owner's live unlock; `POST /store/value`, the only route on the machine that returns a value |
| dashboard's, a token's | `POST /control/store/list`, `PATCH /control/store`, `POST /control/store/generate`, `PUT` and `DELETE /control/store/file`, each with `bearer`, judged by the control routes then handed over in the process: see [Secrets by token](#secrets-by-token) |
| owner's, over SSH | `GET /store?slug=`, the same writes as the dashboard's without `token`, and `POST /restart { slug }`: `sitesolide secrets` and its `--restart`, the body on curl's standard input; never `/store/value` |

The page reaches them at `/api/secrets/store/variable`, `/generate`, `/file`,
`/restore` and `/value`, the owner's alone, with the token the dashboard holds. Each checks the
origin and the session, and `reach` refuses an answer that would copy the
token or a value of the request, a set's `value` and a file's `content`. The
listing stays `GET /api/secrets`.

**The steward judges every request in the order of the risk**, after the
surface's own authentication:

1. **The slug**: valid, not the landing nor the machine's own folder, not
   the dashboard or the portal, a platform project for the owner alone;
   deployed, an app, a static site `out-of-scope` since its build's secrets
   stay with whoever deploys; not deployed, the owner's, a token's that may
   create it.
2. **The store's state**: each of the three folders a folder root owns, not a
   link, and `env`, if there, `root:root 0600` and readable; otherwise
   `unmanaged`, with the reason, and nothing is written.
3. **The names**: a variable's shape; none the manifest's `env`, a service's,
   the unit's own or an installed unit's `Environment=` already sets, none
   reserved; `PASSWORD_HASH` refused, changed with *Change password*, in the
   dashboard's and the portal's files alone. A refused name is quoted only
   when it has a variable name's shape.
4. **The values**, never quoted: one line, no null byte, valid Unicode with no
   noncharacter, 8 KiB.
5. **The files**: the name's shape, the content base64 decoded strictly, the
   bounds after the write and systemd's budget; a file there that is a link
   or not a regular file is `unmanaged`. A file the manifest does not declare
   may be written, ahead of the commit that will: every unit loads the whole
   folder, and the listing says `declared: false`.
6. **The size**: `env` 256 KiB after the write, every line far under the
   131,072 bytes that fail a start with 203/EXEC.
7. **The folders**: removing a file unlinks it alone.

All or nothing: every name and value of a request is judged before anything
is created or written, under the steward's lock, where the requester is
asked again; a write that made the store answers `created`.

- **Generate** draws 32 random bytes by default, 16 to 64, written in hex or
  base64url, both bare in the file. It answers the name in `generated`; the
  value is never returned, journaled or logged, and only the owner may reveal
  it later. Without `replace`, a name the store already sets is
  `already-present`.
- **Reveal**, `POST /store/value`, takes the owner's live unlock token and
  nothing else: no token's route, no SSH. Journaled `read`, with
  the name. The dashboard passes the value as the answer and logs nothing.
- **Restore** swaps `env` and its previous version, the owner's alone; `dryRun` answers the names that would appear and disappear, for
  the dialog. Refused when either version does not parse, or carries
  `PASSWORD_HASH`.
- **The listing** is built by a pure function from the deployed manifest,
  the store's names and files, the installed units and the service's start:
  each variable with its `source`, `store` or `none`, and `declared`;
  `missing`, the declared names with no value; the files, `set`, `missing`,
  an empty one included with the reason `empty`, or `unmanaged`; the
  build's names and `env` as written; `unitReadsStore`, `restartPending`,
  `previous` and `may`. A file's size goes to the owner alone, and nothing
  else gives one.
- **The journal**: `set` and `remove` of a variable, `create` when the store
  is made, `replace` and `remove` of a file, `restore`, `read` for a reveal,
  `generate`, its format in the detail; `file` reads `store` for `env` and
  `store/<name>` for a file, `variable` the name; never a value, nor its
  length.
- **The restart verdict** counts the store as a file the unit reads: a store
  written after the service started is a restart pending, and the owner's
  socket's `POST /restart` restarts as the dashboard's restart does, without the
  check that the unit reads a managed file.

### Three guard rails

| Rule | Files | Why |
|---|---|---|
| **the owner alone reads back** | every value of a store, of the platform's files | a token, an agent or a command over SSH reads none: a value set is a value nobody else sees again, and what anyone else needs back, they set anew |
| **Change password only**: never read, never set by hand, never restored, the old one erased | any `PASSWORD_HASH`, in any file | a hash is cracked offline, and restoring would revalidate the password you changed because it had leaked |
| **hash only**: no other variable | `dashboard.env`, `portal.env` | one more variable there would change what the service does, not a secret. A `portal.env` from when the portal signed people in with a company account may still carry its `OIDC_*` settings, named one by one in `src/secrets/scope.ts`: tolerated so that the file stays managed, never written, and each can be removed |

### What a compromise yields

A compromised dashboard yields what the page already showed, plus what an
unlocked session grants: during the owner's unlock, reading and writing the
secrets of every project, for ten minutes, and giving guests password
access. Without an unlock, it can restrict a site and take a guest's access
away, through the steward, which records each under the owner's name (see the [threat model of access](#threat-model)). It never touches Caddy itself, the
gatekeeper refuses everything its own rules refuse, and restores. It can
neither read nor rewrite the hash that unlocks the secrets, which belongs to
root and reaches the steward alone: it holds a fingerprint of it, and sees the
passwords typed into it as it carries them to the steward. Nor can it register
a passkey of its own outside an owner's unlock: a registration is bound to
that unlock or to root's link. During one, it could, as it could already
read every secret; the passkey then shows on the *Server* page and in the
steward's journal, and root removes it. It also sees
the values a token with *Manage secrets* sets as they pass, and
can set them with that token, within its scope: no more than the token,
which already deploys the code that reads them ([Secrets by
token](#secrets-by-token)). A value drawn by *Generate* never passes through
it.

## Access

Who may open a project's site, in one model. Per project, its **general
access**, who may open the site at all, and its **guests**, each a password
access to that one site. Beside them, one person signs in to the dashboard
and does everything: **the owner**, with their passkeys, the dashboard's
password as the break-glass, and SSH. A guest opens the site and nothing
more: no dashboard, no token. A token never gives anyone access.

**General access** is what the machine already carries, not a list the
registry keeps:

| General access | Who opens the site | What carries it |
|---|---|---|
| **Public** | anyone | the manifest's `portal` flag off, and its block |
| **Restricted** | the owner and the site's guests, signed in by the portal in front of the site | the manifest's `portal` flag on, and its block's `forward_auth` |
| **Anyone with the code** | whoever has the preview code | the manifest's `lock` flag, the code in `/etc/caddy/locks-codes.json`, and its stanza in `/etc/caddy/locks/verrous.caddy`, root's and Caddy's group's in `0640` |

The three are chosen from a site's *Access*, through the steward and the
gatekeeper: making a site public and opening it with a code under the unlock,
the slug retyped, restricting it without one; a new code under the unlock. See
[The portal, from the dashboard](#the-portal-from-the-dashboard).
`sitesolide lock` and `unlock`, from the project's folder over the owner's
SSH, reach the same steward and the same gatekeeper.

**A guest holds password access**: the steward draws a password of four
groups of four characters, shown once, which they type on the portal's
sign-in page, for 24 hours, 7 days (the default), 30 days or with no expiry,
chosen when it is given. The registry and the portal keep its SHA-256 alone:
drawn at random, it leaves nothing to guess, and a fast hash finds it by
lookup. A guest goes only on a deployed project, never on the platform's own
(`dashboard`, `portal`, `api`, the landing), and taking one away holds from
their next request. The rules are [src/access/rules.ts](src/access/rules.ts).

**An agent key lets a script or an AI agent in**, without a browser: it
sends `Sitesolide-Key: sak_<43 base64url characters>` on every request, and
the portal passes `X-Sitesolide-Role: agent` and `X-Sitesolide-Agent:
<name>` to the site. The steward draws it from 32 random bytes, shows it
once, and keeps its SHA-256 alone, with the name the owner gave it (1 to 40
letters, digits, dots, dashes and underscores), for the same four expiries.
It needs the unlock as a password does. A name that has a key gets a new one
when it is given again, and the old one stops at once: a key cannot be shown
again, so a new one is the way out of a lost one. A project takes 20 at
most. Like a guest, a key only matters while the site is Restricted. A
restricted site whose running block predates agent keys refuses every key
until it is deployed again: the snapshot's `portal.passesAgents` and the
steward's `general.passesAgents` say so, and the page and `sitesolide share`
warn of it. The page and the command show the key once on its own, and
every example reads it from `SITESOLIDE_KEY`, never the key itself.

### One registry, the steward's

```
steward.js         root, the only writer
   |-- reads/writes /var/lib/sitesolide-steward/access.json   the registry, root 0600, written atomically
   `-- writes       /etc/sitesolide-portal/access.json        its projection, root:site-portal 0640
                         |
portal             site-portal: reads the projection again whenever it changes
dashboard          site-dashboard: reads neither, asks the steward
```

**The registry** holds, per project, its guests, each `{ who, by,
createdAt, updatedAt, password: { id, hash, expiresAt } }`, and under
`agents`, absent when there are none, its agent keys, each `{ id, name,
hash, expiresAt, by, createdAt }`. It is root's for
the reason the tokens' registry is: one the dashboard or the portal could
write would let either of them let anyone in. The steward reads it at every
decision, so an access taken away holds from the next request, and makes
every change in one queue: two changes read side by side would each write a
registry without the other's. A change that would take it, or the
projection, past the 8 MB each is read with is refused before anything is
written. A file that does not read is never guessed at: every change is
refused until the owner looks, the steward's log and every answer saying why.

**A registry of before is read.** One written while people signed in with a
company account also named people and domains with a role, `creators` and
`migration`: those are left out as it is read, the steward's log says how
many, and they go from the file at its next change. Its password accesses
are kept as they stand, a name one was carried over under included.

**The projection** is what the portal needs and nothing more: per host,
`<slug>.<zone>`, `{ slug, passwords: [{ id, who, hash, expiresAt }],
agents: [{ id, name, hash, expiresAt }] }`
([portal/src/access.ts](../portal/src/access.ts)). Root writes it, the portal's
account reads it, the dashboard's cannot. The steward writes it **before**
the registry: a change the portal cannot be told of is no change, and the
registry stays as it was; a registry write that fails after it leaves the
projection a step ahead, which the next read writes again from the registry.
A registry or a projection edited by hand is noticed at the next read and
the projection written again; with its folder or the portal's group missing,
the steward says so once, and tries again once the portal is deployed.

**The portal decides from it.** It checks the file's inode, size and
modification time at every request, one `stat`, and reads it again whole
when they move, so a removal holds at the next request. A projection that
does not read, or none, opens a restricted site to the owner alone. `GET
/admin/access`, on the loopback, says what it decides from: `{ reading:
"steward" | "unreadable", writtenAt }`. The header a restricted site reads,
`X-Sitesolide-Role`, is `admin` for the owner and `visitor` for a guest: see
[portal/README.md](../portal/README.md).

**The steward asks it, through the relay, and tells nothing.** Every access
answer says what the portal decides from, `portal.reading`, from `GET
/admin/access` asked through `sitesolide-portal-relay`: a socket only root
opens, `/run/sitesolide-portal-relay/portal.sock`, behind which systemd's own
`systemd-socket-proxyd`, root with no capability and the loopback alone,
forwards to the portal's port and to nothing else
(infra/steward/sitesolide-portal-relay.socket). The steward's own unit keeps
no network. `unreadable` is a portal that cannot read the projection,
which the page and `sitesolide share` say; `unknown`, a portal the steward
could not ask. Nothing is written through the relay.

**A machine without one begins it empty**, at the steward's start, written
with its projection, in the background: until it is, the access routes
answer `not-ready`, and an attempt that fails is tried again later and
later. A registry deleted while the steward runs is begun again, empty:
every guest loses their access. To undo a deletion made by mistake, put a
copy of the file back, root `0600`:
`sudo install -m 600 -o root -g root <copy> /var/lib/sitesolide-steward/access.json`.
The steward reads it at the next decision and writes the portal's
projection again from it; the changes made to the empty registry meanwhile
are lost. The machine's backups hold the steward's state, as it stood an
hour ago at most (src/backup/README.md, "The machine's own state"); make
your own copy all the same before you edit the file by hand.

### Giving and taking away

From a site's *Access*, in the owner's session, or with `sitesolide share`
over the owner's SSH ([docs/commands.md](../docs/commands.md)). Both end at
the steward:

| Who asks | From | Asks for |
|---|---|---|
| the owner, over SSH | `sitesolide share`, on the owner's socket | nothing more: it is root |
| the owner, in the dashboard | a site's *Access* | the unlock, to give password access or draw an agent key; never to take one away |

- **Giving asks for the unlock**, since a password lets someone in, and a
  dashboard session alone, which a compromised dashboard holds, must not hand
  that out. Taking access away never waits for one.
- **Password access is given once.** Asked again, it keeps its password and
  answers `none`; removing it and giving it anew draws another. **An agent
  key is replaced**: asked again for the same name, it draws a new key,
  answers `replace`, and the old one stops.
- **No email is sent**: the page and the command show the password once, for
  the owner to send with the site's address.
- **Every change is journaled** by the steward, `access.add` or
  `access.remove`, under `owner`, with the project and the expiry, an agent
  key as `<name>: agent key ...`, never the key, in its
  access log, `access-log.jsonl`, kept 180 days; a refusal as `rejects`, in
  the journal (see
  [How long each source keeps its audit](#how-long-each-source-keeps-its-audit)).
  A project removed or renamed journals `project.remove` or
  `project.rename`, its guests dropped or moved with it.
- **Bounded, and never pushed out young.** A guest given is counted per
  hour, 120 in the dashboard and 2,000 over SSH: past it, `429
  too-many-changes`. While the access log holds as many rows younger than 180
  days as it keeps, a guest given in the dashboard is refused `507
  log-full`: nobody more is let in until older rows age out. The owner over
  SSH is never refused for the log's room, only counted: the way out when a
  flood filled it. Taking access away and restricting a site are refused
  for neither.

`sitesolide share` speaks to the steward's **owner socket**,
`/run/sitesolide-steward-owner/owner.sock`, which only root opens: a runtime
folder of its own, `0700`, the socket `0600`, both root's. Root asks it with
`curl` on the machine, the JSON body on standard input so that no address
goes through a shell, and needs no unlock there: it is root. The same socket
carries `sitesolide lock` and `unlock`, `secrets`, `passkey`, and the token
ownership of a project `sitesolide remove` took off the machine (see "The
control API", Tokens).

### The steward's routes

In src/access/protocol.ts. On the dashboard's socket, the owner's routes
carry no session: the dashboard calls them for the owner's sessions alone.

| Socket | Route | What it does |
|---|---|---|
| owner's, dashboard's | `GET /access?slug=<slug>` | a project's general access, guests, and what the portal decides from |
| owner's, dashboard's | `PUT /access/entry` `{ slug, who, expiresInS? }` | gives password access, the password once when one is drawn; on the dashboard's, `token`, the owner's live unlock |
| owner's, dashboard's | `DELETE /access/entry` `{ slug, who }` | takes access away, never an unlock |
| owner's, dashboard's | `PUT /access/agent` `{ slug, name, expiresInS? }` | draws an agent key, replacing the name's key if it has one, the key once; on the dashboard's, `token`, the owner's live unlock |
| owner's, dashboard's | `DELETE /access/agent` `{ slug, name }` | takes an agent key away, never an unlock |
| owner's | `POST /general` `{ slug, access, renew? }` | root's general access, `sitesolide lock` and `unlock`: no unlock, no retyping, journaled under `owner`; the code in the answer |
| dashboard's | `POST /general` `{ token?, slug, access, renew?, confirmation }` | the owner's session's general access |
| dashboard's | `POST /control/store/list` `{ bearer, slug }`, `PATCH /control/store` `{ bearer, slug, set, remove }`, `POST /control/store/generate`, `PUT` and `DELETE /control/store/file`, `POST /control/restart` `{ bearer, slug }` | a token's, see [Secrets by token](#secrets-by-token) |
| dashboard's | `GET /tokens/list`, `POST /tokens/create`, `POST /tokens/revoke` | the owner's tokens, see [Tokens](#tokens) |
| owner's | `DELETE /tokens/project` `{ slug }` | a project removed: the name its token owned free again, and its guests dropped, once the machine no longer carries it; a token creates that name again only once the machine keeps none of its snapshots |

The routes of company sign-in, under `/people/`, `/access/person/`,
`/tokens/person/` and `/control/access`, are gone and answer `no such
route`. The page reaches the access routes at `/api/access`,
`/api/access/entry`, `/api/access/agent` and `/api/access/general`
([src/access/routes.ts](src/access/routes.ts)).

### Threat model

| Threat | What stops it |
|---|---|
| A compromised dashboard | The registry is root's: it lets nobody in without the owner's live unlock. Without one it can restrict a site and take a guest's access away, only through the steward, under the owner's name, every change in the steward's journal. It sees a password once, as it carries it to the page; never a hash nor an identifier, since the steward hands out views. During an owner's unlock it can do what an unlock allows, as it can already create a token. |
| A compromised portal | It opens every restricted site. It cannot change the registry, root's, nor the projection, which root writes and it only reads: it gives nobody access. |
| A stolen token | It gives nobody access: no route of access takes a bearer. Minted with *Manage secrets*, it sets, generates and removes any name of its projects' stores, and their files, never reading one back, within its hourly bounds: see [Secrets by token](#secrets-by-token). |
| A guest reaching further | Their password opens one site until its expiry, kept as a SHA-256 by the registry and the portal; it never signs in to the dashboard and mints no token. |
| A leaked agent key | It opens one site, as `agent`, until its expiry or its removal, and nothing more: no dashboard, no token. It is 256 random bits, kept as a SHA-256 by the registry and the portal, never journaled; the dashboard sees it once, as it carries it to the page. Drawing a new key under the same name stops it at once. |
| A person's token or session of before | A token record naming a person is refused at every use, reason `person`, and can be revoked from *Tokens*; a session row naming a person reads as no session and is purged at the next sign-in. |
| A registry that does not read | Nothing is guessed: every change is refused, and the steward's log and every answer say why, until the owner repairs it. A projection that does not read opens a restricted site to the owner alone. |

## The audit

The machine-level *Activity* page answers "who did what": who deployed, who
signed in where, who changed who may open a site, what the
egress proxy refused, which backups ran and who restored one, which
secrets were read or changed. Every component keeps its own audit, in its own database, in the
shape they all share: an ISO date, an actor, a dotted action, a target, and a
JSON detail that never carries a secret. The dashboard reads them all and
merges them, newest first. Every event, and who records it, is listed in
[docs/concepts.md](../docs/concepts.md#audit).

```
page, Activity
   |  GET /api/audit : session, no unlock
   v
server.ts          reads, merges, bounds; writes nothing
   |-- dashboard.db                       its own: tokens, token deployments
   |-- 127.0.0.1:3026/admin/audit         the portal, the loopback rule's one exception
   |-- 127.0.0.1:3129/audit               the egress proxy's status port, answered to site-dashboard alone
   `-- the steward's socket               /backups/audit, /log
```

- **No new road, no new privilege.** The portal's audit client,
  [src/portal-audit.ts](src/portal-audit.ts), the egress proxy's,
  [src/egress-audit.ts](src/egress-audit.ts), and the same clients as the
  Backups and Secrets pages, which already read these routes one at a time
  ([src/audit/sources.ts](src/audit/sources.ts)).
- **The owner's session is enough.** No row carries a secret value: each component
  sees to it where it writes, and a test in each says so, against the values
  in play (`egress/tests/audit.test.ts`,
  `tests/control-api.test.ts` and `control-team.test.ts`,
  `tests/backup-run.test.ts` and `backup-restore.test.ts`,
  `tests/secrets-steward.test.ts`).
- **A source down never empties the log.** Each one answers with its state:
  `ok`; `unavailable`, for no answer, a refusal or an answer that does not
  read; `outdated`, for a component older than the route it is read by, with
  what to run; `not-installed`, decided from what the dashboard already sees,
  the egress proxy's unit file, readable by every account, the backups as the
  steward's view of a site says, the portal when the snapshot lists no such
  site. The page shows every state once, at the top, and a banner for each
  source it could not read.
- **Bounded.** 250 rows asked of a source at a time and four times at most per
  page; eight seconds for the whole page, under the ten after which Bun cuts a
  silent connection; 500 rows at most per answer, 100 unless asked; 4 MiB at
  most read from a component; every detail cut in length, breadth and depth.
- **A cursor per source.** No two components share an id, a clock or a way to
  ask for older rows, so each is read as a stream in its own order and the
  cursor remembers where each one stands: rows recorded between two pages are
  neither repeated nor allowed to push an older one out. A cursor made under
  other filters is refused ([src/audit/merge.ts](src/audit/merge.ts)).
- **Filters**: one source or several, an actor by any part of it, an action by
  its beginning (`portal.`), a site, which finds the rows naming its hosts too,
  and a range of days. Filters that rarely match can bring back a short page,
  or an empty one: a source read to the end of its budget before the page is
  full holds back the older rows of the others, so the order holds, and the
  next page goes further. *Access changes* is the action filter `access`;
  the page's address may carry `actor`, `action`, `target`, `source`, `type`
  and `since` (web/src/lib/history.ts), as every page header's *History*
  link does.
- **In words.** Each row reads as a sentence, "Gave dana@example.com
  password access to cms", "Restricted cms", "Signed in with the owner's password",
  and names its actor: *Owner*, *The server*, *Someone*, a token by its name,
  `Token shop-ci`, a password access by its name, `Example Accounting (password
  access)` (web/src/lib/audit.ts).
- **The exports**, CSV and JSON lines, are made in the browser from the rows
  already read, under the filters in force. A CSV field a spreadsheet would
  read as a formula starts with an apostrophe: an actor can be a stranger's
  email.

### How long each source keeps its audit

Each component keeps its own, for its own reasons. The dashboard keeps no copy
of the others, and forgets nothing of its own.

| Source | Where | Kept | What the dashboard reads |
|---|---|---|---|
| `dashboard` | `audit` in `dashboard.db` | everything, never pruned: a few rows per token and per token deployment | all of it, by pages |
| `portal` | `audit` in `portal.db` | 180 days; past 100,000 rows the oldest go, those of the last 30 days excepted; sign-ins and sign-outs repeated within a minute make one row | all of it, by pages |
| `egress` | `audit` in `/var/lib/sitesolide-egress/` | 90 days, pruned every hour; refusals counted by the minute | all of it, by pages |
| `backups` | `audit` in `/var/lib/sitesolide-backup/backup.db` | everything, never pruned: one row per hourly run, some 8,800 a year, and one per restore | all of it, by pages, from a steward that knows pages; the latest 50 from an older one |
| `steward` | `/var/lib/sitesolide-steward/journal.jsonl`, and beside it `access-log.jsonl` | the journal, the last 500 to 1,000 operations: past 1,000 lines, the file keeps its last 500; the access log, every accepted change of access for 180 days, never pushed out younger, pruned by age every hour | both as one history, by pages, from a steward that knows pages, the access log a megabyte at a time, a page further back reading the megabyte that ends at its date; the latest 50 from an older one |

**Changes of access are the steward's to record now.** Before the access
registry the portal recorded them, `sharing.update`, `guest.create` and
`guest.revoke`, kept 180 days, and those rows still read. Since, the portal
records sign-ins and sign-outs alone, and the steward journals every change of
access, `access.add` and `access.remove` (and, read from a steward of before,
`access.change`, `access.migrate` and `people.create`), under the actor it
verified, in a file of its own,
`access-log.jsonl`, root's, `0600`: kept 180 days, as the portal kept them,
and never pushed out younger. Once it holds 20,000 rows younger than that, or
12 MB, the steward refuses a change that lets more people in rather than push
an older row out (see [Giving and taking
away](#giving-and-taking-away)). It is pruned by age, line by line
whatever its size, at most once an hour on the append that follows, at the
steward's start, and on the next append once it passes 12 MB. `GET /log` reads
a window of it, never the whole: the rows the answer holds and no more, the
newest, or for a page further back those before that page's date, a site's
found by the bytes of its name before any line is decoded; parsed for that
one request, let go, and collected before the next, so that a full log and
the 64 MiB of an unlock fit the steward's 192 MB together; the start's top-up
goes through it line by line. A file of its own because the journal rotates by line count
and every unlock, read and sign-in writes to it: a busy week would push a
month-old change of access out. A refusal is no change and stays in the
journal, bounded per minute, rotated with the rest. Both files hold lines of
the same shape, and `GET /log` reads them as one history, by date. A steward
that finds no access log seeds it with the accepted changes of access the
journal holds, and at each start tops it up with those of the journal it
lacks, younger than 180 days.

The steward's two routes, `GET /backups/audit` and `GET /log`, hand over their
latest 50, which is all the Backups and Secrets sections read. Asked for a
page, `?limit=<n>&before=<id or ms>`, a steward updated since answers it and
says `paged`; an older one ignores the question and answers its latest 50, and
once the log reaches their end the page says so, rather than let that end pass
for the beginning of time. The journal pages by date, the last appended first
within one millisecond, so that a clock set back between two lines neither
repeats one nor skips one.

### Deployment of the audit

A dashboard deployment is all the log needs: the route reads what every
component already exposes, and the page replaces the former *Activity*. The
steward's pages are a second step, which only reaches further back, and
which either order of the two survives.

```bash
cd dashboard && sitesolide deploy   # 1. the route and the page
bin/deploy-steward.sh               # 2. optional: the backups' audit and the journal read whole
```

1. **The dashboard.** Check: *Activity* lists the sources once at the top,
   each `Read`, `Latest 50` once the log reaches the end of what the steward
   hands over, or `Not installed` for a component the server does not have;
   the rows of every source come merged, newest first; *Site or host* set to a
   site's slug finds its portal sign-ins on its hosts. A component that does
   not answer shows its banner and leaves the others readable. The Backups and
   Secrets sections are unchanged. Roll back: deploy the previous commit of
   `dashboard/`; no table, file or route outside the dashboard changed.
2. **The steward.** Its two audit routes learn `limit` and `before`; without
   them they answer exactly as before, so a dashboard deployed earlier, or
   rolled back, reads what it always read. Check, on the machine:
   `sudo -u site-dashboard curl -s --unix-socket /run/sitesolide-steward/secretaire.sock 'http://steward/log?limit=1'`
   answers one entry and `"paged":true`; on the page, `Latest 50` no longer
   shows for the backups nor the steward. Roll back: `bin/deploy-steward.sh`
   from the previous commit; the page then reads their latest 50 again.

## The portal, from the dashboard

A site's *Access* section opens on its general access as the machine carries
it, the three ways a site may open, the current one marked, a disagreement
between the deployed manifest and what Caddy serves said first, in red, each
side then marked *On the server* or *In sitesolide.json*, with *Keep* or
*Apply*; the site's Overview puts the two side by side in its *General
access* panel. The owner chooses among the three when
the steward accepts, *Make public*, *Restrict* or *Use a code*: restricted is
the portal turned on in front of the site, without an unlock; public is
neither portal nor code, under the unlock, which retypes the slug to confirm;
Anyone with the code is the preview lock, under the unlock and the slug
retyped too, since it opens the site to whoever holds the code. A site that
opens with a code shows it, with the link that carries it, and *New code*,
under the unlock, which stops the old one at once. A switch between Restricted
and the code changes the portal and the code in the same transaction: the
manifest refuses the two together. A choice the steward refuses says why
under it, a site on its own domain taking no code, a static site no portal;
a reason that stops all three, a change in progress, is said once under them.
The confirmation says it "Takes up to a minute. If anything fails, nothing
changes.", and the result what the site now does, "blog.example.com now asks
visitors to sign in. The 13 other sites still answer.", the code when there is
one, then that the next `sitesolide deploy` writes it into `sitesolide.json`.
Who may open a restricted site is the steward's registry, not this switch: see
[Access](#access).

```
page, Access
   |  /api/access/general : session, Origin, unlocked but to restrict
   v
server.ts                  relays, with no rule
   v
steward.js                 rule, confirmation, bound, writes one at a time; the owner's socket for sitesolide lock
   |  systemctl start sitesolide-gatekeeper-<on|off|code|renew>@<slug>.service
   v
gatekeeper.js              root, one-shot, one transaction per start
   |-- lock   /run/sitesolide-gatekeeper/caddy.lock
   |-- draws  the code, ten characters, on the machine
   |-- writes /srv/sites/<slug>/sitesolide.json, /etc/caddy/sites/<slug>.caddy,
   |          /etc/caddy/locks-codes.json, /srv/garde/<slug>/index.html,
   |          /etc/caddy/locks/verrous.caddy
   |-- runs   caddy validate, systemctl reload caddy
   |-- probes https://<host>/ on 127.0.0.1:443, certificate verified, with and without the code
   `-- writes /run/sitesolide-gatekeeper/<slug>.json, the result, never the code
```

The code never leaves the machine but in the steward's answer to whoever
asked, read back from the codes file: not in the gatekeeper's result, which
other accounts read, not in a message, not in a journal. Caddy compares it
from the locks' fragment, in the clear, which the gatekeeper writes `0640`,
root's and the `caddy` group's, looked up in `/etc/group` and refused rather
than guessed when the machine has no such group: a project's service reads
`/etc/caddy`, and the fragment an earlier gatekeeper wrote `0644` handed
every site's code to any deployed app. `bin/deploy-gatekeeper.sh` closes the
one in place, the group first, so that Caddy never meets it closed to it. The steward journals
`portal` with `on`, `off` or `code`, the Activity page's `access.general`, and
`code` for a new code, its `access.code`, under the owner, kept 180 days with every change of access. Making a site public, opening
it with a code and a new code count against the same bound as every change
that lets more people in.

### Why a gatekeeper, and four units

**The steward never touches Caddy.** Changing a site's general access
rewrites a block or the preview locks and reloads the configuration that
serves every site: the riskiest act on the platform. That act lives apart, in
`dashboard/gatekeeper.ts` and `src/gatekeeper/`, tested without a machine all
the way up to a real test Caddy. The gatekeeper does not travel with the
dashboard: `bin/deploy-gatekeeper.sh` builds and installs it, like the
steward. The steward keeps a unit with no network; the gatekeeper, which
probes the sites, has no access to the secrets. `sitesolide lock` is not a
second path: it asks the steward on its owner socket, which launches the same
gatekeeper.

**Four unit templates, one per action**, `on`, `off`, `code` and `renew`, with
the slug alone as the instance. They differ only by their action: one source,
`infra/gatekeeper/sitesolide-gatekeeper@.service.in`, carries the four lines
that differ once per action, `bin/deploy-gatekeeper.sh` installs what
`infra/render-unit.sh` prints of it for each, four files and not links since
each receives its own `%n`, and `tests/gatekeeper-units.test.ts` checks the
four line by line. An instance carrying
the action in its name (`on-cms`) would stop the unit from bounding writes to
the site's directory: here `ReadWritePaths=/srv/sites/%i`, and a compromised
gatekeeper holds only the site you name it for. The entry point receives `%n`
and `GATEKEEPER_ACTION`, and refuses to start if the two do not say the same
thing: an `-off@` file copied without changing its line does nothing rather
than the opposite.

**The unit bounds what the code does not guarantee**: `CAP_DAC_OVERRIDE`, to
rewrite a manifest in a directory owned by the deployment account and the
codes file it owns in 0600, and `CAP_CHOWN`, to give them back; the site's
`app/` and `public/` readable, `data/`, `/etc/sitesolide` and the steward's
state invisible; the loopback only, for the probe; `TimeoutStartSec=80s` and
`MemoryMax=256M`; `CAP_CHOWN` also gives the locks' fragment to Caddy's
group. `/etc/caddy/sites` and `/etc/caddy/locks` stay fully
writable, the price of the act: a compromised gatekeeper can rewrite any
site's block or lock, but not its files. Of `/etc/caddy` itself it writes the
codes file alone, in place, and `/srv/garde` for the door pages;
`bin/deploy-gatekeeper.sh` lays the three when they are missing.

### The Caddy lock

**One act on Caddy at a time, across every site**, whether it comes from the
dashboard or from a workstation. `sitesolide deploy`, `remove`, `domain`,
`bin/deploy-caddy.sh`, `bin/generate-domains.sh` and every script that reloads Caddy take it
like the gatekeeper: they read whether the machine puts the portal in front of
a site, then write minutes later, and
may restore a backup with `rsync --delete`. A gatekeeper action falling in that
window was overwritten without a word, and a site closed from the dashboard was
served in the clear again.

- **A directory**, `/run/sitesolide-gatekeeper/caddy.lock`, created by a
  non-recursive `mkdir` that succeeds for one candidate only, with a `holder`
  file: `<who> <pid> <ms>`, on the machine's clock.
- **Held, it refuses**, saying who holds it and since when.
- **Stale beyond fifteen minutes**, it is taken over, and the takeover is
  logged. One belonging to a gatekeeper whose process is dead is taken over
  immediately; not one belonging to a workstation tool, whose pid is that of one
  ssh command among others.
- **Handed over, never taken over**: a script launched under an action that
  holds it receives its line in `CADDY_LOCK_HELD`, checks on the machine that
  it is really in place, and neither takes nor releases anything.

## The control API

Deploying over SSH meant holding root on the machine: `sitesolide deploy`
drove `sudo`. That cannot be handed to a colleague, nor to an agent in a
sandbox with no key, nor to a CI. A **token** deploys over HTTPS instead, through this
dashboard, and its holder never holds root. **Every deployment goes this way,
the owner's included**: the CLI deploys over SSH only the platform's own
components, this dashboard and the portal, which `sitesolide setup` and
`upgrade` deploy from the kit and which no token may touch. The owner
deploys with their own token for every project (`scope.all`, below). The
holder's side is in [docs/access.md](../docs/access.md); this is the
machine's side.

```
sitesolide deploy (the owner, an agent, a CI)   Authorization: Bearer sst_...
   |  HTTPS, dashboard.<zone>/api/v1/
   v
server.ts          site-dashboard, confined: checks, stages the archive in data/control/<id>/
   |  HTTP over the steward's socket, the bearer relayed untouched
   v
steward.js         root: the token registry, the scope, the slug, the request
   |-- reads/writes /var/lib/sitesolide-steward/team.json             hashes only, 0600
   |-- writes       /var/lib/sitesolide-steward/installs/<slug>.json  the request, scope copied
   |-- runs         systemctl start --no-block sitesolide-installer@<slug>
   `-- reads        /run/sitesolide-installer/<id>.json               the progress, relayed
   v
installer.js       root, one-shot, one project: the pipeline of `sitesolide deploy`
   |-- systemd-run as site-<slug>, no network: installer.js --extract, the archive on stdin
   |-- systemd-run as site-<slug>, network but not the loopback: the manifest's `install`
   |       neither run listens on the machine's ports: 2019, 3000-3099, 3128-3129, 21000-29999
   |-- useradd, the units, the trees moved into place, the manifest, the loopback's set
   |-- a new project refused before anything was served: its units, tree and account removed
   |-- the Caddy block through the gatekeeper's machine: lock, validate, reload, probe, restore
   `-- writes /run/sitesolide-installer/<id>.json, 0600, after every step
```

### Who runs as whom

| Piece | Runs as | Reads | Writes |
|---|---|---|---|
| The CLI | the holder | the project's folder, the token | nothing on the machine directly |
| `server.ts` | `site-dashboard` | its database, the snapshot | `data/control/<id>/bundle.tar.gz`, `deployments` and `audit` in `dashboard.db` |
| The steward | root, the socket | `team.json`, the installer's results, the journal | `team.json`, `installs/<slug>.json`, and for a token that manages secrets its project's store, `/etc/sitesolide/projects/<slug>/` |
| The installer | root, one-shot | the request, the staged archive's descriptor, the manifests | `/srv/sites/<slug>`, its units, its block, `/etc/passwd` through `useradd`, and `userdel` for a new project it refused |
| The extractor | `site-<slug>`, transient unit | the archive on stdin | the staging directory, nothing else |
| `install` | `site-<slug>`, transient unit | the staged `app/` | the staged `app/`, mounted at its final path |

**The registry is the steward's, not the dashboard's.** The dashboard is
assumed compromised everywhere else in this README: a registry it could write
would let it deploy code into any project, at any time, without the password.
Held by root, a token is judged where the decision is enforced. The dashboard
still checks the shape of what it receives, refuses early what the steward
would refuse (a manifest that does not validate, a scope it reads in the
identity the steward returns; for a token's secrets, a malformed body alone,
the steward journaling the rest), and keeps what is its own: the deployments
it was asked for and the audit.

**Root never parses an archive.** The extraction is the project's own account,
in a unit that sees nothing of `/srv` but the staging directory, with no
network, 256 MiB and five minutes. It and `install` listen on none of the
machine's ports: held for fifteen minutes, the portal's would keep the portal
from starting again (`systemdRunArguments`, bin/cli/unit.ts). Root opens the staged file with
`O_NOFOLLOW`, checks it is a regular file with one link that belongs to
`site-dashboard`, and hands the descriptor over: whatever path led there, the
file read is one the dashboard could already read. The reader
([src/installer/tar.ts](src/installer/tar.ts)) refuses absolute paths, `..`,
links of either kind, devices, pipes, duplicates, anything outside `app/` and
`public/`, and caps the data at 512 MiB and 20,000 entries as it reads.

**The same deployment as over SSH.** The installer does not run
`bin/sitesolide.ts` with a local executor: that file's executor only runs or
prints a command, and the pipeline around it is the workstation's (a local
build, rsync, `bin/deploy-caddy.sh`, which redeploys the Caddyfile and the
zone's variables from the workstation's copy, a rewrite of the local
manifest). It runs the same order ([src/installer/pipeline.ts](src/installer/pipeline.ts)
lists it step by step) with the same decisions, borrowed from `bin/cli/`
unchanged: the manifest's validation, the unit and block generators, the
block and unit decisions, the port conflicts, the units no longer declared,
the loopback's project set, the portal confirmed under the lock. Two things
differ, both on purpose:

- `install` runs before the files are put in place, in the staging directory,
  because the project's account may write there and not in `app/`. A failing
  install changes nothing served.
- A block or a unit that is exactly what the previous deposited manifest
  generates is replaced without `--force`: the machine can tell a manifest
  that changed from a hand edit, which the workstation cannot. A real hand
  edit still stops the deployment; the owner's token for every project
  replaces it with `--force`, carried to the installer in the request
  (`force: true`, src/installer/pipeline.ts, `replaceable`), which any other
  token is refused.

**A plan, before anything is written.** `POST /api/v1/deployments/plan`,
relayed to the steward's `POST /control/plan`, judges the manifest as the
deployment would (the slug, the scope, the leftovers, the door) and runs the
installer's own `finalManifest` on the manifests the machine carries: the
ports it would choose, the door it keeps, the final text. It writes nothing,
starts nothing, and is what `sitesolide deploy --dry-run` shows, the units
and the block generated on the workstation from that final text by the same
generators.

### Tokens

- **Created on the *Tokens* page, unlocked.** A token can run code on the
  machine: it asks for the same ten-minute unlock as the Secrets section,
  checked by the steward. **Revoked without the unlock**, so that closing a
  stolen token never waits on the password; the worst a compromised dashboard
  does with that route is revoke every token.
- **Shown once, kept as a SHA-256**, for the reason
  [portal/README.md](../portal/README.md) gives for password access: 256 random
  bits leave nothing to guess, and a fast hash finds the token by lookup. The
  value is `sst_` and 43 characters of base64url.
- **The owner's own, for every project** (`scope.all`): every project the
  machine carries but the reserved ones and those another token holds
  (src/control/steward.ts, `everyProjectOf`), every permission, creation
  under a name a removed project left, the `lock` key kept, no token cap
  on memory or services, a new name on a domain switched on, `--force`,
  and `DELETE /control/claim`, which takes a name back from the token that
  holds it (`sitesolide deploy --adopt`). Minted on the *Tokens* page under
  the unlock, *Every project, as you*, and kept in a password manager rather
  than in a file of the workstation.
- **Each one the owner's**, minted for whatever will hold it, an agent or a
  CI: a label, one line of 64 characters at most with no control character,
  C1 included, since a terminal prints it, an optional expiry, and a scope, all off by default: existing slugs it may deploy; whether it may create projects,
  deploy public sites, use outbound network (`network: outbound` or `egress`),
  declare a domain, manage secrets (see [Secrets by token](#secrets-by-token)).
  A token's row then reads *Can manage secrets*, and a dashboard newer than
  its steward refuses to mint one with the box ticked, saying to run
  `sitesolide upgrade`. A token never gives anyone access: the routes
  `/api/v1/projects/<slug>/access` are gone, and so is `sitesolide share`
  with a token.
- **A person's token of before is refused.** One minted while people signed
  in with a company account names its person: it is kept as it stands,
  refused at every use, `this token belonged to a person, and only the owner
  holds tokens now`, and revoked from the *Tokens* page like any other.
- **Ownership**: a project a token creates is recorded as its own at the start
  of its first deployment, before anything is written, so that a first
  deployment that fails half way stays its creator's, and nobody else's.
  **Removed with `sitesolide remove`, its name is free again**, for a token
  to create once the machine keeps none of the removed project's snapshots
  (below): once the
  folder is gone, the command asks the steward's owner socket,
  `DELETE /tokens/project { slug }`, which forgets the token's ownership only if
  the machine no longer carries the project, and journals `project.remove`
  under `owner`, the token in the detail. A removal stopped half way keeps
  the ownership, and running it again, which tolerates every absence,
  finishes both. A steward from before says nothing to release, and the
  command says to upgrade and run it again.
- **Dead tokens are kept 90 days** for the *Tokens* page, revoked or
  expired, then dropped, sooner when the file needs the room, the oldest dead
  first; one that created a project is kept as long as its name is its own.
  `team.json` holds 1,000 records at most, 200 live, neither revoked nor
  expired; a change that would
  still leave it past the 1 MB it is read with is refused, "the token
  registry is full: revoke the tokens nobody uses, then try again", and
  nothing is written.
- **Failed authentications** are rate limited per address, three tolerated,
  then five seconds doubling up to an hour. Per address and not global, unlike
  the sign-in: there are as many holders as tokens, and a global counter would
  let anyone lock every holder out.

### What a token's project may not do

Judged by the installer on the manifest it received, after `validate()`, and
earlier by the steward and the dashboard: see
[src/control/policy.ts](src/control/policy.ts).

- **Reserved slugs**: `dashboard`, `portal`, `api`, `landing`, `www`
  and the landing's directory, whatever the scope; a slug another token
  created; an existing slug the token was not granted.
- **What a removed project left**: a new slug under which the backups' index
  still holds snapshots, in either repository, `reserved`, for any token, the
  owner's own included. They are keyed by the slug alone and outlive
  `sitesolide remove`: the project created again would list its
  predecessor's snapshots, which a restore would put into its data. The
  refusal counts them, never names a snapshot, and says what the owner may
  do: deploy it with their own token for every project, which is not
  asked, or forget the snapshots
  ([src/backup/README.md](src/backup/README.md#a-name-a-removed-project-left-behind)).
  Asked of the deployment itself, right before the installer starts; an
  index that does not read refuses the creation, `failure`, never taken for
  nothing left (src/control/steward.ts, `judgeDeployment`).
- **The domain's switch**: a token may declare a domain, never switch it. The
  installer writes `domain.active` as the machine had it, and only for the
  names it already covered: a new name or alias stays off until
  `sitesolide domain --activate`, which checks the DNS first.
- **Private by default**: a new project is restricted unless the token may
  deploy public sites and the manifest asks for it; an existing project keeps
  the general access the machine carries. `portalExempt`, which opens paths,
  needs the public permission; a static site cannot be restricted yet, so a
  token without it cannot deploy one.
- **Secrets**: names, judged as names, which the service reads from its own
  project's store, whose folder the slug names: a manifest names no file.
- **No `lock`**: the preview lock is the owner's, and the installer keeps the
  one the machine carries.
- **Outbound network**: `network: outbound`, and `egress` with it, which
  reaches the hosts the manifest lists through the egress proxy, need the
  token's outbound permission.
- **Bounds**: 1G of memory per service, six services, `install` fifteen minutes
  and 1G, the archive 100 MiB compressed.
- **Ports**: a service with no port gets the lowest free one of 3000 to 3099,
  then of 21000 to 29999, or the one it had; one another project declares is
  refused, and one of the second block too until the machine has opened it,
  `second-block-closed` (docs/upgrading.md).

### Secrets by token

A token minted with *Manage secrets* lists the secret names of its
projects, and sets, generates and removes any name of their stores, and
their files; any token that deploys a project restarts it. `sitesolide
secrets`, `secrets set`, `secrets generate`, `secrets remove`, `secrets
set-file`, `secrets remove-file` and `restart` in its folder, or the routes
under them: `GET /api/v1/projects/<slug>/store`, `PATCH
/api/v1/projects/<slug>/store` with `{ set, remove, restart }`, `POST
/api/v1/projects/<slug>/store/generate`, `PUT` and `DELETE
/api/v1/projects/<slug>/store/files/<name>`, and `POST
/api/v1/projects/<slug>/restart`. The holder's side is in
[docs/access.md](../docs/access.md#secrets-with-a-token).

```
sitesolide secrets set API_KEY (an agent, a CI)      Authorization: Bearer sst_...
   |  HTTPS, PATCH dashboard.<zone>/api/v1/projects/<slug>/store
   v
server.ts          the body judged whole: its fields, every name's shape, every value;
   |               nothing else, the token's reach and flag being the steward's
   |  PATCH /control/store { bearer, slug, set, remove }   on the steward's socket
   v
steward.js         src/control/steward.ts: the body again, the bearer,
   |               the project it reaches or may create, the flag, the hourly bounds;
   |               then src/secrets/steward.ts, under the secrets' lock, all of it once more
   |-- writes      /etc/sitesolide/projects/<slug>/env, once, its previous version kept
   `-- journals    create, set, remove, one line per name, under token:<id>
      then, with `restart: true`, POST /control/restart { bearer, slug }
```

The dashboard refuses a malformed body alone, and builds every answer from
the fields it knows; the steward judges and writes, and journals its
refusals. The dashboard leaves to it a token without the flag and a project
its identity no longer names: refused early, none of those would reach the
journal. In order:

1. **The body.** `set` is an object read with `Object.entries` into pairs,
   never assigned into one, `"__proto__"` being a valid variable name;
   `remove` a list; each optional, `{}` alone creating the store. Generate takes a `name`, `format`, `bytes` and `replace`; a file,
   its `content` in base64. Every name's
   shape and every value (`checkValue`: one line, no null byte, valid
   Unicode with no noncharacter, 8 KiB) are judged before the token is: fifty names at most, none
   in both lists (src/control/secrets.ts). The dashboard judged the same
   first, so that nothing malformed reaches the machine, and refuses a body
   past 512 KiB as `too-large`. A refusal names a variable only when it has a
   variable name's shape, and never quotes a value. Not journaled: no token
   is known yet.
2. **The bearer**: unknown, expired, revoked, or a person's of before,
   `unauthenticated`.
3. **The project among those the token reaches**: any other reads
   `not-found`, not journaled, a guess learning nothing; then the machine must
   carry it, but for the store of a project the token may create, judged as
   a creation, its scope's `create` or the slug granted, and refused when the
   machine still keeps snapshots or a store of a project once named
   so that is not the token's by record. The first write records the
   creation, as a deployment's does: the slug the token's, so that the
   deployment that follows is the token's own.
4. **The `secrets` flag**, to list and to change; without it `out-of-scope`,
   journaled `no secrets permission`, a listing as `list`, which Activity
   reads "Tried to list the secrets", never as a value read. A restart does
   not need it.
5. **An owner's token without `public`** changes the secrets of a project
   only when it could deploy the deposited manifest as it stands
   (src/control/policy.ts, `decideManifest`: no path exempted from the
   portal, no domain or outbound network outside its scope, nothing else its
   scope refuses) and the project is restricted as its general access reads
   it, the portal asked for and its protected block in service
   (`secretsForToken.restricted`); otherwise `out-of-scope`, journaled `not
   restricted`. The manifest's `portal` alone would say "restricted" for a
   site with public exempted paths, or one whose protected block is not in
   place.
   It still lists and restarts.
6. **A restart** is refused `busy` while `sitesolide-installer@<slug>` runs,
   which restarts the service at its end, and while the same token's
   previous restart is under way.
7. **The hourly bounds**, per token and in memory, a restart of the steward
   forgetting them: 120 for changes, a name set or removed costing one, a
   generated value one, a file of the store one, a request one at least, `{}`
   included, and a file or a store it created one more; 30
   restarts; 60 refusals, charged by 4 and 5 before the line is
   written. Past any of them, `too-many-attempts` with `wait`, and a refusal
   past its bound journaled no more. A change and a restart are counted
   before the work, refused or not: a refused change is a journal line too.
   One token thus writes 210 journal lines an hour at most, and the journal
   keeps its latest 500 at least (src/secrets/log.ts): a stolen token cannot
   push its last hour out by itself.
8. **Once its turn has come**, under the secrets' lock for a change, in the
    project's own turn for a restart, the bearer, the registry and
    `team.json` are read anew, without counting a use, and 3 to 5 judged
    again, and for a restart the installer of 6: a token revoked, or a
    deployment started while the request waited, and nothing is written or
    restarted; a restart refused then is journaled, `busy` or `no longer
    allowed`.
9. **The write**, to the store, by the rules of [A project's
    store](#a-projects-store), handed the token's identity and whether it is
    creating the project (src/secrets/store-api.ts, `StoreForToken`).

**A token's restart never takes the secrets' lock.** It waits for the
restarts of the same project alone (`tokenRestartTurn`): `reset-failed`, a
`restart` that waits up to 30 seconds for a unit ignoring SIGTERM, and eight
seconds of observation would hold that lock some 43 seconds, so that thirty
restarts an hour would queue everyone's writes, door changes and restores,
then refuse them `busy`. A write needs nothing of a restart: the file is
replaced whole by a rename, and the service starts on one version or the
other. The owner's restart keeps its place under the lock.

**Every token reads names alone**, the owner's included: no value, no size,
no previous version. The dashboard withholds a steward's message that
would quote a value sent, records nothing in `dashboard.db`, and never logs
the body. **No unlock**: minting the token took it, and *Manage secrets* is
the opt-in. A token's sheet, on *Tokens*, shows its last ten lines of
*Activity*, the steward's journal for the rows of `token:<id>` beside the
deployments of `dashboard.db`; *Activity*
shows the same rows, "Set API_KEY" by "A token", a deployment by "Token
shop-ci", the name it was created under, and reads
further back, until the journal drops the line.

A restart with the change is a second call to the steward once the write
succeeded: refused, `busy` or past its bound, it leaves the write and its
status as they are, and the answer's `restart` says why. The route keeps
the connection open for both calls (src/control/api.ts,
`SECRETS_CHANGE_IDLE_S`, twice the long delay): with one call's, the
connection would be cut once the write was made, and the client would read
a failure for a change the machine had made. A steward from before these routes
answers `no such route`, which the API turns into `not-available`, saying to
run `sitesolide upgrade`; its queue of writes full, or a restart's turn, a
503, into `busy`, to be asked again.

### Threat model

| Threat | What stops it |
|---|---|
| The owner's token for every project, stolen | An accepted risk, the price of no deployment over SSH: it deploys code to every project but the platform's, as the owner's SSH did, without root and judged by the steward and the installer like any other. It never reads a secret back, never touches the dashboard or the portal, never switches a domain on, never gives anyone access, and every deployment is in the audit under its id. Kept in the workstation's vault, 0600; revoked from the *Tokens* page in one click, no password asked. Give an agent or a CI a token of chosen projects instead. |
| A stolen token | Its scope: the projects granted and its own, private sites unless allowed. Every deployment is in the audit with the token's id and email. A domain it declares, never switched on: the machine's `active` stands. It gives nobody access. It restarts the projects it deploys, 30 times an hour at most, one at a time, never holding the secrets' lock. Revoking takes one click and no password; an expiry ends it anyway. |
| A stolen token with *Manage secrets* | An accepted risk, the permission being the opt-in, and bounded: it writes without an unlock, but never reads a value, a size or a previous version back; any name of its projects' stores and their files, never `PASSWORD_HASH`, a variable the unit sets, a reserved one (`LD_PRELOAD`, `HTTPS_PROXY`), another project's store or a platform project's; an owner's token without `public` only on a project restricted on the machine that it could deploy as it stands; 120 changes an hour. Every change is a line of the steward's journal under `token:<id>`, in the token's sheet and in *Activity*, and the store keeps its previous version, which the owner restores. Its refusals are journaled too, 60 an hour, then refused `too-many-attempts` unjournaled: one token writes 210 lines an hour at most, and the journal keeps its latest 500 at least, so a stolen token cannot push its last hour out by itself. The token's sheet shows its last ten lines; *Activity*, narrowed to it, goes further back. The 256 KiB cap and the files' bounds tell it roughly how much the store holds, nothing of its values. The default expiry stays 90 days. |
| A malicious archive | Read by the project's account in a confined unit, never by root; links, devices, `..`, absolute paths and duplicates refused, data and entries capped while reading; nothing served changes until the whole archive extracted. |
| A malicious manifest | Re-validated on the machine with the CLI's `validate()`, then the scope; the unit and block are generated from it by the same generators as over SSH. Every string that lands in a block or a unit is judged for it: header values with no `"`, `\`, `{`, `}`, `$` or backtick, since Caddy fills `{$NAME}` and `{env.NAME}` from its own environment, the Cloudflare token included; routes and exemptions that are plain paths; a `start` with no `+`, `!` or other prefix systemd reads, `+` and `!` meaning root; environment values with no space or quote, which would set a second variable; secret names that are variable names; a `%` escaped. The generators refuse the same again rather than write it, the slug, a service's name and its memory included, which name or bound the unit and the block themselves: a newline there would add a directive PID 1 obeys as root, `User=root` the worst of them. Unknown keys refused, secrets limited to its own store, memory capped. |
| Path traversal | The tar reader's refusals, the extraction's `O_EXCL` and `O_NOFOLLOW`, the unit that sees only the staging directory; on root's side, slugs and deployment ids checked against their shape before they enter a path. |
| Resource exhaustion | Upload counted while it streams (Bun's own cap does not hold for a chunked body), 100 MiB; extraction 512 MiB, 20,000 entries, 256 MiB of memory, five minutes; `install` 1G and fifteen minutes; three deployments running at a time on the machine, claimed when the archive arrives, one per project; three waiting for their archive per token, the newest replacing the oldest, and none of them counted against the machine; an archive that does not arrive in fifteen minutes expires. |
| A token reaching another project | The slug decision on the steward, again on the installer; secrets limited to its own project's store, whose folder the slug names; `install` runs without the loopback, where the other projects listen, and the extraction without any network. |
| A token naming its project after a platform project | The steward refuses the platform's own names and no others, `reserved`: `dashboard`, `portal`, `api`, `landing`, `www`, and the zone, which names the landing's folder. A name that only begins like one, `dashboard-backup`, is an ordinary slug: a manifest names no file, and a project's values are in its own store, under a folder the slug names, never a flat file named after it. |
| A token reusing a removed project's name | The snapshots are keyed by the slug, and outlive `sitesolide remove`: the steward refuses a token creating a slug the backups' index still names, `reserved`, and an index that does not read refuses the creation too. The owner's token for every project is not asked. See [What a token's project may not do](#what-a-tokens-project-may-not-do). |
| A replayed request | The installer refuses a request older than ten minutes or for another slug, and writes nothing for it. |
| A compromised dashboard | It sees the bearers that pass and can use them within their scope, and read deployment logs; it cannot mint a token without the owner's unlock, nor deploy without one, nor hand root a file it could not read, nor name a token as the actor of a change it made itself: the steward journals the token it judged. It sees the values a token's change of secrets carries as it relays them, as it sees the code that token deploys, which runs with those values anyway: no escalation beyond the token. It reads none back: the steward answers names alone. |
| A compromised project | Its service's unit binds `app/`, `public/` and `data/` alone, so its own mounts never show the staging directory its next deployment is extracted into. The extraction and `install` run as its account all the same, and through `/proc/<pid>/root` of either it reaches that directory, and keeps a descriptor there: so root takes the staging directory back as soon as the extraction ends, refuses a staged `app/` or `public/` that is a link rather than a folder, and hands each tree to the deployment account from the top down, a directory closed to the project before its entries are read, so that no name can be swapped for a link to another project's files under root's hands. Once in place, the trees are bound read-only, as over SSH. It listens on its own port alone of the machine's: the unit refuses it 2019, the rest of 3000 to 3099 and of 21000 to 29999, and the egress proxy's 3128 and 3129, so that it never waits on the portal's port for the portal to restart, nor on a neighbour's. The installer reads every unit of the machine as systemd has it loaded at each deployment, and refuses a port of the second block until none may listen there (`second-block-closed`). |

### Where the installer is the weak point

It is root with most of the system writable (`/etc` for `useradd` and
`userdel`, the units, `/srv/sites`, the Caddy blocks). It has to be: deploying a project is root on
the machine whichever way it is done. Its confinement bounds what a bug in its
own code would reach, not what it may legitimately do; what keeps a token from
using it as root is that it never interprets the archive, that every file it
writes is generated by the repository's generators, and that each decision is
the one `sitesolide deploy` already takes.

Every deployment going through it now, the owner's included, changes none of
that: the archive is read by the project's account, never by root, with the
same refusals; the owner's token widens the decisions the steward takes (which
projects, which caps), never what the installer accepts of an archive or
writes from it. `--force` replaces a unit or a block with the generated one,
never with anything the request carries.

**`install` follows the token's outbound permission.** With it, the owner's
token included, a manifest's `install` reaches the outside but never the
loopback, link-local (the cloud's metadata address, 169.254.169.254), multicast
nor the private ranges (`PRIVATE_DENY` in bin/cli/egress.ts); systemd-resolved's
stub, 127.0.0.53, alone of the loopback, is let through. Without it, the
install reaches the loopback alone, as a `localhost` service, its HTTP clients
pointed at the egress proxy, and the proxy lets the account reach the package
registries (`INSTALL_REGISTRIES`) while the installer's marker,
`/srv/sites/<slug>/.installing`, root's, says an install runs, its deadline
twenty minutes at most. The project's services share the account and can
reach the registries for those minutes too; nothing else opens. Units with
`network: outbound` refuse the same private ranges, keep the loopback, and
reach a private range again only through `privateNetworks`, which the owner's
token alone deploys.

The resolver is the condition: a machine whose `/etc/resolv.conf` names an
address in those ranges, GCP's or an AWS VPC's, resolves nothing for an
outbound project or an install. The installer says so in the deployment's
log; [docs/upgrading.md](../docs/upgrading.md) puts systemd-resolved's stub in
front of it.

### Deployment of the control API

Opt-in, and in this order. Nothing happens on the machine until the third
step; each step degrades gracefully without the next.

```bash
cd dashboard && sitesolide deploy   # 1. the API and the Tokens page
bin/deploy-steward.sh               # 2. the token registry and the control routes
bin/deploy-installer.sh             # 3. the installer's code, its template, its environment file
```

1. **The dashboard.** `/api/v1/` answers `not-available`, and the *Tokens* page
   says to run the steward's script: the steward in place answers
   `404 no such route` to the control routes, which the dashboard reads as
   "not yet". Check, with a value that has a token's shape and is nobody's:
   `curl -s https://dashboard.<zone>/api/v1/whoami -H "Authorization: Bearer sst_$(printf '0%.0s' $(seq 43))"`
   answers 503 `not-available`, and the *Tokens* page shows the same banner; the
   other pages are unchanged. Roll back: deploy the previous commit of
   `dashboard/`; the two new tables of `dashboard.db` stay, unread.
2. **The steward.** The *Tokens* page lists tokens and creates them; the same
   `curl` now answers 401 `unauthenticated`, and a deployment answers
   `not-available` until the installer is there. The steward's script checks
   itself as before. Check, on the machine:
   `sudo -u site-dashboard curl -s --unix-socket /run/sitesolide-steward/secretaire.sock http://steward/tokens/list`
   answers `{"tokens":[]}`. Roll back: `bin/deploy-steward.sh` from the previous
   commit; `team.json` stays, unread, and the tokens come back with the steward.
3. **The installer.** `bin/deploy-installer.sh` writes
   `/etc/sitesolide-installer.env` with `DEPLOY_ACCOUNT`, the account of your
   `server`, and verifies the template with `systemd-analyze verify`. It starts
   nothing. Check: create a token on the *Tokens* page for yourself, with "May
   create projects", and deploy `examples/bun-app` with it from a workstation
   with no server (`SITESOLIDE_API=... SITESOLIDE_TOKEN=... sitesolide deploy`);
   then `journalctl -u sitesolide-installer@bun-app`. Roll back:
   `sudo rm /etc/systemd/system/sitesolide-installer@.service /etc/sitesolide-installer.env /usr/local/lib/sitesolide/installer.js && sudo systemctl daemon-reload`;
   deployments then answer `not-available` again.

Revoking every token closes the API without touching anything else: *Tokens*,
*Revoke* on each.

## Deployment, in this order

```bash
cd dashboard && sitesolide deploy   # user, layout, unit, relay and page
bin/deploy-backup.sh install        # the backup component, before the steward; starts nothing
bin/deploy-steward.sh               # builds, installs and checks the steward
bin/deploy-gatekeeper.sh            # builds, installs both unit templates, starts nothing
bin/deploy-installer.sh             # builds, installs the installer's template, starts nothing
bin/deploy-backup.sh enable         # a first snapshot of every project, then the hourly timer
ADMIN_MODE=observe bin/deploy-loopback.sh close
bin/deploy-loopback.sh state        # hours later: who would have reached the admin API
bin/deploy-loopback.sh close        # then closed to all but root and caddy
```

**The order is not decorative.**

- **`deploy` first**: the steward's socket is open to the `site-dashboard`
  group, which only exists from then on, and the relay has to know the routes
  the steward will serve.
- **The steward next.** It checks on finishing that the installed file is the
  one built, that the directory is `750 root:site-dashboard` and the socket `660 root:site-dashboard`, that
  `site-dashboard` gets 200 on `/projects` with more than one project, and that
  another account gets nothing.
- **The gatekeeper after**, because it only serves the steward. The script holds
  the Caddy lock while installing, refuses to replace the code under a
  transaction in progress, and checks the fingerprint, `644 root:root`
  permissions and `systemd-analyze verify` on one instance of each template. **It
  starts no transaction**: the first will come from the dashboard. It closes
  the locks' fragment in place to root and Caddy's group, `0640`, when an
  earlier gatekeeper left it readable by every account.
- **The loopback last, in two steps.** Closing Caddy's admin API to every
  account but root and `caddy` is what makes the gatekeeper's model sound:
  without it, any service could push a configuration with no `forward_auth`. But
  `systemctl reload caddy` goes through it, as the `caddy` account:
  `ADMIN_MODE=observe` first counts who reaches it, without reopening the
  service ports already closed, then `close` refuses the others.

`bin/deploy-collector.sh` runs after `deploy`, which makes the data folder the
snapshot is written into: it builds and installs the collector, checks its
fingerprint, `644 root:root` permissions and `systemd-analyze verify`, runs it
once by hand, and only then arms the timer.

**Shared code travels through `borrowed/`.** The rsync carries only that
directory: an `import "../../api/src/locks"` works on your workstation and makes
the service fail to start on the machine. `scripts/borrow.ts` copies those files
before every build, and before every build of the steward and the gatekeeper,
which embed them: the gatekeeper embeds the CLI's block generator. [tests/borrowed.test.ts](tests/borrowed.test.ts) refuses any
import that reaches above the project.

**Updating.** Only the relay and the page travel with the application and update
on an ordinary `sitesolide deploy`. What runs as root does not:

| What changes | The command |
|---|---|
| `steward.ts`, `src/secrets/`, `src/passkeys/`, `infra/steward/` | `bin/deploy-steward.sh` |
| `gatekeeper.ts`, `src/gatekeeper/`, `infra/gatekeeper/`, `bin/cli/fragment.ts`, `bin/cli/portal.ts` | `bin/deploy-gatekeeper.sh` |
| `collector.ts` and what it imports: `src/links.ts`, `src/monitor.ts`, `src/secrets/system.ts`, `src/state.ts`, and the `bin/cli/` modules it borrows, `manifest.ts` and `unit.ts` first; `infra/collector/` | `bin/deploy-collector.sh`; `src/state.ts` and `src/monitor.ts` `sitesolide deploy` too, the page reading them |
| `src/control/steward.ts`, `src/control/system.ts`, `src/control/tokens.ts`, `src/control/policy.ts` | `bin/deploy-steward.sh` |
| `src/control/secrets.ts`, which both read | `bin/deploy-steward.sh` and `sitesolide deploy` |
| `src/access/` (but its web routes, `routes.ts` and `client.ts`), `infra/steward/sitesolide-portal-relay.*`, `portal/src/access.ts` | `bin/deploy-steward.sh`; the last `sitesolide deploy` in `portal/` too |
| `installer.ts`, `src/installer/`, `src/control/policy.ts`, `infra/installer/`, `bin/cli/` generators | `bin/deploy-installer.sh` |
| `backup.ts`, `src/backup/` (but its steward routes), `infra/backup/`, the ports `bin/cli/unit.ts` denies a service (`DENIED_BINDS`, which a backup command's unit carries) | `bin/deploy-backup.sh install` |
| `src/backup/routes.ts`, `src/backup/reader.ts`, which `src/control/system.ts` reads too | `bin/deploy-steward.sh` |
| `src/backup/database.ts`, which both embed | `bin/deploy-backup.sh install` and `bin/deploy-steward.sh` |
| anything else | `sitesolide deploy` |

When the CLI's block generator changes the blocks it writes, as it did when its
file servers began to hide `.git` and `.env*`, update the gatekeeper and the
installer **before** redeploying other sites with the new CLI: until then, they
take a block of the new generation for a hand edit, and refuse a portal change
or a token's deploy of that site, changing nothing served. `sitesolide
upgrade` runs them in that order. The installer also asks systemd what it knows of
a unit name before writing anything (`systemctl show -p LoadState -p
FragmentPath`), and stops on `system-unit` when it is a service of the machine.

When the unit generator changes the units it writes, as it did when every
unit gained the ports its service may not listen on (`SocketBindAllow=`,
`SocketBindDeny=`), the generator and the installer recognise a unit the
release before wrote as their own, and replace it without `--force`
(`earlierGenerations`, bin/cli/unit.ts, which holds that one generation: a
unit of any older release reads as edited by hand, and a machine is
refreshed with each release before it takes the next). The order is the same all the same:
the installer first, then the projects, since an installer from before reads
a unit of the new generation as edited by hand, and stops that project's
token deployments on `edited-by-hand`. The second block of the services'
ports went the same way, one more `SocketBindDeny=` line, with one step
after the projects: the loopback
rule laid again, which the installer reads before it lets a token's project
listen there (`second-block-closed` until then, see
[docs/upgrading.md](../docs/upgrading.md#a-second-block-of-service-ports)).

## Local development

```bash
bun install
bun run dev              # the API, on 3022
bun run web:dev          # the page, with hot reload
bun run page-bench       # the whole dashboard with plausible fake data
```

The bench runs the real `server.ts` in a temporary directory, with a fake
steward on a Unix socket, which verifies the sign-in as the real one does, a simulated gatekeeper and a state file rewritten
every thirty seconds. Nothing in it touches a machine, a real portal or a real
vault. Its steward carries the real access routes, its registry written in
the temporary directory: five guests with password access across `brand`,
`calendar`, `cms` and `inventory`, one of them expired. Its fake portal
answers `/admin/access` and `/admin/audit`. `mailer` and `reports` serve no
page: a worker beside two scheduled services, the hourly one's last run
failed, and a project whose every service is scheduled.

## Tests

```bash
bun run check   # tests, type checking, then the page's own tests
```

What is covered: the state judgement and every discrepancy it reports,
workers and scheduled services included, the collector reading every unit a
manifest generates by name against a fake `systemctl`, the session and its
rate limiting, the password draw against a fixed byte sequence,
the secrets scope and its guard rails, the platform's own files the
dashboard's and the portal's alone whatever site their name prefixes, a value with a Unicode
noncharacter refused, a created file with no previous version even when its
account got an earlier site's uid back, the steward's protocol on a real
Unix socket, the gatekeeper's transaction including its rollbacks, the locks'
fragment `0640` to Caddy's group and refused on a machine without that group,
its script closing the one an earlier gatekeeper left open, and the
gatekeeper in front of a real Caddy started on a free port with `admin off`.
The collector reading back its previous snapshot, a link in its place never
followed and a named pipe holding nothing (tests/collector.test.ts); a
sign-in body far larger than a password refused without being read whole
(tests/routes.test.ts); the dashboard's manifest refusing to be framed, its
block carrying the headers on every path (tests/server-audit-framing.test.ts);
the portal's answer to root cut short past its bound
(tests/portal-audit.test.ts).

For the store (tests/secrets-store.test.ts and
tests/secrets-steward.test.ts): every route on a throwaway tree, a value set through every write never appearing in an
answer, a journal line or the console but `/store/value` with the owner's
token, sizes absent for anyone else, generate's encodings and
`already-present`, a link at each of the three folders refusing every
write, and no route removing `files/`.

For the control API: the tokens and every scope decision; the tar reader
against hand-made malicious archives (traversal, links of both kinds, devices,
duplicates, a compression bomb, too many entries, a corrupt or truncated
archive); the installer's pipeline on a throwaway tree with a real extraction
in a child process, a real `install`, and every refusal, before and after the
files are in place, a domain's switch kept as the machine had it, and a unit
of the generation before the bind lines replaced, its manifest changed or
not; the steward's control routes on real files; an expired token no longer
live, a label with a C1 control refused (tests/control-tokens.test.ts); a
name a removed project left snapshots under refused to every token, the
refusal naming counts alone, a project on the machine deployed again whatever
is left, an index that does not read never taken for nothing left
(tests/control-policy.test.ts); and the whole
chain, the API on a real port, the steward on a real socket, the installer
started by the simulated `systemctl` (tests/control-api.test.ts). What only a machine can prove, `useradd` and `userdel`, `systemd-run`'s confinement and
the template unit, is not covered here.

For access: the rules, pure, who may be named, a domain refused, password
access and its four durations, the platform's projects, removing, the
registry read back and refused, one of company sign-in read with its people,
domains and creators left out and its guests kept, and the portal's
projection, a removal in the very next one (tests/access-rules.test.ts); the
steward's access routes on a throwaway tree, the owner over SSH and in the
dashboard, password access under the unlock alone, a role from a command of
before refused but Can open, no route of company sign-in left, the
projection written before every answer, the registry root's alone and the
projection the portal's group's, the log's room and the hourly counts, a
project removed or renamed (tests/access-steward.test.ts); a machine without
a registry beginning it empty, never in a request's way, and one written
while people signed in with a company account read, its guests kept
(tests/access-begin.test.ts); the dashboard's access routes against a
simulated steward, the origin, the unlock carried, `locked` turned into the
page's 423, general access never the code (tests/access-routes.test.ts).

For secrets by token (tests/control-secrets.test.ts): the real steward and
the real control steward wired as `steward.ts` wires them, on a throwaway
tree, `systemctl` simulated: an owner's token listing names alone; a change set, replaced and removed in one write, one
previous version, each name journaled under `token:<id>`, the value searched
for and found nowhere, the answer, the journal, the access log, the previous
version's name, the console; `__proto__` set as a variable; the store
created by `{}` alone; the permission
missing, another project, the platform's, a token revoked while the change
waited; every refused
name, value, file and size refusing the whole change; `unmanaged`; `absent`;
fifty names a request, 120 names and 30 restarts an hour; 60 refusals an
hour, past which nothing more is journaled, a stolen token's changes kept in
the journal through an hour of refused requests, and another token's
refusal journaled in the same minute; an owner's token without `public`, refused
on a project with paths exempted from the portal or whose protected block is
not in place; a restart by any token that deploys, `busy` during a
deployment and when one started while it waited its turn, a static site, a
change of secrets going through while a token's restart hangs, one restart at
a time per token; a refused listing journaled as `list`; a `team.json` from
before. Then the API in front of that real steward: the routes'
idle delays as server.ts mounts them. Then the API on a real port against a
simulated steward: the known fields alone, the body judged before the
steward is asked, the token's reach and flag left to it, a restart
after the write, the steward's refusals in the API's codes, a 503 `busy` for
a write and a restart, an older steward `not-available`, and a value never
in the answer, `dashboard.db` or the console. The CLI's side,
`sitesolide secrets` and `restart` with a token, a value never taken from the
command line nor printed, is bin/tests/cli-remote.test.ts.

The steward's refusal of a new `dashboard-*` slug is in
tests/control-policy.test.ts.

For the audit: each source's rows in the shared shape, bounded, and garbage
left out (tests/audit-merge.test.ts); the merge, the filters and a cursor
followed to the end against simulated sources, every row once and in order
whatever the page size, a source down, too old, not installed, stalled past
the deadline or throwing, and a budget that runs out (tests/audit-aggregate.test.ts);
each reader against the answers its component really gives, a steward that
pages and one that does not, and the whole route against a portal and an
egress proxy on real ports and a steward on a real socket
(tests/audit-sources.test.ts).
