# Access and tokens

Each project has one general access: Public, Restricted or Anyone with the
code. It can also have guests, each with a password for this one site, and
agent keys. A token deploys projects. A token never gives a person access.

Every deployment goes through the dashboard's API with a token, the owner's
too. The owner keeps root SSH to install and upgrade the machine. Give SSH
access to nobody else. The other people and programs use one of these, and none
gives root:

- **A guest** opens one restricted site with a password.
- **An agent key** opens one restricted site for a script or an AI agent.
- **A token** deploys projects over HTTPS, for a person, an agent or a CI. With
  *Manage secrets*, it also sets the secrets of its projects, but never reads one
  back.

In the dashboard, the *Access* section of a site shows who may open it. The
*Tokens* page shows the tokens.

## Who may open a site

| General access | Who opens the site |
|---|---|
| Public | anyone |
| Restricted | the owner and the site's guests, on the portal's sign-in page, and its agents, with a key |
| Anyone with the code (the preview code) | anyone with the code, and the owner |

**The owner** opens every site and signs in to the dashboard, with a passkey, or
with the dashboard's password while no passkey exists
([below](#the-owners-passkeys)). Only the owner chooses the general access. In
the dashboard, use *Make public*, *Restrict* or *Use a code* in the site's
*Access* section. Over SSH, use `sitesolide lock` and `unlock`
([commands.md](commands.md)).

- The machine makes the code: ten characters, without O, I, 0 or 1. *New code*
  stops the old code immediately.
- A site with its own domain has one general access for all its addresses. The
  code and the portal both close the preview and the domain together.

**A guest** gets a password for one site. The machine makes it and shows it once
to the owner, who sends it to the guest.

- To give access, use the site's *Access* section, under the unlock, or
  `sitesolide share <name|email>` over SSH, in the project's folder
  ([commands.md](commands.md#access-to-a-project)).
- Choose an expiry: 24 hours, 7 days (the default), 30 days or none
  ([portal/README.md](../portal/README.md#password-access)).
- To remove a guest, you need no unlock. The guest's next request is refused.
- The site gets `X-Sitesolide-Role: visitor` for a guest, and `admin` for the
  owner. It does not get the name or the email, because nothing verifies them.
  sitesolide sends no message to the guest.

**An agent key** lets a script or an AI agent call one site without a browser.
The machine makes the key, `sak_` and 43 characters, and shows it once to the
owner. The expiries are the same
([portal/README.md](../portal/README.md#agent-keys)).

- To give a key, use the site's *Access* section, under the unlock, or
  `sitesolide share --agent <name>` over SSH. If you give a key again under the
  same name, the new key replaces the old one.
- To remove a key, you need no unlock. The next request is refused.
- Put the key in the agent's environment, as `SITESOLIDE_KEY`, never on a
  command line. The agent sends it with each request:
  `curl -H "Sitesolide-Key: $SITESOLIDE_KEY"`.
- The site gets `X-Sitesolide-Role: agent` and `X-Sitesolide-Agent: <name>`. It
  never gets the key, if its block is of the current generation.
- If the last deployment of the site is older than agent keys, deploy it again
  before you give a key ([upgrading.md](upgrading.md#agent-keys)).

A guest or a key opens no other site and not the dashboard. Both work only while
the site is Restricted. A Public site keeps its list for later. A project can
have 600 guests and 20 agent keys at most.

**Only the owner reads a secret back**, in the unlocked dashboard. No token,
agent or command over SSH gets the value of a secret from the machine.

**The unlock** is a second proof by the owner: a new use of a passkey, or the
dashboard's password while no passkey is registered. It lasts ten minutes.

| Needs the unlock | Does not need it |
|---|---|
| write or show a secret, except with a token that has *Manage secrets* | restrict a site |
| make a site public, open it with a code, or make a new code | remove a guest or an agent key |
| give a password access or an agent key | revoke a token |
| restore data | restart a service |
| make a token | |

### The owner's passkeys

The owner's passkey signs in to the dashboard, unlocks it, and signs in to each
restricted site as the owner. After you register a passkey, the dashboard's
password no longer signs in or unlocks.

1. **Register the first passkey.** Run `sitesolide passkey link` over SSH. It
   prints a link that is valid for 15 minutes, once. Open the link: it registers
   a passkey and signs you in.
2. **Register a second one**, on another device or a security key, from the
   *Server* page.

If you lose all your passkeys, make a new link in the same way. To remove a
passkey, run `sitesolide passkey remove <id>`. If it is the last one, the
password works again. See [commands.md](commands.md#passkeys) and
[dashboard/README.md](../dashboard/README.md#passkeys).

## Tokens

Only the owner makes a token, on the dashboard's *Tokens* page, under the unlock.
The page shows it once. A token reaches one of these:

- every project, as the owner (below);
- the projects that the owner selects.

For a token of the second type, the owner can also permit it to create projects,
deploy public sites, declare a domain, use the outbound network and manage
secrets. A project that a token creates belongs to that token.

A token never gives a person access and never opens a site. To revoke it, you
need no unlock. The audit records what a token does under `token:<id>`. The
token's page shows its last ten lines, and *All activity* shows the others.

## The owner's own token

The owner's token is for every project (`scope.all`). It reaches every project of
the machine, except the dashboard, the portal and the projects that another token
holds. It has every permission of a token, keeps a `lock` key, and has no limit
on memory or services. It can use the name of a removed project. Only this token
can use two options:

- `--force` replaces a unit or a block that someone edited by hand on the
  machine;
- `--adopt` takes a name back from the token that holds it
  (`DELETE /api/v1/projects/<slug>/claim`). The steward moves the store of that
  token to the previous versions.

To make it:

1. On the *Tokens* page, under the unlock, use *New token*, *Every project, as
   you*.
2. Keep the token in your password manager.
3. Write its 1Password reference in the installation's entry of
   `~/.config/sitesolide/config.json`, `"token": "op://<vault>/<item>/<field>"`,
   or export `SITESOLIDE_TOKEN`. Never write the token itself on the workstation.

**After root SSH, this token is the strongest credential.** A person who holds it
can deploy code to each project that it reaches. Use it only on the owner's
workstation. Give an agent or a CI a token for its own projects. If you lose a
laptop, revoke the token on the *Tokens* page.

## What you get from the owner

- the address of the dashboard, `https://dashboard.<zone>`;
- a token, `sst_...`. Protect it as you protect a password.

The token deploys the projects that the owner selected and, if the owner
permits it, new projects. It sets secrets only with *Manage secrets*. **A new
project is Restricted**, unless the token may deploy public sites.

## Sign in

Install the CLI, one executable that needs neither Bun nor a clone:

```bash
curl -fsSL https://github.com/cthiriet/sitesolide/releases/latest/download/install.sh | sh
```

Then write the installation's entry and check the token:

```bash
sitesolide init --zone example.com --token "op://<vault>/<item>/<field>"
sitesolide login
```

`init` writes this entry in `~/.config/sitesolide/config.json` and keeps the
others. The folder has mode 0700 and the file 0600:

```json
{ "installations": { "example.com": { "token": "op://<vault>/<item>/<field>" } } }
```

- `init` asks for no server and no email, because a token needs no SSH.
- The address is `https://dashboard.<zone>`. To use another one, add
  `--api <url>`, which `init` writes as `api`.
- The entry names the 1Password reference, never the token. The CLI refuses a
  `token` that does not start with `op://`. It runs `op read` when a command
  needs the token, and never prints or writes the token.
- `login` checks the token, and shows its owner and its permissions. It writes
  nothing.
- The file can hold several installations. Select one with `--on <zone>`, see
  [commands.md](commands.md#the-configuration-and-several-installations).

**The CLI sends the token of an entry only to the address of that entry.** If
`SITESOLIDE_API` names another dashboard, the CLI refuses with
`unauthenticated`, unless `SITESOLIDE_TOKEN` is also set.

**The CLI always checks the certificate of the dashboard**, even with
`NODE_TLS_REJECT_UNAUTHORIZED=0`. The residual risk is an environment that adds
its own authority with `NODE_EXTRA_CA_CERTS` and a proxy with `HTTPS_PROXY`. The
CLI cannot refuse this, and that proxy can read the token. Use only an
environment that you trust.

`deploy` always uses the dashboard. If the entry has no `server`, `status`,
`logs`, `secrets` and `restart` use it too. The other commands need the owner's
SSH access: `share`, `lock`, `unlock`, `domain`, `remove`, `rename`, `disable`,
`enable`, `run`, `passkey`, `refresh` and `backups` answer `needs-ssh`, and
`upgrade` stops.

### In an agent's sandbox

Set two variables. They have priority over the configuration, and you need no
file and no 1Password:

```bash
export SITESOLIDE_API=https://dashboard.<zone>
export SITESOLIDE_TOKEN=sst_...
sitesolide deploy
```

Set both. `SITESOLIDE_API` alone does not get the token of an installation.

## Deploy

Run it in the project's folder, which contains `sitesolide.json`:

```console
$ sitesolide deploy
-> project notes, through https://dashboard.example.com
   deployment 3f2a..., a new project
-> archive
   12 file(s), 48211 bytes, 9120 compressed
-> upload
-> manifest, validated on the machine
   port 3002 chosen for the service
   project notes, service, restricted
-> the machine
...
-> verify
   https://notes.example.com/ 401, restricted: visitors are asked to sign in
-> deployed: https://notes.example.com/
```

The steps, in order:

1. **The CLI finds each build secret** of `secrets.build`. If one is missing, the
   deployment stops, and nothing is sent.
2. **The machine makes a plan from the manifest**,
   `POST /api/v1/deployments/plan`, and writes nothing. The dashboard checks the
   manifest and the permissions of your token. You get every refusal before the
   build. The CLI writes in `sitesolide.json` what the machine keeps: the general
   access and the former names of the project.
3. **The build runs on your workstation**, in a clean environment. It gets a
   short list of your variables, the manifest's `env` and the build secrets. See
   [secrets.md](secrets.md#build-secrets).
4. **The CLI sends an archive.** Your code is in `app/`, without the manifest and
   what `exclude` lists. Your `publicDir` is in `public/`. Neither one contains
   `.git` or a `.env`, at any depth. The CLI refuses symbolic links: replace each
   one with its file.
5. **The machine installs it.** It extracts the archive as the project's own
   account, runs `install`, and starts the services. The CLI shows the log. It
   exits with an error if the deployment fails.

**The port is optional.** If the manifest has a `start` and no `port`, the
machine uses the lowest free port and keeps it. After a success, the CLI writes
the port in `sitesolide.json`: commit it. `deploy.sh` prints it, and you write it.

**A dry run shows the plan of the machine.** `sitesolide deploy --dry-run` sends
only the manifest. It shows the systemd units, the Caddy block, the ports, the
general access and the missing secrets. It builds only with `--build`, changes
nothing, and refuses what a deployment would refuse.

### What a token's project may not do

| In the manifest | Refused unless | Why |
|---|---|---|
| `portalExempt` | the token may deploy public sites | exempted paths are public |
| a static site (no `start`) | the token may deploy public sites | a static site cannot be restricted yet |
| `"network": "outbound"` | the token may use the outbound network | services reach only the loopback otherwise |
| `egress` | the token may use the outbound network | the listed hosts are outside the machine |
| `privateNetworks` | the owner's token for every project | only the owner opens a private network |
| `domain` | the token may declare a domain | only the owner switches a domain on or off. The machine keeps its own `active`. A new name or alias stays inactive. If the domain is on, a new name or alias is refused, because it would switch the domain off |
| `lock` | the owner's token for every project | only the owner chooses a preview code |
| `memory` above 1G, more than 6 services | the owner's token for every project | all the projects share one machine |

**Without the public permission**, a token creates only Restricted projects, even
if the manifest has no `portal`. It also cannot deploy an existing public site. A
stolen token thus publishes nothing. A deployment never changes the general
access of an existing project.

The machine checks each text of the manifest that goes into a Caddy block or a
systemd unit, for every token. For example, a header value cannot contain `"`,
`\`, `{`, `}`, `$` or a backtick. See [manifest.md](manifest.md).

**A missing runtime secret does not stop a deployment**, see
[secrets.md](secrets.md#deploy-never-waits-on-a-runtime-secret). A missing build
secret stops it, and so does a store that the machine cannot make
(`store-refused`, `store-failed`).

**`install` runs on the machine** as the project's account, for 15 minutes at
most. It cannot listen on a port of the machine.

- If the token may use the outbound network, `install` reaches the internet, but
  not the loopback or the private networks.
- If not, it reaches only the package registries, through the
  [egress proxy](../egress/README.md#installs-without-the-outbound-permission).
- The machine must already have the tools that it calls. `bun` is there. Ask the
  owner for others.
- `HOME` is temporary. Do not install an interpreter there: use the machine's.

## Status and logs

```bash
sitesolide status          # the projects your token reaches, their service, and their general access
sitesolide logs            # the journal of this folder's project
sitesolide logs --follow
```

With `--json`, the CLI prints one event per line, and one final `result` or
`error` with a `hint` (see [agents.md](agents.md)). If a command does not take an
option with a token, the CLI refuses it and sends nothing.

## Secrets with a token

`sitesolide.json` lists the names of the secrets, and the machine holds the
values. See [secrets.md](secrets.md) for the types of secrets, and
[commands.md](commands.md#secrets) for each command.

```bash
sitesolide secrets                                  # names, their state, what is missing; never a value
sitesolide secrets set API_KEY                      # the value typed at a prompt that does not echo it
sitesolide secrets set API_KEY --stdin < key.txt
sitesolide secrets generate SESSION_SECRET          # a random value drawn on the server, never shown
sitesolide secrets remove OLD_KEY OLD_URL --restart
sitesolide secrets set-file gcp.json < gcp.json     # a file read whole, from a pipe or a redirect
sitesolide secrets remove-file gcp.json
sitesolide restart                                  # restart, then say whether the service holds
```

```console
$ sitesolide secrets
-> secrets of shop, through https://dashboard.example.com
   ADMIN_TOKEN             set
   STRIPE_SECRET_KEY       set
   STRIPE_WEBHOOK_SECRET   missing: sitesolide secrets set STRIPE_WEBHOOK_SECRET
   files, read at $CREDENTIALS_DIRECTORY/files_<name>: gcp.json set
   build, kept by whoever deploys: CMS_TOKEN
   restart pending: sitesolide secrets ... --restart, or the dashboard's Restart service
   a value is never shown here
```

| A token with *Manage secrets* may | It may not |
|---|---|
| list the names of its projects' secrets and files, their state, the names for the build, and whether a restart is pending | read a value, the content or the size of a file, or a previous version |
| set, generate, replace and remove any variable of its project's store, declared or not | change `PASSWORD_HASH`, which only the owner changes |
| set and remove the files of the store | set a variable that the deployment sets, such as `PORT`, or that changes how the runtime behaves, such as `LD_PRELOAD` or `HTTPS_PROXY`. Nobody may do this |
| write the store of a project that it may create, before the first deployment | restore a previous version of the store |

**No route returns a value to a token, the owner's token included.** But a token
that can change the secrets can also deploy code that reads them.

- **Do not put a value on the command line.** The shell history and the process
  list keep it. `secrets set NAME` asks for the value and does not show it. With
  `--stdin`, it reads a pipe and drops one line break at the end. With `--json`,
  you must use `--stdin`.
- **The CLI checks a value before it sends it**: one line of valid Unicode, not
  empty, without a null byte or a noncharacter, 8 KiB at most. It also refuses
  `NAME=value`, and a name that looks like a value (`looks-like-value`). In that
  case, your shell history can contain the value: change it at its source.
- **`unconfirmed`** means that the connection stopped before the answer. The
  machine may have made the change. Run the same command again.
- **`generate`** makes the value on the machine and returns only its name. Use it
  only for a value that the project itself checks. If the name has a value, the
  answer is `already-present`: add `--replace` to make a new one.
- **`set-file`** reads the file from a pipe or a redirect. A file has 64 KiB at
  most, and a project has 32 files and 512 KiB at most.
- **A change is complete or has no effect.** The steward checks each name and
  value before it writes. It keeps one previous version, which only the owner
  restores. All the variables together have 256 KiB at most. A refusal for this
  limit tells the token approximately how much the store holds.
- **A set is always written**, and never says if the value changed. The answer
  lists in `absent` a name to remove that the store does not hold.
- **You can set secrets before the first deployment**, if the token may create
  the project. The name then belongs to the token. The steward refuses a name
  that a deployment would refuse, for example that of a removed project whose
  snapshots or store the machine keeps.
- **Any token that deploys the project can restart it.** The steward watches the
  service for eight seconds and answers `active`, `looping` or `failure`.
  `sitesolide restart` exits with an error unless the service holds. The answer
  is `busy` during a deployment of the project or another restart by the same
  token, and `not-found` for a static site.
- **Limits for each token, in one hour**: 120 changes, 30 restarts and 60 refused
  requests. Each name, generated value and file counts as one change. A request
  counts as one change at least, and a new store as one more. After a limit, the
  answer is `too-many-attempts`, with the seconds to wait. One token can thus
  write 210 lines an hour in the steward's journal, which keeps 500 lines at
  least. A stolen token cannot remove the traces of its last hour by itself.
- **A token needs no unlock.** The owner accepted this with *Manage secrets*. A
  person who holds the token can change the secrets until it expires or you
  revoke it.
- **A token without the public permission** changes the secrets of a project only
  if the project is Restricted and the token could deploy it as it is: no
  exempted path, and no domain or network that the token may not declare. It can
  also set the secrets of a project that it creates. In the other cases, it can
  only list the secrets and restart the service. These values still affect what the guests of
  the site see.
- **If you revoke a token**, its changes that wait are not written.

The steward writes one line in its journal for each changed name, under
`token:<id>`, never with the value. Within the limit above, it also records a
refusal for a missing permission or a reserved name. See these lines in the
project's *Activity*, and in *Activity* filtered by the token.

**For an agent**: use `sitesolide secrets generate NAME` for a random key. Let the
user run `sitesolide secrets set NAME --stdin`, or use it for a value that the
agent makes itself. Never use a value from the conversation, which keeps it. See
[agents.md](agents.md#secrets-and-restarts).

### Over HTTPS, without the CLI

In this example, no command line and no shell history contains the value:

```bash
API=https://dashboard.<zone>
AUTH="Authorization: Bearer $SITESOLIDE_TOKEN"

# the names, their state and what is missing, never a value
curl -s -H "$AUTH" $API/api/v1/projects/<slug>/store

# one variable set, then the service restarted
IFS= read -rs VALUE
printf '%s' "$VALUE" | jq -Rs '{set: {API_KEY: .}, restart: true}' |
  curl -s -H "$AUTH" -X PATCH -H 'Content-Type: application/json' --data-binary @- \
    $API/api/v1/projects/<slug>/store
unset VALUE
# -> 200 { "store": { "slug": "<slug>", "variables": [{ "name": "API_KEY", "source": "store", ... }], "missing": [], ... },
#          "created": false, "set": ["API_KEY"], "generated": [], "removed": [], "absent": [],
#          "files": { "set": [], "removed": [] },
#          "restart": { "verdict": { "kind": "active", "state": "active", "subState": "running", "restarts": 0 } } }

# a random key drawn on the server, never returned
curl -s -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"name": "SESSION_SECRET"}' $API/api/v1/projects/<slug>/store/generate

# a file, its bytes in base64
base64 < gcp.json | tr -d '\n' | jq -Rs '{content: .}' |
  curl -s -H "$AUTH" -X PUT -H 'Content-Type: application/json' --data-binary @- \
    $API/api/v1/projects/<slug>/store/files/gcp.json

# names alone carry no secret: they go on the line
curl -s -H "$AUTH" -X PATCH -H 'Content-Type: application/json' \
  -d '{"remove": ["OLD_KEY"]}' $API/api/v1/projects/<slug>/store
curl -s -H "$AUTH" -X DELETE -H 'Content-Type: application/json' \
  -d '{}' $API/api/v1/projects/<slug>/store/files/gcp.json

curl -s -H "$AUTH" -X POST $API/api/v1/projects/<slug>/restart
```

- `-H "$AUTH"` puts the token in the arguments of curl, on this full page. On a
  machine that you share, use `-H @file` to read the header from a file.
- If the machine refuses the restart, the change stays, with its own status.
  `restart` gives the reason.
- A change with a restart can take a long time. The dashboard keeps the
  connection open.

## Giving access to what you deployed

A token never gives a person access. Only the owner opens a project that a token
created, until the owner adds guests or changes its general access (see [Who may
open a site](#who-may-open-a-site)). Ask the owner. With a token,
`sitesolide share` answers `needs-ssh`.

## The API, for an agent without the CLI

Use HTTPS with `Authorization: Bearer <token>`. A refusal is
`{ "error": "<code>", "message": "<what to do>" }`. For a refused manifest,
`details` lists each reason.

```bash
API=https://dashboard.<zone>
AUTH="Authorization: Bearer $SITESOLIDE_TOKEN"

curl -s -H "$AUTH" $API/api/v1/whoami

# 1. the manifest, judged before anything is sent
curl -s -H "$AUTH" -H 'Content-Type: application/json' \
  -d "{\"manifest\": $(cat sitesolide.json)}" $API/api/v1/deployments
# -> 201 { "deployment": { "id": "...", "state": "awaiting-bundle", ... } }

# 2. the archive: a gzip-compressed tar holding app/ and public/ only
tar --format=ustar -czf bundle.tar.gz app public
curl -s -H "$AUTH" -X PUT --data-binary @bundle.tar.gz \
  $API/api/v1/deployments/<id>/bundle

# 3. follow: `after` is the previous answer's `next`
curl -s -H "$AUTH" "$API/api/v1/deployments/<id>?after=0"
```

| Route | What it does |
|---|---|
| `GET /api/v1/whoami` | the token's holder, scope and projects |
| `POST /api/v1/deployments/plan` `{ manifest, force }` | makes the plan of a deployment and writes nothing. `{ plan }`: `slug`, `creating`, `existing`, `portal`, `allocated` (the ports that the machine would choose), `manifest` (the text that the machine would keep) and `placeholders` |
| `POST /api/v1/deployments` `{ manifest, force }` | checks the manifest and opens a deployment for 15 minutes. A token can have three that wait for their archive; a fourth replaces the oldest. `force: true` replaces a unit or a block edited by hand, only with the owner's token for every project |
| `DELETE /api/v1/projects/<slug>/claim` | only with the owner's token for every project: takes the name back from the token that holds it, and moves its store to the previous versions. `{ claim }`: `slug`, `released` (the token's id, or null), `dropped` (`variables`, `files`, names only). This is `sitesolide deploy --adopt` |
| `PUT /api/v1/deployments/<id>/bundle` | receives the archive, 100 MiB compressed at most, and starts the installer |
| `GET /api/v1/deployments/<id>?after=<n>` | state, log lines from `n`, `next`, `error`, `url`, `placeholders` (what `{zone}` and `{contact}` become, for the build). After the installer stops, `missingSecrets`: the declared `runtime` names and `files` that the store lacks, null for a static site |
| `GET /api/v1/projects` | the projects that the token reaches, with their status |
| `GET /api/v1/projects/<slug>` | one of them |
| `GET /api/v1/projects/<slug>/logs?lines=<n>&cursor=<c>` | the journal, 500 lines at most, and a cursor for the next call |
| `GET /api/v1/projects/<slug>/store` | needs *Manage secrets*. `{ store }`: `slug`, `exists`, `state` (`managed`, `absent` or `unmanaged`, then with a `reason`), `variables` (each `name`, `source`: `store` or `none`, and `declared`), `missing` (declared names with no value), `files` (each `name`, `state`: `set`, `missing` or `unmanaged`, `declared`, `reason`, `modifiedAt`, `restartPending`; `bytes` null), `build` and `public` (the build's names, and `env` as written), `unitReadsStore`, `modifiedAt`, `restartPending`, `previous` and `may`. Never a value |
| `PATCH /api/v1/projects/<slug>/store` `{ set, remove, restart }` | needs *Manage secrets*. Each field is optional: `set`, an object of names and values; `remove`, a list of names; `restart`, true to restart after the write. `{}` creates the store. The answer is 200, or 201 for a new store: `{ store, created, set, generated, removed, absent, files, restart }`. `restart` is null, `{ verdict }`, or `{ error, message, wait }` for a refused restart, with `wait` only for `too-many-attempts` |
| `POST /api/v1/projects/<slug>/store/generate` `{ name, format, bytes, replace, restart }` | needs *Manage secrets*. Makes a random value for `name`: `format` is `hex` (the default) or `base64url`, `bytes` is 16 to 64 (default 32). A name that has a value needs `replace`. The answer is that of a change, with the name in `generated`, never the value |
| `PUT /api/v1/projects/<slug>/store/files/<name>` `{ content, restart }` | needs *Manage secrets*. Sets a file, with its bytes in base64 in `content`: 64 KiB at most, 32 files and 512 KiB per project. The answer has the name in `files.set` |
| `DELETE /api/v1/projects/<slug>/store/files/<name>` `{ restart }` | needs *Manage secrets*. Removes this file. The answer has the name in `files.removed` |
| `POST /api/v1/projects/<slug>/restart` | any token that deploys the project. Restarts the service and watches it for eight seconds: 200 `{ verdict: { kind, state, subState, restarts } }`. `kind` is `active`, `looping` or `failure`. The status is 200 even if the service did not come back |

| Code | Status | What to do |
|---|---|---|
| `unauthenticated` | 401 | the token is missing, unknown, expired or revoked. Ask the owner for a new one |
| `too-many-attempts` | 429 | too many wrong tokens from your address, or an hourly limit of the token. Wait `wait` seconds |
| `out-of-scope` | 403 | the token may not do this. For secrets: the token has no *Manage secrets*, the name is `PASSWORD_HASH`, the site is static, or the token may not deploy public sites and the project is not Restricted. The message says whom to ask |
| `reserved` | 403 | the name belongs to the platform, or starts with `dashboard-` or `portal-`, or belongs to a removed project whose snapshots or store the machine keeps. Use another name, or ask the owner to deploy it or to delete what remains |
| `invalid-manifest` | 422 | correct each point of `details` |
| `invalid` | 400 | the request is malformed. For secrets: an unexpected field, a name or a value that breaks the rules above, a name both set and removed, or a file past its limits. The message never contains a value |
| `not-found` | 404 | this token has no such deployment or project, or the site is static and has no service to restart |
| `busy` | 409 | a deployment of this project runs, or three deployments run on the machine. Send the archive again in a minute: the deployment waits until its 15 minutes end. For secrets and restarts: another restart or change is in progress. Try again |
| `unmanaged` | 409 | the store, or one of its files, is a link, has the wrong owner or mode, or has lines written by hand. Nothing changed. The owner corrects it on the machine |
| `already-present` | 409 | the name has a value. `replace` makes a new one |
| `too-large` | 413 | exclude the dependencies and the caches. For a change of secrets over 512 KiB, split it |
| `expired` | 410 | the archive arrived after 15 minutes. Start again |
| `not-available` | 503 | the machine does not have this part of the API. The owner runs `sitesolide upgrade` |
| `failure` | 500, 502 | something failed on the machine. The message says where the owner must look |

This API never answers `locked`. That code is the dashboard's, for a change by
the owner that needs the unlock.

A failed deployment has its own `error.code`, for the step that stopped it, with a
message that says what to do. Examples: `install-failed`, `edited-by-hand`,
`system-unit`, `caddy-busy`, `bundle-refused`, `service-failed`, `verify-failed`.

- `store-refused`: the store on the machine is not a folder that belongs to root,
  for example a link. Nothing changed. The owner examines it.
- `store-failed`: the machine cannot make the folders of the store. The owner
  runs `sitesolide upgrade`, and then examines the machine.
- `service-failed` with exit status 243: the service could not load its secret
  files. The owner runs `sitesolide refresh <slug>`, or you make the files
  smaller.
- `service-failed` also applies to a server or a worker that stops within ten
  seconds of its restart.
- A schedule that systemd cannot read gives `invalid-manifest`, before any change.

### Without the CLI, in one script

[deploy.sh](../deploy.sh) makes these calls without the CLI. It is in this
repository and in each release. It needs bash, curl, tar, gzip, find, mktemp, and
one of jq, node, bun or python3. Download it outside the project, or the archive
will contain it:

```bash
curl -fsSL https://github.com/cthiriet/sitesolide/releases/latest/download/deploy.sh -o ~/deploy.sh
export SITESOLIDE_API=https://dashboard.<zone>
read -rs SITESOLIDE_TOKEN && export SITESOLIDE_TOKEN   # typed, kept out of the history
bash ~/deploy.sh --dry-run                   # the machine's plan, nothing built, sent nor changed
bash ~/deploy.sh                             # from the project's folder, or name it
bash ~/deploy.sh --force                     # over a unit or a block edited by hand, the owner's token alone
bash ~/deploy.sh --archive bundle.tar.gz     # build and write the archive, send nothing
bash ~/deploy.sh --status                    # the address, general access, each service's state
bash ~/deploy.sh --logs --lines 100          # the journal, 500 lines at most
```

- It makes the same steps and refusals as `sitesolide deploy` with a token, and
  the same archive. It exits 0 only when the machine says `succeeded`.
- It refuses a manifest that declares `storage`: use the CLI.
- `--dry-run` prints the units, the block and the manifest that the machine would
  keep. `--status` and `--logs` only read the project. These need no build secret.
- It prints the ports that the machine chose. Write them in `sitesolide.json`.
- It reads build secrets only from the environment, not from the workstation's
  file. If one is missing, it stops before it sends anything.
- The token and the secrets never go on a command line. The build does not get
  the token or another `SITESOLIDE_` variable.
- **The build runs as you, with access to your files.** Deploy, and use
  `--archive`, only for a project that you trust.

## When it goes wrong

- **`not-available`**: the owner has not installed the control API on this
  machine, see [The control API](../dashboard/README.md#the-control-api).
- **`needs-ssh` on `share`**: a token gives no access. Ask the owner.
- **Too many changes, or the access log is full** (for the owner). The steward
  counts each change that gives access: a guest, an agent key, *Make public*,
  *Use a code* or *New code*. The limit is 120 an hour from the dashboard and
  2000 over SSH. Wait, then try again. The steward keeps each change for 180
  days. When the log is full, the dashboard cannot give access until old changes
  expire. You can still remove access, and `sitesolide share` over SSH still
  works.
- **`out-of-scope` on `secrets`**: the token has no *Manage secrets*, or the
  project is a static site, which uses `secrets.build`. Ask the owner. Do not try
  another token.
- **`unmanaged` on `secrets set`**: the store, or one of its files, is a link or
  was written by hand. Nothing changed. Tell the owner.
- **A deployment that warns of missing secrets**: the deployment succeeded, and
  the service starts without them. Set each one with `sitesolide secrets set
  NAME` or `sitesolide secrets generate NAME`, then run `sitesolide restart`.
- **A warning that the portal cannot read who may open a site**: only the owner
  can open a restricted site at this time. The guests are not lost. The owner
  reads `journalctl -u portal`.
- **`edited-by-hand`**: someone changed the unit or the Caddy block of your
  project on the machine. The owner examines it, and deploys once with `--force`
  and the token for every project. Your token then works again.
- **`caddy-busy`**: another change of Caddy is in progress. The site did not
  change. Deploy again.
- **You cannot deploy a project that you created**: the owner revoked your token.
  The project stays on the machine. The owner adds it to your new token.
- **The name of a removed project is `reserved`**: the machine keeps its
  snapshots, and a new project with this name could restore them. The owner can
  deploy it with the token for every project, or delete the snapshots. After
  that, each token that may create projects can use the name.
