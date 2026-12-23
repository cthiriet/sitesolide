<h1>
  <img alt="sitesolide" src="docs/assets/logo.svg" height="56">
</h1>

**One server for the sites and apps my AI agents build.**

I run `sitesolide deploy` in a folder, or an agent does. The project is then
live on HTTPS. Everything runs on one Debian machine with Caddy, systemd and
SQLite. There are no containers.

This is a personal project, open source in case it is useful to you. It is for
one person and one machine, not for a team or a company.

<img alt="The dashboard lists every site on the machine, with its address, access, memory and last deployment" src="docs/assets/screenshots/dashboard.png">

It runs static sites, apps in any language, workers and scheduled jobs. You
choose who can open each site. The server keeps the secrets, makes hourly
backups and checks every site each minute.

## What it does not do

- **Zero-downtime deploys.** An app restarts when you deploy it. Visitors get a
  502 error until it is ready.
- **Failover.** If the machine is down, every site is down.
- **Backups off the machine**, until you [add a bucket](docs/backups.md#copy-snapshots-to-a-bucket).
- **Reboots.** After a kernel update, [you reboot the machine](docs/concepts.md#updates-and-reboots).

## Quick start

You need a fresh Debian 13 machine that you reach over SSH with a key. You also
need a domain on Cloudflare DNS and its [API token](docs/dns/cloudflare.md).

1. Install the CLI, then set up the machine:

   ```bash
   curl -fsSL https://github.com/cthiriet/sitesolide/releases/latest/download/install.sh | sh
   sitesolide setup root@203.0.113.10 --zone example.com --email you@example.com
   ```

2. Save the two passwords that `setup` shows.
3. Sign in to `https://dashboard.example.com`. On the *Tokens* page, create a
   token for *Every project, as you*.
4. Run this command, then paste the token:

   ```bash
   read -rs SITESOLIDE_TOKEN && export SITESOLIDE_TOKEN
   ```

5. Deploy a project. **It is public**, unless you
   [restrict it](docs/manifest.md#portal-and-portalexempt):

   ```bash
   cd your-project
   sitesolide deploy --yes
   ```

The [install guide](docs/install.md) gives the details.

## Learn more

Read [how it works](docs/concepts.md) or [all the documentation](docs/). Agents
start with [llms.txt](llms.txt).

[Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
