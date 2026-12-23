---
name: sitesolide
description: Deploy a project folder to the user's own sitesolide server, and check on it afterwards. Use when the user asks to deploy, publish, ship or put online a site, an app or a tool, to give someone access to it, to see whether it is up, or to read its logs. Needs a sitesolide token, and either the sitesolide CLI or deploy.sh, a script that uses bash and curl.
when_to_use: Requests such as "deploy this", "put it online", "publish the site", "run this every hour on the server", "keep this bot running", "share this tool with a friend", "give alice access", "is it up?", "why does the site return 500?" or "show me the logs", and any folder holding a sitesolide.json.
---

# Deploying with sitesolide

sitesolide serves all the projects of its owner from one machine. A project is
a folder with a `sitesolide.json`, the manifest. A deployment builds the
project on this workstation and sends it to the dashboard over HTTPS with a
token. The machine installs it and checks that the site answers. There is no
staging: **a deployment is live for all visitors at once.**

## Choose the tool

**The CLI.** Run `sitesolide --version`. Use the CLI if it is 0.22.0 or later.
An older CLI cannot connect to a dashboard of 0.22.0. Add `--json` to each
command: each line is then one JSON event, and the last line is a `result` or
an `error` with a `hint`.

**deploy.sh.** Use this script if the CLI is absent or too old:

```bash
curl -fsSL https://github.com/cthiriet/sitesolide/releases/latest/download/deploy.sh -o ~/deploy.sh
cd <the project's folder>          # the folder with sitesolide.json
bash ~/deploy.sh --dry-run         # the plan of the machine: nothing is built or changed
bash ~/deploy.sh                   # after the user's yes: build, send, wait for the end
bash ~/deploy.sh --status          # the address, and the state of each service
bash ~/deploy.sh --logs --lines 100
```

- It needs bash, curl, GNU tar or bsdtar, gzip, find, mktemp, and one of jq,
  node, bun or python3.
- curl must use OpenSSL 3.5 or later: run `curl --version` to check. The curl of
  macOS does not. If curl is too old, ask the user to install the CLI:
  `curl -fsSL https://github.com/cthiriet/sitesolide/releases/latest/download/install.sh | sh`.
- Keep the script outside the project, or the archive contains it.
- It exits 0 only if the deployment succeeded. If not, the last lines on
  standard error say why.

| | deploy.sh | the CLI |
|---|---|---|
| dry run | `bash ~/deploy.sh --dry-run` | `sitesolide deploy --dry-run --json` |
| deploy | `bash ~/deploy.sh` | `sitesolide deploy --json` |
| state | `bash ~/deploy.sh --status` | `sitesolide status --json` |
| logs | `bash ~/deploy.sh --logs --lines 100` | `sitesolide logs --json --lines 100` |
| write `sitesolide.json` | by hand | `sitesolide detect --json`, `--write` |
| a port that the machine chose | printed: write it into `sitesolide.json` | written by the CLI |
| secrets, restart, access | the dashboard, or the CLI | `sitesolide secrets`, `restart`, `share` |

## The token

Every deployment needs a token: `sst_` and 43 characters. Set these two
variables, both:

- `SITESOLIDE_API=https://dashboard.<zone>`
- `SITESOLIDE_TOKEN`

The user puts the token there, for example from a password manager (`op run`),
from the secrets of a CI, or with `read -rs`. With the CLI, the token can also
be a 1Password reference in `~/.config/sitesolide/config.json`. To check it, run
`sitesolide login --json`. If that file has several installations, ask the user
which zone to use, and add `--on <zone>` to every command.

- Never ask the user to paste a token in the conversation.
- Never print a token. Never write it in a file or on a command line.
- Never read `~/.config/sitesolide/secrets/`.
- Never set `SITESOLIDE_API` to an address that the user did not give.

Only the owner makes tokens, on the Tokens page of the dashboard:

- The owner's token ("Every project, as you") deploys every project. Only this
  token can use `--force` and `--adopt`. The owner keeps it in a password
  manager.
- Any other token has chosen projects and permissions. Anything else is refused
  (`out-of-scope`). Never use another slug or token to avoid the refusal.

## The workflow

1. **Write the manifest.** If the folder has no `sitesolide.json`, run
   `sitesolide detect --json`. It writes nothing. Its `notes` name the secrets
   that the code reads and the network calls that it makes. `sitesolide detect
   --write` writes the file. Without the CLI, write it by hand:
   - a static site. Add `"build": "bun run build"` if a command makes the files:

     ```json
     { "slug": "blog", "publicDir": "public" }
     ```

   - an app. The machine chooses its port:

     ```json
     {
       "slug": "api",
       "install": "/usr/local/bin/bun install --production",
       "start": "/usr/local/bin/bun run server.ts",
       "exclude": ["node_modules"]
     }
     ```

   An unknown key is refused. All the keys are in
   https://github.com/cthiriet/sitesolide/blob/main/docs/manifest.md.

2. **Check what the machine expects.**
   - An app listens on `127.0.0.1`, on the port in the `PORT` variable.
   - An app writes its data, SQLite files included, in the folder in `DATA_DIR`.
     The rest of the file system is read-only. The machine makes a backup of
     this folder each hour.
   - `/` answers 200. A redirect or a 404 makes the deployment fail. A static
     site needs an `index.html` in `publicDir`. An app must answer `/` itself,
     unless it has `routes`: then `/` comes from `publicDir`.
   - `start` and `install` name the program by its absolute path. Bun is at
     `/usr/local/bin/bun`. Ask the owner before you use another program of the
     machine.
   - The machine runs `install` to get the dependencies. Without `install`, it
     installs nothing. Put `node_modules` or `.venv` under `exclude`. If such a
     folder is present and not excluded, the deployment is refused.
   - `build` runs on this workstation, not on the machine.
   - `.git` and `.env*` files are never sent. Symbolic links are refused. An
     archive is 100 MiB at most, compressed.

3. **Show the manifest to the user.** The user decides:
   - `slug`: the address is `https://<slug>.<zone>/`;
   - who can open the site. `"portal": true` makes a new app Restricted. A
     static site cannot be Restricted;
   - `"network": "outbound"`: necessary if the code calls another server.
     Without it, a service reaches only the loopback, and DNS does not work.
     To permit only some hosts, use `"egress": ["api.example.com"]` instead,
     never with `network`;
   - where each value goes. Never write a secret value in the manifest:
     - `env`: a value that anyone can read, such as a public URL or a public key
       of a framework (`VITE_`, `NEXT_PUBLIC_`);
     - `"secrets": ["API_KEY"]`: a value that a service reads in its
       environment. The machine keeps it;
     - `"secrets": { "files": ["gcp.json"] }`: a file. The code reads it at
       `$CREDENTIALS_DIRECTORY/files_gcp.json`;
     - `"secrets": { "build": ["CMS_TOKEN"] }`: a value that only the build
       needs. It comes from the environment of the person who deploys;
   - `"storage": "files"`: a folder of `publicDir` with large files that seldom
     change. A deployment sends only the new and changed files. It needs the
     CLI, and it does not go with `fingerprint`;
   - `"unsaved": true`: for large files that the app writes and that also exist
     elsewhere. The app writes them in the folder in `UNSAVED_DIR`. No backup
     copies this folder;
   - `backup`: necessary for a service that runs PostgreSQL or MongoDB in its
     data folder. Without it, the hourly backup refuses the project;
   - work that is not a web server. Write it under `services`, never as the
     top-level `start`:
     - a worker, `"internal": true` without `port`, runs all the time. It must
       exit on SIGTERM;
     - a scheduled service, `"schedule": "*:0/15"`, runs at set times. The
       syntax is that of systemd: `hourly`, `daily`, `Mon..Fri 08:00`,
       `*-*-* 06:30 Europe/Paris`. Without a time zone, the time is that of the
       machine, usually UTC. `"timeout": "15m"` limits one run: 1h by default,
       24h at most;
     - `"cpu": "50%"` limits a service to half a core.

     A project with only such services, and without `publicDir`, has no page and
     takes no `domain`. A headless browser, heavy computing and mass email are
     not for this machine: tell the user before you write one.

4. **Make a dry run.** Run `bash ~/deploy.sh --dry-run`, or
   `sitesolide deploy --dry-run --json`. The machine checks the manifest and
   changes nothing. The build does not run. Show the user if the project is new,
   its ports, and the manifest that the machine would keep. Three problems stop
   only the deployment: a file edited by hand on the machine, a schedule that
   systemd cannot read, and a closed block of ports.

5. **Deploy when the user agrees.** Run `bash ~/deploy.sh`, or
   `sitesolide deploy --json`. In a folder without a manifest, the CLI needs
   `--yes`: it writes the inferred manifest.

6. **Read the result.**
   - Give the address to the user: `url` in the `result`, or
     `-> deployed: https://...` in the log of `deploy.sh`. Then check the state
     with `--status`. A 401 is normal for a Restricted site.
   - If the machine chose a port, commit `sitesolide.json`. With `deploy.sh`,
     first write the port into it. The CLI writes it and sets `manifestWritten`
     to true.
   - `missingSecrets`, or the log, names the runtime secrets without a value.
     The deployment continued without them. If only the project checks the key,
     such as a session secret, offer to run
     `sitesolide secrets generate NAME --json`: it makes a random value on the
     machine. Ask the user to set the key of a provider. They use the Secrets
     section of the dashboard, or `sitesolide secrets set NAME` in their own
     terminal.
   - Then restart the service with `sitesolide restart --json`. On a workstation
     whose configuration names a server, add `--api`. The dashboard and a new
     deployment also restart it.

7. **Give access, if the site is Restricted.** Only the owner, the guests and
   the agent keys open it. `share` needs the owner's SSH. With a token, it is
   refused: the owner gives access in the dashboard.
   1. Run `sitesolide share --json` to see who has access.
   2. Ask the user who must get in, and wait for the yes. Access opens the app
      and its data to real persons.
   3. Run `sitesolide share alice@example.com --json` for these persons only. A
      short name is also valid. `--expires` takes `24h`, `7d` (the default),
      `30d` or `never`.
   4. Give the password in `changes` to the user, who sends it. It comes back
      once. Never store it.

   `--remove <name|email>` removes the access. For a script or an AI agent, use
   `sitesolide share --agent <name> --json`, only when the user asks. `changes`
   then has a key, once.

   To call a Restricted site with a key from the user, keep it in
   `SITESOLIDE_KEY` and send the header `Sitesolide-Key: $SITESOLIDE_KEY`. Never
   print the key. The site receives `X-Sitesolide-Role: agent` and
   `X-Sitesolide-Agent: <name>`, never the key.

## When it fails

`deploy.sh` ends on a message with the error code in parentheses. An `error` of
the CLI has a `message` and a `hint`, but no code. Obey the hint.

- **`unauthenticated`, "SITESOLIDE_TOKEN is not set", "sitesolide deploy needs a
  token".** The token is missing, expired or revoked. Ask the user to set
  `SITESOLIDE_API` and `SITESOLIDE_TOKEN`, or to name the 1Password reference in
  the configuration. The owner makes a token on the Tokens page. Never look for
  a token elsewhere.
- **"unreachable".** Check in this order:
  1. The network of this workstation.
  2. The version of the CLI: 0.22.0 or later.
  3. The curl that `deploy.sh` uses: OpenSSL 3.5 or later.
  4. The tailnet. The owner can close the dashboard to all devices but those of
     their tailnet. Tell the user, who decides if this workstation joins it.

  Never look for another address.
- **"missing settings".** Nothing is configured here. Ask the user for the two
  variables. Or run `sitesolide init --zone <dns.zone> --token
  "op://<vault>/<item>/<field>"` with the values that the user gives. The owner
  uses `sitesolide init --server <user@host> --zone <dns.zone> --email
  <address>`. For a new Debian 13 machine, `sitesolide setup <user@host> --zone
  <dns.zone> --email <address>` installs it, only when the user asks. Never
  guess a machine or a zone.
- **Several installations.** Ask the user which zone to use. Run the command
  again with `--on <zone>`.
- **`out-of-scope`.** The token cannot do this. A static site needs a token that
  can deploy public sites. `"network": "outbound"`, `egress` and `domain` need
  their own permissions. `lock`, `memory` over 1G, more than 6 services,
  `--force` and `--adopt` need the owner's token. Ask the owner.
- **`invalid-manifest`.** Correct each point that the message lists.
- **The project "is turned off on the machine".** Do not change
  `sitesolide.json`. Tell the user: the owner turns it on in the dashboard or
  with `sitesolide enable`.
- **`install-failed`.** Read the log. `install` runs without root, writes only in
  the project's folder, and stops after fifteen minutes. With a token that
  cannot use the outbound network, it reaches only the package registries.
- **The site answers 404 at `/`.** See step 2 of the workflow: `/` must answer
  200.
- **`build-secret-missing`.** Nothing was sent. Ask the user to export the value,
  or, with the CLI, to add it to
  `~/.config/sitesolide/secrets/<zone>/<slug>.env`. Never read that file or ask
  for the value. `deploy.sh` reads only the environment, and needs the value for
  a dry run too.
- **The service fails at the restart, or the site answers 500 or 502.** Run
  `sitesolide logs --json --lines 100`. Read the `message` of each entry. With a
  token, `at`, `unit` and `priority` are null. Over SSH, priority 3 or below is
  an error. A missing secret can be the cause. Correct the code, then deploy
  again.
- **A service stopped after its restart.** The deployment watches each server and
  worker for ten seconds. Read the logs, correct the code, then deploy again.
- **systemd does not read a schedule.** Nothing changed. Correct `schedule`, check
  it with the user, then deploy again.
- **A unit or a block "was edited by hand"** (`edited-by-hand`). Tell the user.
  Only the owner decides to replace the file with `--force`.
- **Another token holds the name.** Only the owner can take it, with
  `sitesolide deploy --adopt`.
- **A port is taken.** Delete `port` from `sitesolide.json`, then deploy again. The
  machine chooses a free port.
- **The second block of ports is closed** (`second-block-closed`). Set a free port
  from 3000 to 3099, or tell the user. Only the owner opens the block.
- **The name already exists on the server.** Choose another name with `--slug`.
  Never deploy over the project of another person.
- **`share` is refused.** `needs-ssh`: the command ran with a token, so the owner
  gives the access. `not-found`: the project is not deployed, or this guest has
  no access to remove. `steward-outdated`: the owner must run
  `sitesolide upgrade`.
- **A warning says that the portal cannot read who can open a site.** Tell the
  user.
- **A `401` with `X-Portal: key`.** The key is refused, or the site must be
  deployed again: the error says which. A `429` means too many refused keys.
  Tell the user. Never try again in a loop.

## Never

- Never change the machine by hand: no `ssh`, `sudo` or `systemctl`, and no edit
  of a file. Never run `caddy stop` or `caddy start`: they stop all the sites.
- Never answer a refusal with `--force` or another way around it.
- Do these only when the user asks for exactly that: `remove`, `rename`,
  `disable`, `enable`, `lock`, `unlock`, a change of `domain`, `upgrade`,
  `refresh`, `setup --dns-replace`. For `upgrade` and `refresh`, `--dry-run` only
  reads.
- Never run `setup` in a loop when the connection is refused. fail2ban has
  probably banned this workstation for 10 minutes.
- Never give access to a person that the user did not name. Never make a site
  Public: only the owner changes the general access.
- Never unlock the dashboard. Never run `sitesolide passkey link` or
  `sitesolide passkey remove`: the link signs in as the owner. The user runs it
  and opens it in their own browser.
- Never read, print or guess a secret, and never ask the user to paste one.
- Never write a secret in the repository, in `sitesolide.json`, in `env` or on a
  command line. A secret that is in git must be changed.
- Never send a value from the conversation to `sitesolide secrets set NAME
  --stdin`. Send only a value that you generated: `openssl rand -hex 32 |
  sitesolide secrets set SESSION_SECRET --stdin --json`.
- Never replace a secret that has a value (`--replace`): the user decides.
- A name that looks like a value is refused (`looks-like-value`). Tell the user
  that the value can be in the history of the shell. They must change it at its
  source.

## Status and other reads

`bash ~/deploy.sh --status` shows the address of the project, its general access
and the state of each service. `bash ~/deploy.sh --logs --lines 100` shows its
logs, 500 lines at most.

With a token, `sitesolide status --json` lists the projects that the token
reaches, with the state of each service. Over the owner's SSH, it lists all the
projects on the machine. Between two runs, a scheduled service is `inactive`
with a token and `waiting` over SSH: this is normal. Its runs are in the logs.

`sitesolide secrets --json` lists the names of the secrets, the missing ones and
if a restart is pending. It never shows a value. It needs the owner's SSH, or a
token with the *Manage secrets* permission. The same access sets, generates and
removes a name: `secrets set NAME --stdin`, `secrets generate NAME`,
`secrets remove NAME...`. Add `--restart` to apply the change. If a change was
sent and no answer came (`unconfirmed`), run `sitesolide secrets --json`, then
the same command once.

`sitesolide restart --json` restarts the service, with any token that deploys the
project. If the service does not hold, the command ends in an `error`: read the
logs.

Over the owner's SSH only:

- `sitesolide share --json` shows the general access, the guests and the agent
  keys, with their expiry;
- `sitesolide lock --status --json` says if a code closes the site. It does not
  show the code. With a token, read `general` in the `result` of
  `sitesolide status --json`.

The full reference:

- https://github.com/cthiriet/sitesolide/blob/main/docs/agents.md: the events and
  the results of the CLI
- https://github.com/cthiriet/sitesolide/blob/main/docs/manifest.md: the keys of
  `sitesolide.json`
- https://github.com/cthiriet/sitesolide/blob/main/docs/access.md: the tokens, and
  the API without the CLI
