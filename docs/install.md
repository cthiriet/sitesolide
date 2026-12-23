# Installing sitesolide

You need a domain, a machine and a Cloudflare token. The installation takes about
a quarter of an hour. Most of that time, the machine installs packages.

## What you need first

- **A domain, at any registrar, with its DNS at Cloudflare.** Each project gets a
  subdomain of it. The bare domain belongs to the project that declares it, see
  [the manifest's `domain`](manifest.md#domain). If the DNS is elsewhere, move it
  to Cloudflare first: change the name servers at the registrar. See
  [setup.md](setup.md#dns).
- **A Cloudflare token.** At
  [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens),
  choose **Create Custom Token**. Limit it to that zone, with `Zone / Zone / Read`
  and `Zone / DNS / Edit`, see [dns/cloudflare.md](dns/cloudflare.md). Setup
  creates the DNS records with it, and installs it on the machine for the
  certificate.
- **An SSH key** on your workstation, for example `~/.ssh/id_ed25519`, loaded in
  the agent.
- **A machine**: a fresh Debian 13 VM, amd64 or arm64, from any provider. Your key
  must open it as `root`, or as an account that has sudo without a password.

## 1. Install the CLI

```bash
curl -fsSL https://github.com/cthiriet/sitesolide/releases/latest/download/install.sh | sh
```

This installs one executable for macOS or Linux in `~/.local/bin`, after a check
of its checksum.

If [gh](https://cli.github.com) is installed and signed in, the script also checks
the provenance of the binary. Only this check proves that this repository built
it. With `SITESOLIDE_ATTESTATION=require`, the script refuses to install without
it. To check the script itself before you run it:

```bash
curl -fsSLO https://github.com/cthiriet/sitesolide/releases/latest/download/install.sh
gh attestation verify install.sh --repo cthiriet/sitesolide && sh install.sh
```

The CLI needs neither Bun nor a clone of this repository. The workstation needs:

- `bash`, `ssh` (OpenSSH 8.5 or later), `rsync`, `curl`, `shasum` and `bunzip2`;
- `op`, the 1Password CLI, to read your token. Without 1Password, export
  `SITESOLIDE_TOKEN`.

For development, use a checkout: install [Bun](https://bun.com) 1.4.5 or later,
then run `ln -sf "$PWD/bin/sitesolide.ts" ~/.local/bin/sitesolide`.

## 2. Order a machine

1. Order a Debian 13 VM, with your public key for `root`. Note its address.
2. If the provider has a firewall in front of the machine, open TCP 22, 80 and 443
   in its console. To limit port 22 later, see [ssh.md](ssh.md).

## 3. Set it up

```bash
read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN
```

```bash
sitesolide setup root@203.0.113.10 --zone example.com --email you@example.com
```

`--email` is the contact address of the certificate authority's account.
`--contact` is optional: the page that asks for a preview code shows it.

Setup does this:

1. It creates the DNS records: an A for `<zone>` and `*.<zone>`, and an AAAA for
   each if the machine has an IPv6.
2. It hardens the machine: a `deploy` account with sudo, ssh by key only and closed
   to root, ufw, fail2ban, automatic security updates.
3. It installs Caddy and Bun.
4. It deploys the platform: the shared service, the dashboard, the portal, the rule
   that isolates the services, the monitor, the backups, the installer and the
   egress proxy.

It also writes `~/.config/sitesolide/config.json`, which the other commands read.

**Store the two passwords.** Setup shows each of them once: the dashboard's, and
the portal's, which is the owner's password for the restricted sites. You can
change both in the dashboard.

If setup fails, run the same command again. It continues at the step that failed.
[setup.md](setup.md) lists each step, its check and what it changes. To see the
steps without a change, add `--dry-run`.

The dashboard is now at `https://dashboard.example.com`.

## 4. Deploy a project

Every deployment needs a token, yours also.

1. In the dashboard, open the *Tokens* page and unlock it. Choose *New token*, then
   *Every project, as you*. The dashboard shows the token once. Keep it in
   1Password.
2. Give its reference to the CLI, never the token itself. Press Enter to keep the
   other values:

   ```bash
   sitesolide init --zone example.com --token "op://<vault>/<item>/<field>"
   sitesolide login                  # checks that the dashboard accepts it
   ```

3. Deploy:

   ```bash
   cd your-project && sitesolide deploy
   ```

The project answers at `https://<slug>.example.com`. See
[access.md](access.md#the-owners-own-token) for the token.

If the folder has no `sitesolide.json`, `sitesolide detect` shows the one that it
implies. `sitesolide deploy --yes` writes it and deploys. You can also deploy an
example of the repository: `examples/static-site`, `examples/bun-app` or
`examples/background`.

**To use another domain** for the project:

1. Add the domain to the manifest, and run `sitesolide deploy`.
2. Point its DNS at the machine.
3. Run `sitesolide domain --activate`.

`sitesolide domain --deactivate` stops the domain. If the command says that an app
still answers on its domain, deploy that app again. See [domains.md](domains.md).

## 5. Know when something breaks

The monitor checks the machine and every site each minute. Without a heartbeat, it
writes only to the journal and to the dashboard's Issues.

Give it a heartbeat, a free [healthchecks.io](https://healthchecks.io) check. It
alerts you when the machine itself stops. It takes five minutes, see
[monitor/README.md](../monitor/README.md#alerting-healthchecksio-in-five-minutes).

## 6. Let others in, without SSH

- **An agent or a CI that deploys**: create a token on the dashboard's *Tokens*
  page, for some projects or for all. Send its holder to [access.md](access.md). A
  token never gives access to a site.
- **A guest who opens a restricted site**: give password access in the *Access*
  section of the site, or with `sitesolide share <name|email>` in its folder. The
  password appears once, and opens that site only.

## Troubleshooting

**"Host key verification failed" on a machine that you just created.** The provider
gave it the address of a machine that you used before. Run
`ssh-keygen -R 203.0.113.10`, then the same command again. If you did not just
create the machine, stop: another machine can be answering there.

**ssh suddenly answers "connection refused".** fail2ban banned your address after
failed logins, for ten minutes by default. Wait, or use the provider's console: run
`fail2ban-client status sshd`, then `fail2ban-client unban <address>`.

**`caddy validate` refuses a correct configuration.** Run by hand, it does not load
`/etc/caddy/cloudflare.env` and `/etc/caddy/sitesolide.env`, so the token and the
addresses are empty. Use `bin/deploy-caddy.sh`, which loads both.

**Never run `caddy stop` or `caddy start`.** They act on the Caddy in production,
whatever `--config` you give. To apply a configuration without an interruption, run
`sudo systemctl reload caddy`.

**A project answers 404 under the wildcard.** Its folder exists, but `public/` is
empty or the service does not run. Run `sitesolide status` to see which.

**A preview asks for a code that you do not have.** The owner sees it in the
*Access* section of the site. `sitesolide lock` in the folder of the project also
prints the current code, and does not change it.
