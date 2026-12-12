<h1>
  <img alt="sitesolide" src="docs/assets/logo.svg" height="56">
</h1>

**One server for the sites and apps my AI agents build.**

sitesolide is a personal project. I run `sitesolide deploy` in a folder, or an
agent does, and the project is live on HTTPS. Everything runs on one Debian
machine with Caddy, systemd and SQLite. No containers.

It is open source in case it is useful to you. It is built for one person and
one machine, not for a team or a company.

<img alt="The dashboard: every site on the machine, one line each, with its address, its access, its memory against its limit and when it was deployed" src="docs/assets/screenshots/dashboard.png">

## Quick start

You need a domain whose DNS Cloudflare serves, and a fresh Debian 13 machine
that you reach over SSH.

```bash
curl -fsSL https://github.com/cthiriet/sitesolide/releases/latest/download/install.sh | sh
sitesolide setup root@203.0.113.10 --zone example.com --email you@example.com
sitesolide init --zone example.com --token "op://<vault>/<item>/<field>"   # the token you mint on the dashboard
cd your-project && sitesolide deploy
```

`sitesolide setup` hardens the machine, creates the DNS records and installs
everything. It can be run again at any time. [docs/install.md](docs/install.md)
explains each step.

## What it does

- **HTTPS for every project**, at `<project>.example.com` or on its own domain.
- **Static sites and apps in any language**: anything that listens on a port,
  each under its own user and folder.
- **Background work**: workers and scheduled jobs.
- **Access per site**: public, behind a preview code, or restricted to the
  owner and the guests they invite.
- **Deploys through a token, never root SSH.** An agent needs
  [llms.txt](llms.txt) and two variables, `SITESOLIDE_API` and
  `SITESOLIDE_TOKEN`.
- **Secrets on the server**, never in git.
- **Hourly backups**, restored from the dashboard, copied to a bucket if you
  give one.
- **A monitor** that checks every site each minute.
- **A CLI made for agents**: `--json` output, and a hint with every error.

## What it does not do

- **Zero-downtime deploys.** A deploy restarts the service, and a visitor gets
  a 502 until the new process listens. See
  [what a deploy costs](docs/concepts.md#what-a-deploy-costs).
- **Failover.** One machine: when it is down, every site is.
- **Backups off the machine, by default.** They stay on the server's disk
  until you give it a bucket.
- **Reboots.** Security updates install every day, but a new kernel waits for
  you. See [updates and reboots](docs/concepts.md#updates-and-reboots).

## Documentation

- [Install](docs/install.md): from nothing to a first deployment
- [Setup](docs/setup.md): what `sitesolide setup` checks and changes
- [How it works](docs/concepts.md): the parts, and who may touch what
- [The manifest](docs/manifest.md): every key of `sitesolide.json`
- [Commands](docs/commands.md): everything the CLI does
- [Access and tokens](docs/access.md): who opens a site, and deploying with a token
- [Secrets](docs/secrets.md): where each value lives
- [Custom domains](docs/domains.md): serve a project on its own domain
- [Backups and restore](docs/backups.md): snapshots, restore, and the copy to a bucket
- [Monitoring](docs/monitoring.md): the checks, the heartbeat and the alert webhook
- [Agents](docs/agents.md): `--json` and the skill
- [SSH](docs/ssh.md): who reaches port 22, and a tailnet
- [Upgrading](docs/upgrading.md): from one release to the next

An agent starts with [llms.txt](llms.txt).

## Security

Report a vulnerability privately, never in a public issue: see
[SECURITY.md](SECURITY.md).

## License

MIT, see [LICENSE](LICENSE). To contribute, see
[CONTRIBUTING.md](CONTRIBUTING.md).
