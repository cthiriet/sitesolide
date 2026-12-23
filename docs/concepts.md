# How it works

This page describes the parts of sitesolide, what each part may do, and the
limits between them.

## Three decisions

**One machine.** There is no staging environment and no automatic failover. A
failure of the machine stops every site. So each deployment checks what it
changed, and puts Caddy's previous configuration back if the new one fails. It
does not keep the previous version of a project's code: see
[what a deploy costs](#what-a-deploy-costs).

**The machine is the source of truth.** For a deployed project, the general
access and the values of the secrets are those on the machine. The repository
only names the secrets. The CLI reads the machine and does not contradict it.

**Nothing in the repository names a machine.** The machine's address, the zone
and the contact address have no default. The CLI stops until
`sitesolide init` sets them.

## A project is a folder

A project exists because `/srv/sites/<slug>` exists on the machine. There is no
database of projects. Caddy's wildcard block serves `<slug>.<zone>` from
`/srv/sites/<slug>/public`. A new project changes no shared configuration file.

- **A static site** has only its files. No process runs.
- **An app** also has a systemd unit and a Caddy block. `deploy` generates both
  from the manifest. They exist on the machine only.

Before it installs a block, the deployment validates it together with the
blocks of the other projects. It never changes the block of another project.

A project can have several services, each with its own unit. There are three
kinds:

- **A server** listens on its port, for Caddy or for the project's other
  services.
- **A worker** runs permanently and does not listen.
- **A scheduled service** runs at set times. Its timer,
  `<slug>.<name>.timer`, starts it.

The first server or worker has the main unit, `<slug>.service`. The others are
`<slug>.<name>.service` and follow the main unit when it starts, stops or
restarts. A restart also restarts the timers and a run in progress, but it does
not start a new run. If every service is scheduled, the main unit runs nothing.
It stays active and starts the timers.

A project with no public service and no `publicDir` serves no page. Its address
answers with one line of text. See [docs/manifest.md](manifest.md#services).

## Isolation

Each project has a system account, a directory under `/srv/sites/<slug>` and
systemd units that confine it:

- **Files.** The service sees only its own project under `/srv`. It cannot open
  `/etc/sitesolide`, where the secrets are.
- **Secrets.** systemd gives the service its secrets when it starts: variables
  in its environment, and files under `$CREDENTIALS_DIRECTORY`.
- **Processes.** The service does not see the processes of other accounts.
- **System calls.** The service can use the `@system-service` set of systemd.
  Any other call fails with `EPERM`.
- **Network.** The service reaches the loopback only, unless its manifest says
  otherwise. See [Egress](#egress). It cannot reach another project's
  services. See [the loopback rule](#the-loopback-rule).

The services of one project share its account, its data and its secrets.

If a program needs one more system call, the owner adds a file on the machine:
`/etc/systemd/system/<slug>.service.d/syscalls.conf`, with `[Service]` and
`SystemCallFilter=ptrace`, for example. A deployment does not change this file.

These limits do not stop a project from slowing down the others. When the
processor is busy, a worker or a scheduled service gets a fifth of a site's
share. It can have 512 processes and threads at most. `cpu` limits any service.

## Who may touch what

| Component | Runs as | May |
|---|---|---|
| Caddy | `caddy` | serve the sites, and ask the shared service whether a domain is allowed |
| A project's service | `site-<slug>` | read its own directory, write its own data directory, get its project's secrets from systemd at start |
| The shared service (`api/`) | its own account | answer `ask` for on-demand TLS; its `src/locks.ts` decides the preview locks that the gatekeeper writes |
| The dashboard | `site-dashboard` | read a snapshot file, send requests to the steward, ask the portal for its audit |
| The portal | `site-portal` | answer Caddy's `forward_auth` from the projection that the steward writes; sign in the owner and the guests, and check the agent keys |
| The steward | root | write `/etc/sitesolide` and the projects' stores; read a value back to the owner only; restart services; start the gatekeeper; keep the access registry and write its projection; judge the owner's session and each token |
| The portal relay | root, no capability, on demand | send the steward's connections to the portal's admin API, and to nothing else |
| The gatekeeper | root, one run at a time | change one project's general access: its manifest, its block, the preview locks; reload Caddy, check it, go back if it fails |
| The installer | root, one run at a time | deploy one project for a token; the project's own account reads the archive |
| The lifecycle run | root, one run at a time | turn one project off or on, or remove it, for the owner; go back if it fails |
| The rename | root, one run at a time | rename one project for the owner: its account, folders, store, units, block and domain table; go back if it fails |
| The collector | root, on a timer, four capabilities | read the machine, and write a snapshot file into the dashboard's data folder only |
| The monitor | `sitesolide-monitor`, on a timer | read what any account reads, request each site over HTTPS, send the heartbeat |
| The egress proxy | `sitesolide-egress` | let each project reach the hosts of its manifest, and give the dashboard its audit |
| The backup run | root, on a timer | list the projects, store the archives that their accounts give it, remove old snapshots, copy to the bucket |
| A backup copy or extraction | `site-<slug>`, one run at a time | read or write that project's data only, with no network |
| A service's backup command | `site-<slug>`, one run at a time | make a copy of its database server's folder, with its service's limits and the loopback only |
| A restore | root, one run at a time | replace one project's data folder, restart its services, put the data back if they fail |

**The dashboard does not read the machine.** Its unit hides `/srv`, and the
loopback rule stops it from reaching the other services. It shows a snapshot
file that the collector writes. So a compromised dashboard can leak only what
the page shows.

**Only the gatekeeper changes a site's general access.** The dashboard and
`sitesolide lock` both use it, through the steward. It has four unit templates:
`on` (Restricted), `off` (Public), `code` (Anyone with the code) and `renew` (a
new code). Each run can write only to the one site that its unit names, the
Caddy blocks and the preview locks.

**The steward decides who may open a site.** Each project has a general access:
Public, Restricted or Anyone with the code. It can also have guests and agents:

- **A guest** has a name or an email, a password and an expiry.
- **An agent** has a name, a key and an expiry.

The steward generates each password and key, and shows it once. It keeps them
in one registry that only root reads,
`/var/lib/sitesolide-steward/access.json`. After each change, it writes the
projection that the portal reads, `/etc/sitesolide-portal/access.json`. A
removal applies from the next request. Only the owner gives or removes access,
in the dashboard or over SSH. See [access.md](access.md#who-may-open-a-site).

**These actions in the dashboard need the owner's unlock:**

- write a secret;
- make a site Public, open it with a code, or renew the code;
- give password access or an agent key;
- restore data;
- create a token.

To unlock, the owner uses a passkey, or the dashboard's password if no passkey is
registered. The unlock lasts ten minutes, for that session only. To restrict a
site or to remove access does not need the unlock.

**Only the owner reads a secret back**, in the unlocked dashboard. The steward
never gives a value to a token, to the build or to a command over SSH.

**A token with *Manage secrets* writes without an unlock.** It can set,
generate and remove each variable and file of its projects' stores. It never reads a value back. In one hour, it has 120
changes, 30 restarts and 60 refused requests at most. The steward records them.

**Only the owner creates tokens**, for every project or for chosen projects.
The options of a token are to create projects, deploy public sites, declare a
domain, use outbound network, and manage secrets. A token never gives access to
a person. See [dashboard/README.md](../dashboard/README.md#tokens) and
[access.md](access.md#secrets-with-a-token).

**One lock protects Caddy**, `/run/sitesolide-gatekeeper/caddy.lock`. Every
component that reloads Caddy takes it first. So two changes cannot overwrite
each other.

## The loopback rule

An nftables rule reserves two things for Caddy and root:

- the ports of the services, 3000 to 3099 and 21000 to 29999;
- Caddy's admin API, on 2019, which asks for no password.

So no other program on the machine can send a request directly to a restricted
service. That is why the service can trust the headers that Caddy adds.

**The rule controls who connects, not who listens.** Without a second control,
a project could listen on another project's port and receive its visitors. So
each unit lets its service listen on its own port only, plus its
`publicPorts`. A worker, a scheduled service and a backup command listen on no
port. See [manifest.md](manifest.md#port).

One limit remains: another account can reach a program that listens on port 0.

**The second block, 21000 to 29999, is closed at first.** The owner opens it
when each unit on the machine refuses its ports. The monitor then reports a
unit that does not. See
[upgrading.md](upgrading.md#a-second-block-of-service-ports).
`SERVICE_PORT_RANGES` in `bin/cli/manifest.ts` defines the two blocks.

**Two exceptions reach the portal.** The dashboard reads the portal's audit.
The steward asks the portal whether it uses the current access projection,
through `sitesolide-portal-relay`. Neither can change access through the
portal.

**A project can reach its own ports** if it has several `services` or a backup
command. The rule has a set of `port . uid` pairs for this, in
`/etc/sitesolide-loopback-projects.nft`. `deploy` writes the set again from the
manifests on the machine.

## Egress

By default, a service reaches the loopback only, and has no DNS. The manifest
can change this:

- `"network": "outbound"` opens public addresses. It never opens the cloud's
  metadata service, link-local addresses, multicast or the private ranges.
- `privateNetworks` also opens private ranges. Only the owner can deploy it.
- `egress` opens only the hosts that it lists.

A manifest's `install` depends on the token. A token with outbound network
gives it public addresses. Any other token gives it the package registries
only.

A service with `egress` still reaches the loopback only. It calls the egress
proxy, at 127.0.0.1:3128, which decides from three facts:

- **who calls**: the kernel gives the account of the caller's socket, so the
  caller cannot lie;
- **what the project may reach**: the manifest on the machine, which the
  service cannot change;
- **where the host points**: the proxy refuses a host that points to the
  machine, to a private network or to the cloud's metadata service.

The proxy does not control what a project sends to a host on its list. See
[egress/README.md](../egress/README.md) for the threat model.

## Certificates

Caddy accepts TLS 1.3 only. Sites use the post-quantum key exchange
X25519MLKEM768, or X25519 if the client does not know it. The dashboard and the
portal accept X25519MLKEM768 only. See [SECURITY.md](../SECURITY.md).

**The zone** has one wildcard certificate, which every project under the zone
uses. Caddy gets it with a DNS-01 challenge, so it needs a token that can edit
the zone's DNS. The wildcard does not cover the bare domain.

**A custom domain**, and the bare domain, get their own certificate at the
first request, with an HTTP-01 or a TLS-ALPN-01 challenge. Ports 80 and 443
must both reach the machine.

**The domain table controls these certificates.** During the TLS handshake,
Caddy asks the shared service (`api/`) whether the domain is allowed. The
service accepts only a domain in the table. Without this control, anyone could
point a domain at the machine and use up your certificate limits. If the shared
service stops, no custom domain can get a new certificate.

**The table also controls what Caddy serves.** A domain that is not in the
table gets a 404, even if its certificate is still valid. An app's block
redirects the domain's `www` and aliases to the domain. The block for static
sites refuses an app's folder with a 404.

## Secrets

The manifest names each secret and never contains its value. The value is where
the people who may read it are:

| Who reads the value back | Where it is | In `sitesolide.json` | Who gets it |
|---|---|---|---|
| anyone, because it is in git | the manifest | `env`, the value itself | the build and every service |
| only the owner, in the unlocked dashboard | the project's store on the machine | a name under `secrets` | every service and backup command of the project, at start |
| the same | a file of the store | a name under `secrets.files` | every service and backup command, at `$CREDENTIALS_DIRECTORY/files_<name>` |
| whoever deploys | their environment, else `~/.config/sitesolide/secrets/<zone>/<slug>.env` on their workstation | a name under `secrets.build` | the build only |

**The store** is `/etc/sitesolide/projects/<slug>/`. Only root reads it. It can
exist before the project's first deployment. systemd reads it when a service
starts, so a new value applies at the next start.

**To set a value**, use the dashboard's *Secrets* section or
`sitesolide secrets`, over the owner's SSH or with a token that has *Manage
secrets*. `sitesolide secrets generate` makes a random value that nobody sees.
See [secrets.md](secrets.md).

**`deploy` does not stop if a runtime secret has no value.** At a terminal, it
asks for the value and sends it to the store. It never sends a value that it
found in a file or in your environment. It stops in two cases: a build secret
has no value, or the machine cannot prepare the project's store.

**A `PASSWORD_HASH` changes only with *Change password*.** Nobody can read it
back or restore it. The dashboard and the portal have no store. Their hashes
are in `/etc/sitesolide/dashboard.env` and `/etc/sitesolide/portal.env`. Only
the steward reads the first file, so the dashboard cannot read or change its
own hash. The steward checks each sign-in.

## Backups

The machine saves the data folder of each app every hour, in a restic
repository on its own disk. It keeps hourly snapshots for a day, daily ones for
a week and weekly ones for a month. The owner restores one project at a time,
in the dashboard's *Backups* section. A restore saves the current data first,
and puts it back if the service does not start.

On a server in service, the dashboard and the portal can be restored by hand
only. `sitesolide restore` puts back a whole lost server.

**The copy to a bucket is off until you configure it.** Without it, you lose
the snapshots if you lose the machine. You need a bucket, an access key and a
passphrase that you keep elsewhere. Without the passphrase, nobody can read the
copy. See [backups.md](backups.md#copy-snapshots-to-a-bucket).

**Root never opens a project's file.** The project's own account makes the copy
and the extraction, with no network. Root stores the result in a repository
that no project can read.

`"backup": false` leaves a project out. A database server, such as PostgreSQL,
needs a backup command: without it, the snapshot fails. See
[docs/manifest.md](manifest.md#a-services-backup-command) and
[dashboard/src/backup/README.md](../dashboard/src/backup/README.md).

## Updates and reboots

`setup` turns on Debian's unattended-upgrades, which installs the security
updates every day. This does not update Bun, Caddy or restic, which do not come
from Debian. See [upgrading.md](upgrading.md).

**Nothing reboots the machine automatically.** A new kernel applies only after a
reboot. A process that uses an updated library continues with the old one until
it restarts. A reboot stops every site for a short time, so the owner chooses
when.

unattended-upgrades writes `/run/reboot-required` when a reboot is necessary,
and `/run/reboot-required.pkgs` names the packages. To look, then reboot:

```bash
ssh you@your-machine 'cat /run/reboot-required.pkgs 2>/dev/null; uname -r'
ssh you@your-machine 'sudo systemctl reboot'
```

Caddy, the platform's services, the projects and the loopback rule start again
at boot. The monitor then checks each site.

To reboot automatically at a set time, only when an update needs it, add this
file. Setup never changes it:

```bash
ssh you@your-machine "printf '%s\n' 'Unattended-Upgrade::Automatic-Reboot \"true\";' 'Unattended-Upgrade::Automatic-Reboot-Time \"04:00\";' | sudo tee /etc/apt/apt.conf.d/60reboot"
```

## Previews and the portal

A project's **general access** is one of three:

- **Public**: anyone can open it.
- **Restricted**: only the owner, the site's guests and its agents can open it,
  through the portal.
- **Anyone with the code**: a preview lock closes it.

A change of general access goes through the gatekeeper.

**A preview lock** closes a site with a code of ten characters, to show work to
a client before launch. The gatekeeper generates the code on the machine. It is
never in the repository. The owner reads it in the site's *Access* section, with
a link that contains it, and can generate a new one there. Until a visitor
gives the code, each URL of the site shows the code page.

**The portal** answers for each restricted site. Caddy asks it, with
`forward_auth`, before each request.

- **The owner** signs in with a passkey, or with the owner's password.
- **A guest** has one password for one site, with an expiry.
- **An agent**, a script or an AI agent, sends its key in the `Sitesolide-Key`
  header.

The owner gives access in the site's *Access* section, or with
`sitesolide share` over SSH. A token cannot give access. A change goes to the
steward's registry, not to Caddy, and applies from the next request.

**A site has the same access on each of its addresses**: its preview, its
domain, its aliases and its `www`.

**A restricted service needs no sign-in of its own.** It learns the visitor's
role from the header `X-Sitesolide-Role`:

- `admin`: the owner.
- `visitor`: a guest. The owner typed the guest's name or email, and nobody
  verified it. Do not use it as an identity.
- `agent`: an agent key. `X-Sitesolide-Agent` gives the name of the key.

Caddy removes the `X-Sitesolide-*` headers that a visitor sends, so the service
can trust these values. A public service gets none of them. See
[portal/README.md](../portal/README.md).

## Audit

Each component records what it did in its own database: a date, an actor, an
action, a target and a detail in JSON. The detail never contains a secret's
value. The dashboard's *Activity* page merges these records, the most recent
first, for the owner. *Access changes* shows only the changes of access.
[dashboard/README.md](../dashboard/README.md#the-audit) says how long each
component keeps its records.

The actor is one of these:

- `owner`: whoever has the dashboard's passkeys;
- `token:<id>`: a token;
- a guest's email, or `password:<id>` for a guest without an email;
- `anonymous`: a person not yet known;
- `system`.

| Event | Source | Actor | Target | What it records |
|---|---|---|---|---|
| `token.create`, `token.revoke` | dashboard | `owner` | none | a token created or revoked, with its label and scope |
| `project.remove` | steward | `owner` | slug | a project removed with `sitesolide remove`, with the token that owned its name; the name is free again when the machine has none of its snapshots |
| `project.rename` | steward | `owner` | slug | a project renamed, with the new slug |
| `deploy.start` | dashboard | `token:<id>` | slug | a deployment given to the installer |
| `deploy.success`, `deploy.failure` | dashboard | `token:<id>` | slug | the end of a deployment, with the error's code for a failure |
| `access.add`, `access.remove` | steward | `owner` | slug | password access given or removed, with the guest and the expiry; an agent key given, replaced or removed, with its name; a refused change, with its reason |
| `access.general` | steward | `owner` | slug | a change of general access: `off` (Public), `on` (Restricted) or `code` |
| `access.code` | steward | `owner` | slug | a new preview code, without the code |
| `portal.signin` | portal | `owner`, an email, or `password:<id>` | host | a sign-in, with its method: the owner's password, a passkey or password access; repeats in one minute are one record |
| `portal.signin_failed` | portal | `anonymous` | host | a wrong password |
| `portal.signout` | portal | as it signed in | host | a sign-out |
| `portal.key_refused` | portal | `anonymous` | host | a refused agent key; a key that opens the site is not recorded |
| `egress.denied` | egress | `system` | slug, or none | refused connections, by destination and reason, counted each minute |
| `backup.run` | backups | `system` | none | an hourly run: the snapshots, the copy to the bucket, the projects that failed |
| `backup.restore` | backups | `owner` | slug | a restore, its snapshot and its result |
| `secrets.unlock`, `secrets.lock` | steward | `owner` | none | changes unlocked, with a passkey or the password, an unlock refused, or changes locked again |
| `passkey.add`, `passkey.remove`, `passkey.link`, `passkey.signin`, `passkey.signin_failed` | steward | `owner` | none | a passkey registered or removed, a registration link made over SSH, a dashboard sign-in with a passkey, or a refused one |
| `secrets.read`, `secrets.set`, `secrets.remove` | steward | `owner`, or `token:<id>` | slug | a variable read back (by the owner only), set or removed, by its name, or a file removed; `file` gives the place; a token's refusals too, 60 an hour at most |
| `secrets.generate` | steward | `owner`, or `token:<id>` | slug | a random value generated for a name, with its format, without the value or its length |
| `secrets.list` | steward | `token:<id>` | slug | a refused list of names; an accepted one is not recorded |
| `secrets.create`, `secrets.restore`, `secrets.replace` | steward | `owner`, or `token:<id>` | slug | a platform file or a store created; a previous version restored; a file of the store set |
| `secrets.password` | steward | `owner` | slug | a password hash changed |
| `service.restart` | steward | `owner`, or `token:<id>` | slug | a service restarted from *Secrets*, or by a token, with the result |

The steward keeps the accepted changes of access for 180 days. In its records,
`result` is `ok`, `rejects` or `failure`. The *Activity* page can also show
older events that no component writes now.

## What the deploy actually does

Every deployment goes through the dashboard's API with a token, the owner's
too. These are the steps, in order:

1. On the workstation, read the manifest. If it is not valid, stop: nothing is
   sent.
2. Ask the machine for its plan. The machine changes nothing. It chooses the
   missing ports and checks that:
   - the token may deploy this manifest;
   - nobody edited the project's Caddy block by hand, unless the owner uses
     `--force`;
   - no other systemd unit has the project's name;
   - no other project declares its ports, and the second block is open if a
     port needs it;
   - the loopback rule has room for the project's own ports;
   - the egress proxy runs, if the manifest has `egress`;
   - systemd can read each `schedule`.
3. Build on the workstation, and send the result in one archive. The installer,
   which runs as root on the machine, does all the checks of step 2 again. It
   also does the next steps.
4. Create the system account, the directories and the project's store. Extract
   the archive into a temporary directory and run `install` there. If `install`
   fails, the served site does not change.
5. Install each systemd unit that is new or changed, timers included. Remove
   the units that the manifest no longer declares. A unit edited by hand stays,
   unless the owner deploys with `--force`. If that unit is the main unit of a
   project with several services, the deployment stops.
6. Take the Caddy lock and read the general access again.
7. Replace the served code and public files with the new ones.
8. Write the manifest. Update the project's own ports in the loopback rule.
9. Restart the project's units and timers, but not its scheduled services.
   Check that each unit is active, then install the Caddy block.
10. Check over HTTPS that the site answers. After ten seconds at least, check
    that each server and worker still runs and that systemd did not restart it.

For a restricted project, the portal is in place **before** the files, and is
removed **after** them. So its files are never public, even if the deployment
stops in the middle.

### What a deploy costs

**An app stops for a short time.** Step 9 restarts the service. Until the new
process listens on its port, visitors get a 502. Between steps 7 and 9, the old
process runs with the new public files. If no visitor must see this, deploy
when the site has few visitors.

**There is no automatic rollback of the code.** The machine does not keep the
previous code. If a service does not start or stops within ten seconds, the
deployment fails, the new code stays and the site answers 502. To go back,
deploy the previous commit. The deployment puts back only Caddy's
configuration, if Caddy refuses the new block or fails its check.

**The data is not rolled back.** A deployment does not change the data folder.
But if the new version changes a database schema when it starts, that change
stays after you deploy the old version again.

A static site has no interruption: its files are replaced at once.

`--dry-run` stops after step 2 and shows the machine's plan: the units, the
block and the ports. It does not run the build. To run it too, add `--build`.

`setup` and `upgrade` deploy the platform's own components, the dashboard and
the portal, over the owner's SSH. See
[dashboard/README.md](../dashboard/README.md) and [access.md](access.md).

## Reading further

- [docs/install.md](install.md): from nothing to a first deployment
- [docs/manifest.md](manifest.md): every key
- [docs/commands.md](commands.md): what the CLI does
- [infra/README.md](../infra/README.md): the machine itself
- [dashboard/README.md](../dashboard/README.md): the dashboard, the steward and the gatekeeper
- [dashboard/src/backup/README.md](../dashboard/src/backup/README.md): the snapshots and their restore
- [portal/README.md](../portal/README.md): sign-in, password access, agent keys and the identity headers
- [monitor/README.md](../monitor/README.md): what the monitor checks every minute
- [egress/README.md](../egress/README.md): the hosts that a project may reach
