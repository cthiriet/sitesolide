# Agents

An agent (Claude Code, Codex, Cursor) deploys with **the CLI and `--json`**,
version 0.22.0 or later. An older CLI cannot connect to a dashboard of 0.22.0. If
the agent cannot install the CLI, it can call
[the API](access.md#the-api-for-an-agent-without-the-cli).

**A skill**, `skills/sitesolide/SKILL.md`, teaches the workflow. See
[The skill](#the-skill).

An agent uses the same commands as a person and gets the same refusals. Every
deployment goes through the API of the dashboard with a token, the owner's too.
An agent needs only two environment variables:
`SITESOLIDE_API=https://dashboard.<zone>` and `SITESOLIDE_TOKEN`. It needs no
configuration and no SSH key.

In this page, the *owner* is the owner of the machine. The *user* is the person
that the agent helps, who can be the owner.

**For the owner.** Give an agent a token for its own projects, not your token for
every project. Anything outside that token is refused (`out-of-scope`). In the
settings of your agent, keep `sitesolide deploy` and
`sitesolide secrets generate` among the commands that need your approval.

## What an agent can do, and what it cannot

| An agent can | An agent cannot |
|---|---|
| infer a manifest for a folder (`detect`) | remove a project: the data written since the last backup is lost |
| make a dry run, and deploy | lock or unlock a site, change a domain, rename a project, turn it off or on |
| read the state of the machine, the logs of a project and its lock | use `--force` over a file edited on the machine |
| report that another token holds a name (`out-of-scope`, which names `--adopt`) | release the name with `deploy --adopt`, unless the user asked for it. Only the owner's token for every project can do it |
| read the general access of a site (`status`) | give a person or an agent access, or make a site Public: the owner does it in the dashboard |
| check a machine with `setup --dry-run`, and install it when the user asks | replace DNS records that point elsewhere (`setup --dns-replace`), unless the user decided it |
| list what a release changes with `upgrade --dry-run` and `refresh --all --dry-run`, and run them when the user asks | deploy a component by hand, or replace a file edited on the machine |
| list the passkeys of the owner with `passkey` | make a passkey link or remove a passkey: the link signs in as the owner. Only the owner unlocks the dashboard |
| restart the service of a project | read or guess a secret or the token of a provider. Only the owner can read a value, in the dashboard |
| list the names of the secrets, the missing ones, the files and the names for the build, with a token that has *Manage secrets* | set a value from the conversation, or write one on a command line |
| make a random key on the machine for a name that only the project checks (`secrets generate`), and remove the names that the user named | replace a secret in use with `secrets generate --replace`: the user decides |

## Giving access to what was deployed

**Only the owner gives access, in the dashboard**, in the *Access* section of the
site. No command and no token does it. If someone must open a Restricted site,
tell the user which site it is, and that the owner can add there:

- **a guest**: a name or an email. The dashboard shows the password once. It opens
  this site only;
- **an agent key**, for a script or an AI agent. The dashboard shows it once.

`sitesolide status --json` gives the general access of each project, `general`.
Never ask the user to paste a password in the conversation.

**To call a Restricted site with a key** that the user gives you, keep it in
`SITESOLIDE_KEY` and send it in the `Sitesolide-Key` header of each request. Never
print it, and never write it in a file or on a command line.

- The site receives `X-Sitesolide-Role: agent` and `X-Sitesolide-Agent: <name>`,
  never the key.
- A `401` with `X-Portal: key` is a refused key, or a site to deploy again: its
  JSON says which. A `429` means too many refused keys. Wait, and do not try again
  in a loop.

The codes in this page are those of the dashboard's API. The `error` event of the
CLI does not contain the code: read its `message` and obey its `hint`.

## Secrets and restarts

A secret value never goes through the agent. `sitesolide.json` lists the names
under `secrets`, and the machine keeps the values. The user sets a value in the
*Secrets* section of the dashboard, or with `sitesolide secrets set NAME`, which
asks for it and does not show it.

These commands need a token with *Manage secrets*. They can
change any name of the project, declared or not:

```bash
sitesolide secrets --json                                         # names and states
sitesolide secrets generate SESSION_SECRET --json                 # made on the machine, never shown
openssl rand -hex 32 | sitesolide secrets set INTERNAL_KEY --stdin --json
sitesolide secrets remove OLD_KEY --restart --json
sitesolide secrets set-file gcp.json --json < gcp.json            # a file that the user gave
sitesolide secrets remove-file gcp.json --json
```

- `sitesolide secrets --json` never shows a value. It lists each declared name,
  set or missing, and the files, which the code reads at
  `$CREDENTIALS_DIRECTORY/files_<name>`. It also lists the names for the build,
  and says if a restart is pending.
- Use `generate` for a key that only the project checks: a session secret or an
  internal token. The user sets the key of a provider.
- Send to `--stdin` only a value that you generated, never one from the
  conversation. Under `--json`, `set` never asks for a value.
- `--restart` applies a change at once.
- `sitesolide restart --json` restarts the service, and ends in an `error` if it
  does not hold. It needs a token that deploys the project.

**A missing runtime secret does not stop a deployment.** The deployment warns,
lists the names in `missingSecrets`, and continues. If a service cannot start
without the secret, its restart fails and the deployment names it. Offer to
generate the random keys, ask the user to set the others, then restart.

**A missing build secret stops the deployment** before it sends anything. A name
under `secrets.build` comes from the environment of the person who deploys, or
from `~/.config/sitesolide/secrets/<zone>/<slug>.env` on the workstation. Never
read that file. Tell the user which name to export.

The manifest never contains a secret value. An `env` name that looks like a
secret is refused, and so is an `env` value that starts like the key of a
provider.

The machine logs each refusal for a token, 60 an hour at most. See
[access.md](access.md#secrets-with-a-token) and [secrets.md](secrets.md).

| Code | Meaning | What to do |
|---|---|---|
| `value-in-arguments` | a value, or `NAME=value`, is on the command line. Nothing was sent, and the message does not repeat it | the user runs `sitesolide secrets set NAME` and types the value. Send to `--stdin` only a value that you generated. If the value was real, tell the user to change it |
| `needs-stdin` | `set` ran under `--json` or without a terminal, and without `--stdin` | the same |
| `stdin-is-terminal` | `--stdin` or `set-file` ran with a terminal as standard input, where the value would show. Nothing was read or sent | send a value that you generated through a pipe. Or the user removes `--stdin` and types the value |
| `looks-like-value` | the name has more than 64 characters, or starts like the key of a provider (`sk_`, `rk_`, `pk_live`, `whsec_`, `ghp_`, `gho_`, `github_pat_`, `xox`, `AKIA`, `sst_`, `glpat-` and similar). Nothing was sent, and the message does not repeat it | tell the user that the value can be in the history of the shell, and that they must change it at its source. Then use the real name of the variable |
| `already-present` | `generate` on a name that already has a value | do not replace it. The user decides, with `sitesolide secrets generate NAME --replace` in their terminal |
| `build-secret-missing` | a name under `secrets.build` is not in the environment or in the file of the workstation. Nothing was sent | tell the user to export it, or to add it to `~/.config/sitesolide/secrets/<zone>/<slug>.env`. Never read that file or ask for the value |
| `build-secrets-unreadable` | that file has a line that the CLI cannot read. The message gives its number and the reason, never its content. Nothing was sent | tell the user to correct the line. Never open the file |
| `out-of-scope` | the token does not have *Manage secrets*, which the list needs too; or the name is `PASSWORD_HASH`; or the project is a static site. Also a token that cannot deploy public sites on a project that is not Restricted, or a project that the token could not deploy as it is | ask the user. Never use another token or project |
| `invalid` | a name that the machine or the unit sets, or an empty value. A value with several lines, a null byte, invalid Unicode or a Unicode noncharacter, or over 8 KiB. A file over its limits. In the terminal, a control key or several pasted lines | correct what the message names |
| `unmanaged` | the store or one of its files has a form that the machine does not write. Nothing changed | tell the owner |
| `store-refused` | the store of the project is not a folder of root. The deployment stopped before it wrote anything | tell the owner. Never try again with `--force` |
| `store-failed` | a deployment with a token could not write the store that the units load. Nothing was put in service | give the message to the owner. Never deploy again in a loop |
| `store-not-yours` | the first deployment of a token found a store that another write made. Nothing was put in service | do not try again. Give the message to the owner |
| `taken-meanwhile` | another deployment took the name after this one was accepted. Nothing changed | choose another slug in `sitesolide.json`, or ask the owner |
| `busy` | a deployment of the project runs, the last restart of the token is not finished, or the machine makes other changes | wait, then run the same command once |
| `too-many-attempts` | the token reached a limit for the hour: 120 changes, 30 restarts or 60 refused requests | wait the seconds that `details` gives. Never try again in a loop |
| `unconfirmed` | the change was sent and no answer came: it can be written | run `sitesolide secrets --json`, then the same command once. Never in a loop |
| `restart-failed` | the service did not hold after its restart. A change made with it is written | read the logs, correct the cause, then run `sitesolide restart` once |
| `steward-outdated`, `not-available` | the machine is too old for this command: the first code over SSH, the second with a token | tell the user: the owner runs `sitesolide upgrade` when they decide to |

## Zero configuration

`detect` infers the manifest of a folder without a `sitesolide.json`:

```console
$ cd shop && sitesolide detect
-> this folder reads as a Bun app
   from: package.json; server.ts starts a server
{
  "slug": "shop",
  "publicDir": "public",
  "install": "/usr/local/bin/bun install --production",
  "start": "/usr/local/bin/bun run server.ts",
  "env": {
    "NODE_ENV": "production"
  },
  "exclude": [
    "node_modules"
  ],
  "secrets": [
    "STRIPE_SECRET_KEY"
  ]
}
   note: the dependencies are installed on the server, by bun install --production
   note: the code seems to reach the network (server.ts:2): a service only reaches the loopback by default, DNS included; add "network": "outbound" if it does
   note: the code reads STRIPE_SECRET_KEY: declared under "secrets"; set their values with sitesolide secrets set NAME, or sitesolide secrets generate NAME for a random key
   note: no "port": deploy picks a free one on the server and writes it into sitesolide.json
   nothing was written; to write it: sitesolide detect --write
```

- `detect --write` writes the file. It never replaces an existing one.
- `deploy` in such a folder shows the same manifest and stops. It prints the
  command that accepts the manifest.
- `deploy --yes` writes the manifest and deploys.
- `--slug <name>` sets the name of the project. The default is the name of the
  folder.

`detect` reads only the folder. It refuses a folder with a symbolic link that
leads out of it, and names the link. If a file does not parse, it says so and does
not show the content. It also refuses to put a file or folder name in a command,
unless the name has only letters, digits, dots, dashes and underscores.

The first match applies:

| The folder contains | The manifest |
|---|---|
| `go.mod` | the workstation compiles a binary for linux/amd64, started from `app/` |
| `pyproject.toml` or `requirements.txt` that names FastAPI or Flask | uv makes a virtualenv on the machine, and uvicorn or gunicorn listens on `${PORT}` |
| a `package.json` with a server: a start script, or a file that listens | the Bun of the machine runs it, and Caddy serves `public/` |
| a `package.json` with a generator: Vite, Astro, Eleventy, Gatsby... | the workstation runs the build, and Caddy serves its output |
| only a server file, `server.ts` with `Bun.serve` | the Bun of the machine runs it as it is |
| `index.html` under `public/`, `dist/`, `build/`, `_site/` or `out/` | Caddy serves that folder as it is |

**What `detect` does not decide:**

- The value of a secret. If the code reads `STRIPE_SECRET_KEY`, `detect` declares
  the name under `secrets` and adds a note. If the build of a static site reads
  it, the name goes under `secrets.build`. If a framework publishes the name, such
  as `VITE_` or `NEXT_PUBLIC_`, a note says to put its value in `env`.
- The network. If the code calls another server, a note names the line. The user
  decides to add `"network": "outbound"`.

`.git` and `.env*` files are never sent, at any depth, and a note names those that
the folder contains. An `index.html` at the root of the folder is refused, because
the root also contains `.git`: move the site into `public/`.

**A name that the machine already serves is refused.** `deploy --yes` stops before
it writes anything if the machine has a project with the inferred name. Choose
another name with `--slug`.

**The machine chooses the port** of an app without `port`: the lowest free one,
from 3000 to 3099, then from 21000 to 29999.

- A project that the machine already has keeps its port.
- The CLI writes the port into `sitesolide.json` and says so. Commit the file. A
  dry run shows the port and writes nothing.
- If the machine has not opened the second block, a port from 21000 to 29999 is
  refused (`second-block-closed`). Only the owner opens it. A free port from 3000
  to 3099 still works.
- In a project with several `services`, the machine also chooses a port for each
  public service without `port`. An internal service without `port` is a worker
  and gets none. If a service calls another one, declare the port of the called
  service.

**A dry run does not run `build`.** The command is code of the folder, which can be
a clone that nobody read. A `planned` event shows it. Do not add `--build` unless
the user asks.

A dry run does not find everything. A file edited by hand on the machine, a
schedule that systemd cannot read, and a closed block of ports stop only the
deployment.

If the manifest is outside the owner's sites repository, `source` can only name a
folder inside the repository of the manifest.

## Background work

`detect` infers only web servers and static sites. Write other work by hand under
`services`: a bot that stays connected, or a task that runs every hour. The
top-level `start` is always a server.

```json
"services": {
  "web":    { "start": "/usr/local/bin/bun run web.ts", "port": 3041 },
  "worker": { "start": "/usr/local/bin/bun run worker.ts", "internal": true },
  "report": { "start": "/usr/local/bin/bun run report.ts", "schedule": "Mon..Fri 08:00", "timeout": "15m" }
}
```

- **A worker** has `"internal": true` and no `port`. It runs all the time and
  listens on nothing. If it stops, systemd starts it again, after a delay that
  increases to 5 minutes. It must exit on SIGTERM.
- **A scheduled service** has a `schedule` in the calendar syntax of systemd:
  `hourly`, `daily`, `*:0/15`, `Mon..Fri 08:00`, `*-*-* 06:30 Europe/Paris`.
  Without a time zone, the time is that of the machine, usually UTC. `timeout`
  stops a run that is too long: `1h` by default, 24 hours at most. It takes no
  `port`, `routes` or `backup`. A deployment does not run it: the first run is at
  the next time of the schedule.
- **`cpu`** limits a service: `50%` is half a core. At the top level, it applies to
  each service. The sites already have priority over workers and scheduled services.
- **A project with only workers and scheduled services**, and without `publicDir`,
  has no page. Its address answers one line that says so, and `domain` is refused.

During a deployment, the machine asks systemd to read each schedule before it
writes anything. If systemd cannot read one, the deployment stops: correct the
expression, do not remove the schedule. A dry run does not make this check.

After the restart, the deployment watches every server and worker for ten seconds.
If one stops, the deployment fails and names it: read the logs. The runs of a
scheduled service are in `logs`.

Some work is not for the machine that serves every site. Tell the user before you
write it:

- a headless browser: the unit refuses its sandbox;
- heavy computing: it slows every site;
- mass email from the address of the machine: every site shares its reputation.

See [manifest.md](manifest.md#what-fits-on-the-machine-and-what-does-not).

## The CLI with `--json`

Every command but `init` and `run` takes `--json`. Standard output then has one
JSON object on each line and nothing else. The last line is one `result` or one
`error`. If the command fails, the exit code is not zero.

```console
$ sitesolide deploy --dry-run --json
{"type":"step","message":"project shop, through https://dashboard.example.com: a dry run, nothing is changed on the machine nor here"}
{"type":"step","message":"plan: a new project"}
{"type":"info","message":"port 3042, chosen by the machine"}
{"type":"file","name":"shop.service","content":"# Service of project shop, ..."}
{"type":"file","name":"shop.caddy","content":"..."}
{"type":"planned","message":"upload 12 file(s), 48213 bytes, 15102 compressed, unbuilt: --build builds first"}
{"type":"planned","message":"the installer lays it, restarts the services and verifies https://shop.example.com/"}
{"type":"result","ok":true,"command":"deploy","slug":"shop","kind":"service","runs":{"servers":1,"workers":0,"scheduled":0},"dryRun":true,"port":3042,"manifestWritten":false,"portal":false,"url":"https://shop.example.com/","status":null,"creating":true,"missingSecrets":null,"buildSecrets":[]}
```

| `type` | Fields | Meaning |
|---|---|---|
| `step` | `message` | a step of the command, a `->` line of the normal output |
| `info` | `message` | information |
| `planned` | `message` | what a dry run did not do |
| `warning` | `message`, `details` | a problem that stops nothing, such as a missing runtime secret or a store that cannot be listed |
| `output` | `stream`, `line` | a line from a command that the CLI started: the build, rsync, a script |
| `file` | `name`, `content` | a generated systemd unit or Caddy block |
| `inferred` | `kind`, `manifest`, `reasons`, `notes` | the manifest inferred for a folder without one |
| `log` | `at`, `unit`, `priority`, `message` | one entry of `logs`. `message` is the whole line, and `at`, `unit` and `priority` are null |
| `check` | `step`, `status` (`done`, `ok`, `skip`, `todo`, `fail`), `title`, `detail` | one line of `setup` or `upgrade`, or of the setup that `restore` runs |
| `result` | `ok`, `command`, and the data of the command | the end of a command that succeeded |
| `error` | `message`, `details`, `hint` | the end of a command that failed |

The fields of `result`:

| Command | Fields |
|---|---|
| `deploy` | `slug`, `kind` (`static`, `service`, `services`), `runs` for an app (`servers`, `workers`, `scheduled`: how many of each), `dryRun`, `port` (null when the main service has none), `portChosen` (`free`) when the machine chose one, `portal`, `inferred` when the manifest was inferred, `manifestWritten`, `url`, `status` (the HTTP status that this workstation gets; null in a dry run or when the address does not answer here), `deployment` (not in a dry run), `creating`, `storage` for a manifest with `storage` (`folder`, `files`, `bytes`, `sent`, `kept`, `removed`, `deployments`), `missingSecrets` (`runtime` and `files`: the declared names without a value; null when they are not known), `buildSecrets` (each `name` and `source`, `environment` or `workstation`, never a value), `takenBack` after `--adopt` released a name (`from`, the id of the token or null, and `variables` and `files`, the names in its store, which was moved aside) |
| `deploy --dry-run --adopt`, on a name that another token holds | `slug`, `dryRun`, `adopt`, `manifestWritten`, and `url` and `status`, both null |
| `deploy --compare`, only in the folder of the dashboard or the portal | also `compared`, `changes` (what would change on the machine, or empty) and `kept` (the units edited on the machine, which `deploy` does not replace) |
| `detect` | `kind`, `manifest`, `reasons`, `notes`, `written` |
| `login` | `api`, `identity` |
| `--version` | `version`, `bun` |
| `status` | `api`, `identity` (with its `scope`), `projects`: each `slug`, `access` (`owned`, `granted`), `deployed`, `type`, `url`, `general` (`public`, `restricted`, or null), `portal`, `deployedAt`, `snapshotAge` and `services` (each `name`, `unit`, `kind`, `port`, `state`, `subState`, `restarts`, `since`, `memory` in bytes, `schedule` or null). A scheduled service between two runs is `inactive` |
| `logs` | `slug`, `entries` (how many), `cursor` |
| `domain` | `slug`, `domain`: `name`, `aliases`, `active`, `table`, `dns`, `https` |
| `domain --activate`, `--deactivate` | `slug`, `domain` (the name), `active`, `dryRun` |
| `rename` | `slug` (the old name), `to`, `dryRun`; after a real run also `url`, `manifestWritten` |
| `disable`, `enable` | `slug`, `action`, `dryRun` |
| `remove` | `slug`, `dryRun` |
| `backups` | no field: the snapshots are in the `info` events |
| `secrets`, the list | `slug`, `store`: `variables` (each `name`, `source`, `store` or `none`, `declared`), `missing`, `files` (each `name`, `state`, `declared`, `restartPending`), `build`, `public`, `unitReadsStore`, `restartPending`, `may`; never a value |
| `secrets`, a change | `action`, `slug`, `created`, `set`, `generated`, `removed`, `absent`, `files` (`set`, `removed`), `takenBack` when the owner's first write moved aside a store that a token made (`slug`, `variables`, `files`, names only), `restart` (null, or `kind`, `state`, `subState`, `restarts`, and `reason` when the machine knows why the service did not start again) |
| `restart` | `slug`, `verdict` (`kind`, `state`, `subState`, `restarts`). A `kind` other than `active` ends in an `error` |
| `passkey` | the list and `remove`: `action`, `passkeys` (each `id`, `name`, `createdAt`, `lastUsedAt`), `readable`, `changed`; `link`: `action`, `url`, `expiresAt`. An agent never runs `link` or `remove` |
| `setup` | `dryRun`, `server`, `zone`, `steps` (each `step`, `status`, `detail`); after a real run also `dashboard`, `portal`, `configuration`, `ran`, `already`, `skipped`, `passwords`, `next` |
| `upgrade` | `dryRun`, `server`, `zone`, `release`, `components` (each `component`, `title`, `state`: `up-to-date`, `out-of-date`, `missing`, `upgraded`, `failed`, `detail`, `run`), `upgraded`, `upToDate`, `outOfDate`, `missing`, `next` (the `setup` command that installs what is missing) |
| `restore` | `dryRun`; in a dry run `zone`, `settingsOf`, `codeOf` (null with `--data-only`), `sites` (each `slug`, `access`, `data`), `warnings`; after a real run `server`, `zone`, `dataOnly`, `sites` (each `slug`, `ok`, `access`, `detail`), `notes` |
| `refresh` | `dryRun`, `all`, `projects` (each `slug`, `state`: `refreshed`, `outdated` in a dry run, `current`, `kept`, `refused`, `static`; `write`, `current`, `kept`, the unit files by what was done with them; `reasons`, why it was refused; `url`, `status`), and the slugs by state: `refreshed`, `outdated`, `current`, `kept`, `refused`, `static` |

**`restore` replaces a whole server.** Only the user runs it: it asks for the
passphrase of the backups, which an agent never sees. An agent can explain
[Rebuild a lost server](backups.md#rebuild-a-lost-server).

**`upgrade` changes the machine in service.** Only the user decides to run it.
`--dry-run` only reads. The command deploys the components that are out of date,
such as the dashboard, the portal or the configuration of Caddy. It reads no
secret and makes no password. `setup` installs a component that is `missing`.

**`refresh` restarts the apps in service.** Only the user decides to run it, after
an upgrade whose notes say that the units changed. `--dry-run` only reads.
`refresh` writes the units again from the manifests on the machine and sends no
code. It restarts one project at a time and stops at the first that does not hold.
With `--all`, it warns about a project that it refuses, and continues. A unit
edited by hand is `kept`: only the owner replaces it, with `deploy --force`.

**`setup` never puts a password in an event.** It prints the passwords of the
dashboard and the portal once, on standard error, for the user. `passwords` only
says that it printed them. See [setup.md](setup.md).

**`manifestWritten: true` means that `sitesolide.json` changed**: an inferred
manifest, a port, the general access from the dashboard, or the former names of the
project. Commit it.

**Every `error` has a `hint`**: the one action to do next, and the actions not to
do. Never answer an error with `--force` or a change by hand on the machine.

**A project that is turned off refuses a deployment**: the message says that it "is
turned off on the machine". Do not change `sitesolide.json`, even if the hint says
so. Tell the user: the owner turns it on in the dashboard or with
`sitesolide enable`.

**`logs --json`** prints one `log` event for each entry. `--lines <n>` sets how
many: 50 by default, 500 at most. `--follow`
keeps the stream open and prints no `result`.

**SSH never asks a question under `--json`.** If the key has a passphrase or the
host key is not known, the connection fails at once. First load the key with
`ssh-add`, and let the user connect once by hand to accept the host key.

## The skill

`skills/sitesolide/SKILL.md` teaches the workflow to an agent. It uses the CLI.
Claude Code finds it in
`~/.claude/skills/`. The binary does not contain it. From a clone of this
repository, link it:

```bash
mkdir -p ~/.claude/skills
ln -s "$PWD/skills/sitesolide" ~/.claude/skills/sitesolide
```

Or copy `skills/sitesolide/SKILL.md` into `~/.claude/skills/sitesolide/`. For one
repository only, copy it into `.claude/skills/sitesolide/` of that repository.

[llms.txt](../llms.txt), at the root of this repository, has the same rules for the
other agents, in the [llmstxt.org](https://llmstxt.org) format.

## What only the machine can confirm

For the owner, at the first deployment of an inferred Python app:

- `install` uses `/usr/local/bin/uv`, which the machine must have;
- `start` uses `${PORT}`, which systemd replaces with the port.
  `systemctl show <slug> -p ExecStart` shows the line, and
  `ss -ltn | grep <port>` shows that the app listens.
