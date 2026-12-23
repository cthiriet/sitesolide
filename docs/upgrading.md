# Upgrading a running installation

## The operator's path: `sitesolide upgrade`

Bringing a machine to a new release is two commands, run from the
workstation by the person who owns the machine. Read the notes of every
release in between first: a release that asks for more than this says so
below, under its own heading.

1. **The CLI.** Install the new binary, or `git pull` a checkout and run
   `bin/test.sh` there. Both read the same `~/.config/sitesolide/config.json`.

   ```bash
   curl -fsSL https://github.com/cthiriet/sitesolide/releases/latest/download/install.sh | sh
   ```

2. **What would change.** It reads the machine and changes nothing there:

   ```bash
   sitesolide upgrade --dry-run
   ```

   Every component is listed `up to date`, `out of date` with what differs and
   what would run, or `missing`. A component is out of date when what this
   release would install differs from what is installed, measured on both
   sides, never assumed from version numbers.

3. **The upgrade.** It redeploys the components found out of date, and only
   those, one after the other:

   ```bash
   sitesolide upgrade
   ```

   Run it again afterwards: every component reads `up to date`, and nothing
   changes on the machine. With several installations in the
   configuration, name the one to upgrade with `--on <zone>`, as for every
   command.

Upgrade the CLI when traffic is lowest: a dashboard, a portal or a Caddyfile
redeployed reloads Caddy, which resets the connections being opened at that
instant, for about a tenth of a second; a new drop-in restarts it.

### What it compares, and what it runs

Each component is checked first, reading only, then redeployed only if the
check found a difference, through the very script or `sitesolide deploy` that
`sitesolide setup` runs for it. The check is what setup checks for the
component (active, enabled, its files present), plus:

| Component | Out of date when | Redeployed by |
|---|---|---|
| Caddy's drop-in | `override.conf` differs from the release's | setup's own step: the drop-in installed, `daemon-reload`, `systemctl restart caddy` |
| backups | `backup.js` or one of its three units differs, or restic, the repository or its key is missing | `bin/deploy-backup.sh install`; the timer stays as it is |
| egress proxy | `egress.js` or its unit differs | `bin/deploy-egress.sh` |
| steward | `steward.js`, its unit or the portal relay's two units differ, or it started before the backups' folder existed | `bin/deploy-steward.sh` |
| shared service | the release in service differs from `api/`, file by file, or its unit does | `bin/deploy-api.sh`, before the dashboard, whose deployment is the first to deposit the Caddyfile, whose certificates its ask endpoint allows |
| dashboard | `sitesolide deploy --dry-run --compare` finds a difference: a file to send or delete, its manifest, a missing unit, its Caddy block; every new release, whose version its page names | `sitesolide deploy` in `dashboard/` |
| collector | `collector.js`, its unit or its timer differs | `bin/deploy-collector.sh` |
| gatekeeper | `gatekeeper.js` or one of its templates differs | `bin/deploy-gatekeeper.sh` |
| installer | `installer.js`, its templates, its environment file or its `tmpfiles.d` file differs | `bin/deploy-installer.sh` |
| the Caddyfile | `/etc/caddy/Caddyfile` differs from the release's | `bin/deploy-caddy.sh`, which validates, reloads, verifies and restores on failure |
| portal | as the dashboard | `sitesolide deploy` in `portal/` |
| monitor | `monitor.js`, its unit or its timer differs | `bin/deploy-monitor.sh` |
| resolver | systemd-resolved is installed and `no-llmnr.conf` differs, or it still listens on port 5355 | the drop-in written, `systemctl try-restart systemd-resolved` |
| ssh | sshd's settings differ from the drop-in's | the drop-in, `sshd -t`, a reload under a two-minute safety net, then a new login that finds it in effect, see [ssh.md](ssh.md#the-sshd-settings) |
| tailscale | a tag is given or recorded and the machine has not joined with it | the machine joined to its tailnet, Tailscale SSH off; nothing without a tag |
| ssh-firewall | ufw's rules for the ssh port differ from the access the configuration records | that access laid in ufw, once this connection proves it arrives by it |
| web-firewall | the configuration records tailnet-only and 80 or 443 is open elsewhere than on tailscale0 | 80 and 443 on tailscale0 alone; nothing otherwise |
| dashboard-reach | the dashboard's reach differs from `--dashboard-tailnet` or `--dashboard-public`, or the file that closes it is not this release's | the dashboard closed to all but the tailnet, or opened again, see [ssh.md](ssh.md#the-dashboard-on-the-tailnet-alone) |

A component built by its script, the steward, the collector or the monitor for instance, is
measured by the script itself: `--fingerprint` builds it exactly as it would to
install it and prints the SHA-256 of every file it would lay, which the check
compares with `sha256sum` on the machine, the measure the script verifies after
installing. The same sources built by the same Bun give the same bytes; a
binary and a checkout built with another Bun may differ, and then upgrade
redeploys what they build, once.

The order is the table's: the backup install before the steward, whose unit
opens the backups' folder only if it exists when the steward starts; the root
components that only listen, and the shared service, before the dashboard; the
collector, the gatekeeper and the installer after it; then the Caddyfile, the
portal and the monitor; the machine's own settings last.

### What it never does

- **Install a component.** One the machine does not carry is reported
  `missing`, and left alone: `sitesolide setup`, run again for that machine,
  installs it, the backups, the installer and the egress proxy of a
  machine an earlier release set up without them for instance.
- **Touch a secret.** No file of `/etc/sitesolide` is read, no password is drawn
  nor rotated: those are setup's first install and the dashboard's.
- **Force.** A unit or a Caddy block someone edited on the machine stays as
  `sitesolide deploy` leaves it: a unit is reported and kept, a block stops the
  component with the differing lines. `sitesolide deploy --force` in that
  component's folder of a checkout replaces it, on your decision.
- **Stop or start Caddy** but through `bin/deploy-caddy.sh` and `systemctl`;
  never `caddy stop` nor `caddy start`.
- **Make a tailnet-only machine public.** The machine's
  `/etc/caddy/sitesolide.env` is read first: when it says
  `SITESOLIDE_TAILNET_ONLY=1` and the configuration lacks
  `"tailnetOnly": "true"`, upgrade stops before any component.

### When it stops

A failure stops at its component and says which, the end of what its script
printed, and the command that shows more, such as
`ssh deploy@203.0.113.10 'sudo journalctl -u sitesolide-steward -n 50'`. The
components before it are upgraded, the ones after it untouched. Fix the cause,
then run `sitesolide upgrade` again: the components already up to date are
skipped, and it resumes at the one that failed.

### What stays by hand

- **Each site.** A site is redeployed by `sitesolide deploy` in its folder,
  when you next deploy it; upgrade only brings the platform's own components.
  The units a release generates reach the apps already deployed without their
  code through `sitesolide refresh --all`, see
  [commands.md](commands.md#refreshing-the-apps-units).
- **The loopback rule.** Setup lays it; a release that changes it says so in
  its notes, and `bin/deploy-loopback.sh close` lays it again, from a checkout
  or from the kit the binary unpacked into `~/.cache/sitesolide/<version>-<hash>/`.
  It changes what every service may reach, and keeps its own safety net.
- **Caddy itself**, below.
- **Bun itself**, below.

### Upgrading Caddy

Caddy comes from its own apt repository, which unattended upgrades do not
follow, and the machine runs a binary rebuilt with Cloudflare's DNS module. The package is held (`apt-mark hold caddy`,
laid by setup): its own binary lacks the module, and an apt upgrade that put
it back would leave Caddy refusing the zone's policy at its next restart,
every site with it. `apt list --upgradable` goes on listing caddy; that is
expected. Nothing upgrades Caddy but you, and Caddy is what the internet
talks to: read its [releases](https://github.com/caddyserver/caddy/releases)
for security fixes, and upgrade this way.

1. **The new versions pinned**, from a checkout: `bun bin/update-pins.ts`
   lists what `infra/caddy/build.sh` pins, Caddy, its DNS module, Go's
   toolchain and xcaddy, beside the newest of each. Change the lines at the
   top of `build.sh`, and the module's in its `case`; `GO_TOOLCHAIN` has to
   satisfy the `go` line of Caddy's `go.mod`, which the listing shows. Commit.
   There is no hash to record: Go checks every source the build fetches
   against its checksum database.
2. **A binary of the new version with the module, beside the one in
   service**, never over it, built on the machine by that file. It fails
   unless the binary says the pinned version and carries the pinned module:

   ```bash
   ssh <server> 'sudo sh -s github.com/caddy-dns/cloudflare dns.providers.cloudflare /var/tmp/caddy.new' < infra/caddy/build.sh
   ```

   Never Caddy's build service (`caddy add-package`, or the download API of
   caddyserver.com): nothing checks what it builds.
3. **The configuration in service, validated by the new binary**, with the
   environment systemd hands Caddy:

   ```bash
   ssh <server> "sudo bash -c 'set -a; . /etc/caddy/cloudflare.env; . /etc/caddy/sitesolide.env; set +a; /var/tmp/caddy.new validate --config /etc/caddy/Caddyfile --adapter caddyfile'"
   ```

4. **The swap, the old binary kept, and a restart**: a reload never loads a
   new binary. Never `caddy stop` nor `caddy start`, see [AGENTS.md](../AGENTS.md). Every site
   blinks for the second the restart takes; no deployment should run then.

   ```bash
   ssh <server> 'sudo cp -p /usr/bin/caddy /usr/bin/caddy.previous && sudo install -m 0755 /var/tmp/caddy.new /usr/bin/caddy && sudo systemctl restart caddy && systemctl is-active caddy && caddy version'
   ```

5. **Check**: the monitor's next pass (`journalctl -u sitesolide-monitor -n
   3`), a site of each kind over HTTPS. Should anything be wrong, the old
   binary goes back the same way:

   ```bash
   ssh <server> 'sudo install -m 0755 /usr/bin/caddy.previous /usr/bin/caddy && sudo systemctl restart caddy'
   ```

### Upgrading Bun

Bun at `/usr/local/bin/bun` runs every component and every project. Setup
installs the version `bin/cli/pins.ts` pins, from Bun's GitHub release, and
refuses a zip whose SHA-256 is not the pinned one; the release workflow builds
the binaries with the same version. Nothing upgrades it on its own.

1. **Bump the pin**, from a checkout: `bun bin/update-pins.ts` says the pinned
   version and the newest, and `bun bin/update-pins.ts bun <version>` pins
   another one. It takes each zip's SHA-256 from two places, the release's
   `SHASUMS256.txt` and the digest GitHub records for the asset, refuses when
   they disagree, and rewrites `bin/cli/pins.ts` and `release.yml`. Read the
   diff, run `bin/test.sh`, commit, and cut a release.
2. **Bring the machine to it** with that release: `sitesolide setup` run
   again finds Bun at another version and installs the pinned one, leaving
   every other step as it finds it. The file is replaced by a rename: what
   runs keeps its Bun until its next restart, and each component and project
   takes the new one when it restarts or is deployed.
3. **Check**: `ssh <server> '/usr/local/bin/bun --version'`.

A machine set up before the pin runs whatever Bun's installer gave it then;
its next `sitesolide setup` brings it to the pinned version, a downgrade when
the installer had given a newer one.

A machine upgrades one release at a time, reading that release's notes. The
sections below are the notes of the releases after 0.21.0, and those of
earlier releases that a message or another page of this repository still
points to. The notes of every release up to 0.21.0 are in [this file at that
tag](https://github.com/cthiriet/sitesolide/blob/v0.21.0/docs/upgrading.md);
this release converts nothing a release before 0.14 left.

## Post-quantum connections, Bun 1.4.5 and restic 0.20.0

**What the release brings.** Caddy serves TLS 1.3 alone. The dashboard, its
API and the portal accept the hybrid X25519MLKEM768 key exchange alone; the
sites take it first, then X25519. sshd accepts a hybrid key exchange alone.
[SECURITY.md](../SECURITY.md) says what this closes. The machine's pinned Bun
goes from 1.3.14 to 1.4.5, and the backups run restic's own release, 0.20.0,
in place of Debian's.

**Before the upgrade, check the clients:**

- SSH: the workstation needs OpenSSH 8.5 or later. `sitesolide upgrade`
  proves a second login and withdraws the drop-in when it fails.
- The dashboard and the portal refuse a client without the hybrid: an iPhone
  from before iOS 26, or macOS's own curl. `deploy.sh` needs a curl built on
  OpenSSL 3.5 or later; the CLI speaks the hybrid itself.

**What to do by hand: bring Bun to 1.4.5 first.** `sitesolide upgrade` does
not touch Bun. The `fetch` of Bun 1.3.14 does not offer the hybrid, so a
monitor that runs on it reports the dashboard and the portal down. With the
new binary, run `sitesolide setup` again for the machine, see
[Upgrading Bun](#upgrading-bun), then `sitesolide upgrade`.

**What `sitesolide upgrade` brings**: the sshd drop-in, the Caddyfile, the
platform's components, and restic at `/usr/local/bin/restic`, its download
checked against the fingerprints of `infra/backup/restic-release.sh`. The
installer also gains a `tmpfiles.d` file that lays its `/run` folders at boot:
before it, every deployment by token could fail after a reboot.

**Each site on a domain of its own** keeps its TLS lines until its next
`sitesolide deploy`, which replaces the older block without `--force`.

**New for the projects**: [`unsaved`](manifest.md#unsaved), a folder no
snapshot copies, and [agent keys](#agent-keys), which ask for each protected
site to be deployed again.

**Going back.** The previous release does not know this release's Caddy
blocks and reads them as edited by hand: its `upgrade` stops at the first
one, with the differing lines, until `sitesolide deploy --force` replaces it.
It also reads a flat `config.json` alone, see
[below](#several-installations-in-one-configuration-and-no-token-on-disk).

## Options and routes nothing used removed

**What changes**, on the workstation:

- `setup --dns` goes: Cloudflare serves the zone's DNS, the one provider, and
  the option had that one value.
- `setup --any-os` goes: setup installs Debian 13 and nothing else.
- `setup --minimal` goes: setup always installs backups and the egress proxy.
  A machine set up with it earlier keeps working, `upgrade` reports the two
  as missing, and `sitesolide setup` run again installs them.
- A flat `config.json`, `server`, `zone` and `email` at the top, is refused
  with the shape to write instead: see
  [commands.md](commands.md#the-configuration-and-several-installations).
  The files `secrets/team-token` and `secrets/team-token-api` are no longer
  looked for.
- `sitesolide init --zone <zone> --token "op://<vault>/<item>/<field>"`
  writes the entry of someone who deploys with a token alone, no `--server`
  needed.

**What `sitesolide upgrade` brings**: the steward loses `POST /tokens/owner`,
which nothing called since `login --owner` went, and the dashboard loses
`/api/secrets/log`: the Server page dates each setting by its own file.

**What to do by hand**: nothing on the machine. On a workstation whose
`config.json` is still flat, move its settings into an entry of
`installations` under the zone.

## The monitor's alert webhook removed

**What changes**: the monitor no longer posts to a chat when a site goes
down or recovers. The heartbeat, the dashboard's Issues and the journal are
how it speaks. `ALERT_WEBHOOK_URL` and `ALERT_WEBHOOK_FORMAT` are no longer
read, the Server page's *Alerts* panel holds the heartbeat alone, and
`status.json` no longer carries `webhook` and `undelivered`. See
[monitoring.md](monitoring.md).

**What `sitesolide upgrade` brings**: the dashboard, then the monitor, in the
usual order. The new dashboard ignores the two fields in a status the older
monitor still writes. The new monitor reads the older `state.json` as it
stands, the alert webhook's undelivered notices dropped at its first pass.

**What to do by hand**: nothing is required. If `dashboard-monitor.env` still
holds `ALERT_WEBHOOK_URL` or `ALERT_WEBHOOK_FORMAT`, the monitor ignores them;
remove them from the **dashboard** site's **Secrets**, in that file, to tidy
up. A monitor deployed by hand before its dashboard leaves the older
dashboard showing the heartbeat's state as unknown until the dashboard
follows.

**Going back.** `sitesolide upgrade` with the previous release: its monitor
reads this release's `state.json`, and its dashboard offers the alert webhook
again.

## Several installations in one configuration, and no token on disk

**What the release brings.** `~/.config/sitesolide/config.json` describes
every installation the workstation drives, each under its zone, in
`installations`; every setting that was at the top of the file belongs to an
entry now. A command names the installation it aims at with `--on <zone>`,
anywhere on its line, or `SITESOLIDE_ON`; with one installation in the file
it needs none, and with several and none named it stops and lists them. The
token is no longer kept on the workstation: an installation's `token` is the
1Password reference of the owner's token, `op://<vault>/<item>/<field>`,
which the CLI reads with the `op` CLI when a command needs it, and
`SITESOLIDE_TOKEN` still wins over it. `sitesolide login` writes nothing any
more: it checks that the token resolves and that the dashboard accepts it.
`sitesolide login --owner`, `login --url` and `login --token-stdin` are
removed. Each installation's vault is `secrets/<zone>/`. See
[commands.md](commands.md#the-configuration-and-several-installations).

**What `sitesolide upgrade` brings**: nothing. The machine is untouched; this
is the workstation's alone.

**What to do, on the workstation:**

1. Install the new binary. A flat configuration, `server`, `zone` and
   `email` at the top, is refused: move every setting into an entry of
   `installations`, under its `zone`.
2. A second installation driven with `SITESOLIDE_CONFIG_DIR` becomes an
   entry of the same file: run `sitesolide setup <user@host> --zone <its
   zone> --email <you>` without the variable, or `sitesolide init --zone
   <its zone> ...`, then name it with `--on <zone>`. `SITESOLIDE_CONFIG_DIR`
   still moves the whole folder, but is not how a second installation is
   driven any more.
3. The token: copy the owner's token from
   `~/.config/sitesolide/secrets/team-token` into 1Password by hand, or mint
   a new one on the dashboard's *Tokens* page, then name its reference:
   `sitesolide init --zone <zone> --token "op://<vault>/<item>/<field>"`, and
   check it with `sitesolide login`. Then delete `secrets/team-token` and
   `secrets/team-token-api`: nothing reads them. A token that sat in that file is
   worth revoking on the *Tokens* page once its replacement works. An agent
   or a CI with `SITESOLIDE_API` and `SITESOLIDE_TOKEN` changes nothing.
4. The vault: an installation's default vault is
   `~/.config/sitesolide/secrets/<zone>/`. Move its
   `<slug>.env` files there by hand; a build secret or a `sitesolide run`
   that misses one says which path it looked at. A `vault` set in the entry
   wins as before.

**Going back.** The previous release reads a flat file alone: write the
installation's settings back at the top of `config.json`, its `zone` among
them, move the `<slug>.env` files back to `secrets/`, and run `sitesolide
login --url https://dashboard.<zone>` to keep a token in the vault again.

## Manual DNS removed

**What changes**: Cloudflare serves the zone's DNS, and nothing else does.
`manual`, records made by hand and one certificate per name of the zone
on demand, goes: the mode put a second way of certifying the zone on the
path of every deployment. With it go the `on_demand` policy `setup` wrote into
`/etc/caddy/tls-zone.caddy`, the list of the zone's sites,
`/etc/caddy/zone-names`, with everything that wrote it, the cap of twenty new
names a day, and the wait for a site's first certificate after a deployment.
The ask endpoint decides a name of the zone from the name alone: the zone and
its www allowed, every other name refused as covered by the wildcard, which
is what it answered on a Cloudflare zone already. Customer domains and the
bare domain are certified on demand as before. `--skip-dns` stays: Cloudflare
for the certificates, the records left to you.

**What `sitesolide upgrade` brings**: on a Cloudflare zone, public or
tailnet-only, no change to how anything is certified.
`/etc/caddy/tls-zone.caddy` and `/etc/caddy/sitesolide.env` keep their text
to the byte and are not written, and no certificate is asked for. The shared
service, the dashboard and the monitor take the new code and restart as on
any upgrade, and the Caddyfile, whose comments alone changed, is deposited
and Caddy reloaded, once. On a machine set up with manual DNS, `upgrade`
stopped before it reached the machine in the release that removed the mode;
a later release no longer reads the setting at all.

**What to do by hand**: nothing on a Cloudflare zone. A machine set up with
manual DNS, `"dns": "manual"` in `config.json`, goes on serving as it is with
what it holds; either

- move the zone's DNS to Cloudflare, its name servers at the registrar being
  Cloudflare's, and, with a token made as
  [dns/cloudflare.md](dns/cloudflare.md) says, run from the workstation that
  set the machine up:

  ```bash
  read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN
  sitesolide setup <user@host> --zone <zone> --email <address>
  ```

  which builds Cloudflare's module into Caddy, lays the token and the
  wildcard's policy, and restarts Caddy with it. `/etc/caddy/zone-names` is
  then read by nothing: `sudo rm /etc/caddy/zone-names`;

- or keep the previous release's binary, which still sets such a machine up,
  upgrades it and deploys to it. Do not deploy to it with this release: the
  list of its sites is no longer written, so a new site would get no
  certificate.

**Going back.** The binary of the release before the removal takes
`--dns manual` again, which lays the `on_demand` policy and the list again.

## Company sign-in removed

**What the release brings.** Nobody signs in with a company account any more.
The portal's OpenID Connect sign-in goes, and with it everything that existed
only for it: members and the *People* page, people's sessions and their own
unlock, roles (Viewer, Developer, Admin), domain grants (`@acme.com`), the
right to create projects, people's own tokens (`/tokens/person/*`) and their
sweep, the company's domains and admin emails. What remains: the owner, with
a passkey, the password as the break-glass, and SSH; guests with password
access, who open one site and nothing more; general access per site; tokens
the owner mints, for every project or scoped, none of which gives anyone
access. The portal no longer sets `X-Sitesolide-User` or
`X-Sitesolide-User-Name` (it still strips both); `X-Sitesolide-Role` is
`admin` for the owner and `visitor` for a guest. The portal no longer needs
outbound network. See [access.md](access.md).

**The order.** `sitesolide upgrade` brings everything. By hand, the portal
first, then the steward (`bin/deploy-steward.sh`), then the dashboard. Either
order keeps guests in: the new portal reads the projection of before, and
the new steward still writes an empty `people` and `domains` in each site of
the projection, which the previous portal requires.

**What a machine of before keeps, and how it is read.** No code deletes a
file; each is tolerated:

- `/var/lib/sitesolide-steward/access.json`, the steward's registry: people
  and domains with a role, and `creators`, are left out as it is read, and
  dropped from the file at the registry's next change, a guest given or
  removed, a project renamed or removed. Password guests are kept as they
  stand, those listed under a name rather than an email included. Until that
  change, the steward's journal says it once per content of the file:
  `access: access.json names <n> people, domains or creators from company
  sign-in, which nothing reads any more: they go at its next change`.
  Someone who opened a site by their address and still needs it is given
  password access, `sitesolide share <email>`.
- The dashboard's sessions of people read as no session, and are purged at
  the owner's next sign-in.
- A token a person held is refused, reason `person` ("this token belonged to
  a person, and only the owner holds tokens now"), answered
  `unauthenticated`; it is listed on the *Tokens* page, where the owner
  revokes it. A project such a token created stays its name until the owner
  takes it back, `sitesolide deploy --adopt` in its folder.
- `portal.env`: leftover `OIDC_*` lines are ignored, and the portal says so
  once in its journal at startup.

**The CLI.** `sitesolide people` is gone, an unknown command now.
`share --role`, `--domain`, `--only-admins`, `--api` and `@domain` addresses
are refused with a pointer. `share` gives password access alone and
runs over the owner's SSH only: with a token it is refused `needs-ssh`.

**Then by hand, once everything is deployed.** Each step is optional, and
removes what nothing reads any more:

1. The `OIDC_*` lines of `/etc/sitesolide/portal.env`: `OIDC_ISSUER`,
   `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_ALLOWED_DOMAINS`,
   `OIDC_ADMIN_EMAILS` and `OIDC_PROVIDER_NAME`. The dashboard's *Secrets*
   section, under the unlock, removes each of them from `portal.env`, the
   only change it accepts there besides the password; or as root:

   ```bash
   ssh <server> "sudo sed -i '/^OIDC_/d' /etc/sitesolide/portal.env"
   ssh <server> "sudo systemctl restart portal"
   ```

   The restart drops the variables from the running portal and its warning
   from the journal. Then revoke the client at the identity provider, whose
   secret was on the machine.
2. The sign-in key pair, read by nothing now, and the files of people's
   sessions and of creations, if present:

   ```bash
   ssh <server> 'sudo rm -f /etc/sitesolide-portal/assertion.key /var/lib/sitesolide-steward/assertion.pub /var/lib/sitesolide-steward/member-sessions.json /var/lib/sitesolide-steward/creations.json'
   ```

3. A token a person held, on the *Tokens* page: *Revoke*.

**Going back.** The previous release's portal, steward and dashboard, in the
reverse order. The registry keeps its guests whatever happened; people and
domains it dropped at a change are not brought back, and are given again
from the previous dashboard.

## SSH closes to the internet

**What the release brings.** Port 22 can be restricted to networks
(`--ssh-from`) or to an interface (`--ssh-interface tailscale0`) in ufw, and
was at Hetzner's firewall with `sitesolide machine firewall`, which a later
release removed;
`setup --tailscale`
joins the machine to a tailnet; the sshd drop-in lets in the deploy account
alone, turns forwarding off and keeps modern algorithms; `setup --host-key`
pins the host key. See [ssh.md](ssh.md). Nothing closes port 22 unless the
owner asks, and nothing that was restricted is opened again.

**What `sitesolide upgrade` brings**: the component `ssh`, the new drop-in,
with the configuration's account as the one `AllowUsers` lets in, behind the
same safety net as setup's (a second login proves it, else it is withdrawn
two minutes later); and the component `ssh-firewall`, which applies the
access recorded in the configuration, and with none recorded finds port 22
open and leaves it so. Before it, check that nobody else logs in over SSH, an
agent's account or a backup's for instance: `AllowUsers` refuses them.

```bash
ssh deploy@<machine> "sudo journalctl -u ssh --since -30d | grep -o 'Accepted [a-z-]* for [^ ]*' | sort | uniq -c"
```

Every line should name the deploy account. The same login must not offer more
than five keys: `MaxAuthTries 5`, see [ssh.md](ssh.md#the-sshd-settings).

**Closing port 22 to the internet, on a machine in service, is three phases**,
each one reversible, each one checked before the next. Keep a second terminal
logged in over the public address until phase 2 is checked: an open session
survives every change below.

### Phase 0: the way back in, tried first

Nothing changes on the machine but a password for the console.

1. Set root's password for the provider's console, and keep it in your
   password manager: `ssh deploy@<machine> sudo passwd root`. sshd refuses
   root and passwords whatever it is.
2. Open the machine's console in the provider's (at Hetzner, *Servers*, the
   machine, *Console*), log in as root, run `ufw status`, log out. That is the
   way in when ufw or sshd shuts you out.
3. Note which firewall the provider applies to the machine (at Hetzner,
   *Firewalls*), and check that you can edit its rules in the console, or
   that the provider's CLI reads it, `hcloud firewall describe <firewall>` at
   Hetzner: that is the way in when port 22 is closed there.

**Rollback:** nothing to roll back; `sudo passwd -l root` locks the password
again if you prefer to rely on the rescue system.

### Phase 1: the tailnet beside the public address

Port 22 stays open to all; the tailnet becomes a second way in.

1. Prepare the tailnet: the tag, the grant from your devices to `tag:server`
   on `tcp:22` with nothing back, Tailnet Lock, and a one-use, pre-approved
   auth key tagged `tag:server`, see [ssh.md](ssh.md#before-setup-the-tailnets-settings).
2. Upgrade first, so the drop-in and the firewall components are this
   release's: `sitesolide upgrade --dry-run`, then `sitesolide upgrade`.
3. Join, over the public address, the server as the configuration names it:

   ```bash
   sitesolide setup --dry-run deploy@<public address> --zone <your zone> --email <you> --tailscale
   op read "op://<vault>/<item>/credential" | sitesolide setup deploy@<public address> --zone <your zone> --email <you> --tailscale --tailscale-key-stdin
   ```

   Every other step reads `[done]`: setup changes nothing else on a machine
   it installed. On a machine it did not install, no `setup.json` beside the
   configuration, setup only reads, and the dry run says so; install
   Tailscale by hand then, as the step would:

   ```bash
   ssh deploy@<public address>
   curl -fsSL https://pkgs.tailscale.com/stable/debian/trixie.noarmor.gpg | sudo tee /usr/share/keyrings/tailscale-archive-keyring.gpg >/dev/null
   gpg --show-keys --with-colons /usr/share/keyrings/tailscale-archive-keyring.gpg | grep '^fpr'
   ```

   The fingerprint must read `2596A99EAAB33821893C0A79458CA832957F5868`.
   Then, still on the machine:

   ```bash
   echo "deb [signed-by=/usr/share/keyrings/tailscale-archive-keyring.gpg] https://pkgs.tailscale.com/stable/debian trixie main" | sudo tee /etc/apt/sources.list.d/tailscale.list
   sudo apt-get update && sudo apt-get install -y tailscale
   read -rs key && printf '%s' "$key" | sudo install -m 600 /dev/stdin /run/tailscale.key && unset key
   sudo tailscale up --auth-key=file:/run/tailscale.key --advertise-tags=tag:server --ssh=false --accept-dns=false --accept-routes=false
   sudo rm /run/tailscale.key
   ```
4. If Tailnet Lock is on, sign the node from a signing device:
   `tailscale lock status` lists it, `tailscale lock sign <node key>`.
5. Check, from the workstation, in the tailnet:

   ```bash
   ssh deploy@<tailnet name> 'tailscale status --self; ip -o addr show tailscale0'
   ssh-keygen -lF <tailnet name>
   ssh-keygen -lF <public address>
   ```

   The two fingerprints must be the same key's.

**Rollback:** `ssh deploy@<public address> 'sudo tailscale logout; sudo apt-get
purge -y tailscale'`, remove the machine from the tailnet's admin console,
and drop `"tailscale"` from `~/.config/sitesolide/config.json`.

### Phase 2: port 22 closed to the internet

1. Point the configuration at the tailnet name, and check it:

   ```bash
   sitesolide init --server deploy@<tailnet name> --zone <your zone> --email <you>
   ssh deploy@<tailnet name> true
   ```

2. Close it in ufw, over the tailnet. Upgrade refuses unless its own
   connection arrives on `tailscale0`, and records the access in the
   configuration once ufw holds it:

   ```bash
   sitesolide upgrade --dry-run --ssh-interface tailscale0
   sitesolide upgrade --ssh-interface tailscale0
   ```

   Upgrade rather than setup: setup's record of the install names the public
   address, and a tailnet name resolves elsewhere, so setup given the tailnet
   name only reads.

3. Close it at the provider's firewall, in its console: the rule for TCP 22
   deleted, once `ssh deploy@<tailnet name> true` has proven the tailnet
   carries the login.
4. Check, from a network outside the tailnet, a phone's connection for
   instance: `nc -vz -w 5 <public address> 22` times out, and
   `curl -sI https://<your zone>` still answers. From the tailnet, `ssh
   deploy@<tailnet name> true` works, and `sitesolide upgrade --dry-run` reads
   every component `up to date`.

**Rollback**, with SSH still working over the tailnet:

```bash
sitesolide upgrade --ssh-public
sitesolide init --server deploy@<public address> --zone <your zone> --email <you>
```

and the provider's rule for TCP 22 put back in its console.

**Rollback without SSH**, the tailnet down: the provider's rule for TCP 22 put
back from the console, or at Hetzner `hcloud firewall add-rule <firewall> --direction in
--protocol tcp --port 22 --source-ips 0.0.0.0/0 --source-ips ::/0`, then, in
the machine's console as root, `ufw allow 22/tcp`. Once in over the public
address, `sitesolide init --server deploy@<public address> ...` then
`sitesolide upgrade --ssh-public` make the configuration agree. See [ssh.md](ssh.md#the-way-back-in).

**Going back to the previous release.** Its `upgrade` leaves ufw alone, but
its `setup` reads neither `sshFrom` nor `sshInterface`: it looks for a rule
starting `22/tcp ALLOW`, which a rule `on tailscale0` is not, and adds
`ufw allow 22/tcp`, open to all. Do not run the earlier release's `setup` on a
machine closed this way; the provider's firewall stays closed whatever it
does.

## Preview codes of ten characters

**What the release brings.** A site whose general access is *Anyone with
the code* is now given a code of ten characters, 50 bits, where it was given
six, about 30. Caddy counts no attempt, so six characters fell to a script
guessing for a few days; ten take thousands of years. The codes already in
force are untouched: the codes file, the fragment Caddy compares them from,
the links already sent and the cookies of the visitors keep opening their
sites, and the door page accepts both lengths.

**What `sitesolide upgrade` brings**: the gatekeeper, which draws the new
codes and writes the new door page, and the dashboard. Nothing is converted
and no project is redeployed.

**Then, for each site locked before**, when its owner can send a new link:
*New code* in its *Access* section, or from its folder:

```bash
sitesolide lock --new-code
```

The old link stops opening the site at once, and the visitors who held its
cookie are shown the door page again: send them the new link.

**Going back.** A gatekeeper from before reads a ten-character code as
invalid and refuses to write the locks' fragment, which stops every change
of general access on the machine, the configuration in service staying as
it is. Before going back, give every site that holds a ten-character code
another general access, then lock it again once the previous release is in
place.

## Installs and outbound projects stay off private networks

**What the release brings.** A manifest's `install` and every unit with
`"network": "outbound"` no longer reach the cloud's metadata service
(169.254.169.254, all of link-local), multicast, nor the private ranges
(10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, fc00::/7, AWS's
fd00:ec2::254 among them). The install also loses its address families but
`AF_UNIX`, `AF_INET`, `AF_INET6` and `AF_NETLINK`. A token without the
outbound permission now installs from the package registries alone, through
the egress proxy; a token with it, the owner's included, keeps the public
network. An outbound unit keeps the loopback. A project that must reach a
private range declares it under `privateNetworks`, which only the owner's
token deploys. See [manifest.md](manifest.md#network) and
[egress/README.md](../egress/README.md#installs-without-the-outbound-permission).

**What `sitesolide upgrade` brings**: the installer (the install's network by
the token's scope, the registries' marker), the egress proxy (it reads the
marker), and the dashboard, whose own unit is `outbound` and gains the deny
line. A project's unit changes at its next deployment, without `--force`:
the unit the release before laid is recognised as the generator's own.

**The steps, in this order:**

1. **The resolver.** Read `/etc/resolv.conf` on the machine:

   ```bash
   ssh <server> cat /etc/resolv.conf
   ```

   `nameserver 127.0.0.53`, systemd-resolved's stub, or only public
   addresses (a provider's public resolvers, Hetzner's for instance): nothing
   to do. A `nameserver` in one of the ranges above, or on the loopback but
   127.0.0.53, GCP's 169.254.169.254, an AWS VPC's x.x.x.2 or 169.254.169.253:
   every outbound project and every install would resolve nothing once
   upgraded. Put systemd-resolved in front of it first, as root, keeping
   those addresses as its upstream:

   ```bash
   sudo apt-get install -y systemd-resolved
   sudo mkdir -p /etc/systemd/resolved.conf.d
   printf '[Resolve]\nDNS=<the addresses resolv.conf listed>\n' | sudo tee /etc/systemd/resolved.conf.d/upstream.conf
   sudo systemctl restart systemd-resolved
   cat /etc/resolv.conf            # nameserver 127.0.0.53
   resolvectl query example.com    # answers
   ```

   resolved itself runs outside the projects' walls and keeps reaching the
   provider's resolver; the projects ask it on 127.0.0.53, which the walls
   let through.
2. **Projects that reach a private network.** Any outbound project that
   talks to an address in those ranges, a database on the provider's private
   network for instance: add `"privateNetworks": ["<its range>"]` to its
   manifest. Only your own token deploys it.
3. Install the new CLI, then `sitesolide upgrade --dry-run`, then
   `sitesolide upgrade`. The egress proxy, the installer and the dashboard
   are among the components it lists out of date. A machine without the
   egress proxy needs it for tokens without the outbound permission:
   `sitesolide setup <user@host> --zone <zone> --email <you>` installs it.
4. Redeploy each outbound project, and those with an `install`, the way you
   deploy them. `systemctl cat <slug>` then shows the `IPAddressDeny=` line.
5. A token without the outbound permission whose project's `install` fetches
   a git dependency or a download from another host than a registry fails
   now, saying so: deploy it with a token allowed outbound network, or move
   the step into `build`.

**Going back.** The previous release's installer gives every install the
whole network again, and its proxy ignores the marker. A unit this release
generated reads, to the previous release, as edited by hand: redeploy with
`--force`, from the owner's token, to put that release's unit back. A
manifest carrying `privateNetworks` is refused there as an unknown key.

## The bare domain, a project's domain

**What the release brings.** The bare domain and its `www` had a block of
their own in the Caddyfile, which served `/srv/sites/<zone>/public`, a folder
no command writes, and relayed `/api/*` to port 3000, the contact form of a
landing that has since become static. An installation had no way to put
anything there. The bare domain is now a domain like a client's: the project
that declares it, `"domain": { "name": "<zone>" }` then `sitesolide domain
--activate`, serves it, a static site or an app (see
[the manifest's `domain`](manifest.md#domain)). Until one does, it answers 404,
as it did on a fresh machine. `www.<zone>` sends to it with a permanent
redirect, the path kept, and serves nothing.

Its certificate is obtained on demand at the first visit, as a client
domain's, over HTTP-01 or TLS-ALPN-01. It is no longer
under the zone's policy: the ask endpoint allows the zone and its `www`
whatever that policy.

**What `sitesolide upgrade` brings**: the shared service, whose ask endpoint
allows the bare domain, before anything deposits the new Caddyfile, the
dashboard's deployment being the first that does: the upgrade now runs it
right after the steward, so that the endpoint allows what the new Caddyfile
asks for. `bin/deploy-caddy.sh` checks it too, whoever runs it: it does not
deposit this Caddyfile over a shared service that refuses a bare domain a
project declares. The monitor and the
dashboard read the bare domain as the project's that declares it.

**Before it, on a machine whose bare domain serves a folder named after the
zone**, a landing laid by hand: `bin/deploy-caddy.sh` stops before any write
that would deposit this Caddyfile, since it would leave that folder unserved,
and the upgrade stops with it, at the dashboard, whose deployment is the first
to deposit it. So does the deployment of any app with this release's CLI, for
the same reason: a static site's deploys, which deposit no Caddyfile, go on.
Make the site a project first:

1. Give it a manifest that declares the zone, a static site's for instance:

   ```json
   { "slug": "home", "publicDir": "public", "domain": { "name": "<zone>" } }
   ```

   A slug of your choice, not `landing`. Deploy it: `sitesolide deploy`. Its
   preview answers at `https://home.<zone>`.

2. Switch its domain on: `sitesolide domain --activate`. The table now routes
   the zone to `home`. The Caddyfile in service still serves the old folder
   on the bare domain, so nothing a visitor sees changes yet.

3. Run `sitesolide upgrade`. The shared service first, then the dashboard,
   whose deployment deposits the Caddyfile: it finds the zone declared and
   allowed, and deposits; its verification queries the bare domain, which now
   answers from `home`, and its `www`, which sends there.

4. Once it answers, remove the old folder, and what served the old landing
   beside it, by hand: its unit if it had one, its secrets' files, and its
   `data/`, which may hold what visitors sent.

## A second block of service ports

**What the release brings.** Every server listened on a port of 3000 to
3099, the one block the loopback rule closed. With the landing's, the shared
service's and the platform's own ports taken, a machine held fewer than a
hundred of them, and a project with a database takes two: at about 100 MiB
an app, a machine ran out of ports long before it ran out of memory. A
second block, 21000 to 29999, adds nine thousand. The first stays as it is:
every manifest and every unit in service keeps its port, and `deploy` still
gives the lowest free port of the first block while one is left there, then
of the second.

Why there. Not right after 3099: the egress proxy's 3128 and 3129 sit there,
and Caddy's admin API on 2019 below, each outside the blocks on purpose, with
rules of their own. And below 32768,
where Linux's ephemeral ports begin, so that no outgoing connection ever
takes one of its ports as its source.

**What `sitesolide upgrade` brings**: the components that read a manifest or
write a unit, rebuilt with both blocks. The backups, whose backup commands
listen on neither block; the steward, which hands a token's project a port of
either; the dashboard and the portal, whose own units gain the line; the
installer, which writes it into every unit of a token's deployment, and
refuses a port of the second block until the machine has opened it; the
monitor, with one more check, below. The backups and the installer carry a
mark of their bind lines, which `backup.js features` and `installer.js
--features` print, and which the machine is searched for before the block
opens. Caddy is not reloaded, and the loopback rule does not move: the second
block stays shut until the two steps below.

**Then by hand, in this order**, once `sitesolide upgrade` has run to its
end:

1. **Write every project's units again**, so that each gains
   `SocketBindDeny=21000-29999`:

   ```bash
   sitesolide refresh --all
   ```

   A unit the previous release wrote is recognised as the generator's own,
   replaced without `--force`, and its project restarted. One kept as edited
   by hand is listed in the summary: `sitesolide deploy --force` in its
   project's folder, or the line added by hand, then `systemctl
   daemon-reload` and a restart of the unit, the line holding nothing until
   both. The landing's unit, which no deployment writes, is not refreshed: if
   it runs as a `site-` account, add the line to it the same way. Check, as
   systemd has the units loaded:

   ```bash
   ssh <server> 'for unit in /etc/systemd/system/*.service; do [ -f "$unit" ] || continue; case "$unit" in *@.service) continue ;; esac; name=${unit##*/}; systemctl show -p User --value "$name" | grep -q "^site-" && ! systemctl show -p SocketBindDeny "$name" | grep -qx "SocketBindDeny=21000-29999" && echo "$name"; done'
   # -> nothing printed
   ```

2. **Lay the loopback rule again**, with both blocks, from a checkout or from
   the kit the binary unpacked:

   ```bash
   bin/deploy-loopback.sh close
   ```

   It reads the machine first and lays nothing while a unit that runs as a
   project's account, as systemd has it loaded, lacks a line, while the
   backups or the installer predate this release, or while something already
   listens on a port of the second block that no project declares, or that
   another account holds, named down to its process and unit: a scheduled run
   started under a unit of the previous release, up to 24 hours long, keeps
   its socket through `refresh` and any reload. Stop it, or wait for its end.
   A `systemctl` that fails or answers for fewer units than there are files
   reads as nothing, and nothing is laid. Then it lays
   `/etc/sysctl.d/90-sitesolide-service-ports.conf`, which keeps both blocks
   out of the ports the kernel hands out by itself, what the machine already
   reserved carried over, applies it, and lays nothing more while the kernel
   could still hand one out. Then the rule, verified as it always was, and
   also for the services' lines with both blocks, the previous rule restored
   otherwise. `observe` lays it all the same, but opens nothing: every
   account may still connect there. Check:

   ```bash
   ssh <server> 'sudo nft list table inet sitesolide_boucle | grep -m1 "ct state new"; cat /proc/sys/net/ipv4/ip_local_reserved_ports'
   # -> oifname "lo" tcp dport { 3000-3099, 21000-29999 } ct state new counter packets ... reject with tcp reset
   # -> 3000-3099,21000-29999
   ```

**Why this order.** The loopback rule judges who connects to a port, never
who listens on it: that is each unit's `SocketBindDeny=`. A unit of the
previous release denies 3000 to 3099 and no port of the second block, so its
project may listen on any of them; so may a backup command or an `install`
run by a component of the previous release. Were a port there given to
another project, the older one could take it first, between two restarts of
its owner or at boot, and Caddy would send it that project's visitors, their
cookies and the owner's password typed on its sign-in page. Were the rule not
to refuse other accounts there, every account could connect to the service
past its portal. And `SocketBindDeny=` sees only the port a program asks
for: a bind to port 0, or a listen without bind, gets one the kernel picks,
in a range that a machine whose ephemeral ports were widened would share
with the blocks.

**What the code holds, and what it can only say.**

- `bin/deploy-loopback.sh` lays no rule, the second block's or any other,
  while a unit that runs as a `site-` account lacks a bind line, read with
  `systemctl show` as systemd has it loaded, its drop-ins and a file not yet
  reloaded included; while the backups or the installer lack the mark of
  this release's bind lines; or while the kernel could hand a port of a block
  out by itself.
- `sitesolide deploy`, before anything is pushed, and the installer, for a
  token, read all of it again at every deployment that declares a port of
  the second block, and the loaded rule must refuse other accounts there,
  which neither a rule from before nor one in `observe` does; nor may
  another account already listen on the port, open block or not. Anything
  missing, the deployment is refused, `the server has not opened the second
  block of service ports` over SSH, `second-block-closed` through a token,
  naming what is missing and the steps above. A read that fails or comes back
  cut is no answer: a port of the second block is refused, one of the first
  deployed with a warning. Nothing is remembered.
- **What no check can hold**: a CLI of an earlier release, on another
  workstation or in an agent's hands, still deploys, and writes a unit without
  the line; `--force` with one strips it from a unit in service. The block
  being open, such a unit could take the port of a project already there. It
  is said, not prevented: every deployment of an app over SSH or with a token
  reads the machine and warns, naming the unit, and the monitor reports it as
  critical, the heartbeat failing with it (`monitor/README.md`). `sitesolide
  refresh --all` writes it again. A port of the second block taken by a
  stray socket is reported the same way, and refused to the next project.
- A port of the first block asks nothing of the sort, on any machine.

**What changes for you.**

- **A port of 21000 to 29999 is accepted** in `sitesolide.json`, at the top
  level and under `services`, and deploys on a machine that has opened the
  second block. A port between the blocks, 3100 to 20999, or from 30000 up,
  is refused, as any port outside 3000 to 3099 was.
- **A machine whose first block is full** gives the next app 21000, then
  21001. Before the steps above, the deployment that gets it is refused, the
  port written into `sitesolide.json` all the same: it deploys once the block
  is open, or set a port of the first block by hand.
- **Every unit gains one line**, `SocketBindDeny=21000-29999`, and so do a
  backup command's run and the installer's runs of `install`: a service, a
  worker or a command that listened on a port of that block, where nobody was
  sent, now fails with `EPERM`. Declare a service of its own, with its port
  there.
- **Every deployment of an app reads the machine once more**, one SSH round
  trip, and warns, the deployment going on, when the block is open and a unit
  may listen in it again.
- **The monitor checks where the projects may listen**: every unit that runs
  as a `site-` account, as systemd has it loaded, keeps every bind line it
  should, and nothing listens on a port of the second block that no project
  declares, or that another account holds. Critical once the second block is
  open, and then it fails the heartbeat too, the one channel that pages on a
  machine without a webhook; a warning before, which does not, for a unit
  that lacks one of the earlier lines, from before the bind lines or edited
  by hand, which nothing reported until now. It now reads each project's
  `sitesolide.json`, 0644, when a port of the second block is listened on.
- **The kernel's reserved ports** gain both blocks, written into
  `/etc/sysctl.d/90-sitesolide-service-ports.conf`. A program on the machine
  that counted on the kernel handing it one of those ports by itself gets
  another; asked for by name, a port still binds as before.
- **Deploy with this release's CLI once the block is open**, from every
  workstation: an older CLI writes a new project's unit without the line, and
  reads every unit of this release as edited by hand.

**Going back.** `sitesolide upgrade` with the previous binary. Every previous
component refuses a manifest with a port of the second block: move such a
project into the first block before, its `port` in `sitesolide.json` and
`sitesolide deploy --force` in its folder with this release. The previous CLI
reads a unit with the new line as edited by hand and keeps it, and the
previous installer stops that project's token deployments on
`edited-by-hand`: `sitesolide deploy --force` in its folder, with the
previous CLI, writes it without the line. The rule with both blocks may stay,
the previous release has no use for the second; `bin/deploy-loopback.sh
close` from the previous kit lays the first block alone again. The reserved
ports stay, harmless; `bin/deploy-loopback.sh remove` of this release takes
the file away, and the kernel forgets them at the next boot.


## Agent keys

**What the release brings.** A restricted site opens to a script or an AI
agent that sends a key in the `Sitesolide-Key` header, see
[access.md](access.md) and [portal/README.md](../portal/README.md#agent-keys).
The owner gives a key from the site's *Access* section or with `sitesolide
share --agent <name>`.

**What `sitesolide upgrade` brings**: the portal, which judges a key; the
steward, which keeps the keys in its registry beside the password accesses
and writes them into the portal's projection; the dashboard, with its *Agent
keys* section. An older portal ignores the keys in a newer projection, and a
newer portal reads an older one as having none.

**Then, by hand: deploy each protected site again before you give it a
key.** The portal opens a key only through a block of the new generation,
which takes the key off after the portal's answer: an older block would hand
it on to the site. Through an older one, every key is refused with
`{"error":"this site's block predates agent keys: deploy the site again"}`.
`sitesolide deploy` replaces the older block without `--force`. Public sites
gain one line too, which takes off a key an agent still sends, at their next
deployment.

**For an app that reads the role**: `X-Sitesolide-Role` can now say `agent`,
with the key's name in `X-Sitesolide-Agent`. An app that took anything other
than `admin` for a guest must learn the third value.

**Rolling back.** An earlier steward does not know the keys and drops them at
its next write: every key is revoked, and must be given again after the
upgrade is applied once more.
