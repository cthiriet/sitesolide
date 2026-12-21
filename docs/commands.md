# Commands

Every command runs from a project's folder, the one holding its
`sitesolide.json`, except `setup`, `upgrade`, `refresh`, `init`, `status`,
`login`, `passkey`, `help` and `--version`. This is what `sitesolide --help`
prints. `--help` after `share`, `passkey` or `secrets` prints that command's
own usage.

**Every deployment goes through the dashboard's API with a token, the
owner's included: none goes over SSH.** `sitesolide deploy` builds here and
uploads to `https://dashboard.<zone>`; the owner's SSH access carries
`setup`, `upgrade`, `refresh` and the machine-wide commands below, and the
deployments of the platform's own components, the dashboard and the portal,
which setup and upgrade make from the kit: in their folders alone, a manifest
shaped as one of them, one service and no door, under its own slug and port.
A workstation with a server and no
token is told how to get one: the owner mints theirs, for every project, on
the dashboard's Tokens page, keeps it in a password manager, and names its
1Password reference in the configuration. See
[Deploying with a token](#deploying-with-a-token).

```text
sitesolide help                 this list, with or without a configuration; --help after any command
sitesolide --version            the release this binary was built from, dev from a checkout
sitesolide setup <user@host>    install a fresh Debian 13 machine, resumable, a no-op once done
   --zone <dns.zone> --email <you@example.com>
   --contact <you@example.com>   shown on the page that asks for a preview code
   --user <name>                the account that deploys, deploy by default as root
   --acme staging               a test installation: Let's Encrypt's staging, untrusted certificates
   --skip-dns                   create the DNS records by hand: setup lists them and waits
   --dns-replace                replace records that point elsewhere, on your decision alone
   --cloudflare-token-stdin     read the Cloudflare token from standard input
   --ssh-from <networks>        ssh allowed from these networks alone, recorded: docs/ssh.md
   --ssh-interface <name>       ssh allowed on this interface alone, tailscale0 for a tailnet, recorded
   --ssh-public                 ssh open to all again, the break-glass: drops what the two above recorded
   --tailscale                  join a tailnet, key in TS_AUTHKEY or on standard input, never Tailscale SSH
   --tailscale-tag <tag:name>   the tag the machine joins with, tag:server by default
   --tailscale-key-stdin        read the Tailscale auth key from standard input
   --tailnet-only               reached over the tailnet alone: records at its tailnet addresses, 80 and 443 closed but on tailscale0
   --host-key <SHA256:...>      the host key the provider's console showed, pinned before the first login
   --config-dir <dir>           keep this workstation's configuration folder elsewhere than ~/.config/sitesolide
   --dry-run                    check every step, change nothing
sitesolide upgrade              bring every installed component to this release's code, resumable
   --dry-run                    list each component, up to date, out of date or missing, change nothing
   --ssh-from <networks>        ssh allowed in ufw from these networks alone, recorded: docs/ssh.md
   --ssh-interface <name>       ssh allowed in ufw on this interface alone, tailscale0 for a tailnet, recorded
   --ssh-public                 ssh open to all again in ufw, the break-glass
   --tailscale                  join a tailnet, key in TS_AUTHKEY or on standard input, never Tailscale SSH
   --tailscale-tag <tag:name>   the tag the machine joins with, tag:server by default
   --tailscale-key-stdin        read the Tailscale auth key from standard input
   --dashboard-tailnet          the dashboard answers the tailnet alone: docs/ssh.md
   --dashboard-public           the dashboard answers everyone again
sitesolide refresh <slug>       its units generated again from the manifest on the server, no code sent
   --all                        every project, one at a time, stopping at the first that fails
   --dry-run                    show the units it would write, change nothing
sitesolide init                 write one installation's entry in ~/.config/sitesolide/config.json, the others kept
   --server <user@host> --zone <dns.zone> --email <you@example.com>
   --zone <dns.zone> --token <op://...>   a member who deploys with a token alone: no server, no SSH
   --contact <you@example.com>   shown on the page that asks for a preview code
   --vault <dir>                the workstation's own credentials, ~/.config/sitesolide/secrets/<zone> by default
   --sites <dir>                a repository holding several projects, for the checks that read them all
   --api <url>                  the dashboard's address, https://dashboard.<zone> by default
   --token <op://...>           the 1Password reference of the token, never the token itself
sitesolide detect               the sitesolide.json this folder implies, written nowhere
   --write                      write it, never over an existing one
   --slug <name>                name the project, rather than after its folder
sitesolide deploy               build here, upload through the dashboard with your token, follow the machine's log
                                every deployment goes through the API, the owner's too: none over SSH
   --dry-run                    the machine's plan: the units, the block and the ports, nothing changed
   --build                      with --dry-run: run the build too, the folder's own code, here
   --compare                    with --dry-run, in the dashboard's or the portal's folder: what would change on the server
   --force                      switch a hand-written unit or block to the generated one (the owner's token)
   --yes [--slug <name>]        no sitesolide.json: write the inferred one, then deploy
   --adopt                      take back a name another token holds, then deploy (the owner's token)
sitesolide status               what the server actually runs
sitesolide logs [--follow]      journalctl for this project
   --lines <n>                  how many lines back, 50 by default
sitesolide backups              this project's data snapshots, read only
sitesolide share                this project's general access, guests and agent keys
   <name|email>...              give them password access to the site, nothing more
   --expires <24h|7d|30d|never> how long it lasts, 7d by default
   --remove <name|email>...     take a guest's access away; a guest of before by the name it is listed under
   --agent <name>...            an agent key for each, shown once: a script sends it in Sitesolide-Key
   --remove --agent <name>...   take an agent key away
sitesolide passkey              the owner's passkeys for the dashboard and protected sites
   link                         a one-time link that registers one, the way in without a passkey
   remove <id>                  remove one; the last one gives the dashboard's password back
sitesolide lock   [--dry-run]   Anyone with the code: the site opens with a code, said once; or the one in force
   --status                     wanted / installed / measured, without touching
   --new-code                   a new code, the old one no longer opens it
sitesolide unlock [--dry-run]   back to Public, its code dropped
sitesolide domain               where this project's own domain stands
   --activate [--force]         switch the site onto it, then rebuild the table
   --deactivate                 back to the preview subdomain
   --dry-run                    with --activate or --deactivate: show every step, change nothing
sitesolide remove --confirm <slug>
                                take the project off the machine, for good, its name freed from the token that created it
   --dry-run                    show every step, remove nothing
sitesolide rename <new-slug>    rename the project and its address on the machine, sitesolide.json rewritten
   --dry-run                    show the request, change nothing
sitesolide disable              turn the project off: services stopped, every address says so, everything kept
sitesolide enable               turn it on again
sitesolide secrets              this project's secrets: names, sources, states, never a value
   set <NAME> [--stdin]         set a variable, typed at a prompt that does not echo, or piped
   generate <NAME>              a random value drawn on the server, never shown: --format, --bytes, --replace
   remove <NAME>...             take variables out of the store
   set-file <NAME> < path       a file read whole, at $CREDENTIALS_DIRECTORY/files_<NAME>
   remove-file <NAME>           take a file out of the store
   --restart                    with a change: then restart the service, and say whether it holds
sitesolide run -- <command>     the workstation's own credentials for this project, from the vault, then run
sitesolide login                check that the installation's token resolves and the dashboard accepts it, write nothing
any command --api               go through the dashboard's API even with a server
any command --on <zone>         the installation of config.json it aims at, or SITESOLIDE_ON; needed with several

--json, on every command but init and run: one JSON event per line, see docs/agents.md
secrets live on the server, never in the repository: sitesolide secrets, or the Secrets section of https://dashboard.<zone>
general access of a deployed site is set from the dashboard too: deploy follows the server
```

`sitesolide setup` is the whole base install of [install.md](install.md),
hardening and DNS records included, in one command that can be run again at
any time: see [setup.md](setup.md). `sitesolide upgrade` is its other half,
for a machine in service: it brings the components setup installed to the
code of the binary or the checkout it runs from, and redeploys only those
that differ, see [Upgrading the machine](#upgrading-the-machine).
`sitesolide refresh` gives the apps already deployed the units this release
generates, without sending their code, see
[Refreshing the apps' units](#refreshing-the-apps-units).
`sitesolide run` reads `~/.config/sitesolide/secrets/<zone>/<slug>.env` on your
workstation, the vault of the installation it aims at, strictly, and runs the command with every variable it holds in
its environment, never through a shell; a line it cannot read stops it, with
its number and reason, never its content. See
[secrets.md](secrets.md#what-your-workstation-keeps).

`sitesolide deploy` resolves the build secrets first, `secrets.build`, from
your environment, else from that same workstation file, and stops before
anything is sent when one is missing. It refuses before anything leaves what
a cloned folder could reach through it: a `publicDir` that is a link out of
the repository holding the manifest, unless that manifest is in your sites
repository; and a link among the public files, which the machine refuses in
an archive. Each refusal names the file or the link, and nothing was sent.
See [manifest.md](manifest.md#secrets).

A runtime secret the project's store lacks never stops it. Before the build,
at a terminal, it asks for each missing name whether to set it, generate it on
the server, or leave it unset, and names each missing file with the
`set-file` command; under `--json` or without a terminal it warns, the
commands that set each name in the warning's details, and `--json`'s result
lists them under `missingSecrets`, beside `buildSecrets`, each build secret
and where it came from, `environment` or `workstation`. It lays the store's
folders on the machine before the units, on every deployment of an app, and
stops there when they cannot be laid or are not root's. See
[secrets.md](secrets.md#deploy-never-waits-on-a-runtime-secret).

A name may be a token's: its deployment was accepted, or its write made the
project's store ahead of one, or, on a project the machine carries, a
creation made that token its Admin. The steward judges every deployment
against those holds: a name another token holds is refused, `out-of-scope`,
to the owner's token for every project too, its message naming `--adopt`:
deploying there would set your values in a store, and put your project under
a name, that token may deploy code to. `sitesolide deploy --adopt`, with the
owner's token for every project, takes the name back first
(`DELETE /api/v1/projects/<slug>/claim`), dropping the token's hold and
moving what the project's store holds aside, kept as its previous versions,
naming it; then it deploys, asking for what the manifest declares. In a dry
run it only says it would. Any other token is refused `--adopt`.

`sitesolide remove` deletes the project's store and its previous versions,
after its units are stopped. Its name is free again for a token that may create
projects, once the machine keeps none of the removed project's backup
snapshots: until then a token creating it is refused
`reserved`, but the owner's token for every project deploys it, or you clear what was left
([dashboard/src/backup/README.md](../dashboard/src/backup/README.md#a-name-a-removed-project-left-behind)).

`sitesolide logs` shows every service of a project, interleaved by time, the
runs of its scheduled services among them, each under its own unit,
`<slug>.<name>.service`. A run that failed says why there, and a deployment
that failed because a service fell right after its restart points there too.
`--lines` takes 1 to 1000 over SSH, 1 to 500 with a token.
It reads the journal through `sudo -n`: the services write to the system
journal, which the deployment account `setup` makes cannot read on its own,
and that account already holds sudo without a password.

`sitesolide status` reads what the machine runs, one line per unit under each
project. Its memory is the working set, the reclaimable file cache left out as
on the dashboard; its peak is systemd's, which counts that cache, and near the
limit says nothing alone. A worker reads as any service, `active` with its memory. A scheduled
service shows its schedule, when it last ran and how that run ended, and when
it runs next. Between two runs it reads `waiting` while its timer is armed,
its normal state and no outage, `failed` after a run that failed, until the
next one, and `inactive` when its timer is not armed and nothing would run it. The main
unit of a project whose services are all scheduled, its anchor, is `active`
and holds no memory, since it runs nothing. See
[manifest.md](manifest.md#services) for the kinds of service.

`deploy --dry-run --compare`, in the dashboard's or the portal's folder, the
platform's components that setup and upgrade deploy over SSH, runs the
build, as `--build` does, then measures on the server what this deployment
would change there, and changes nothing:
the files its rsync would send or delete (compared by content, a time or a
mode alone does not count), the deposited manifest, a missing unit, a Caddy
block that differs. A unit edited on the machine is reported and never
counted, deploy leaving it as it is without `--force`; a block edited there is
refused, as deploy refuses it. `upgrade` asks exactly this of the dashboard and
the portal.

## The configuration, and several installations

`~/.config/sitesolide/config.json`, written by `sitesolide init` and
`sitesolide setup`, describes every installation this workstation drives,
each under its zone:

```json
{
  "installations": {
    "example.com": {
      "server": "me@203.0.113.10",
      "email": "me@example.com",
      "api": "https://dashboard.example.com",
      "token": "op://Vault/item/field",
      "sshInterface": "tailscale0",
      "tailscale": "tag:server"
    },
    "example.org": { "server": "deploy@203.0.113.20", "email": "me@example.com", "tailnetOnly": "true" }
  }
}
```

The key of an entry is its zone, and an entry names no `zone` of its own: one
that names another is refused. Every setting is per installation: `server`,
`email`, `contact`, `vault`, `sites`, `api` (`https://dashboard.<zone>` when
absent), `acme`, `sshFrom`, `sshInterface`, `tailscale`,
`tailnetOnly` and `token`.

**Naming the installation.** `--on <zone>`, anywhere on the line of any
command, `--dry-run` included, or `SITESOLIDE_ON=<zone>` in the environment;
the option wins over the variable. With one installation in the file, a
command that names none aims at it. With several and none named, the command
stops, lists them and says how to name one: there is no default, and never a
first entry taken in its place. An unknown name stops with the names the file
knows. The CLI hands the name to every script and command it starts, and the
scripts of `bin/` stop the same way when run by hand with several
installations and none named. `help`, `--version`, `detect` and `init` given
its `--zone` need none. `SITESOLIDE_SERVER`, `SITESOLIDE_ZONE`,
`SITESOLIDE_EMAIL` and their siblings still win over the entry's settings,
but choose no entry.

**Writing it.** `sitesolide setup <user@host> --zone <zone>` and `sitesolide
init --zone <zone>` add or update that zone's entry and leave the others as
they are; setup refuses an entry of that zone that names another server or
account. `init --zone <zone> --token <op://...>`, with no `--server` and over
an entry that names none, writes a member's entry, the zone and the token's
reference alone: whoever deploys with a token has no SSH to the machine, and
the commands that need it stop on the missing server. A file with settings outside `installations`, as the earlier flat
shape put `server`, `zone` and `email` at the top, is refused: move each
setting into its zone's entry, by hand, the zone as the key.

**The token is never in the file.** `token` is the 1Password secret
reference of the installation's token, `op://<vault>/<item>/<field>`, and
nothing else: a value that does not start with `op://` is refused. The CLI
resolves it with `op read`, the `op` CLI of the PATH, only when a command
needs the token, and keeps it in memory; it is never printed, written or put
in another process's arguments. `SITESOLIDE_TOKEN` in the environment wins
over it. The token a reference gives goes to its own installation's `api`
alone: a `SITESOLIDE_API` naming another address is refused, unless
`SITESOLIDE_TOKEN` comes with it.

**The vault.** Each installation's is `~/.config/sitesolide/secrets/<zone>/`,
so that the same slug on two machines never reads the other's `<slug>.env`;
`vault` or `SITESOLIDE_VAULT` names another folder.

`SITESOLIDE_CONFIG_DIR` moves the whole folder, configuration and vault,
elsewhere than `~/.config/sitesolide`, as the tests do; `setup --config-dir`
does the same for a setup. Neither is how a second installation is driven:
that is an entry of the file.

## Renaming a project

```bash
sitesolide rename cybersolide
```

A project's slug is its only name: its address, `<slug>.<zone>`, its folder,
its account, its units. Renaming it moves all of that on the machine in one
run, the dashboard's *Rename* on the site's Overview doing the same thing:

- it first waits, two minutes at most, for a backup run or a restore under
  way to finish, then refuses with nothing changed: the same holds for
  turning a project off or on and deleting it;
- its services stop for a few seconds, its account and group are renamed
  with their uid kept, its folder, data, store of secrets and units' drop-ins
  move, its units and Caddy block are generated again under the new name, the
  domain table follows when it has its own domain, Caddy is validated and
  reloaded, the services start, and every site is probed;
- its guests keep their password access, the token that created it still
  owns it, every token scoped to it reaches it under the new name;
- the first step that fails puts everything back, the old name answering as
  before.

The old address stops answering; the project's own domain does not change.
The folder's `sitesolide.json` is rewritten with `"slug": "<new-slug>"` and
the old one under `formerSlugs`: commit it. A checkout that still says the
old name does not create the project again: its next `sitesolide deploy`
finds the project under its new name, rewrites its `sitesolide.json` the same
way, and deploys there; a token's deployment of the old name is refused with
the name to write. A former name stays the project's: another project cannot
take it, and the project can take it back.

What does not move: the backup snapshots taken before stay in the repository
under the old name, the next backup run starts the new one's; the journals
keep the old name in what they said before. A site that opens with a code is
refused: choose Public or Restricted, rename it, then Anyone with the code
again, which draws a new code. The platform's own projects, the dashboard,
the portal and `api`, keep their names.

## Turning a project off, and deleting it

```bash
sitesolide disable
sitesolide enable
```

**Turned off**, a project keeps everything: its code, data, secrets, account,
units, guests and tokens. Its services stop and stay stopped at
boot, and every address it has, its preview and its own domain, answers a
503 that says it is turned off. Its manifest on the machine carries
`disabled`; deploying it, changing its general access, renaming it,
switching its domain and restarting it are refused until it is turned on
again, since each would serve it or run its code again. Its scheduled backup
runs no backup command: its data is saved as its stopped services left it. The monitor does not count it as down. **Turned on**, its own
block and its services are back, and it answers as before. In the dashboard,
both are in the "..." of its Overview.

**Deleted** from the dashboard, *Delete project* in the same menu, the slug
retyped, it goes as `sitesolide remove` takes it: its services, folder and
data, store of secrets, account and block; its guests are dropped and the
token that created it lets go of it; the domain table drops its names. Its
backup snapshots stay. What can be undone comes first, Caddy reloaded
without it and every other site probed, and nothing is deleted if that
fails. A site that opens with a code is refused: choose Public or Restricted
first. The repository's folder is the owner's to `git rm`.

## Upgrading the machine

`sitesolide upgrade` runs from anywhere, against the machine the configuration
names, as the account that deploys:

```console
$ sitesolide upgrade --dry-run
-> upgrade of deploy@203.0.113.10, zone example.com, to the code of release v0.4.0, dry run: nothing is changed on the machine
up to date   Caddy's drop-in
up to date   backups
up to date   egress proxy
out of date  steward             differs: steward.js; would run bin/deploy-steward.sh
   dashboard/: sitesolide deploy --dry-run --compare, which builds it first
out of date  dashboard           differs: /srv/sites/dashboard/public: 18 entries to send or delete; would run sitesolide deploy in dashboard/
...
missing      installer           not installed: sitesolide setup installs it
```

Each component is checked first, reading only: what setup checks for it, and
the fingerprint of what would be installed against what is, the SHA-256 the
deploy script itself verifies after installing. Only a component that differs
is redeployed, through the script or the `sitesolide deploy` setup runs for it,
in the order [upgrading.md](upgrading.md) gives. A component the machine does
not carry is reported missing, and `sitesolide setup` installs it. A failure
stops at its component, quotes the end of what its script printed and the
command that shows more; the same command again resumes there. A second run
right after a successful one finds everything up to date and changes nothing.
It never reads nor rotates a secret, and never touches Caddy but through
`bin/deploy-caddy.sh` and `systemctl`. See [upgrading.md](upgrading.md).

## Refreshing the apps' units

A project's protections live in its systemd unit, generated from its
manifest: the ports it may listen on, the system calls it may make. A unit
is written by `sitesolide deploy`, which also sends the folder's code, and
`upgrade` never touches a project's unit: after a release that changes what
the units carry, every app keeps the previous one until it is deployed
again, and an app whose code on the workstation is not what runs in
production cannot be, without shipping that code. `sitesolide refresh`
writes the units alone, from the manifest the last deployment left on the
machine, over the owner's SSH, from any folder:

```console
$ sitesolide refresh --all --dry-run
-> refresh of deploy@203.0.113.10, zone example.com: every project's units, generated again from the manifest the server carries; no code is sent; dry run, nothing is changed
-> blog, static: no unit to refresh
-> notes, service
   unchanged  /etc/systemd/system/notes.service
-> shop, 2 services
   to write   /etc/systemd/system/shop.service, written by an earlier release
   unchanged  /etc/systemd/system/shop.api.service
...
-> would be refreshed: shop
   already current: notes
   static, no unit to refresh: blog

$ sitesolide refresh --all
```

Run it after an upgrade whose notes say the generated units changed, to give
every app the new protections without redeploying its code; `refresh <slug>`
does one project.

Each project's manifest is read on the machine,
`/srv/sites/<slug>/sitesolide.json`, and validated as deploy validates one; one
that does not read, or that this release refuses, refuses its project, saying
why, and nothing is changed for it. Its units are generated as deploy
generates them, the zone and the contact from the configuration, and each
one is decided as deploy decides it without `--force`: a current unit is left
alone, a missing one or one the release before wrote is written, root's,
0644, and one edited by hand, or left by an older release, which reads the
same, is kept and reported, never replaced: `refresh`
has no `--force`, and `sitesolide deploy --force` in the project's folder is
what switches such a unit. A main unit edited by hand, in a project of
several services, keeps all of them, as deploy refuses that case. No unit is
ever removed, a service no longer declared included.

Before any unit is written, the project's store's folders are laid, as
deploy lays them: every unit of an app
loads `files/`, which must exist. `refresh <slug>` is also what lays that
folder again when it was deleted by hand, which fails every start with
243/CREDENTIALS. After the restart, the runtime secrets the store lacks are
named, as a warning; nothing is asked.

When a unit is to be written, the project takes the Caddy lock, the one
deploy holds from its first deposit to the end of its restart, and reads its
manifest and units again under it: a deployment or the dashboard that changed
them meanwhile stops the run there, nothing written. Then `daemon-reload`,
and the project's services restarted and checked exactly as deploy does it:
every unit but a scheduled service, which its timer starts; each active; the
site over HTTPS; every service that runs for good still active ten seconds
later, never restarted by systemd meanwhile. A project with nothing to write
takes no lock and restarts nothing, and a second run right after the first
changes nothing on the machine. A static project has nothing to refresh.

`--all` takes the projects one at a time, in the order of their names. A
project it refuses, its manifest refused, a store it cannot lay or that is not root's folder, a unit that is not the
platform's, is warned about and skipped, nothing changed for it, and the run
goes on. It stops at the first project whose restart or check fails: one
site down at most, its
units written and its services restarted under them, the projects after it
left as they are. The refusal names the project, what was written for it, what
the run did before it and what it never reached. A service that held under
its earlier unit and falls under the new one hit one of its protections: its
journal, `sitesolide logs` in its folder, says which. The run ends with a
summary: refreshed, already current, kept (edited by hand), refused, static.
`--dry-run` reads the manifests and the units, and prints for each project the
units it would write, with their text, and touches nothing.

With `--json`, the `result` carries `dryRun`, `all`, `projects` (each `slug`,
`state`: `refreshed`, `outdated` in a dry run, `current`, `kept`, `refused` or
`static`; `write`, the units written or that a dry run would write;
`current`; `kept`; `reasons`, why it was refused; `url` and `status`, what
the site answered), and the slugs by state: `refreshed`, `outdated`,
`current`, `kept`, `refused`, `static`. It is the owner's command, like
`upgrade`: refused with a token (`needs-ssh`).

## Secrets

A project's secrets are names in its `sitesolide.json` and values on the
server, in the project's store; [secrets.md](secrets.md) says who may read
each kind back. `sitesolide secrets`, in the project's folder, lists and
changes them, over the owner's SSH or with a token minted with *Manage
secrets*, the same commands and the same answers either way:

```text
sitesolide secrets                                   this folder's project's secrets: names, sources, states, never a value
sitesolide secrets set <NAME> [--restart]            its value typed at a prompt that does not echo it
sitesolide secrets set <NAME> --stdin                its value from standard input, one trailing line break dropped
sitesolide secrets generate <NAME> [--restart]       a random value drawn on the server, never shown
   --format hex|base64url --bytes <16-64> --replace
sitesolide secrets remove <NAME>... [--restart]      take variables out of the store
sitesolide secrets set-file <NAME> [--restart] < path   a file read whole, 64 KiB at most
sitesolide secrets remove-file <NAME> [--restart]
```

```console
$ sitesolide secrets
-> secrets of shop, over SSH, as the owner
   ADMIN_TOKEN             set
   STRIPE_SECRET_KEY       set
   STRIPE_WEBHOOK_SECRET   missing: sitesolide secrets set STRIPE_WEBHOOK_SECRET
   files, read at $CREDENTIALS_DIRECTORY/files_<name>: gcp.json set (2318 bytes), tls.key missing (sitesolide secrets set-file tls.key < tls.key)
   build, kept by whoever deploys: CMS_TOKEN
   public, from sitesolide.json's env: NODE_ENV, VITE_STRIPE_KEY, PUBLIC_URL
   restart pending: sitesolide secrets ... --restart, or the dashboard's Restart service
   a value is never shown here
```

The listing names every variable the store holds (`set`), the declared names
that have none, the files with the path the service reads them at, the
build's names, which stay with whoever deploys, and the names of the
manifest's `env`. A file's size is the
owner's alone: with a token, `gcp.json set`. No command prints a value:
over SSH, the owner's commands go to the steward through its root socket,
whose routes return none. With `--json`, the listing's `result` carries
`command`, `slug` and `store`, the store as the steward lists it; a change's
carries `command`, `action`, `slug`, `created`, `set`, `generated`,
`removed`, `absent`, `files` and `restart`. A restart's verdict carries
`reason` when the steward can say why the service did not come back, a
service that could not load its secret files (exit status 243).

**The value never comes from the command line**, where the shell's history
and the process list would keep it: `set` asks for it at a prompt that does
not echo it, or reads all of standard input with `--stdin`, one trailing line
break dropped. `--stdin` reads a pipe: when standard input is the terminal,
where the value would show as it is typed, it is refused, and leaving it out
gives the prompt. At the prompt, Backspace, Ctrl-U and Ctrl-W edit the value,
Enter ends it and Ctrl-C abandons it; an arrow key, Tab or any other control
key is refused, and so is a paste of several lines, whose rest is read and
dropped rather than left for the shell to run. Under `--json` nothing
prompts, so `set` needs `--stdin`. Over SSH, the value travels in the body
the steward reads on standard input, never as an argument.

What the machine would refuse is refused before a request leaves, and the
refusal never quotes what was typed: `NAME=value`, or anything after the
name; a name that looks like a value, over 64 characters or starting as a
service's key does (`sk_`, `ghp_`, `xox`, `AKIA`, `sst_` and the like), with a
reminder that the shell's history now holds it; a value on several lines,
with a null byte, not valid Unicode, or over 8 KiB, which belongs in a file,
`set-file`; a value with a Unicode noncharacter, U+FDD0 to U+FDEF or the last
two code points of a plane, for which systemd would read none of the store's
variables. An empty value is refused too: an unset variable piped by mistake
would empty the secret in service; `remove` takes a name out.

`generate` draws the value on the server, hex of 32 bytes by default, and
never returns it: a key the project checks itself, a session secret, a
database password before its first use, never a provider's key. A name
already set is refused without `--replace`. `set-file` reads standard input
as bytes, from a pipe or a redirect, never the terminal. `--restart` restarts
the project's service once the change is written, and says whether it holds.

The dashboard and the portal keep their password hashes in their own files,
and have no store: for them, `sitesolide secrets` points to the dashboard's
*Secrets* section.

## Access to a project

Who may open a project's site is its general access, Public, Restricted or
Anyone with the code, its guests and its agent keys. Guests are people given
**password access** by the owner, who open the site and nothing more, no
dashboard and no token; agent keys are for scripts and AI agents, below. The
steward keeps the list. `sitesolide share`, in the project's folder, reads it
and changes it; the dashboard's *Access* section is the other way.
[access.md](access.md#who-may-open-a-site) says who opens what.

```console
$ sitesolide share
-> access to notes, https://notes.example.com/, over SSH, as the owner
   general access: Restricted: visitors are asked to sign in.
   guests:
     client@example.org  password access until 2026-11-07 09:00 UTC
   The owner also opens it.

$ sitesolide share dana@example.net --expires 30d
-> access to notes, https://notes.example.com/, over SSH, as the owner
-> dana@example.net: password access until 2026-12-07 09:00 UTC on notes
   password for dana@example.net: Xith-G4r4-nRJs-uDMV
   shown once: send it to them yourself, with https://notes.example.com/; the machine keeps only its hash
   ...

$ sitesolide share --remove client@example.org
-> access to notes, https://notes.example.com/, over SSH, as the owner
-> client@example.org no longer has access to notes: refused from their next request
   ...
```

With no argument it shows the project's general access and its guests, each
with the expiry of their password access. A guest, named by a short name (`alice`) or an email, is given password access:
the machine draws a password, which the command prints once and keeps only as
a hash, and the access lasts what `--expires` says, 7 days by default. Someone
who already has it is left as they are: remove them first to draw a new
password. `--remove` takes access away, from the guest's next request; a guest
of before, listed under a name with spaces or capitals, is removed by that name.
Several guests are handled one by one: a refusal stops before the next, and
says who was already done.

**Agent keys.** `--agent <name>...` draws an **agent key** for each name, for
a script or an AI agent that calls the site without a browser. It sends the
key in the `Sitesolide-Key` header of every request, and the site reads
`X-Sitesolide-Role: agent` and `X-Sitesolide-Agent: <name>`. A name is 1 to 40
letters, digits, dots, dashes and underscores, starting with a letter or a
digit, and keeps its case. The key is printed once, the machine keeps only its
SHA-256, and it lasts what `--expires` says, 7 days by default. A name that
already has a key gets a new one, and the old key stops at once: this is the
way out of a lost key. A project takes 20 agent keys at most. Like guests,
agent keys only matter while the site is Restricted.

`--remove <name>` is about guests alone; `--remove --agent <name>` takes an
agent key away.

The key is printed once, on a line of its own, and never inside a command:
give it to the agent as the environment variable `SITESOLIDE_KEY`, which the
example the command prints reads. A restricted site whose block was
deployed before agent keys refuses every key: the command warns of it after
giving one, and `sitesolide deploy` fixes it.

```console
$ sitesolide share --agent claude --expires 30d
-> access to notes, https://notes.example.com/, over SSH, as the owner
-> claude: agent key until 2026-12-07 09:00 UTC on notes
   key for claude: sak_...
   shown once, the machine keeps only its hash: give it to your agent as the environment variable SITESOLIDE_KEY
   curl -H "Sitesolide-Key: $SITESOLIDE_KEY" https://notes.example.com/
   ...

$ sitesolide share --remove --agent claude
-> access to notes, https://notes.example.com/, over SSH, as the owner
-> the agent key claude no longer opens notes: refused from its next request
   ...
```

Nothing is sent to anyone: the owner sends the password. General access is
never changed here: it is the dashboard's *Access* section, or
`sitesolide lock` and `unlock` for the code. A whole domain, `@acme.com`, is
refused, and so are `--role`, `--domain`, `--only-admins` and `--api`, with a
pointer.

With `--json`, the `result` carries `slug`, `url`, `general` (`public`,
`restricted`, `code`, or null for a project not deployed), `entries` (each
`who`, `by`, `createdAt`, `updatedAt`, `expiresAt`, `expired`), `agents`
(each `name`, `by`, `createdAt`, `expiresAt`, `expired`), `changed`, and
after a change `changes`, each `{ who, change }`, `change` being `add`, `none`
or `remove`, with `password` for password access just given. An agent key's
change carries `agent: true`, `who` its name, `change` `add`, `replace` or
`remove`, and `key` for a key just drawn:

```console
$ sitesolide share dana@example.net --json
...
{"type":"result","ok":true,"command":"share","slug":"notes","url":"https://notes.example.com/","general":"restricted","entries":[...,{"who":"dana@example.net","by":"owner","createdAt":1791450000000,"updatedAt":1791450000000,"expiresAt":1792054800000,"expired":false}],"changed":true,"changes":[{"who":"dana@example.net","change":"add","password":"Xith-G4r4-nRJs-uDMV"}]}
```

`share` runs over the owner's SSH alone: root on the machine asks the steward
on its owner socket, `/run/sitesolide-steward-owner/owner.sock`, which only
root opens, the body on standard input so that no address goes through a
shell. The steward judges the change, writes its registry and the portal's
projection, and records it in its journal under `owner`. Root is the owner: no
unlock is asked. It touches nothing else, Caddy least of all. With a token,
the command is refused (`needs-ssh`): a token never gives anyone access. While
the portal on the machine cannot read the registry's projection, the command
warns of it: nothing given opens a restricted site until it can.

## Passkeys

The owner signs in to the dashboard, unlocks it, and enters a protected site
as the owner with a passkey. The first one, and one after every passkey is
lost, is registered through a link that only root mints:

```console
$ sitesolide passkey link
-> a link that registers a passkey for the owner of https://dashboard.example.com, over SSH, as the owner
   https://dashboard.example.com/#passkey=...
   valid until 2026-11-15 10:15 UTC, once; a new link replaces this one
   open it in your own browser alone: whoever opens it first signs in as the owner

$ sitesolide passkey
-> passkeys of the owner of https://dashboard.example.com, over SSH, as the owner
   Laptop  added 2026-11-15 10:02 UTC, last used 2026-11-15 10:02 UTC  id 3q2-7w...
   only one: register a second on another device, or losing it leaves this command as the way back in
```

The link lives fifteen minutes and works once; the secret is in the
fragment, which the browser never sends. Opening it registers a passkey and
signs in. Register the second one from the dashboard's *Server* page, on
another device or a security key.

Once a passkey exists, the dashboard's password neither signs in nor
unlocks. `sitesolide passkey remove <id>` removes one, the last one
included, which the dashboard refuses: with none left, the password signs in
again. That is the break-glass when a link cannot be used.

With `--json`, `link`'s `result` carries `url` and `expiresAt`; the listing
and `remove`, `passkeys` (each `id`, `name`, `createdAt`, `lastUsedAt`),
`readable` and `changed`. Root on the machine asks the steward on its owner
socket, which journals the link and every change under `owner`. With a
token, the command is refused before anything is sent. See
[access.md](access.md#the-owners-passkeys) and
[dashboard/README.md](../dashboard/README.md#passkeys).

## The preview code

A site's general access is Public, Restricted or Anyone with the code, chosen
from its *Access* section in the dashboard, by its Admin or the owner. From
the project's folder, over the owner's SSH, the code is set, replaced and
dropped too:

```bash
sitesolide lock              # Anyone with the code, and the code; on a site that has one, the one in force
sitesolide lock --new-code   # a new code: the link already sent stops opening the site
sitesolide unlock            # Public again
sitesolide lock --status     # what the machine wants, installs and serves, without touching
```

`lock` and `unlock` take the same path as the dashboard, and no other: root on
the machine asks the steward on its owner socket, which launches the
gatekeeper. The gatekeeper draws the code on the machine, ten characters
without O, I, 0 or 1, writes the manifest, the codes file and the locks'
fragment in one transaction, a restricted site losing its portal in the same
one, validates, reloads Caddy with systemctl, checks over HTTPS that the door
page answers without the code and the site with it, a replaced code no longer
opening it, and puts everything back at the slightest failure. The command
prints the code and the link that carries it, once, and the local
`sitesolide.json` then says what the machine does, to commit. The steward
records the change under `owner`, never the code. A site that serves its own
domain closes there too, and the gatekeeper checks both addresses; the link
then leads to the domain, where its visitors go.

```console
$ sitesolide lock
-> general access of notes: Anyone with the code, through the steward and the gatekeeper
   code set: validated, reloaded, notes.example.com answers the door page's 401 and opens with its code, 13 other site(s) still answer

   notes opens with its code.

   Code   : K7M2PQ4RTX
   Link   : https://notes.example.com/?key=K7M2PQ4RTX
```

With `--json`, the `result` carries `slug`, `access` (`code` or `public`),
`code` and `url` (null once Public), and `manifestWritten`.

## A folder without a manifest

`sitesolide detect` reads the folder and prints the manifest it implies: a Go
module, a FastAPI or Flask app, a package.json app or generated site, a folder
of files. It reads no machine and needs no configuration. `--write` writes the
manifest, never over an existing one.

`sitesolide deploy` in such a folder prints the same manifest and stops; `--yes`
writes it and deploys, unless the machine already serves a project of that
name. An app whose manifest declares no `port` gets a free one from `deploy`,
written back into `sitesolide.json` to be committed. See
[agents.md](agents.md#zero-configuration) for what is recognised, and what is
never decided for you: secrets and the network.

## For agents

`--json` prints one JSON event per line on standard output, nothing else, and
ends with a `result` or an `error` carrying a `hint`. An agent runs the
commands themselves: `detect`, `deploy`, `status`, `logs`, `share`,
`lock --status`, `secrets` and `secrets generate`, a value drawn on the
server, never one set from the conversation; `setup`, `upgrade` and
`refresh`, which change the machine itself or every app on it, only when the
user asked. See [agents.md](agents.md).

## Deploying with a token

Every deployment goes through a token the owner minted: the owner's own,
or one scoped to some projects, for an agent or a CI. An installation with
no `server`, but a dashboard's address or a token, never touches SSH; one
with a server uses the token for `deploy`, and SSH for the owner's other
commands. See [access.md](access.md).

The owner's own token covers every project the server carries but the
platform's (`scope.all`): it creates any project, opens a site to the
public, declares a domain and `"network": "outbound"`, sets secrets, keeps a
`lock` key, is bounded by no token cap, deploys under a name a removed
project left, and alone carries `--force` and `--adopt`. It is minted on the
dashboard's Tokens page, under the unlock: *New token*, *Every project, as
you*. Keep it in a password manager, and name its 1Password reference under
`token` in the installation's entry of `config.json`, or export
`SITESOLIDE_TOKEN`; then `sitesolide login` checks it. `setup` ends by saying
so.

```text
sitesolide login                                  check the token against the dashboard, write nothing
sitesolide deploy                                 build here, upload, follow the machine's log
   --dry-run                                      the machine judges and plans it: units, block, ports; nothing changed
   --build                                        in a dry run, build all the same
   --yes [--slug <name>]                          a folder without sitesolide.json: deploy the inferred one, written here
   --force                                        replace a unit or a block edited by hand (the owner's token for every project)
   --adopt                                        take the name back from the token that holds it first (same)
sitesolide status                                 the projects this token may deploy
sitesolide logs [--follow]                        the journal of this folder's project
   --lines <n>                                    how many lines back, 50 by default, 500 at most
sitesolide secrets                                this folder's project's secrets: names, sources, states, never a value
sitesolide secrets set <NAME>                     set a variable in the project's store, typed at a prompt that does not echo it
   --stdin                                        the value from standard input, one trailing line break dropped
sitesolide secrets generate <NAME>                a random value drawn on the server, never shown
   --format hex|base64url --bytes <16-64>         hex and 32 bytes by default
   --replace                                      draw a new one over a value already set
sitesolide secrets remove <NAME>...               take variables out of the store
sitesolide secrets set-file <NAME> < path         a file read whole, 64 KiB at most, read at $CREDENTIALS_DIRECTORY/files_<NAME>
sitesolide secrets remove-file <NAME>             take a file out of the store
   --restart                                      with any change: then restart the service, and say whether it holds
sitesolide restart                                restart this folder's project's service, and say whether it holds

--json, on every one of them: one JSON event per line, see docs/agents.md
a secret's value never goes on the command line: with --json, secrets set needs --stdin
--on <zone>, on every one of them: the installation of config.json it aims at, or SITESOLIDE_ON
the token is the installation's 1Password reference, token: op://..., resolved by the op CLI when needed
SITESOLIDE_API and SITESOLIDE_TOKEN, both in the environment, win over the configuration.
```

`login` writes nothing: it resolves the installation's token, from its
1Password reference or `SITESOLIDE_TOKEN`, asks the dashboard whose it is,
and says so, the projects it reaches and what it may do. Every command
through the API reads the token the same way, at the moment it needs it.
`SITESOLIDE_API` and `SITESOLIDE_TOKEN` in the environment win over the
configuration, for an agent's sandbox, the two together: the token a
reference gives goes to its own installation's address and to no other, and a
`SITESOLIDE_API` naming another is refused, `unauthenticated`.
A token is the owner's, minted on the Tokens page,
and never gives anyone access: `share` with a token is refused, see
[access.md](access.md#giving-access-to-what-you-deployed).

`deploy` asks the machine for its plan first, `POST /api/v1/deployments/plan`,
which judges the manifest as the deployment would and writes nothing: a
refusal arrives before the build. It writes back into `sitesolide.json` what
the machine keeps of the project, general access set from the dashboard
(`portal`, `lock`) and the former names a rename left, then sends the
manifest, builds, sends a gzip-compressed tar holding `app/` and `public/`,
100 MiB at most, and follows the machine's log until the end; it exits
non-zero when the deployment fails. A manifest with
[`storage`](manifest.md#storage) sends only the new and changed files of
that folder, in several deployments when one archive cannot hold them. A manifest with a `start` and no `port` gets one chosen on
the machine, written back after `start` once the deployment succeeded, to be
committed. The result's `status` is what the project's address answers this
workstation, a GET with no credential; the machine has already verified it
from its own side, and judged the answer.

`--dry-run` stops at the plan: the systemd units and the Caddy block the
installer would lay, generated from the manifest the machine would keep with
its ports chosen and its door, shown as files; the ports; what the store
lacks, said and never asked for; the archive measured; the files of a
`storage` folder that would leave, and in how many deployments. It builds nothing
unless `--build`, and sends nothing but the manifest. `--yes` in a folder
without `sitesolide.json` deploys the inferred manifest and writes it, unless
the server already carries a project of that name. `--force` replaces a unit
or a block edited by hand on the machine: the owner's token for every project
alone.

`secrets` lists the project in the folder's secret names, where each value
comes from, what is missing and whether a restart is pending, and never a
value: no route reads one back. `set`, `generate` and `remove` change any
name of the project's store, `set-file` and `remove-file` its files; the
first write makes the store when it does not exist yet. All of them, the
listing included, need a token minted with *Manage secrets*. They take the values exactly as over SSH, see
[Secrets](#secrets): never on the command line, at a prompt that does not
echo them or from a pipe with `--stdin`, which `--json` requires.

When the connection drops once a change has left, the run says it may have
been written, rather than that the dashboard is unreachable: `sitesolide
secrets` shows the names, and the same command run again makes the same
change once more, harmlessly.

```bash
sitesolide secrets                              # names, sources, what is missing
sitesolide secrets set API_KEY                  # typed at the prompt, no echo
sitesolide secrets generate SESSION_SECRET --restart
sitesolide secrets remove OLD_KEY OLD_URL
sitesolide restart
```

`--restart` restarts the service once the change is written. `restart`, which
any token that deploys the project may run, restarts its service and watches
it for eight seconds: it exits non-zero unless the service holds. Over the
owner's SSH, `restart` points to *Restart service*, in a project's
*Overview*. See [access.md](access.md#secrets-with-a-token).

Any other option is refused before a request leaves, rather than passed
over. `--json` prints the same events as over SSH, and one final `result` or
`error`.

The other commands need the owner's SSH access. With a token, `lock`,
`unlock`, `domain`, `remove`, `run`, `share`, `passkey`, `refresh` and
`backups` are refused `needs-ssh`, and `rename`, `disable` and `enable` as
unknown with a token; `setup` and `upgrade` run over SSH alone. The
owner, whose configuration has a `server`, keeps SSH for those; `--api` makes
`deploy`, `status`, `logs`, `secrets` and `restart` go through the dashboard
instead, to see what a token's holder sees.

Without the CLI, [deploy.sh](../deploy.sh) makes the same deployment with
bash and curl: `--dry-run`, `--force`, `--archive <file>`, `--status` and
`--logs [--lines n]`. It refuses a manifest that declares `storage`. See
[access.md](access.md).

`sitesolide backups` lists the snapshots the machine keeps of the project's
data folder, on the server and in the bucket, with the size of each and what
it added to the repository when it was taken, and its last run. It reads and
changes nothing: a restore is made from the dashboard's *Backups* section, which
saves the current data first. See
[dashboard/src/backup/README.md](../dashboard/src/backup/README.md).
