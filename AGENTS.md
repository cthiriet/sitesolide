# Project instructions

This repository holds **sitesolide**, a deployment platform that serves every
project from one machine. Read [README.md](README.md) for what it does, and
[docs/concepts.md](docs/concepts.md) for who can touch what. Follow
[CONTRIBUTING.md](CONTRIBUTING.md) for Bun, SQLite, CSS, tests and commits.

This file gives the other rules for an agent that works here. An installation
can have its own rules in `AGENTS.local.md`, which is untracked. Read that file
too, if it exists.

## Production has no safety net

One machine serves everything. There is no staging and no second machine. A
fault in production stops every site at once, and most faults do not repair
themselves.

### `caddy stop` and `caddy start` are forbidden on that machine

These commands ignore the file that you pass with `--config`. They post to the
admin API, `127.0.0.1:2019` by default, which is the production instance.
Thus `caddy stop --config /tmp/test.caddy` stops production. The journal shows
no error, because Caddy sees a normal shutdown.

| What you want | The command |
|---|---|
| Load the configuration that is on the machine | `sudo systemctl reload caddy` |
| Start, restart, stop | `sudo systemctl <verb> caddy` |
| Stop a test instance | `kill <pid>`, with the PID of that instance |
| Deploy the repository's configuration | `bin/deploy-caddy.sh`. **It changes production.** It copies the files, validates them on the machine, then reloads Caddy |
| See what a deployment would change | `bin/deploy-caddy.sh --dry-run`. It reads the machine and writes nothing. It does not validate |
| Check the Caddyfile without the machine | `bun test bin/tests/cli-tls-caddy.test.ts`. It uses `caddy adapt` on the workstation, and it is skipped if Caddy is not installed |

**A restart policy does not cancel this rule.** The drop-in
`infra/caddy/caddy.service.d/override.conf` sets `Restart=always`, so systemd
starts Caddy again after a `caddy stop`. Every site is still down for a few
seconds. The admin API can also load a configuration that serves nothing. Caddy
then stays active, and no restart policy sees the fault. See
[infra/README.md](infra/README.md#caddys-restart-policy).

**The monitor reports the faults.** `monitor/` runs every minute. Only its
heartbeat to an outside service shows that the machine itself is dead. Until
you set the heartbeat in the dashboard, no alert leaves the machine. See
[monitor/README.md](monitor/README.md).

**`caddy validate` fails when you run it by hand.** systemd loads
`/etc/caddy/cloudflare.env` and `/etc/caddy/sitesolide.env` with
`EnvironmentFile`, but your shell does not. The Cloudflare token and the zone
are then empty, and Caddy refuses the configuration. This message does not show
a fault in the Caddyfile.

### Nothing is tried out on the machine that serves the sites

Check each configuration, port and image on the workstation. If a test needs a
real machine, use a test VM. If it needs the production machine, start the test
instance with `admin off` and on a free port. Stop it by its PID.

### An agent given SSH access to production is given an allow list

A general ban is not sufficient: "change nothing, reload nothing" does not
forbid an agent to *start* something. Give the agent the list of commands that
it can run. Put only commands that read in this list, and forbid all others. If
an agent asks for a privileged command, ask the repository's author. Do not run
it because the agent asks.

## Secrets

**Only the machine and its backups hold the runtime secrets.** They are in
`/etc/sitesolide`:

- `projects/<slug>/` is the store of one project: its runtime variables and
  files. Only root can read it.
- The files beside the stores belong to the platform: the password hashes of
  the dashboard and the portal, the monitor's heartbeat, the backups' bucket.

**A manifest lists names, never a secret value.** `env` holds the values that
anyone can read. `secrets` holds the names of the store's variables.
`secrets.files` holds the names of files, which a service reads at
`$CREDENTIALS_DIRECTORY/files_<name>`. `secrets.build` holds the names of the
values that stay with the person who deploys.

**`sitesolide deploy` sends no secret from a file or from the environment.** A
missing runtime secret does not stop it. It lists the missing names. At a
terminal, it asks for each value and sends it to the store.

**Only the owner can read a value back**, in the unlocked dashboard. No route
gives a value to a token, an agent, the build or a command over SSH. The backups
copy `/etc/sitesolide` every hour, and only a person can restore that copy, by
hand. See [docs/secrets.md](docs/secrets.md) and
[dashboard/README.md](dashboard/README.md).

**Never put a key in a repository**, in a tracked file or in an ignored one.
The private files of the workstation are in `~/.config/sitesolide/`:

- the configuration, with one entry for each zone;
- `secrets/<zone>/`, with the credentials that the workstation uses for that
  installation, and `<slug>.env`, the build values of a project;
- on some workstations, `terraform/`. Nothing reads it now, but it can still
  hold tokens.

`.claude/settings.json` prevents Claude Code from reading or writing `*.env`,
`*.tfvars` and the two private folders of `~/.config/sitesolide/`. Do not work
around it. Do not ask the author to paste a value into the conversation. If you
read a secret, the author must change it.

**An agent never unlocks the dashboard.** It does not ask for the dashboard's
password. It does not change a site's general access: each change reloads Caddy
in front of every site.

## Nothing in this repository names a machine

The repository is public. The server, the zone, the contact address and the
account that owns the served files come from
`~/.config/sitesolide/config.json`, which `sitesolide init` writes. **None of
them has a fallback value.** Without them, the CLI and the scripts stop and
name `init`.

When you write code here:

- Read a setting through `bin/cli/config.ts`, or through `bin/config.sh` in a
  shell script. Never write a literal.
- In a generated Caddy fragment, write `{$SITESOLIDE_ZONE}`, never a domain.
  Caddy replaces it.
- In a committed manifest, write `{slug}`, `{zone}` and `{contact}` in the
  environment variables.
- In a test that needs a zone, use `test-zone.invalid`, which does not resolve.
- Keep no copy of a project's unit or Caddy block. The deployment generates
  them from the manifest, and only the machine holds them.

## Bun, and the deprecation check

The whole repository runs on Bun, without Node and without another bundler.
Before you write Bun code, read the related page from
<https://bun.com/llms.txt>. Do not trust your memory. Use a Bun primitive
(`Bun.file`, `Bun.serve` and its `routes` object, `bun:sqlite`,
`Bun.password`, `Bun.$`) before a dependency or a Node equivalent.

**Bun's documentation still shows deprecated APIs**, for example `db.exec`.
`tsc --noEmit` does not report them, because only the language service does.
`bin/deprecations.ts` reports them. `bin/test.sh` runs it, but `bun run check`
does not.

## Everything in this repository is in English

Write everything in English, also when the conversation is in another language.
This includes:

- identifiers, comments, file names and directory names;
- documentation and commit messages;
- names of systemd units and system accounts;
- commands, options, terminal output and error messages;
- the names of tests;
- the text of the dashboard and of the pages that a visitor reads.

An installation can translate its visitors' pages in its own copy, not in this
repository. If you find French text in another place than the two exceptions
below, translate it in the same commit as your work.

**Exception 1: the names that a deployed machine already uses.** Do not
translate these:

- files, units, accounts and folders: `sitesolide_boucle`, `sauvegardes`,
  `domaines.map`, `verrou.html`, `precedents`, `verrous.caddy`,
  `secretaire.sock`, `sitesolide-loopback-secours`, `/srv/garde`;
- the SQL columns of the deployed databases;
- the routes `/interne/domaine-autorise`, `/verifier`, `/sante`,
  `/_portal/connexion` and `/_portal/deconnexion`;
- the header `X-Portal-Hote`, the value `X-Portal: connexion`, and the portal's
  form fields `retour` and `motdepasse`;
- the Caddy snippet `(commun)`.

A new name in the code does not rename the thing on the machine, and a site can
then stop. To rename one, write the step in
[docs/upgrading.md](docs/upgrading.md) first. Apply the step, then change the
code. These four names have the worst effects:

- `/verifier`: the `forward_auth` of every fragment calls it. A new name stops
  each protected site until its next deployment.
- `verrous.caddy`: Caddy imports it with a glob. A second file under a new name
  gives each locked site two stanzas.
- `(commun)`: every fragment imports it by name. A new name makes the whole
  configuration invalid.
- `sitesolide-loopback-secours`: a run stops this timer by name. With a new
  name, the old timer stays active and removes the nftables table two minutes
  later.

**Exception 2: some accented strings in the tests.** They prove that search
ignores accents, that a body limit counts bytes, and that a slug is encoded
correctly in a URL. Do not remove the accents.

## Running commands against an installation

- If the configuration has more than one installation, give `--on <zone>` with
  every command. Do this for `--dry-run` too, because it reads the machine over
  SSH. Read the zone in the first line of the output before you continue.
- `setup` prints passwords to stderr, and `share` prints a password. Never read
  these outputs. Send stderr to a file that nobody opens.
- A deployment from a checkout sends the working tree, committed or not. Commit
  before you deploy. Make a risky change of several steps in a worktree.

## Writing

Write the documentation in ASD-STE100 (Simplified Technical English): short
active sentences, one instruction in each sentence, and one term for each thing.

In a commit message, write a short title that names the subject. In the body,
give the reason for the change. The diff already shows its content.

Never use an em dash in code, in documentation or in answers.

Commit directly on `main`, without a branch or a pull request. There is one
author, who deploys from a workstation. `main` must contain what runs in
production.
