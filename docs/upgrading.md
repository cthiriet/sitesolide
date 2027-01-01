# Upgrading a running installation

## The operator's path: `sitesolide upgrade`

The owner of the machine upgrades it from the workstation. First read the
notes of the release [below](#daily-commands-over-ssh-removed).
They say when a release needs more steps than these.

1. **Install the new CLI.** From a checkout, run `git pull`, then
   `bin/test.sh`. Otherwise, install the new binary:

   ```bash
   curl -fsSL https://github.com/cthiriet/sitesolide/releases/latest/download/install.sh | sh
   ```

2. **See what would change.** This command reads the machine and changes
   nothing:

   ```bash
   sitesolide upgrade --dry-run
   ```

   It lists each component as `up to date`, `out of date` or `missing`. For a
   component that is out of date, it says what differs and what would run. It
   compares the installed files with the files of this release, not the version
   numbers.

3. **Upgrade the machine.** This command deploys only the components that are
   out of date, one after the other:

   ```bash
   sitesolide upgrade
   ```

4. **Run it again to check.** Each component must read `up to date`.

If the configuration holds several installations, add `--on <zone>`.

Upgrade the machine when traffic is lowest. Each reload of Caddy resets the
connections that open at that instant, for about a tenth of a second. A new
drop-in restarts Caddy.

### What it compares, and what it runs

For each component, `upgrade` does the check that `setup` does: the component
is active, enabled, and its files are present. It also compares what this table
gives. The order of the table is the order of the upgrade.

| Component | Out of date when | What deploys it |
|---|---|---|
| Caddy's drop-in | `override.conf` is not the one of the release | setup's own step: the drop-in, `daemon-reload`, `systemctl restart caddy` |
| backups | `backup.js` or one of its three units differs, restic is not the pinned release, or the repository or its key is missing | `bin/deploy-backup.sh install`; the timer does not change |
| steward | `steward.js`, its unit or one of the two units of the portal relay differs, or the steward started before the folder of the backups existed | `bin/deploy-steward.sh` |
| shared service | a file of `api/` or its unit differs | `bin/deploy-api.sh` |
| dashboard | `sitesolide deploy --dry-run --compare` finds a difference: a file, the manifest, a missing unit or the Caddy block. Each new release differs, because the page shows the version | `sitesolide deploy` in `dashboard/` |
| collector | `collector.js`, its unit or its timer differs | `bin/deploy-collector.sh` |
| gatekeeper | `gatekeeper.js` or one of its templates differs | `bin/deploy-gatekeeper.sh` |
| installer | `installer.js`, its templates, its environment file or its `tmpfiles.d` file differs | `bin/deploy-installer.sh` |
| the Caddyfile | `/etc/caddy/Caddyfile` differs, or `/etc/caddy/sitesolide.env` does not say the same tailnet-only mode as the configuration | `bin/deploy-caddy.sh`, which validates, reloads, checks the sites, and restores the previous file on a failure |
| portal | as for the dashboard | `sitesolide deploy` in `portal/` |
| monitor | `monitor.js`, its unit or its timer differs | `bin/deploy-monitor.sh` |
| resolver (`resolver`) | systemd-resolved is installed, and `no-llmnr.conf` differs or port 5355 is open | the drop-in, then `systemctl try-restart systemd-resolved` |
| sshd's drop-in (`ssh`) | the settings of sshd differ from the drop-in | the drop-in, `sshd -t`, a reload with a two-minute safety net, then a new login that checks the settings, see [ssh.md](ssh.md#the-sshd-settings) |
| tailnet (`tailscale`) | a tag is given or recorded, and the machine did not join with it | the machine joins the tailnet, with Tailscale SSH off; nothing without a tag |
| ssh in the firewall (`ssh-firewall`) | the ufw rules of the ssh port differ from the access in the configuration | that access in ufw, after a check that this connection arrives through it |
| web ports in the firewall (`web-firewall`) | the configuration says tailnet-only, and 80 or 443 is open elsewhere than on tailscale0 | 80 and 443 open on tailscale0 only; nothing in the other cases |
| dashboard's reach (`dashboard-reach`) | the reach differs from `--dashboard-tailnet` or `--dashboard-public`, or the file that closes the dashboard is not the one of this release | the dashboard answers the tailnet only, or everyone again, see [ssh.md](ssh.md#the-dashboard-on-the-tailnet-alone) |

For a component that a script builds, the script runs with `--fingerprint`. It
builds the component and prints the SHA-256 of each file. `upgrade` compares
these with the files on the machine. A binary and a checkout with different
versions of Bun can give different files. `upgrade` then deploys the component
again, once.

### What it never does

- **Install a component.** It reports an absent component as `missing`. Run
  `sitesolide setup` again to install it.
- **Touch a secret.** It reads no secret value, and creates or changes no
  password. If `dashboard-monitor.env` or `dashboard-backup.env` is missing in
  `/etc/sitesolide`, it creates the file empty.
- **Replace what you edited on the machine.** It reports an edited unit and
  keeps it. An edited Caddy block stops the component, and the output shows the
  lines that differ. To replace either, run `sitesolide deploy --force` in the
  folder of that component, in a checkout.
- **Run `caddy stop` or `caddy start`.** It uses only `bin/deploy-caddy.sh` and
  `systemctl`.
- **Make a tailnet-only machine public.** It stops before the first component
  if `/etc/caddy/sitesolide.env` says `SITESOLIDE_TAILNET_ONLY=1` and the
  configuration does not have `"tailnetOnly": "true"`.

### When it stops

A failure stops the upgrade at its component. The components before it are
upgraded, and the components after it are not changed. The output gives the end
of what the script printed, and a command that shows more, for example
`ssh deploy@203.0.113.10 'sudo journalctl -u sitesolide-steward -n 50'`.

Correct the cause, then run `sitesolide upgrade` again. It continues at the
component that failed.

### What stays by hand

- **Each site.** `upgrade` brings only the components of the platform. Run
  `sitesolide deploy` in the folder of a site to deploy it again. To give new
  units to the apps without their code, run `sitesolide refresh --all`, see
  [commands.md](commands.md#refreshing-the-apps-units).
- **The loopback rule.** The notes say when a release changes it. Then run
  `bin/deploy-loopback.sh close`, from a checkout or from the folder where the
  binary unpacks its scripts, `~/.cache/sitesolide/<version>-<hash>/`.
- **Caddy and Bun**, see the next two sections.

### Upgrading Caddy

Nothing upgrades Caddy automatically. Read its
[releases](https://github.com/caddyserver/caddy/releases) for security fixes.

The machine runs a Caddy built with Cloudflare's DNS module. Setup holds the
package (`apt-mark hold caddy`), because the binary of the package does not
have the module. With that binary, Caddy refuses the configuration at its next
restart, and every site stops. `apt list --upgradable` continues to list caddy.
This is normal.

1. **Change the pinned versions**, in a checkout. `bun bin/update-pins.ts`
   lists the pinned and the newest versions of Caddy, its DNS module, Go's
   toolchain and xcaddy. Change them at the top of `infra/caddy/build.sh`, and
   the version of the module in its `case`. `GO_TOOLCHAIN` must satisfy the
   `go` line of Caddy's `go.mod`, which the list shows. Commit the change.
   There is no hash to record: Go checks each source against its checksum
   database.
2. **Build the new binary beside the one in service.** The build runs on the
   machine. It fails if the binary does not have the pinned version and the
   pinned module:

   ```bash
   ssh <server> 'sudo sh -s github.com/caddy-dns/cloudflare dns.providers.cloudflare /var/tmp/caddy.new' < infra/caddy/build.sh
   ```

   Do not use Caddy's build service (`caddy add-package`, or the downloads of
   caddyserver.com). Nothing checks what it builds.
3. **Validate the configuration with the new binary**, in the environment that
   systemd gives to Caddy:

   ```bash
   ssh <server> "sudo bash -c 'set -a; . /etc/caddy/cloudflare.env; . /etc/caddy/sitesolide.env; set +a; /var/tmp/caddy.new validate --config /etc/caddy/Caddyfile --adapter caddyfile'"
   ```

4. **Replace the binary and restart Caddy.** A reload does not load a new
   binary. Every site stops for about one second. Do not deploy during the
   restart. Never use `caddy stop` or `caddy start`, see
   [AGENTS.md](../AGENTS.md).

   ```bash
   ssh <server> 'sudo cp -p /usr/bin/caddy /usr/bin/caddy.previous && sudo install -m 0755 /var/tmp/caddy.new /usr/bin/caddy && sudo systemctl restart caddy && systemctl is-active caddy && caddy version'
   ```

5. **Check the sites.** Read the next run of the monitor
   (`journalctl -u sitesolide-monitor -n 3`), and open a site of each kind over
   HTTPS. If something is wrong, put the previous binary back:

   ```bash
   ssh <server> 'sudo install -m 0755 /usr/bin/caddy.previous /usr/bin/caddy && sudo systemctl restart caddy'
   ```

### Upgrading Bun

Every component and every project runs on `/usr/local/bin/bun`. Setup installs
the version that `bin/cli/pins.ts` pins, and refuses a download whose SHA-256
is not the pinned one. `sitesolide upgrade` does not change Bun, and nothing
upgrades it automatically.

1. **Change the pinned version**, in a checkout, if you maintain a release.
   `bun bin/update-pins.ts` gives the pinned and the newest versions.
   `bun bin/update-pins.ts bun <version>` pins another one: it rewrites
   `bin/cli/pins.ts` and `release.yml`. It takes each SHA-256 from the
   `SHASUMS256.txt` of the release and from GitHub, and stops if they differ.
   Read the diff, run `bin/test.sh`, commit, and make a release.
2. **Install it on the machine.** Run `sitesolide setup` again with that
   release. Setup also does each other step that its checks find missing, for
   example new sshd settings. Run it with `--dry-run` first to see the list.
   If the machine has a newer Bun than the pinned one, setup installs the
   pinned one.
3. **Check**: `ssh <server> '/usr/local/bin/bun --version'`.

A program that runs keeps its Bun until its next restart or deployment.

## Daily commands over SSH removed

**Release: 0.25.0.** `status`, `logs`, `secrets` and `restart` go through the
dashboard with a token, as `deploy` does. They no longer use SSH when the
configuration has a `server`. `sitesolide share` and the option `--api` are
removed.

1. **Before you install the new CLI**, check that the installation has the owner's
   token: `sitesolide login`. If not, create one, see
   [access.md](access.md#the-owners-own-token).
2. **Give access in the dashboard**, in the *Access* section of the site. The
   guests and the agent keys that exist do not change.
3. **Remove `--api`** from your scripts, and from your copy of the skill. Only
   `init` takes it.

What changes in the output:

- `status` shows the projects that the token reaches, with their general access. It
  no longer shows the dashboard, the portal, the ports and the memory of the
  machine. The home page of the dashboard shows the memory.
- `logs` returns 500 lines at most, not 1000. With `--json`, `at`, `unit` and
  `priority` are null.
- If the dashboard is down, read a journal over SSH:
  `ssh <server> 'sudo journalctl -u <slug> -n 50'`.

**Install the new CLI on each workstation before you upgrade the machine.** The
steward no longer has the routes that the old CLI calls over SSH for `secrets`,
`restart`, `share` and `deploy --adopt`.

You can go back to 0.24.0: run `sitesolide upgrade` with the old CLI first. It
installs the old steward again.

## Project rename removed

**Release: 0.25.0.** `sitesolide rename` and the button *Rename* of the dashboard
are removed. A slug does not change after the first deployment.

- **A project that you renamed before continues to work.** Its manifest can keep
  `formerSlugs`. Nothing reads this key. You can delete it.
- **The old name is free again.** A deployment from a checkout that still has the
  old `slug` no longer goes to the renamed project. It creates a second project.
  Before you upgrade, pull each checkout of a renamed project, and check its `slug`.
- `sitesolide upgrade` removes the unit `sitesolide-rename@.service`.

**To change a name now**, make a new project:

1. Write the new `slug` in `sitesolide.json`. Delete `port` and `domain`, if the
   manifest has them: the old project still holds them.
2. Deploy. To keep the new address closed, write `"portal": true` before you deploy.
3. Set the secrets again, and give access again. No command copies them.
4. Copy the data by hand, over SSH, from `/srv/sites/<old>/data` to
   `/srv/sites/<new>/data`. Stop the services of the two projects first. Give the
   files to the account `site-<new>`, then start the new project.
5. Check the new site and its data. Then run `sitesolide remove` from a checkout
   that has the old `slug`. This deletes the data of the old project.
6. Put `domain` back, deploy, then run `sitesolide domain --activate`. The domain
   does not answer between steps 5 and 6.

You can go back to 0.24.0. `sitesolide upgrade` of that release installs the unit
again.

## Access with a code removed

**Release: 0.24.0.** The general access *Anyone with the code* is removed, with
`sitesolide lock`, `sitesolide unlock` and the `lock` key of the manifest. A site
is Public or Restricted. For a client, use Restricted and give the client a
password, see [access.md](access.md#who-may-open-a-site).

**A static site can now be Restricted.** An app and a static site have the same
two choices.

Do these steps in this order. Do steps 1 and 2 **before you install the new CLI**:

1. **Find the sites that open with a code**, on the machine:

   ```bash
   sudo grep -lE '"lock"[[:space:]]*:' /srv/sites/*/sitesolide.json
   ```

2. **Give each of them another access**, in its *Access* section:

   - an app: choose *Restrict*, then give access to its guests. Or choose *Make
     public*;
   - a static site: the old release cannot restrict it. If everyone can read it,
     choose *Make public*. If not, run `sitesolide remove` in its folder. After
     step 4, write `"portal": true` in its `sitesolide.json` and deploy it again.
     The site is off between the two, and never open. `remove` deletes its guests
     and its [storage folder](manifest.md#storage): save the files of that folder first.

   A project that is off must be on first: `sitesolide enable`.
3. **Remove the `lock` key** from the `sitesolide.json` of these projects, in
   their repositories. The new CLI refuses the key.
4. **Install the new CLI, then upgrade the machine**:
   `sitesolide upgrade --dry-run`, then `sitesolide upgrade`. If a site still opens
   with a code, `upgrade` stops before it changes anything, and the site stays
   closed.
5. **Remove the files that nothing reads now.** This step is optional:

   ```bash
   sudo rm -f /etc/caddy/locks/verrous.caddy /etc/caddy/locks-codes.json
   sudo rm -rf /srv/garde
   sudo systemctl reload caddy
   ```

   Keep the folder `/etc/caddy/locks`: each site imports it, and it can hold the
   file that closes the dashboard outside the tailnet.

`upgrade` removes the two gatekeeper units `sitesolide-gatekeeper-code@.service`
and `sitesolide-gatekeeper-renew@.service`.

**An old backup.** `sitesolide restore` keeps closed each site that opened with a
code: it comes back Restricted.

**From 0.22.0.** Release 0.23.0 has no published binaries. Read its two sections
below too, and do their steps.

**Going back.** No procedure is tested.

## Egress proxy removed

**Release: 0.23.0.** The egress proxy and the `egress` key of the
manifest are removed. A project reaches the loopback only, or all the public
addresses with `"network": "outbound"`. A token without the outbound permission
cannot deploy a manifest with an `install`.

Do these steps in this order:

1. **Find the projects that use the key**, on the machine:

   ```bash
   sudo grep -l '"egress"' /srv/sites/*/sitesolide.json
   ```

2. **Change each of them before the upgrade.** Turn on a project that is off.
   Replace `egress` with `"network": "outbound"`, and deploy it. The project can
   then reach every public address. After the upgrade, the machine cannot read a
   manifest that keeps the key: it refuses changes to the project, and a
   deployment can stop with `edited-by-hand`. If this occurs, correct the
   manifest, then run `sitesolide deploy --force` with your token for every
   project.
3. **Check the tokens** that deploy a project with an `install`. You cannot change
   the permissions of a token: make a new one with the outbound network for the
   same projects, replace the old one where it is used, then revoke it. Or bundle
   the dependencies in `build` and remove `install`.
4. **Upgrade the machine**: `sitesolide upgrade --dry-run`, then
   `sitesolide upgrade`.
5. **Remove the proxy.** `upgrade` does not do this. The last command deletes
   the audit of the refused connections:

   ```bash
   sudo systemctl disable --now sitesolide-egress
   sudo rm /etc/systemd/system/sitesolide-egress.service /usr/local/lib/sitesolide/egress.js
   sudo systemctl daemon-reload
   sudo userdel sitesolide-egress
   sudo rm -r /var/lib/sitesolide-egress
   ```

The ports 3128 and 3129 stay reserved. The units of the projects thus do not
change.

**What `sitesolide upgrade` also brings:**

- The dashboard no longer has the service map. The *Overview* of a site still
  lists its services.
- The backups save the deployed code of each project, and `sitesolide restore`
  puts a lost server back, see [backups.md](backups.md#rebuild-a-lost-server).
- The monitor can send a [backup alert](monitoring.md#the-backup-alert). It is
  off until you set it.

**Going back.** Before step 5, install the CLI 0.22.0 again
(`SITESOLIDE_VERSION=v0.22.0`), then run `sitesolide upgrade`. The proxy is still
on the machine and starts to serve again. This procedure is not tested. After
step 5, deploy the proxy from a checkout of `v0.22.0` with
`bin/deploy-egress.sh` first.

## `deploy.sh` removed

**Release: 0.23.0.** The CLI is the only client. If a script or a CI
runs `deploy.sh`, install the CLI there and replace the command:

| `deploy.sh` | The CLI |
|---|---|
| `bash deploy.sh` | `sitesolide deploy` |
| `bash deploy.sh --dry-run` | `sitesolide deploy --dry-run` |
| `bash deploy.sh --force` | `sitesolide deploy --force` |
| `bash deploy.sh --status` | `sitesolide status` |
| `bash deploy.sh --logs --lines 100` | `sitesolide logs --lines 100` |

The two variables, `SITESOLIDE_API` and `SITESOLIDE_TOKEN`, stay the same.
`--archive` has no replacement. The CLI takes no folder: run it in the folder of
the project.

## Post-quantum connections, several installations and agent keys

**Release: 0.22.0.** This section is for a machine that runs 0.21.0. For an
older machine, upgrade one release at a time, and read the notes of each
release. The notes up to 0.21.0 are in [this file at that
tag](https://github.com/cthiriet/sitesolide/blob/v0.21.0/docs/upgrading.md).

**What changes on the machine:**

- Caddy serves TLS 1.3 only.
- The dashboard, its API and the portal accept only the hybrid key exchange
  X25519MLKEM768. The sites also accept X25519.
- sshd accepts only a hybrid key exchange.
- The machine runs Bun 1.4.5 in place of 1.3.14.
- The backups run restic 0.20.0 from restic's own release, at
  `/usr/local/bin/restic`, in place of Debian's package.
- The installer's folders in `/run` are created at boot. Before, a deployment
  with a token could fail after a reboot.

[SECURITY.md](../SECURITY.md) says what the hybrid protects.

**What changes on the workstation:** the shape of `config.json`, the place of
the token, the folder of the secrets, and the options that the CLI accepts.

### Check the clients first

- **SSH.** The workstation needs OpenSSH 8.5 or later (`ssh -V`).
- **Browsers.** The dashboard and the portal refuse a browser without the
  hybrid, for example on an iPhone before iOS 26.
- **`curl`, for a script that calls the API.** It must be built on OpenSSL 3.5 or
  later (`curl -V`). The curl of macOS does not have the hybrid.
- **The CLI from a checkout.** It needs Bun 1.4.5 or later on the workstation.
  Bun 1.3.14 does not have the hybrid. The binary contains its own Bun.

### Upgrade to 0.22.0, in this order

1. **Install the new CLI.**
2. **Change the shape of `config.json`, then move the token and the secrets.**
   Do the steps of
   [Several installations](#several-installations-in-one-configuration-and-no-token-on-disk).
   Until then, every command that reads the file of 0.21.0 stops with
   `has settings outside installations`.
3. **Install Bun 1.4.5 on the machine.** If you do not, the monitor reports the
   dashboard and the portal as down. Use the address and the account that the
   configuration names:

   ```bash
   sitesolide setup <user@host> --zone <zone> --email <address> --dry-run
   sitesolide setup <user@host> --zone <zone> --email <address>
   ```

   The dry run must show `bun` and `ssh` as `[todo]`. It also shows any
   component that the machine does not have. The `ssh` step installs the new
   sshd settings and checks them with a second login. If that login fails, the
   previous settings come back after two minutes.

   **Setup only reads some machines:** a machine that setup did not install,
   and a machine that the configuration names by its tailnet name because you
   closed port 22. On such a machine, install Bun by hand:

   ```bash
   ssh <server> 'cd "$(mktemp -d)" && curl -fsSLO https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-linux-x64.zip && echo "94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb  bun-linux-x64.zip" | sha256sum -c - && unzip -q bun-linux-x64.zip && sudo install -m 0755 bun-linux-x64/bun /usr/local/bin/bun.new && sudo mv -f /usr/local/bin/bun.new /usr/local/bin/bun'
   ```

   This is the build for an x86-64 processor with AVX2. For another processor,
   change the name of the build and its SHA-256 in the command:

   | Processor | Build | SHA-256 |
   |---|---|---|
   | x86-64 without AVX2 | `bun-linux-x64-baseline` | `dcb23a18a1c2fff12d57bcef696dbbb42eb67fde29f43816ecb595459a24c463` |
   | ARM 64-bit | `bun-linux-aarch64` | `18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84` |

4. **Upgrade the machine.** On a machine that setup only reads, this step also
   installs the new sshd settings:

   ```bash
   sitesolide upgrade --dry-run
   sitesolide upgrade
   ```

5. **Refresh the units of the projects.** The main unit of a project that has
   only scheduled services gains the lines that limit its ports. The monitor
   reports the project until you do this. The other projects do not restart if
   their units are current.

   ```bash
   sitesolide refresh --all --dry-run
   sitesolide refresh --all
   ```

6. **Deploy each app that has its own domain.** Run `sitesolide deploy` in its
   folder. No `--force` is necessary. Until then, the domain keeps its previous
   TLS settings. A static site with its own domain needs no deployment.
7. **Deploy each restricted site** before you give it an
   [agent key](#agent-keys).
8. **Remove unknown options from your scripts**, see
   [Options removed](#options-removed).

The manifest has a new key, [`unsaved`](manifest.md#unsaved): a folder that the
backups do not copy.

### What blocks the way back to 0.21.0

No procedure to go back is tested. Do not start this upgrade if you must be
able to go back. These points block the way back:

- 0.21.0 reads every Caddy block of an app of this release as edited by hand.
  Its `upgrade` stops at the first one.
- The blocks of the dashboard and the portal import `tls-zone-strict`. The
  Caddyfile of 0.21.0 does not define it, so Caddy refuses the configuration.
- 0.21.0 reads only a flat `config.json`, and keeps the token in a file.
- The steward of 0.21.0 deletes every agent key at its next write.

### Several installations in one configuration, and no token on disk

**Release: 0.22.0.** This change is on the workstation only.

`~/.config/sitesolide/config.json` now holds each installation under its zone.
`--on <zone>` or `SITESOLIDE_ON` names the installation of a command, see
[commands.md](commands.md#the-configuration-and-several-installations). The CLI
no longer keeps the token on the workstation. It reads the token from 1Password
with the `op` CLI, or from `SITESOLIDE_TOKEN`.

1. **Edit `config.json` by hand.** Put every setting in an entry of
   `installations`, with the zone as its key:

   ```json
   {
     "installations": {
       "example.com": { "server": "deploy@203.0.113.10", "email": "you@example.com" }
     }
   }
   ```

   Keep each other setting of the old file in the entry, for example
   `tailnetOnly`, `sshFrom`, `sshInterface`, `tailscale` or `vault`. Remove
   `zone` and `dns`.
2. **Add each other installation.** If you used `SITESOLIDE_CONFIG_DIR` for a
   second installation, add it to the same file: run
   `sitesolide init --zone <its zone> ...` without the variable. The variable
   still moves the whole folder.
3. **Move the token.** Copy the owner's token from
   `~/.config/sitesolide/secrets/team-token` into 1Password, or create a new
   one on the dashboard's *Tokens* page. Then give its reference and check it:

   ```bash
   sitesolide init --zone <zone> --token "op://<vault>/<item>/<field>"
   sitesolide login
   ```

   Delete `secrets/team-token` and `secrets/team-token-api`: nothing reads
   them. If you created a new token, revoke the old one on the *Tokens* page.
   An agent or a CI that uses `SITESOLIDE_API` and `SITESOLIDE_TOKEN` changes
   nothing.
4. **Move the secrets of the workstation.** Move each `<slug>.env` file from
   `~/.config/sitesolide/secrets/` to `~/.config/sitesolide/secrets/<zone>/`.
   If the entry has a `vault` setting, do not move them.

`sitesolide login` now only checks the token, and writes nothing. The options
`--owner`, `--url` and `--token-stdin` of `login` are removed.

### Options removed

**Release: 0.22.0.** The CLI refuses an option that a command does not take,
over SSH also. Before, some commands ignored it. Remove these from your scripts:

- `setup --dns`: Cloudflare is the only DNS provider.
- `setup --any-os`: setup installs Debian 13 only.
- `setup --minimal`: setup always installs the backups. On a machine that you
  set up with it, `upgrade` reports them as missing. Run `sitesolide setup`
  again to install them.

`sitesolide init --zone <zone> --token "op://<vault>/<item>/<field>"` is new. It
writes the entry of a person who deploys with a token and has no SSH access.

### The monitor's alert webhook removed

**Release: 0.22.0.** The monitor no longer sends a message to a chat. Use the
heartbeat, see [monitoring.md](monitoring.md). The dashboard's Issues and the
journal also show each failure.

The monitor ignores `ALERT_WEBHOOK_URL` and `ALERT_WEBHOOK_FORMAT`. You can
remove them from `dashboard-monitor.env`, in the *Secrets* of the **dashboard**
site. `status.json` no longer has the fields `webhook` and `undelivered`.

If you deploy the monitor by hand before the dashboard, the dashboard shows the
heartbeat as unknown until you deploy it.

### Agent keys

**Release: 0.22.0.** A script or an AI agent can open a restricted site with a
key in the `Sitesolide-Key` header. The owner creates a key in the *Access*
section of the site. See
[access.md](access.md) and [portal/README.md](../portal/README.md#agent-keys).

**Deploy each restricted site before you give it a key.** Run
`sitesolide deploy` in its folder. No `--force` is necessary. Until then, the
portal refuses every key with
`{"error":"this site's block predates agent keys: deploy the site again"}`.
The new block removes the key before the request reaches the site. The block of
a public site gains the same protection at its next deployment.

**If an app reads the role**, add a third value to it: `X-Sitesolide-Role` can
now be `agent`, with the name of the key in `X-Sitesolide-Agent`.

## Notes of earlier releases

These changes came with 0.21.0 or earlier. If your machine already runs 0.21.0,
you completed them. They stay here because a message of the CLI or another page
points to them. To go back from one of these releases, see [this file at tag
0.21.0](https://github.com/cthiriet/sitesolide/blob/v0.21.0/docs/upgrading.md).

### Manual DNS removed

**Release: 0.21.0.** Cloudflare is the only DNS provider. The `manual` mode,
with one certificate for each name of the zone, is removed. `--skip-dns` stays:
Cloudflare gives the certificates, and you create the records.

On a Cloudflare zone, there is nothing to do.

A machine that you set up with manual DNS (`"dns": "manual"` in `config.json`)
continues to serve its sites. Do one of these:

- **Move the DNS of the zone to Cloudflare.** At the registrar, change the name
  servers to Cloudflare's. Create a token, see
  [dns/cloudflare.md](dns/cloudflare.md). Then run setup from the workstation
  that installed the machine:

  ```bash
  read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN
  sitesolide setup <user@host> --zone <zone> --email <address>
  ```

  Setup builds Caddy with Cloudflare's module, installs the token and restarts
  Caddy. Then delete the old list of names: `sudo rm /etc/caddy/zone-names`.
- **Or keep the CLI at 0.20.1**, the last release that knows manual DNS. Do not
  deploy to that machine with a later release: a new site would get no
  certificate.

### Company sign-in removed

**Release: 0.21.0.** Nobody signs in with a company account. OpenID Connect,
the *People* page, roles, domain grants (`@acme.com`) and tokens of people are
removed. What stays: the owner, guests with password access, general access for
each site, and the tokens that the owner creates. See [access.md](access.md).

**For an app that reads the headers of the portal:** the portal no longer sets
`X-Sitesolide-User` and `X-Sitesolide-User-Name`. `X-Sitesolide-Role` is `admin`
for the owner and `visitor` for a guest.

**In the CLI:** `sitesolide people` is removed.

`sitesolide upgrade` deploys everything. If you deploy by hand, deploy the
portal, then the steward (`bin/deploy-steward.sh`), then the dashboard.

**The old data stays on the machine, and the code ignores it:**

- **People and domains in `/var/lib/sitesolide-steward/access.json`.** The
  steward removes them at the next change of an access or a project. Until
  then, its journal says `access.json names <n> people, domains or creators
  from company sign-in`. Guests with a password do not change. If a person
  still needs a site, give them access in its *Access* section.
- **Tokens of people.** The dashboard refuses them with the reason `person`.
  Revoke them on the *Tokens* page. To take back a project that such a token
  created, run `sitesolide deploy --adopt` in its folder.
- **`OIDC_*` lines in `portal.env`.** The portal ignores them, and its journal
  says so at each start.

**To clean the machine**, do these optional steps after the upgrade:

1. Remove the `OIDC_*` lines of `/etc/sitesolide/portal.env`, in the
   dashboard's *Secrets* section, or as root:

   ```bash
   ssh <server> "sudo sed -i '/^OIDC_/d' /etc/sitesolide/portal.env"
   ssh <server> "sudo systemctl restart portal"
   ```

2. Revoke the client at the identity provider. Its secret was on the machine.
3. Delete the files that nothing reads:

   ```bash
   ssh <server> 'sudo rm -f /etc/sitesolide-portal/assertion.key /var/lib/sitesolide-steward/assertion.pub /var/lib/sitesolide-steward/member-sessions.json /var/lib/sitesolide-steward/creations.json'
   ```

### SSH closes to the internet

**Release: 0.21.0.** You can limit port 22 to some networks (`--ssh-from`) or
to an interface (`--ssh-interface tailscale0`). `--tailscale` joins the machine
to a tailnet, and `--host-key` pins the host key. The sshd settings accept only
the deploy account, refuse forwarding, and keep modern algorithms. Port 22 stays
open until you close it. See [ssh.md](ssh.md).

**Before the upgrade, check that nobody else logs in over SSH.** The new
settings refuse every other account, for example the account of an agent or a
backup:

```bash
ssh deploy@<machine> "sudo journalctl -u ssh --since -30d | grep -o 'Accepted [a-z-]* for [^ ]*' | sort | uniq -c"
```

Each line must name the deploy account. Your ssh client must not offer more
than five keys (`MaxAuthTries 5`), see [ssh.md](ssh.md#the-sshd-settings).

**To close port 22 on a machine in service, do the three phases below.** Check
each phase before you start the next. Keep a second terminal logged in over the
public address until you have checked phase 2. An open session stays open
through every change.

**Warning:** do not run the `setup` of 0.20.1 or earlier on a machine that you
closed this way. It opens port 22 to all in ufw.

#### Phase 0: prepare the way back in

1. Set a password for root, and keep it in your password manager:
   `ssh deploy@<machine> sudo passwd root`. It works in the provider's console
   only. sshd refuses root and passwords.
2. Open the machine's console at the provider (at Hetzner: *Servers*, the
   machine, *Console*). Log in as root, run `ufw status`, log out. Use this
   console if ufw or sshd refuses you.
3. Find the firewall that the provider applies to the machine (at Hetzner:
   *Firewalls*). Check that you can edit its rules in the console, or read them
   with the provider's CLI, for example `hcloud firewall describe <firewall>`.

**Rollback:** `sudo passwd -l root` locks the password again. Then only the
provider's rescue system stays as a way in without SSH.

#### Phase 1: add the tailnet

Port 22 stays open to all. The tailnet becomes a second way in.

1. Prepare the tailnet, see [ssh.md](ssh.md#before-setup-the-tailnets-settings).
   You need the tag, a grant from your devices to `tag:server` on `tcp:22` with
   nothing back, and Tailnet Lock. You also need an auth key for one use,
   pre-approved, with the tag `tag:server`.
2. Run `sitesolide upgrade --dry-run`, then `sitesolide upgrade`.
3. Join the tailnet over the public address, with the server as the
   configuration names it:

   ```bash
   sitesolide setup --dry-run deploy@<public address> --zone <your zone> --email <you> --tailscale
   op read "op://<vault>/<item>/credential" | sitesolide setup deploy@<public address> --zone <your zone> --email <you> --tailscale --tailscale-key-stdin
   ```

   Read the dry run first. Every other step must read `[done]`.

   Setup only reads a machine that it did not install, and the dry run says so.
   On such a machine, install Tailscale by hand:

   ```bash
   ssh deploy@<public address>
   curl -fsSL https://pkgs.tailscale.com/stable/debian/trixie.noarmor.gpg | sudo tee /usr/share/keyrings/tailscale-archive-keyring.gpg >/dev/null
   gpg --show-keys --with-colons /usr/share/keyrings/tailscale-archive-keyring.gpg | grep '^fpr'
   ```

   The fingerprint must be `2596A99EAAB33821893C0A79458CA832957F5868`. Then
   continue on the machine:

   ```bash
   echo "deb [signed-by=/usr/share/keyrings/tailscale-archive-keyring.gpg] https://pkgs.tailscale.com/stable/debian trixie main" | sudo tee /etc/apt/sources.list.d/tailscale.list
   sudo apt-get update && sudo apt-get install -y tailscale
   read -rs key && printf '%s' "$key" | sudo install -m 600 /dev/stdin /run/tailscale.key && unset key
   sudo tailscale up --auth-key=file:/run/tailscale.key --advertise-tags=tag:server --ssh=false --accept-dns=false --accept-routes=false
   sudo rm /run/tailscale.key
   ```

4. If Tailnet Lock is on, sign the node from a signing device.
   `tailscale lock status` lists the node. `tailscale lock sign <node key>`
   signs it.
5. Check from the workstation, in the tailnet:

   ```bash
   ssh deploy@<tailnet name> 'tailscale status --self; ip -o addr show tailscale0'
   ssh-keygen -lF <tailnet name>
   ssh-keygen -lF <public address>
   ```

   The two fingerprints must be the same.

**Rollback:** run
`ssh deploy@<public address> 'sudo tailscale logout; sudo apt-get purge -y tailscale'`.
Remove the machine from the tailnet's admin console. Remove `"tailscale"` from
the entry in `~/.config/sitesolide/config.json`.

#### Phase 2: close port 22 to the internet

1. Put the tailnet name in the configuration, and check it:

   ```bash
   sitesolide init --server deploy@<tailnet name> --zone <your zone> --email <you>
   ssh deploy@<tailnet name> true
   ```

2. Close the port in ufw, over the tailnet. `upgrade` refuses if its own
   connection does not arrive on `tailscale0`. It records the access in the
   configuration.

   ```bash
   sitesolide upgrade --dry-run --ssh-interface tailscale0
   sitesolide upgrade --ssh-interface tailscale0
   ```

   Use `upgrade`, not `setup`: with the tailnet name, setup only reads this
   machine.
3. Delete the rule for TCP 22 at the provider's firewall, in its console. Do
   this only after `ssh deploy@<tailnet name> true` succeeds.
4. Check from a network outside the tailnet, for example a phone's connection:
   `nc -vz -w 5 <public address> 22` must time out, and
   `curl -sI https://<your zone>` must answer.
5. Check from the tailnet: `ssh deploy@<tailnet name> true` must succeed, and
   `sitesolide upgrade --dry-run` must show each component `up to date`.

**Rollback if SSH works over the tailnet:** run these commands, then put the
rule for TCP 22 back in the provider's console:

```bash
sitesolide upgrade --ssh-public
sitesolide init --server deploy@<public address> --zone <your zone> --email <you>
```

**Rollback if SSH does not work:**

1. Put the rule for TCP 22 back in the provider's console. At Hetzner, you can
   use `hcloud firewall add-rule <firewall> --direction in --protocol tcp --port 22 --source-ips 0.0.0.0/0 --source-ips ::/0`.
2. In the machine's console, as root, run `ufw allow 22/tcp`.
3. Over the public address, run
   `sitesolide init --server deploy@<public address> ...`, then
   `sitesolide upgrade --ssh-public`.

See [ssh.md](ssh.md#the-way-back-in).

### Installs and outbound projects stay off private networks

**Release: 0.21.0.** A manifest's `install` and every unit with
`"network": "outbound"` can no longer reach these addresses:

- the cloud's metadata service (169.254.169.254) and all of link-local;
- multicast;
- the private ranges 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10
  and fc00::/7.

An outbound unit keeps the loopback. An `install` can use only the address
families `AF_UNIX`, `AF_INET`, `AF_INET6` and `AF_NETLINK`. See [manifest.md](manifest.md#network).

Do these steps in this order:

1. **Check the resolver.** Read `/etc/resolv.conf` on the machine:

   ```bash
   ssh <server> cat /etc/resolv.conf
   ```

   There is nothing to do if it lists `nameserver 127.0.0.53`, or public
   addresses only.

   You must change it if it lists an address in the ranges above, or a loopback
   address other than 127.0.0.53. Examples: 169.254.169.254 at GCP, x.x.x.2 or
   169.254.169.253 at AWS. Without the change, the outbound projects and the
   installs resolve no name after the upgrade. Put systemd-resolved in front of
   that resolver, as root:

   ```bash
   sudo apt-get install -y systemd-resolved
   sudo mkdir -p /etc/systemd/resolved.conf.d
   printf '[Resolve]\nDNS=<the addresses resolv.conf listed>\n' | sudo tee /etc/systemd/resolved.conf.d/upstream.conf
   sudo systemctl restart systemd-resolved
   cat /etc/resolv.conf            # nameserver 127.0.0.53
   resolvectl query example.com    # answers
   ```

2. **Declare the private networks.** If an outbound project uses an address in
   those ranges, for example a database, add
   `"privateNetworks": ["<its range>"]` to its manifest. Only the owner's token
   can deploy it.
3. **Upgrade the machine**: `sitesolide upgrade --dry-run`, then
   `sitesolide upgrade`.
4. **Deploy each outbound project again**, and each project with an `install`.
   No `--force` is necessary. `systemctl cat <slug>` must then show an
   `IPAddressDeny=` line.
5. **Correct the installs that now fail.** An `install` needs a token with the
   outbound permission. Deploy with such a token, or bundle the dependencies
   in `build` and remove `install`.

### The bare domain, a project's domain

**Release: 0.14.0.** The bare domain belongs to the project that declares it:
`"domain": { "name": "<zone>" }`, then `sitesolide domain --activate`. Until a
project declares it, it answers 404. `www.<zone>` redirects to it. See [the
manifest's `domain`](manifest.md#domain).

**If the machine still has a folder named after the zone**
(`/srv/sites/<zone>/public`), `bin/deploy-caddy.sh` stops before it writes
anything, because nothing would serve that folder. `sitesolide upgrade` and the
deployment of any app stop with it. If nothing must be served there, empty the
folder. Otherwise, make the site a project:

1. Write a manifest that declares the zone. For a static site:

   ```json
   { "slug": "home", "publicDir": "public", "domain": { "name": "<zone>" } }
   ```

   Choose any slug except `landing`. Run `sitesolide deploy`, then check
   `https://home.<zone>`.
2. Run `sitesolide domain --activate`. The bare domain continues to serve the
   old folder for now.
3. Run `sitesolide upgrade`. The bare domain now serves `home`, and
   `www.<zone>` redirects to it.
4. Check the site. Then delete the old folder by hand, with its unit, its
   secrets files and its `data/`. `data/` can hold what visitors sent.

### A second block of service ports

**Release: 0.14.0.** The services can listen on a second block of ports, 21000
to 29999, beside 3000 to 3099. The existing projects keep their ports. A
machine must open the second block before a project can use it. Until then,
`deploy` refuses such a port, with
`the server has not opened the second block of service ports` over SSH, or
`second-block-closed` with a token. [concepts.md](concepts.md#the-loopback-rule)
says why the order below is necessary.

**To open the second block**, do these steps in this order:

1. **Upgrade the machine**: `sitesolide upgrade`. It must run to its end.
2. **Refresh the units of every project.** Each unit gains
   `SocketBindDeny=21000-29999`, and its project restarts:

   ```bash
   sitesolide refresh --all
   ```

   The summary lists each unit that it keeps because you edited it. For such a
   unit, run `sitesolide deploy --force` in the folder of the project. Or add
   the line by hand, run `systemctl daemon-reload`, and restart the unit. Do the
   same for the unit of an old landing, if it runs as a `site-` account:
   `refresh` does not change it.

   Check that this command prints nothing:

   ```bash
   ssh <server> 'for unit in /etc/systemd/system/*.service; do [ -f "$unit" ] || continue; case "$unit" in *@.service) continue ;; esac; name=${unit##*/}; systemctl show -p User --value "$name" | grep -q "^site-" && ! systemctl show -p SocketBindDeny "$name" | grep -qx "SocketBindDeny=21000-29999" && echo "$name"; done'
   ```

3. **Install the loopback rule with both blocks**, from a checkout or from the
   folder where the binary unpacks its scripts:

   ```bash
   bin/deploy-loopback.sh close
   ```

   The script reads the machine first. It changes nothing in these cases:

   - a unit that runs as a project's account lacks a `SocketBindDeny=` line;
   - the backups or the installer are older than this release;
   - a program already listens on a port of the second block that no project
     declares, or that belongs to another account;
   - `systemctl` fails or gives an incomplete answer.

   The script names the unit or the process. A scheduled run that started
   before the refresh can hold a port for up to 24 hours. Stop it or wait for
   its end, then run the script again.

   The script then reserves both blocks in
   `/etc/sysctl.d/90-sitesolide-service-ports.conf`, installs the rule and
   checks it. If a check fails, it puts the previous rule back. The mode
   `observe` does not open the block.

   Check the rule and the reserved ports:

   ```bash
   ssh <server> 'sudo nft list table inet sitesolide_boucle | grep -m1 "ct state new"; cat /proc/sys/net/ipv4/ip_local_reserved_ports'
   # -> oifname "lo" tcp dport { 3000-3099, 21000-29999 } ct state new counter packets ... reject with tcp reset
   # -> 3000-3099,21000-29999
   ```

**After you open it:**

- `deploy` gives a port of the first block while one is free, then a port of
  the second block. It refuses every port outside the two blocks.
- If `deploy` wrote a port of the second block into `sitesolide.json` before
  you opened the block, deploy again. Or set a free port of the first block.
- A project that listens on a port of the second block without a declaration
  fails with `EPERM`. Declare a service with that port.
- The monitor also reports a program that listens on a port of the second block
  without a declaration.
- **Use this release's CLI on every workstation.** An older CLI writes a unit
  without the new line. Such a unit could take the port of another project.
  Each deployment then warns, and the monitor reports the unit as critical. The
  heartbeat fails too, and that is what alerts you. Run
  `sitesolide refresh --all` to correct the unit.

**Warning:** `bin/deploy-loopback.sh remove` removes the whole rule, for the two
blocks. The services are then no longer isolated from one another. It also
removes the file of the reserved ports, which the kernel releases at the next
boot.
