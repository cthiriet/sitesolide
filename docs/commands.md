# Commands

Run a command from the folder of the project, the one that holds its
`sitesolide.json`. These commands run from any folder: `setup`, `upgrade`,
`restore`, `refresh`, `init`, `status`, `login`, `passkey`, `help` and `--version`.
`detect` and `deploy --yes` also run in a folder that has no `sitesolide.json`
yet.

`sitesolide deploy` builds on your workstation, then uploads to
`https://dashboard.<zone>` with a token. No deployment of a project goes over
SSH, the owner's included. The owner's SSH access is for `setup`, `upgrade`,
`restore`, `refresh` and the commands that act on the machine. If you have no token, see
[Deploying with a token](#deploying-with-a-token).

This is what `sitesolide --help` prints. `share`, `passkey` and `secrets` have
their own `--help`.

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
sitesolide restore <user@host>  put a lost server back on a new one, from the bucket: sites, data, secrets, access; resumable
   --dry-run                    read the bucket and show what would come back, no machine needed
   --at <date>                  as it was then, UTC: 2026-12-20 or 2026-12-20T14:00
   --data-only                  the projects' data alone, on the configured server, whose code and secrets stay
   --yes                        do not ask to confirm
   --zone, --user, --ssh-from, --tailscale and the like go to setup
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

The CLI refuses an option that a command does not take, with a token and over
SSH. It sends nothing and changes nothing.

- `setup` installs a machine, see [setup.md](setup.md).
- `upgrade` brings the installed components to this release, see
  [Upgrading the machine](#upgrading-the-machine).
- `restore` puts a lost server back on a new one, from the offsite copy, see
  [Rebuild a lost server](backups.md#rebuild-a-lost-server).
- `refresh` gives new units to the apps, without their code, see
  [Refreshing the apps' units](#refreshing-the-apps-units).

**`deploy`** first looks for the build secrets, `secrets.build`, in your
environment, then in the vault of the workstation. It stops before it sends
anything in these cases:

- a build secret is missing;
- `publicDir` is a link to a folder outside the repository, and the manifest is
  not in your sites repository;
- a public file is a link.

The message names the secret, the file or the link. See
[manifest.md](manifest.md#secrets).

A missing runtime secret does not stop a deployment. In a terminal, `deploy`
asks for each missing name: set it, generate it on the server, or leave it
unset. For a missing file, it gives the `set-file` command. With `--json` or
without a terminal, it only warns. The `result` lists the missing names in
`missingSecrets`, and the source of each build secret in `buildSecrets`. See
[secrets.md](secrets.md#deploy-never-waits-on-a-runtime-secret).

**`deploy --adopt`** takes back a name that another token holds. A token holds a
name when it created the project, deployed it, or wrote its secrets first. The
machine then refuses a deployment by any other token with `out-of-scope`.

The owner's token for every project deploys a project on the machine without
`--adopt` when the token that holds it is another token for every project, or is
revoked or expired. The secrets stay in place. It needs `--adopt` when that token
is live and has chosen projects, because that token could deploy code that reads
the owner's secrets. As an alternative, revoke that token.

`--adopt` needs the owner's token for every project. It removes the hold, keeps the old secrets as previous versions, asks for the secrets of
the manifest, then deploys. With `--dry-run`, it only says what it would do.

**`deploy --dry-run --compare`** is for the folder of the dashboard or the
portal. `upgrade` uses it. It runs the build, then lists what a deployment would
change on the server: files, manifest, missing units, Caddy block. It changes
nothing. It reports a unit edited on the machine, and refuses an edited block.

**`remove`** stops the units, then deletes the project with its secrets and
their previous versions. The backup snapshots stay. While they exist, the
machine refuses the name to a token that creates projects, with `reserved`. The
owner's token for every project can deploy it. To delete the snapshots, see
[dashboard/src/backup/README.md](../dashboard/src/backup/README.md#a-name-a-removed-project-left-behind).

**`run`** reads `~/.config/sitesolide/secrets/<zone>/<slug>.env` on your
workstation, and starts the command with these variables in its environment. It
uses no shell. If it cannot read a line, it stops and gives the number of the
line, never its content. See
[secrets.md](secrets.md#what-your-workstation-keeps).

**`logs`** shows every service of the project in order of time, with the runs of
the scheduled services. Each line names its unit, `<slug>.<name>.service`. Look
here when a service stops after a deployment. `--lines` takes 1 to 1000 over
SSH, and 1 to 500 with a token.

**`status`** shows one line for each unit of a project. See
[manifest.md](manifest.md#services) for the kinds of service.

- The memory does not include the file cache that the kernel can free. The peak
  includes it, so a peak near the limit alone is not a problem.
- A scheduled service shows its schedule, its last run with the result, and its
  next run. `waiting` is its normal state. `failed` means that the last run
  failed. `inactive` means that its timer is off, and nothing starts it.
- If every service of a project is scheduled, its main unit is `active` and uses
  no memory. It runs nothing.

**`backups`** lists the snapshots of the project's data, on the server and in
the bucket, with their sizes and the last run. It changes nothing. To restore a
snapshot of one project, use the *Backups* section of the dashboard, which saves
the current data first. See [backups.md](backups.md).

## The configuration, and several installations

`~/.config/sitesolide/config.json` describes each installation that this
workstation controls, under its zone. `sitesolide init` and `sitesolide setup`
write it:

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

The key of an entry is its zone. Do not write a different `zone` in the entry:
the CLI refuses it. The settings of an entry are `server`, `email`, `contact`,
`vault`, `sites`, `api`, `acme`, `sshFrom`, `sshInterface`, `tailscale`,
`tailnetOnly` and `token`. If `api` is absent, it is
`https://dashboard.<zone>`.

**Name the installation.** Add `--on <zone>` anywhere on the line of a command,
or set `SITESOLIDE_ON=<zone>`. The option wins over the variable.

- With one installation in the file, you need neither.
- With several, a command that names none stops and lists them. There is no
  default. The scripts of `bin/` do the same.
- `help`, `--version`, `detect` and `init --zone <zone>` need no name.
- `SITESOLIDE_SERVER`, `SITESOLIDE_ZONE`, `SITESOLIDE_EMAIL` and the similar
  variables win over the settings of the entry. They do not choose an entry.

**Add or change an entry.** Run `sitesolide setup <user@host> --zone <zone>` or
`sitesolide init --zone <zone>`. The other entries do not change. `setup`
refuses an entry that names another server or another account.

If you deploy with a token and have no SSH access, run
`sitesolide init --zone <zone> --token "op://<vault>/<item>/<field>"`. The entry
then has no `server`, and the commands that need SSH stop.

The CLI refuses a file with settings outside `installations`, the shape of
0.21.0 and earlier. Move each setting into the entry of its zone by hand, see
[upgrading.md](upgrading.md#several-installations-in-one-configuration-and-no-token-on-disk).

**The token is never in the file.** `token` holds its 1Password reference,
`op://<vault>/<item>/<field>`. The CLI refuses any other value. It reads the
token with `op read` when a command needs it, keeps it in memory, and never
prints it. `SITESOLIDE_TOKEN` wins over the reference. The CLI sends the token
of a reference only to the `api` of its installation. If `SITESOLIDE_API` names
another address, you must also set `SITESOLIDE_TOKEN`.

**The vault** is the folder of the secrets on your workstation,
`~/.config/sitesolide/secrets/<zone>/`. `vault` or `SITESOLIDE_VAULT` names
another folder.

`SITESOLIDE_CONFIG_DIR`, or `setup --config-dir`, moves the whole folder,
configuration and vault. Do not use it for a second installation: add an entry.

## Renaming a project

```bash
sitesolide rename cybersolide
```

The slug is the only name of a project: its address `<slug>.<zone>`, its folder,
its account and its units. `rename` changes all of them on the machine. *Rename*
in the project's Overview does the same.

- `rename` waits for a backup or a restore in progress, two minutes at most.
  After that, it refuses and changes nothing. `disable`, `enable` and the
  deletion do the same.
- The services stop for a few seconds. Then the CLI checks every site.
- The data, the secrets, the guests, the tokens and the project's own domain do
  not change.
- If a step fails, everything goes back to the old name.

The old address stops. `rename` writes the new `slug` in `sitesolide.json`, and
the old one in `formerSlugs`. Commit the change.

In another checkout that still has the old name, `sitesolide deploy` finds the
project, corrects `sitesolide.json` and deploys. A deployment with a token
through another client is refused, with the name to write. No other project can
take a former name. The project itself can take it back.

**Limits:**

- The snapshots taken before stay under the old name. The next backup starts the
  new one.
- The old lines of the journal keep the old name.
- `rename` refuses a site that opens with a code. Choose Public or Restricted,
  rename the project, then choose Anyone with the code again. This gives a new
  code.
- The dashboard, the portal and `api` keep their names.

## Turning a project off, and deleting it

```bash
sitesolide disable
sitesolide enable
```

**`disable`** stops the services, and they stay stopped at boot. Every address of
the project answers a 503 that says it is turned off. The project keeps its code,
data, secrets, guests and tokens. Until you turn it on again:

- you cannot deploy it, rename it, restart it, change its general access or
  switch its domain;
- its backups continue, but run no backup command. They copy the data as the
  stopped services left it;
- the monitor does not report it as down.

**`enable`** starts the services again, and the project answers as before. Both
are also in the "..." menu of its Overview.

**Delete project**, in the same menu, does what `sitesolide remove` does. You
type the slug to confirm. It deletes the services, the folder, the data, the
secrets, the account and the block. The guests lose their access, the token that
created the project loses it, and its domains stop. The backup snapshots stay.

The machine first reloads Caddy without the project and checks every other site.
If this fails, it deletes nothing. Before you delete a site that opens with a
code, choose Public or Restricted. Remove the folder from your repository
yourself.

## Upgrading the machine

`sitesolide upgrade` runs from any folder, over SSH, on the machine that the
configuration names:

```console
$ sitesolide upgrade --dry-run
-> upgrade of deploy@203.0.113.10, zone example.com, to the code of release v0.4.0, dry run: nothing is changed on the machine
up to date   Caddy's drop-in
up to date   backups
out of date  steward             differs: steward.js; would run bin/deploy-steward.sh
   dashboard/: compared with the server by sitesolide deploy --dry-run --compare, its build first
out of date  dashboard           differs: /srv/sites/dashboard/public: 18 entries to send or delete; would run sitesolide deploy in dashboard/
...
missing      installer           not installed: sitesolide setup installs it
```

`upgrade` compares each component with the files of this release, and deploys only
those that differ. It never installs a component that is missing: run
`sitesolide setup` again for that. If a component fails, `upgrade` stops there
and shows the cause. Run the same command again to continue.

[upgrading.md](upgrading.md) gives the full procedure, the list of the
components, and what each release asks.

## Refreshing the apps' units

The systemd unit of a project holds its protections, for example the ports that
it can listen on. `sitesolide upgrade` does not change the units of the projects.
After a release that changes them, run `refresh`. It writes the units again from
the manifest on the machine, over SSH, and sends no code:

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

Use `refresh <slug>` for one project, and `--all` for every project. `--dry-run`
prints the units that it would write, and changes nothing.

For each unit, `refresh` does one of these:

- It leaves a current unit as it is.
- It writes a missing unit, and replaces a unit that an earlier release
  generated.
- It keeps a unit that was edited by hand, and reports it. If this is the main
  unit of a project with several services, it keeps all of them. To replace them,
  run `sitesolide deploy --force` in the folder of the project.

It never removes a unit, even the unit of a service that the manifest no longer
declares.

`refresh` restarts only the projects whose units changed. It checks that each
service is still active after ten seconds, and that the site answers over HTTPS.
If a deployment changes the project at the same time, it stops and writes
nothing. It also names the runtime secrets that are missing.

It also creates the folders of the project's secrets again. If you deleted them,
each start fails with `243/CREDENTIALS`: run `sitesolide refresh <slug>`.

`--all` takes the projects one at a time, in the order of their names:

- It reports and skips a project that it refuses, for example because of its
  manifest. Nothing changes for that project.
- It stops at the first project whose restart or check fails. The message names
  the project, what was written, and the projects that it did not reach. Run
  `sitesolide logs` in the folder of that project. The cause is probably a new
  protection of the unit.

With `--json`, the `result` carries `dryRun`, `all`, `projects`, and the slugs by
state: `refreshed`, `outdated` (dry run), `current`, `kept`, `refused`, `static`.
Each entry of `projects` has `slug`, `state`, `write`, `current`, `kept`,
`reasons`, `url` and `status`. `write` is the units written, or the units that a
dry run would write.

## Secrets

A project's secrets have their names in `sitesolide.json` and their values on
the server. [secrets.md](secrets.md) says who can read each kind.
`sitesolide secrets` lists and changes them, in the folder of the project. It
works the same over SSH and with a token created with *Manage secrets*:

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

The list never shows a value. With a token, it does not show the size of a file.

**The value never goes on the command line**, because the shell's history would
keep it. `set` asks for it and does not show it. `set --stdin` reads it from a
pipe, never from the terminal, and removes one line break at the end. With
`--json`, `set` needs `--stdin`.

At the prompt, Enter ends the value and Ctrl-C cancels. Backspace, Ctrl-U and
Ctrl-W correct it. The CLI refuses every other control key, and a paste of
several lines.

The CLI refuses these before it sends anything, and never shows what you typed:

- `NAME=value`, or an argument after the name;
- a name longer than 64 characters, or one that starts as a key does (`sk_`,
  `ghp_`, `xox`, `AKIA`, `sst_`). If you typed a key, the shell's history now
  holds it;
- an empty value. Use `remove` to delete a name;
- a value with a line break, a null byte or invalid Unicode, or larger than
  8 KiB. Use `set-file` for it;
- a value with a Unicode noncharacter (U+FDD0 to U+FDEF, or the last two of a
  plane). systemd would then read no variable of the project.

**`generate`** creates a random value on the server and never shows it. The
default is 32 bytes in hex. Use it for a session secret, or for the password of
a database before its first use. Do not use it for a key that a provider gives.
If the name is already set, add `--replace`.

**`set-file`** reads standard input as bytes, from a pipe or a redirect.

**`--restart`** restarts the service after the change, and says whether it stays
active. Without it, the service keeps the old values until its next restart.

If the connection stops after the CLI sent a change, the message says that the
change may be done. Check with `sitesolide secrets`, or run the same command
again.

The dashboard and the portal have no store. Change their passwords in the
dashboard's *Secrets* section.

With `--json`, the list's `result` carries `command`, `slug` and `store`. The
`result` of a change carries `command`, `action`, `slug`, `created`, `set`,
`generated`, `removed`, `absent`, `files` and `restart`. If a service does not
start because of its secret files (exit status 243), the restart's verdict
carries `reason`.

## Access to a project

General access says who can open a site: Public, Restricted or Anyone with the
code. When a site is Restricted, the owner can also let these in:

- **guests**, people with **password access**. They open the site and nothing
  more;
- **agent keys**, for scripts and AI agents.

`sitesolide share`, in the folder of the project, lists and changes them. The
*Access* section of the dashboard does the same.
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

**Guests.** Name a guest with a short name (`alice`) or an email. The command
shows the password once, and the machine keeps only its hash. Send it yourself:
the CLI sends nothing to the guest. The access lasts 7 days, or what `--expires`
says.

- A guest who already has access does not change. To give a new password, remove
  the guest first.
- `--remove` takes effect at the guest's next request. For an old guest whose
  name has spaces or capitals, use the name in the list.
- With several guests, the command stops at the first refusal, and says which
  ones are done.

**Agent keys.** `--agent <name>...` creates a key for each name. The script sends
it in the `Sitesolide-Key` header of each request. The site reads
`X-Sitesolide-Role: agent` and `X-Sitesolide-Agent: <name>`.

- A name has 1 to 40 letters, digits, dots, dashes and underscores. It starts
  with a letter or a digit. Capitals count.
- The command shows the key once, on its own line. Give it to the agent as the
  environment variable `SITESOLIDE_KEY`.
- The key lasts 7 days, or what `--expires` says.
- A new key for the same name stops the old one at once. Do this when a key is
  lost.
- A project can have 20 agent keys.
- `--remove --agent <name>` removes a key. `--remove <name>` is for guests only.
- If the command warns that the block predates agent keys, run
  `sitesolide deploy`. Until then, the site refuses every key.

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

`share` does not change the general access. Use the dashboard, or
`sitesolide lock` and `unlock`. It refuses a whole domain (`@acme.com`), and the
options `--role`, `--domain`, `--only-admins` and `--api`.

`share` needs the owner's SSH access. With a token, it is refused with
`needs-ssh`: a token never gives access to anyone. If the portal cannot read the
list of accesses, the command warns you. The new accesses then open nothing
until the portal can read it.

With `--json`, the `result` carries:

- `slug`, `url`, `changed`, and `general`: `public`, `restricted`, `code`, or null
  for a project that is not deployed;
- `entries`, the guests: `who`, `by`, `createdAt`, `updatedAt`, `expiresAt`,
  `expired`;
- `agents`: `name`, `by`, `createdAt`, `expiresAt`, `expired`;
- after a change, `changes`: `who` and `change`, which is `add`, `none` or
  `remove`, with `password` for a new guest. For an agent key, `agent` is true,
  `change` is `add`, `replace` or `remove`, and `key` holds a new key.

```console
$ sitesolide share dana@example.net --json
...
{"type":"result","ok":true,"command":"share","slug":"notes","url":"https://notes.example.com/","general":"restricted","entries":[...,{"who":"dana@example.net","by":"owner","createdAt":1791450000000,"updatedAt":1791450000000,"expiresAt":1792054800000,"expired":false}],"changed":true,"changes":[{"who":"dana@example.net","change":"add","password":"Xith-G4r4-nRJs-uDMV"}]}
```

## Passkeys

The owner signs in to the dashboard, unlocks it and opens restricted sites with a
passkey. To register the first one, or a new one after you lost them all, create
a link over SSH:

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

The link works once, for fifteen minutes. Open it in your own browser: whoever
opens it first signs in as the owner. Then register a second passkey on another
device or a security key, from the dashboard's *Server* page.

After you register a passkey, the dashboard's password no longer signs in or
unlocks. `sitesolide passkey remove <id>` removes a passkey. If you remove the
last one, the password signs in again. Do this when you cannot use a link. The
dashboard itself refuses to remove the last one.

With `--json`, the `result` of `link` carries `url` and `expiresAt`. The `result`
of the list and of `remove` carries `passkeys` (each `id`, `name`, `createdAt`,
`lastUsedAt`), `readable` and `changed`.

With a token, the command is refused. See
[access.md](access.md#the-owners-passkeys) and
[dashboard/README.md](../dashboard/README.md#passkeys).

## The preview code

A site with the general access *Anyone with the code* asks each visitor for a
code. Set it in the *Access* section of the dashboard, or in the folder of the
project, over SSH:

```bash
sitesolide lock              # Anyone with the code, and the code; on a site that has one, the one in force
sitesolide lock --new-code   # a new code: the link already sent stops opening the site
sitesolide unlock            # Public again
sitesolide lock --status     # what the machine wants, installs and serves, without touching
```

`lock` sets the code on the machine and reloads Caddy. It then checks that the
site refuses a visitor without the code and opens with it. If a check fails,
everything goes back. The command prints the code and a link that carries it.
Commit the change to `sitesolide.json`.

The code has ten characters, without O, I, 0 or 1. If the site has its own domain,
the code protects the domain also, and the link leads to it. A restricted site is
no longer restricted after `lock`: the code alone opens it.

```console
$ sitesolide lock
-> general access of notes: Anyone with the code, through the steward and the gatekeeper
   code set: validated, reloaded, notes.example.com answers the door page's 401 and opens with its code, 13 other site(s) still answer

   notes opens with its code.

   Code   : K7M2PQ4RTX
   Link   : https://notes.example.com/?key=K7M2PQ4RTX
```

With `--json`, the `result` carries `slug`, `access` (`code` or `public`), `code`
and `url` (null when Public), and `manifestWritten`.

## A folder without a manifest

`sitesolide detect` reads the folder and prints the manifest that it implies: a Go
module, a FastAPI or Flask app, a package.json app or generated site, or a folder
of files. It needs no machine and no configuration. `--write` writes the manifest,
but never replaces one.

`sitesolide deploy` in such a folder prints the manifest and stops. `--yes`
writes it and deploys. It refuses if the machine already has a project with that
name. If an app declares no `port`, `deploy` chooses a free one and writes it in
`sitesolide.json`. Commit it.

`detect` never decides the secrets or the network, see
[agents.md](agents.md#zero-configuration).

## For agents

`--json` prints one JSON event per line on standard output, and nothing else. The
last event is a `result`, or an `error` with a `hint`.

An agent can run `detect`, `deploy`, `status`, `logs`, `share`, `lock --status`,
`secrets` and `secrets generate` itself. It must not set a secret value that comes
from the conversation. It runs `setup`, `upgrade` and `refresh` only when the user
asks, because they change the machine or every app. See [agents.md](agents.md).

## Deploying with a token

Every deployment needs a token that the owner created: the owner's own token, or a
token for some projects, for an agent or a CI. See [access.md](access.md).

**To create the owner's token**, open the dashboard's *Tokens* page, unlock it,
then choose *New token* and *Every project, as you*. Keep the token in 1Password.
Write its reference in the configuration, or export `SITESOLIDE_TOKEN`. Then check
it:

```bash
sitesolide init --zone <zone> --token "op://<vault>/<item>/<field>"
sitesolide login
```

**The owner's token** covers every project except the dashboard and the portal. It
can create a project, make a site public, set secrets, and deploy under the name
of a removed project. Its manifests can declare a domain, `lock` and
`"network": "outbound"`. No limit for tokens applies to it. Only this token takes `--force` and
`--adopt`.

This is what `sitesolide --help` prints when the installation has no `server`:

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

**`login`** says whose token it is, the projects that it covers and what it can
do. It writes nothing.

**In an agent's sandbox**, set `SITESOLIDE_API` and `SITESOLIDE_TOKEN` together.
They win over the configuration.

**`deploy`** works in this order:

1. It sends the manifest, and the machine judges it. A refusal arrives before the
   build.
2. It writes in `sitesolide.json` what changed on the machine: the general access
   (`portal`, `lock`) and the former names.
3. It builds, then sends an archive of `app/` and `public/`, 100 MiB at most. For
   a manifest with [`storage`](manifest.md#storage), it sends only the new and
   changed files, in several deployments if necessary.
4. It follows the log of the machine. It exits with an error if the deployment
   fails.

In the `result`, `status` is what the address of the project answers to your
workstation, without a credential.

**`deploy --dry-run`** shows the plan: the units, the Caddy block, the ports, the
missing secrets, the size of the archive, and the files of `storage` to send. It
sends only the manifest. It does not build, unless you add `--build`.

**`secrets`** needs a token created with *Manage secrets*, also to list. The
commands are the same as over SSH, see [Secrets](#secrets).

**`restart`** restarts the service, watches it for eight seconds, and exits with
an error if it does not stay active. Any token that can deploy the project can run
it. Over the owner's SSH, use *Restart service* in the project's *Overview*. See
[access.md](access.md#secrets-with-a-token).

**The other commands need the owner's SSH access.** With a token, the CLI refuses
`lock`, `unlock`, `domain`, `remove`, `rename`, `disable`, `enable`, `run`,
`share`, `passkey`, `refresh` and `backups` with `needs-ssh`. `setup` and
`upgrade` run over SSH alone. To give someone access to what you deployed, see
[access.md](access.md#giving-access-to-what-you-deployed).

If the configuration has a `server`, `--api` sends `deploy`, `status`, `logs`,
`secrets` and `restart` through the dashboard. You then see what the holder of a
token sees.

**Without the CLI**, call the API. See
[access.md](access.md#the-api-for-an-agent-without-the-cli).
