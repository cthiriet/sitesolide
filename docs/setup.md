# Setting up a machine in one command

`sitesolide setup` does the whole base install of [install.md](install.md), the
hardening a fresh machine needs included, in one command. It takes a machine
that exists already, by its SSH address: typed alone, it prints its usage and
stops. It can be run again at any time: on a machine already installed it
reads everything and changes nothing, and after a failure it starts again at
the step that failed.

```bash
export CLOUDFLARE_API_TOKEN=...          # or --cloudflare-token-stdin, or typed when asked
sitesolide setup root@203.0.113.10 --zone example.com --email you@example.com
```

## What you need first

- **A fresh Debian 13 machine**, from any provider, reachable as `root` with
  your SSH key, or as an account with passwordless sudo. Setup refuses another
  system unless `--any-os` says to go on at your own risk.
- **A domain, at any registrar.** Where Cloudflare serves its DNS, setup
  creates the records through its API and Caddy obtains one wildcard
  certificate, with a token from
  [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens)
  holding `Zone / Zone / Read` and `Zone / DNS / Edit` on that zone alone.
  Anywhere else, `--dns manual`: you create two records by hand. See
  [DNS](#dns).
- **Your SSH key loaded** in the agent: setup never prompts, and accepts the
  machine's host key on first contact only.

## The steps

Each step is a check that only reads, and a run that does what the check found
missing. The output is a checklist: `[done]` already there, `[ok]` done now,
`[skip]` left out, `[fail]` the step that stopped the run.

| Step | Done when | What it changes on the machine |
|---|---|---|
| preflight | always read | nothing: system, architecture, free disk, sudo, addresses, tailnet addresses, ssh port |
| configuration | `config.json` names this server and zone | your workstation: `~/.config/sitesolide/config.json`, and `setup.json` beside it |
| dns | `x<random>.<zone>` and `<zone>` resolve to the machine | Cloudflare, through its API: `<zone>` and `*.<zone>`, an A each, an AAAA each when the machine has an IPv6, its tailnet addresses under `--tailnet-only`; skipped under `--dns manual` and `--skip-dns`, which list them for you to create |
| packages | sudo ufw fail2ban unattended-upgrades rsync git curl unzip installed, `nft` present | apt; fail2ban installed without being started |
| account | the deploy account exists, `sudo -n` works for it, it holds the operator's keys | `useradd`, `/etc/sudoers.d/90-sitesolide-<user>`, its `authorized_keys` |
| firewall | ufw active, incoming denied, 80 and 443 allowed, on tailscale0 alone under `--tailnet-only`, the ssh port allowed as `--ssh-from` and `--ssh-interface` say, else to all | ufw; a restriction only once this connection proves it arrives by it, see [ssh.md](ssh.md). ufw filters every interface but tailscale0: there [the tailnet's policy](#on-tailscale0-the-tailnets-policy-is-the-firewall) does |
| updates | `apt-config` shows the two `APT::Periodic` settings at 1 | `/etc/apt/apt.conf.d/20auto-upgrades` |
| resolver | systemd-resolved absent, or `/etc/systemd/resolved.conf.d/no-llmnr.conf` says `LLMNR=no` and `MulticastDNS=no` and systemd-resolved listens on no port 5355 | that file, then `systemctl try-restart systemd-resolved`: by default it answers LLMNR on every interface, the tailnet's included |
| directories | `/srv/sites`, `/srv/api`, `/srv/data` exist | `mkdir` |
| ssh | `sshd -T` says no root login, no password, no keyboard-interactive, the deploy account alone, no forwarding, modern algorithms | `/etc/ssh/sshd_config.d/00-sitesolide.conf`, `systemctl reload ssh`, see [ssh.md](ssh.md#the-sshd-settings) |
| fail2ban | enabled and active | `systemctl enable fail2ban`, a restart, your address spared for the run |
| tailscale | with `--tailscale` only: joined, tagged, Tailscale SSH off | Tailscale's apt repository, its key checked, `tailscale up` with the auth key, see [ssh.md](ssh.md#a-tailnet) |
| caddy | the package installed and Cloudflare's module listed, `dns.providers.cloudflare`, the package held; none of the two under `--dns manual` | Caddy's apt repository, then Caddy built on the machine with the module by `infra/caddy/build.sh`, from pinned versions; `apt-mark hold caddy`, so that no apt upgrade puts back a binary without the module ([upgrading Caddy](upgrading.md#upgrading-caddy)) |
| bun | `/usr/local/bin/bun` exists and says the pinned version | Bun's release zip at the version `bin/cli/pins.ts` pins, checked against its pinned SHA-256 before it is opened ([upgrading Bun](upgrading.md#upgrading-bun)) |
| dns-credentials | `/etc/caddy/cloudflare.env` root:caddy 0640, holding the token given, and a running Caddy started after it was written | that file, once the token is proven against the zone, any other DNS credential it held kept; a restart of Caddy when the token changes on a running machine, since Caddy reads it at its start, unless the next step restarts it |
| tls-zone | `/etc/caddy/tls-zone.caddy` root:root 0644, the zone's `tls` block: Cloudflare's DNS challenge, or `on_demand` | that file; `/etc/caddy/zone-names` under `--dns manual`; a restart of Caddy when it changes on a running machine |
| dns-leftovers | `/etc/caddy/cloudflare.env` holds no credential the policy in place does not read | the others taken out, Cloudflare's token under `--dns manual`, a removed provider's under either, once the new policy is in service: a switch keeps them until then |
| resolution | this workstation resolves the zone and its wildcard to the machine | nothing: it waits, ten minutes at most, thirty when the records are made by hand |
| caddy-zone | `/etc/caddy/sitesolide.env` and `domaines.map` exist | `bin/deploy-caddy.sh`, which stops there on a first install |
| caddy-unit | the drop-in present, `Restart=always`, the zone variables loaded, Caddy active | the drop-in, `daemon-reload`, `systemctl restart caddy` |
| caddy-config | the Caddyfile is sitesolide's, Caddy active | `bin/deploy-caddy.sh` |
| api | `sitesolide-api` active and enabled | `bin/deploy-api.sh` |
| gatekeeper | its code and both unit templates present | `bin/deploy-gatekeeper.sh` |
| dashboard-password | `/etc/sitesolide/dashboard.env` exists | `bin/dashboard-password.sh`, which shows the password once |
| dashboard | `dashboard` active | `sitesolide deploy` in `dashboard/` |
| steward | `sitesolide-steward` active, its code present | `bin/deploy-steward.sh` |
| collector | its timer enabled and active, its code present | `bin/deploy-collector.sh` |
| portal-password | `/etc/sitesolide/portal.env` exists | the `site-portal` account, then the file, site-portal 0600 |
| portal | `portal` active | `sitesolide deploy` in `portal/` |
| loopback | the `sitesolide_boucle` table loaded, its unit enabled | `bin/deploy-loopback.sh close` |
| monitor | its timer enabled and active | `bin/deploy-monitor.sh` |
| backups | the backup timer enabled and active | `bin/deploy-backup.sh install`, `bin/deploy-steward.sh`, `bin/deploy-backup.sh enable` |
| installer | its code and unit template present | `bin/deploy-installer.sh` |
| egress | the proxy active, the steward restarted since | `bin/deploy-egress.sh`, `bin/deploy-steward.sh` |

`--minimal` leaves out the backups and the egress proxy; running setup again
without it adds them. It never leaves out the installer: every deployment
goes through it, the owner's included. Caddy is only ever touched through `bin/deploy-caddy.sh` and
`systemctl`, never `caddy stop` nor `caddy start`. A component already active
is never deployed again: bringing the installed components to a newer
release's code is `sitesolide upgrade`'s, with these same checks and scripts,
see [upgrading.md](upgrading.md).

The records are made at the start, so that they propagate while the machine
installs; the scripts that follow probe the sites by name from your
workstation, which is why `resolution` waits for them before Caddy.

## Root, ssh and lockout

Connected as `root`, setup creates the deploy account (`--user`, `deploy` by
default) and does everything that needs root first. Only then does it close
ssh to root and to passwords, in this order: a new login as the deploy
account, running `sudo -n true`, must succeed; the drop-in is written and
checked with `sshd -t`; a timer is armed to withdraw it two minutes later;
sshd is reloaded; a second new login as the deploy account must find the
settings in effect, and only that disarms the timer. If the first login
fails, sshd is not touched. If anything fails after the reload, root login and
passwords come back on their own within two minutes.

Until the account step has made the deploy account, nothing logs in as it:
every check and every run goes through the root session, a `--dry-run` on a
fresh machine included. From the ssh step on, every step runs as the deploy
account, and so does a later run: `setup.json` records that root is closed,
and `sitesolide setup root@...` again goes straight to `deploy`.

Who reaches port 22 at all is `--ssh-from`, `--ssh-interface` and
`--ssh-public`, recorded in the configuration and never widened by a run
without them; `--tailscale` joins a tailnet so that port 22 can close to the
internet; `--host-key SHA256:...` checks the host key before the first
login. All of it is in [ssh.md](ssh.md).

## fail2ban, and not banning yourself

fail2ban counts refused logins, and a ban refuses every connection to the ssh
port, the session running the install included. So setup never logs in as an
account that does not exist, its package is installed without being started,
and it is only started in the last hardening step, once ssh is closed. Your
workstation's address, as the machine sees it, is spared while it starts and
until the end of the run, then withdrawn without a reload; nothing already
banned is ever unbanned by setup.

If the machine stops answering ssh during a run, the report says so: a ban
lasts 10 minutes by default. From the provider's console,
`sudo fail2ban-client status sshd` lists the banned addresses, and
`sudo fail2ban-client set sshd unbanip <address>` lifts one. Then run the same
command again.
Connected as a sudoer instead of root, setup checks the same things and does
what is missing through `sudo -n`, that account being the deploy account
unless `--user` names another.

## Resuming

Run the same command again. The report of a failure names the step, the end
of what it printed, and the command that shows more, such as
`ssh deploy@203.0.113.10 'sudo journalctl -u sitesolide-api -n 50'`. Nothing
is kept on the workstation about how far a run went: the checks read it on the
machine every time.

## What setup refuses

Before anything leaves your workstation it reads the configuration in place.
One that names **another server, another zone or another account** stops it:
that file may point at a machine in service, and setup touches neither. A
second installation gets its own folder:

```bash
sitesolide setup root@203.0.113.20 --zone test.example.com --email you@example.com --config-dir ~/.config/sitesolide-test
SITESOLIDE_CONFIG_DIR=~/.config/sitesolide-test sitesolide deploy
```

Every command reads `SITESOLIDE_CONFIG_DIR`, the scripts of `bin/` included.

A configuration that names **this very machine** without setup's own record of
installing it, `setup.json`, means it was installed another way: setup only
reads it, reports when every step is done, and refuses otherwise. On the
machine itself, a zone file naming another zone stops it too, and so does
one that says `SITESOLIDE_TAILNET_ONLY=1` when neither the configuration
nor `--tailnet-only` does, see [the mode](#what-the-mode-changes).

DNS records that **point elsewhere**, a CNAME where an address should be, an
AAAA when the machine has no IPv6, or a record proxied through Cloudflare are
listed and refused, and nothing is written. `--dns-replace` replaces them: the
owner's decision, never a default.

## The DNS credentials and the passwords

Cloudflare's token comes from `CLOUDFLARE_API_TOKEN`, from standard input
with `--cloudflare-token-stdin` (the token alone, or a
`CLOUDFLARE_API_TOKEN=` line), or from a prompt that does not echo; there is
no option that takes it as an argument. It is asked for only when a step
needs it: once the records resolve and the file is on the machine, a later
run needs none. It reaches Cloudflare in a header, and the machine inside a
script on ssh's standard input, where Caddy keeps it in
`/etc/caddy/cloudflare.env`, root:caddy 0640, to renew the wildcard. It is
never printed, and the scripts setup launches do not inherit it. Given on a
later run and different from the one on the machine, it replaces it, and
Caddy reads it at its next start. See [dns/cloudflare.md](dns/cloudflare.md).

**Make it for the zone alone.** It stays on the machine for as long as it
serves the zone: a token that can also change other zones, or the whole
account, would be one break-in away from all of it. `CLOUDFLARE_API_TOKEN` is
wrangler's variable too, and often holds such a token: setup lays whatever
it holds.

The dashboard's password is drawn by `bin/dashboard-password.sh` and shown once
on standard error. The portal's, the owner's password at the sign-in of
restricted sites, is drawn on your workstation, its argon2id hash written to
the machine, and the password shown once at the end of the run, on standard
error, even when the run fails afterwards. Neither is ever drawn again
by a later run, and neither appears in a `--json` event: both are changed from
the dashboard. The dashboard's password signs in until you register a
passkey, with `sitesolide passkey link`; after that, passkeys alone sign in
to the dashboard, see [commands.md](commands.md#passkeys).

## DNS

`--dns` says who serves the zone's DNS, and with it how the zone's
certificates are obtained. Setup records it in `config.json` and reads it
there again when run without the option, so that a later run never switches a
machine to another way unasked.

| `--dns` | Records | Certificates | Its page |
|---|---|---|---|
| `cloudflare`, the default | through the API | one wildcard, DNS-01 | [cloudflare.md](dns/cloudflare.md) |
| `manual` | by you, at any registrar | one per name, on demand | below |

Both have served real machines, switches between the two included. A zone
whose DNS is at another provider, a cloud's own or a registrar's, takes
`manual`, or moves its DNS to Cloudflare first. Ten other providers were
offered for a while, without ever serving a real zone, and were removed: a
machine set up with one goes on serving as it is, and setup refuses to run on
it again until told which of the two it moves to, see
[upgrading.md](upgrading.md#every-dns-provider-but-cloudflare-removed).

With Cloudflare, setup builds its module into Caddy, lays
the token in `/etc/caddy/cloudflare.env`, and writes
`/etc/caddy/tls-zone.caddy`, the `tls` block every block of the zone imports,
naming the module and reading the token from Caddy's environment.

The build runs on the machine, `infra/caddy/build.sh`, never at Caddy's
build service (`caddy add-package`), whose binary nothing could check and
which would then see every TLS connection and hold the token. Every version
is pinned in that file: Caddy, the module, Go's toolchain and xcaddy. Debian's
Go fetches them through Go's proxy, and Go checks each against its checksum
database, a public append-only log; everything it fetched is removed
afterwards. The build takes a few minutes and a gigabyte of memory.

**`--dns manual`** works with any registrar and asks no API anything. Setup
prints the records to create, `<zone>` and `*.<zone>`, an A each and an AAAA
each when the machine has an IPv6, and waits for them, thirty minutes at most,
before Caddy. `/etc/caddy/tls-zone.caddy` then says `on_demand`: each name gets
its own certificate at its first visit, through HTTP-01 or TLS-ALPN-01, and the
shared service's `ask` endpoint grants one only to the apex, `www` and the
names of the sites deployed on the machine, so that no visitor can spend the
authority's limits by asking for random names. What it costs: a first visit to
a new project waits a second or two for its certificate, Let's Encrypt allows
about fifty new certificates a week for the domain, and every name it
certifies is published in Certificate Transparency logs, where anyone can read
the names of your projects. See [api/README.md](../api/README.md).

`--skip-dns` keeps Cloudflare for the certificates and leaves the records to
you: setup lists them and waits, as under `manual`.

## A test installation: `--acme staging`

Let's Encrypt limits what one domain obtains: fifty new certificates a week,
five a week for the same names. A machine set up, destroyed and set up again
for tests reaches that quickly, and then serves its sites without a
certificate. `--acme staging` asks Let's Encrypt's staging environment
instead, whose limits a test does not reach: `/etc/caddy/tls-zone.caddy` then
names its directory, `ca https://acme-staging-v02.api.letsencrypt.org/directory`,
and says it is a test installation.

Its certificates are real ones that no browser and no system trusts. The
probes setup, `deploy` and the scripts make over HTTPS accept them unverified
on such an installation, since they carry nothing secret and read a status
alone; the CLI's calls to the dashboard's API, which carry a token, do not,
and the monitor reports the sites' certificates as failing. Never use it for
sites people visit.

Setup records it in `config.json` (`"acme": "staging"`) and keeps it on later
runs; `--acme production` brings the installation back to Let's Encrypt.

## A tailnet-only installation: `--tailnet-only`

A machine with no public address, a VM behind a NAT at home for instance, can
serve a tailnet alone: its sites, its portal and its dashboard answer the
devices of the tailnet, and nothing else.

```bash
SITESOLIDE_CONFIG_DIR=~/.config/sitesolide-private sitesolide setup root@<tailnet name or address> \
  --zone <your zone> --email <you> --ssh-interface tailscale0 --tailnet-only
```

### What you need first

- **The machine in the tailnet already**: Tailscale installed and up, the
  node tagged (`tag:server`, see [ssh.md](ssh.md#before-setup-the-tailnets-settings)),
  Tailscale SSH off, and under Tailnet Lock the node signed from a signing
  device. Setup reads `tailscale ip -4` and `-6` in the preflight and stops
  when the machine has no address in `100.64.0.0/10`; it never joins the
  tailnet itself in this mode. `--tailscale` may still be given: the step
  then only checks the tag and that Tailscale SSH is off.
- **The workstation in the same tailnet**, routing to its addresses:
  setup connects over it, waits until the workstation resolves the zone to
  the tailnet address, and the scripts probe the sites from there. A
  resolver that drops answers in `100.64.0.0/10`, some routers' rebinding
  protection, makes that wait fail: use another one.
- **The tailnet's policy lets your devices reach the machine** on `tcp:22`
  and `tcp:443`, nothing else, and grants the machine nothing towards them:
  on tailscale0 it is the only filter, see
  [below](#on-tailscale0-the-tailnets-policy-is-the-firewall).
- **The zone's DNS at Cloudflare**, with a token for the zone alone, as for
  any installation: see [DNS](#dns).

### What the mode changes

| Where | Without it | With `--tailnet-only` |
|---|---|---|
| the records, `<zone>` and `*.<zone>` | the default route's address, a public one | the machine's tailnet addresses, `100.x` and its `fd7a:115c:a1e0::` IPv6, DNS only; whatever the host given |
| the certificates | Cloudflare's DNS challenge, or on demand under `--dns manual` | Cloudflare's DNS challenge alone: `--dns manual` is refused, since no certificate authority reaches the machine |
| ufw, 80 and 443 | open to all | closed on every interface but tailscale0, every other rule for them deleted; on tailscale0 the tailnet's policy decides |
| `sitesolide upgrade` | leaves 80 and 443 as they are | its component `web-firewall` keeps them closed but on tailscale0 |
| what is served | `<slug>.<zone>`, the bare domain, customer domains | `<slug>.<zone>` alone, under the wildcard; `www.<zone>` answers 404 rather than send to the bare domain |
| the ask endpoint, on demand | allows the zone, its www and the domain table | refuses every name |
| a manifest's `domain` | the zone itself or a customer's domain | refused at deployment, the dry run included |
| the monitor | probes the bare domain and each customer domain, reads their certificates | probes neither, reads the wildcard alone |

The mode is recorded in `config.json`, `"tailnetOnly": "true"`, and
`sitesolide init` run again keeps it. A later run of setup or upgrade
without the option keeps it too: no option turns it off.

The machine records it as well, `SITESOLIDE_TAILNET_ONLY=1` in
`/etc/caddy/sitesolide.env`, and that copy is read before anything rewrites
the file: setup's and upgrade's preflights, and `bin/deploy-caddy.sh` for a
deploy or a removal, refuse a configuration that lacks the mode the machine
says, a `config.json` copied to another workstation or written again by
hand, rather than make the machine public. Add `"tailnetOnly": "true"` to
that `config.json` and run the command again. Only that line of the file is
read.

Leaving the mode is deliberate, on both sides, on the owner's decision: the
key taken out of `config.json`, the line emptied on the machine,
`sudo sed -i 's/^SITESOLIDE_TAILNET_ONLY=.*/SITESOLIDE_TAILNET_ONLY=/' /etc/caddy/sitesolide.env`,
then `sitesolide setup`, which opens 80 and 443 to all, and the records
pointed at the public address.

### On tailscale0, the tailnet's policy is the firewall

Tailscale adds its own chain, `ts-input`, which `INPUT` jumps to before
ufw's chains, and that chain accepts every packet arriving on tailscale0.
The ufw rule that lets 80 and 443 in on tailscale0 therefore closes those
ports on every other interface, which is what it is for, and decides
nothing on tailscale0 itself; nor does `--ssh-interface tailscale0` for port
22. Every port the machine listens on, on all its addresses or the
tailnet's, is reachable by every device the tailnet's policy lets reach it.

So the policy is the firewall for the tailnet. Let your devices reach
`tag:server` on `tcp:22` and `tcp:443` alone (`tcp:80` too if you want the
redirect to HTTPS), grant `tag:server` nothing, and assert it with the
policy's `tests`, which the admin console runs on every save and refuses a
policy that breaks them. With placeholder names:

```json
{
  "tagOwners": { "tag:server": ["autogroup:admin"] },
  "grants": [
    { "src": ["autogroup:member"], "dst": ["tag:server"], "ip": ["tcp:22", "tcp:443"] }
  ],
  "tests": [
    {
      "src": "alice@example.com",
      "accept": ["tag:server:22", "tag:server:443"],
      "deny": ["tag:server:80", "tag:server:5355", "tag:server:8080"]
    }
  ]
}
```

Remove the default grant that lets every device reach every other, or the
tests fail, rightly. Setup's resolver step closes systemd-resolved's LLMNR,
which listens on every interface by default; anything else a project or the
owner starts on `0.0.0.0` is the policy's to keep out.

`tailscale set --netfilter-mode=nodivert` would leave Tailscale's chains in
place without the jump to them, so that ufw filters tailscale0 too. Setup
does not do it: the jumps, and the protections `ts-input` carries, would
then be yours to keep, and a mistake there cuts the one way in to a machine
whose ssh answers on tailscale0 alone.

### The bare domain and customer domains are not served

No certificate authority reaches the machine, so nothing can be certified on
demand: the wildcard `*.<zone>`, obtained through Cloudflare's DNS challenge,
is the one certificate the machine has. It does not cover the bare domain,
which the Caddyfile certifies on demand like a customer domain (an app that
declares the zone owns that address, so the zone's own policy cannot claim
it), nor any customer domain. Asked anyway, each issuance fails its
authorization, and enough failures get the account rate limited, the
wildcard's renewals included; the handshake for those names never ends.

So, on a tailnet-only installation:

- the shared service's ask endpoint refuses every name, and Caddy stops
  asking the authority;
- a deployment whose `sitesolide.json` declares a `domain`, the zone itself
  or a customer's, is refused: serve the project at `<slug>.<zone>`;
- the monitor neither probes the bare domain nor any customer domain, nor
  reads their certificates; it probes `www.<zone>` and every preview, and
  reads the wildcard;
- `www.<zone>`, which the wildcard covers, answers a plain 404, as any name
  of the zone that serves nothing: on a public installation it sends to the
  bare domain, which here would leave the visitor on an address that never
  answers.

The mode reaches the machine in `/etc/caddy/sitesolide.env`,
`SITESOLIDE_TAILNET_ONLY=1`, which `bin/deploy-caddy.sh` writes from
`config.json` and which the shared service, the steward, the installer, the
monitor and Caddy read. `sitesolide upgrade` lays it when it differs, reloads Caddy, and
restarts the shared service and the steward to read it. An installation set up before this
rule only needs `sitesolide upgrade` to get there.

### What stays as it is

The monitor probes the sites on the machine's
loopback, Caddy renews the wildcard over Cloudflare's API, and the egress
proxy and the backups only go out. `sitesolide upgrade --dashboard-tailnet`
adds nothing here: every name is on the tailnet already. The records are
public: anyone can read the zone's names and their tailnet addresses, which
no device outside the tailnet reaches.

`--ssh-interface tailscale0` closes port 22 to everything but the tailnet as
well; it is a separate option, see [ssh.md](ssh.md), and refused unless this
very connection arrives over tailscale0.

## After setup

```bash
sitesolide login --owner
cd your-project && sitesolide deploy
```

Every deployment goes through the dashboard's API with a token, the owner's
included: none goes over SSH but the platform's own components, which setup
deploys. Setup ends by naming `sitesolide login --owner`, which mints the
owner's token for every project through the steward's owner socket, over
the SSH access setup just used, and keeps it in the workstation's vault,
`~/.config/sitesolide/secrets/team-token`, never shown. It is a command of
its own rather than a step of setup: a token is a credential the workstation
that deploys keeps, which may not be the one that ran setup, and the same
command mints a new one after a revocation or a lost laptop, without running
setup again. The dashboard's *Tokens* page mints the same, *Every project, as
you*, under the unlock. See [access.md](access.md#the-owners-own-token).

Then give the monitor a heartbeat, five minutes:
[monitor/README.md](../monitor/README.md#alerting-healthchecksio-in-five-minutes).
Setup does not run a full `apt upgrade`: unattended-upgrades applies the
security updates every day. Nothing reboots the machine for a new kernel:
see [updates and reboots](concepts.md#updates-and-reboots) for what to do.
