# Setting up a machine in one command

`sitesolide setup` installs and hardens a machine that already exists. You give
it the SSH address. Without an address, it prints its usage and stops.

You can run it again at any time. On a machine that is already installed, it
reads everything and changes nothing. After a failure, it continues at the step
that failed.

```bash
export CLOUDFLARE_API_TOKEN=...          # or --cloudflare-token-stdin, or typed when asked
sitesolide setup root@203.0.113.10 --zone example.com --email you@example.com
```

## What you need first

- **A fresh Debian 13 machine**, amd64 or arm64, with 2 GB free on `/`. Your SSH
  key must open it as `root`, or as an account that has sudo without a password.
  Setup refuses any other system.
- **A domain, at any registrar, with its DNS at Cloudflare.** See [DNS](#dns).
- **A Cloudflare token** for that zone alone, with `Zone / Zone / Read` and
  `Zone / DNS / Edit`. Create it at
  [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens).
- **Your SSH key loaded** in the agent. Setup never asks for a passphrase. It
  accepts the host key of the machine on the first contact only. To check that
  key yourself, add `--host-key SHA256:...`.

[install.md](install.md#1-install-the-cli) lists the programs that the
workstation needs.

## The steps

Each step has a check, which only reads, and a run, which does what the check
found missing. The output is a list:

- `[done]`: already there;
- `[ok]`: done now;
- `[todo]`: to do, with `--dry-run`;
- `[skip]`: left out;
- `[fail]`: the step that stopped the run.

| Step | Done when | What it changes on the machine |
|---|---|---|
| preflight | always runs | nothing: system, architecture, free disk, sudo, addresses, tailnet addresses, ssh port |
| configuration | `config.json` names this server and zone | your workstation: `~/.config/sitesolide/config.json`, 0600 in a folder 0700, and `setup.json` beside it |
| dns | `x<random>.<zone>` and `<zone>` resolve to the machine | Cloudflare, through its API: `<zone>` and `*.<zone>`, an A for each, and an AAAA for each if the machine has an IPv6; its tailnet addresses with `--tailnet-only`; with `--skip-dns`, setup lists the records and you create them |
| packages | sudo ufw fail2ban unattended-upgrades rsync git curl unzip installed, `nft` present | apt; fail2ban is installed but not started |
| account | the deploy account exists, `sudo -n` works for it, it has your SSH keys | `useradd`, `/etc/sudoers.d/90-sitesolide-<user>`, its `authorized_keys` |
| firewall | ufw active, incoming denied, 80 and 443 allowed (on tailscale0 only with `--tailnet-only`), the ssh port allowed as `--ssh-from` and `--ssh-interface` say, or to all | ufw; it limits ssh only after a check that this connection arrives through the limit, see [ssh.md](ssh.md). ufw does not filter tailscale0: [the tailnet's policy](#on-tailscale0-the-tailnets-policy-is-the-firewall) does |
| updates | `apt-config` shows the two `APT::Periodic` settings at 1 | `/etc/apt/apt.conf.d/20auto-upgrades` |
| resolver | systemd-resolved absent; or `/etc/systemd/resolved.conf.d/no-llmnr.conf` says `LLMNR=no` and `MulticastDNS=no`, and port 5355 is closed | that file, then `systemctl try-restart systemd-resolved` |
| directories | `/srv/sites`, `/srv/api`, `/srv/data` exist | `mkdir` |
| ssh | `sshd -T` says no root login, no password, no keyboard-interactive, the deploy account only, no forwarding, modern algorithms | `/etc/ssh/sshd_config.d/00-sitesolide.conf`, `systemctl reload ssh`, see [ssh.md](ssh.md#the-sshd-settings) |
| fail2ban | enabled and active | `systemctl enable fail2ban`, a restart; fail2ban ignores your address during the run |
| tailscale | with `--tailscale` only: the machine joined with its tag, and Tailscale SSH is off | Tailscale's apt repository, its key checked, `tailscale up` with the auth key, see [ssh.md](ssh.md#a-tailnet) |
| caddy | the package installed and held, with Cloudflare's module `dns.providers.cloudflare` | Caddy's apt repository; Caddy built on the machine with the module (`infra/caddy/build.sh`); `apt-mark hold caddy`, because an apt upgrade would remove the module, see [upgrading Caddy](upgrading.md#upgrading-caddy) |
| bun | `/usr/local/bin/bun` exists and says the pinned version | the pinned release of Bun (`bin/cli/pins.ts`), after a check of its SHA-256, see [upgrading Bun](upgrading.md#upgrading-bun) |
| dns-credentials | `/etc/caddy/cloudflare.env` root:caddy 0640, with the token that you gave, and Caddy started after the file changed | that file, after a check of the token against the zone; a restart of Caddy if the token changed |
| tls-zone | `/etc/caddy/tls-zone.caddy` root:root 0644, the zone's `tls` block with Cloudflare's DNS challenge | that file; a restart of Caddy if the file changed |
| dns-leftovers | `/etc/caddy/cloudflare.env` has no credential that Caddy does not use | removes the others |
| resolution | this workstation resolves the zone and its wildcard to the machine | nothing: it waits, ten minutes at most, or thirty if you create the records |
| caddy-zone | `/etc/caddy/sitesolide.env` and `domaines.map` exist | `bin/deploy-caddy.sh`, which stops after these two files on a first install |
| caddy-unit | the drop-in present with `Restart=always`, the zone variables loaded, Caddy active | the drop-in, `daemon-reload`, `systemctl restart caddy` |
| caddy-config | the Caddyfile is sitesolide's, Caddy active | `bin/deploy-caddy.sh` |
| api | `sitesolide-api` active and enabled | `bin/deploy-api.sh` |
| gatekeeper | its code, its four unit templates and `/etc/caddy/locks-codes.json` present | `bin/deploy-gatekeeper.sh` |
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
| egress | the proxy active | `bin/deploy-egress.sh` |

Setup creates the DNS records first, because the later scripts open the sites by
name from your workstation.

Setup does not deploy an active component again. To bring the components to a
newer release, use `sitesolide upgrade`, see [upgrading.md](upgrading.md).

## Root, ssh and lockout

If you connect as `root`, setup creates the deploy account first (`--user`,
`deploy` by default). Then it closes ssh to root and to passwords, in this order:

1. It logs in as the deploy account and runs `sudo -n true`. If this fails, it
   does not change sshd.
2. It writes the new settings and checks them with `sshd -t`.
3. It starts a timer that withdraws the settings after two minutes.
4. It reloads sshd.
5. It logs in again and reads the settings. If this succeeds, it stops the timer.

If something fails after the reload, root login and passwords come back within
two minutes.

After that, setup uses the deploy account only. If you run
`sitesolide setup root@...` again, it connects as the deploy account, because
`setup.json` records that root is closed.

If you connect as an account with sudo, that account is the deploy account,
unless `--user` names another.

`--ssh-from`, `--ssh-interface` and `--ssh-public` say who can reach port 22. The
configuration records the choice, and a later run without these options keeps it.
`--tailscale` joins a tailnet. See [ssh.md](ssh.md).

## fail2ban, and not banning yourself

fail2ban bans an address after several refused logins. A ban refuses every ssh
connection from that address, also the one that setup uses. So setup starts
fail2ban only after it closes ssh. fail2ban ignores the address of your
workstation until the end of the run. Setup never removes an existing ban.

If the machine stops answering ssh during a run, a ban is the probable cause. It
lasts 10 minutes by default. Wait, or remove it from the provider's console:

```bash
sudo fail2ban-client status sshd                  # the banned addresses
sudo fail2ban-client set sshd unbanip <address>
```

Then run the same setup command again.

## Resuming

After a failure, run the same command again. The message names the step, the end
of what it printed, and a command that shows more, for example
`ssh deploy@203.0.113.10 'sudo journalctl -u sitesolide-api -n 50'`. The
workstation keeps no progress: each run reads the state on the machine.

## What setup refuses

- **An entry of the zone that names another server or another account.** That
  entry can be for a machine in service. For a second installation, use another
  zone. Setup adds its entry beside the others:

  ```bash
  sitesolide setup root@203.0.113.20 --zone test.example.com --email you@example.com
  sitesolide deploy --on test.example.com
  ```

  With several installations, each command needs `--on <zone>` or
  `SITESOLIDE_ON`, see
  [commands.md](commands.md#the-configuration-and-several-installations).
- **To change a machine that it did not install.** The configuration names the
  machine, but `setup.json` has no record of the installation. Setup then only
  reads. It stops if a step is missing.
- **A machine that serves another zone.**
- **To make a tailnet-only machine public.** It stops if the machine says
  `SITESOLIDE_TAILNET_ONLY=1` and the configuration does not, see
  [the mode](#what-the-mode-changes).
- **DNS records that point elsewhere.** Setup also refuses a CNAME, a record
  proxied through Cloudflare, and an AAAA when the machine has no IPv6. It lists
  them and changes nothing. To replace them, add `--dns-replace`.

## The DNS credentials and the passwords

**The Cloudflare token.** Setup reads it from `CLOUDFLARE_API_TOKEN`, or from
standard input with `--cloudflare-token-stdin`. If it has none and a step needs
one, it asks for it and does not show what you type. A later run usually needs no
token.

The token stays on the machine in `/etc/caddy/cloudflare.env` (root:caddy, 0640),
where Caddy uses it to renew the certificate. Setup never prints it. To replace
it, run setup again with the new one.

**Create this token for the zone alone.** wrangler also uses the variable
`CLOUDFLARE_API_TOKEN`, often with a token for the whole account. Setup installs
the token that the variable holds. Check it first. See
[dns/cloudflare.md](dns/cloudflare.md).

**The two passwords.** Setup shows two passwords, once each, on standard error:
the dashboard's and the portal's. The portal's password is the owner's, for the
restricted sites. Setup shows it at the end of the run, even if the run fails.
Store both in a password manager. A later run does not create them again, and no
`--json` event holds them. Change them in the dashboard.

The dashboard's password signs you in until you register a passkey with
`sitesolide passkey link`. After that, only a passkey signs you in, see
[commands.md](commands.md#passkeys).

## DNS

Cloudflare is the only DNS provider that setup knows. If the DNS of your zone is
elsewhere, move it to Cloudflare first. The registrar does not change.

Setup creates the records through Cloudflare's API: an A for `<zone>` and
`*.<zone>`, and an AAAA for each if the machine has an IPv6. Caddy gets one
wildcard certificate through a DNS-01 challenge.

**`--skip-dns`**: you create the records yourself. Setup lists them and waits for
them, thirty minutes at most. It still needs the token, for the certificate.

Setup builds Caddy with Cloudflare's module. The build runs on the machine, from
the versions that `infra/caddy/build.sh` pins, and Go checks each source against
its checksum database. It takes a few minutes and a gigabyte of memory. The build
then removes what it downloaded.

Setup writes two files: the token in `/etc/caddy/cloudflare.env`, and the `tls`
settings of the zone in `/etc/caddy/tls-zone.caddy`. See
[dns/cloudflare.md](dns/cloudflare.md).

## A test installation: `--acme staging`

Let's Encrypt limits the certificates of one domain: fifty new ones a week, and
five a week for the same names. If you often install and destroy a test machine,
you reach these limits. Its sites then have no certificate. `--acme staging` uses
Let's Encrypt's staging environment, which has higher limits.

No browser and no system trusts these certificates:

- the checks of setup, `deploy` and the scripts accept them;
- the CLI's calls to the dashboard's API do not, because they carry a token;
- the monitor reports the certificates as failing.

Do not use it for sites that people visit.

Setup records `"acme": "staging"` in `config.json`, and later runs keep it.
`--acme production` goes back to normal certificates.

## A tailnet-only installation: `--tailnet-only`

A machine without a public address, for example a VM at home, can serve a tailnet
only. Its sites, its portal and its dashboard then answer the devices of the
tailnet and nothing else.

```bash
sitesolide setup root@<tailnet name or address> \
  --zone <your zone> --email <you> --ssh-interface tailscale0 --tailnet-only
```

### What you need first

- **The machine already in the tailnet.** Tailscale runs, the node has a tag
  (`tag:server`, see [ssh.md](ssh.md#before-setup-the-tailnets-settings)), and
  Tailscale SSH is off. With Tailnet Lock, sign the node from a signing device.
  Setup stops if the machine has no address in `100.64.0.0/10`. In this mode it
  never joins the tailnet itself: `--tailscale` only checks the tag and that
  Tailscale SSH is off.
- **The workstation in the same tailnet.** Setup connects over it, and the
  scripts check the sites from there. Some routers drop DNS answers in
  `100.64.0.0/10`. The wait for the DNS then fails: use another resolver.
- **A tailnet policy that lets your devices reach the machine** on `tcp:22` and
  `tcp:443` only, and gives the machine no access to them. It is the only filter,
  see [below](#on-tailscale0-the-tailnets-policy-is-the-firewall).
- **The DNS of the zone at Cloudflare**, with a token, see [DNS](#dns).

### What the mode changes

| Where | Without it | With `--tailnet-only` |
|---|---|---|
| the records, `<zone>` and `*.<zone>` | the public address | the machine's tailnet addresses, `100.x` and the IPv6 `fd7a:115c:a1e0::`, DNS only |
| the certificates | Cloudflare's DNS challenge | the same |
| ufw, 80 and 443 | open to all | open on tailscale0 only; setup deletes every other rule for them |
| `sitesolide upgrade` | does not change 80 and 443 | its component `web-firewall` keeps them closed except on tailscale0 |
| what is served | `<slug>.<zone>`, the bare domain, customer domains | `<slug>.<zone>` only; `www.<zone>` answers 404 |
| certificates on demand | for the zone, its `www` and the active domains | refused for every name |
| a manifest's `domain` | the zone itself or a customer's domain | the deployment is refused, the dry run also |
| the monitor | checks the bare domain, each customer domain and their certificates | checks `www.<zone>`, the previews and the wildcard certificate |

`config.json` records the mode, `"tailnetOnly": "true"`. A later run of `setup`,
`upgrade` or `init` keeps it. No option turns it off.

The machine records it also, `SITESOLIDE_TAILNET_ONLY=1` in
`/etc/caddy/sitesolide.env`. If your `config.json` lacks the mode, for example on
another workstation, `setup`, `upgrade`, `deploy` and `remove` stop before they
make the machine public. Add `"tailnetOnly": "true"` to the entry of the zone, and
run the command again.

**To leave the mode:**

1. Remove `tailnetOnly` from `config.json`.
2. Empty the line on the machine:

   ```bash
   sudo sed -i 's/^SITESOLIDE_TAILNET_ONLY=.*/SITESOLIDE_TAILNET_ONLY=/' /etc/caddy/sitesolide.env
   ```

3. Run `sitesolide setup`. It opens 80 and 443 to all.
4. Point the DNS records at the public address.

### On tailscale0, the tailnet's policy is the firewall

Tailscale accepts every packet on tailscale0 before ufw reads it. So a ufw rule
for tailscale0 closes the port on the other interfaces, but filters nothing on
tailscale0. This is also true for `--ssh-interface tailscale0` and port 22. A
device can reach every port that listens on the machine's tailnet address, if the
policy lets it.

Write the policy in Tailscale's admin console:

1. Let your devices reach `tag:server` on `tcp:22` and `tcp:443` only. Add
   `tcp:80` if you want the redirect to HTTPS.
2. Give `tag:server` no access.
3. Remove the default grant that lets every device reach every other.
4. Add `tests`. The console runs them at each save, and refuses a policy that
   fails them.

An example, with names to replace:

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

Setup closes the LLMNR port of systemd-resolved. Only the policy protects any
other program that listens on `0.0.0.0`.

Do not run `tailscale set --netfilter-mode=nodivert` to make ufw filter
tailscale0, unless you maintain Tailscale's rules yourself. A mistake can close
the only way in to the machine.

### The bare domain and customer domains are not served

No certificate authority reaches the machine, so the wildcard `*.<zone>` is its
only certificate. It does not cover the bare domain or a customer domain. Serve
each project at `<slug>.<zone>`. The table [above](#what-the-mode-changes) gives
the effects.

### What stays as it is

- The monitor, the renewal of the certificate, the backups and the egress proxy
  work as on a public machine.
- `sitesolide upgrade --dashboard-tailnet` changes nothing here: the dashboard is
  already on the tailnet only.
- The DNS records are public. Anyone can read the names and the tailnet addresses,
  but no device outside the tailnet can reach them.
- `--ssh-interface tailscale0` is a separate option. It closes port 22 except on
  the tailnet. Setup refuses it if your connection does not arrive over
  tailscale0, see [ssh.md](ssh.md).

## After setup

1. Create your token on the dashboard's *Tokens* page: unlock it, then choose
   *New token* and *Every project, as you*. Keep it in 1Password.
2. Give its reference to the CLI, and check it. Without 1Password, export
   `SITESOLIDE_TOKEN`.

   ```bash
   sitesolide init --zone <your zone> --token "op://<vault>/<item>/<field>"
   sitesolide login
   ```

3. Deploy a project: `cd your-project && sitesolide deploy`. See
   [access.md](access.md#the-owners-own-token).
4. Give the monitor a heartbeat. It takes five minutes, see
   [monitor/README.md](../monitor/README.md#alerting-healthchecksio-in-five-minutes).

Setup does not run a full `apt upgrade`. The machine installs the security
updates every day. Nothing restarts the machine for a new kernel: do it yourself,
see [updates and reboots](concepts.md#updates-and-reboots).
