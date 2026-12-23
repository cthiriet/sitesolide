# Secrets

A secret is an API key, a token, a password or a key file. Never put one in
git.

**Choose the place of a value by who may read it back.** `sitesolide.json`
names the secrets and never holds the value of one.

## Four homes, by who may read the value back

| Who may read the value back | Where it lives | Declared in `sitesolide.json` as | Received by |
|---|---|---|---|
| everyone: it is in git | the manifest's `env` | the value itself | the build and every service |
| only the owner, in the unlocked dashboard | the project's store, `/etc/sitesolide/projects/<slug>/env` on the machine | a name under `secrets`, or `secrets.runtime` | every service and backup command of the project, when it starts |
| the same, as a file read whole | `/etc/sitesolide/projects/<slug>/files/<name>` | a name under `secrets.files` | every service and backup command, at `$CREDENTIALS_DIRECTORY/files_<name>` |
| the person who deploys | their environment, else `~/.config/sitesolide/secrets/<zone>/<slug>.env` on their workstation | a name under `secrets.build` | the build only |

If the project needs only variables, list their names:

```json
{
  "slug": "shop",
  "start": "/usr/local/bin/bun run server.ts",
  "env": { "NODE_ENV": "production", "VITE_STRIPE_KEY": "pk_live_51Hx", "PUBLIC_URL": "https://{slug}.{zone}" },
  "secrets": ["ADMIN_TOKEN", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]
}
```

If it also needs a file, or a value for the build, use the long form:

```json
"secrets": {
  "runtime": ["POSTGRES_PASSWORD", "HCLOUD_TOKEN"],
  "files": ["gcp.json", "tls.key"],
  "build": ["CMS_TOKEN"]
}
```

Use `env` only for public values: an address, a region, a public variable of a
framework (`NEXT_PUBLIC_`, `VITE_`). `validate` refuses in `env` a name that
looks like a secret, such as `STRIPE_KEY`, and a value that starts like a key of
a provider, such as `sk_live_...`. See [manifest.md](manifest.md#secrets).

## Setting the values

You can set a value in three ways:

- **In the dashboard**, in the project's *Secrets* section. *Set* opens a
  dialog for the value. *Generate* makes a random value on the machine. *Upload*
  sends a file. *Remove* deletes a name or a file. The section shows first the
  declared names that have no value.
- **With the CLI**, from the project's folder. The owner uses SSH. A token needs
  *Manage secrets* ([access.md](access.md#secrets-with-a-token)).

  ```text
  sitesolide secrets                                   this folder's project's secrets: names, sources, states, never a value
  sitesolide secrets set <NAME> [--restart]            its value typed at a prompt that does not echo it
  sitesolide secrets set <NAME> --stdin                its value from standard input, one trailing line break dropped
  sitesolide secrets generate <NAME> [--restart]       a random value drawn on the server, never shown
     --format hex|base64url --bytes <16-64> --replace
  sitesolide secrets remove <NAME>... [--restart]      take variables out of the store
  sitesolide secrets set-file <NAME> [--restart] < path   a file read whole, 64 KiB at most
  sitesolide secrets remove-file <NAME> [--restart]
  ```

  Never put a value on the command line: the shell history and the process list
  keep it. See [commands.md](commands.md#secrets).
- **During `sitesolide deploy`**, at a terminal. For each declared name without
  a value, the CLI asks if you want to set it, generate it or leave it unset.

The list shows the state of each name:

```text
-> secrets of shop, over SSH, as the owner
   ADMIN_TOKEN             set
   STRIPE_SECRET_KEY       set
   STRIPE_WEBHOOK_SECRET   missing: sitesolide secrets set STRIPE_WEBHOOK_SECRET
   files, read at $CREDENTIALS_DIRECTORY/files_<name>: gcp.json set (2318 bytes), tls.key missing (sitesolide secrets set-file tls.key < tls.key)
   build, kept by whoever deploys: CMS_TOKEN
   public, from sitesolide.json's env: NODE_ENV, VITE_STRIPE_KEY, PUBLIC_URL
   restart pending: sitesolide secrets ... --restart, or the dashboard's Restart service
   a value is never shown here
```

**A service reads its values only when it starts.** After a change, the
dashboard and the list show *restart pending*. To apply the change, use
`--restart`, or *Restart service* in the dashboard. Both tell you if the service
holds. A deployment, or an automatic restart after a crash, applies it too.

## Deploy never waits on a runtime secret

A missing runtime secret does not stop a deployment. At a terminal, `deploy`
asks before the build and before it takes the Caddy lock:

```text
STRIPE_WEBHOOK_SECRET is not set on the server. [s]et it now (typed, not shown), [g]enerate a random value on the server, or [l]eave it unset?
```

- Without a terminal, or with `--json`, it prints one warning,
  `runtime secrets not set on the server: A, B`, with the commands that set
  them. The result lists them in `missingSecrets`.
- For a missing file, it does not ask. It prints the `set-file` command.
- If the token may create the project, it asks before the first deployment. If
  the machine does not let the token write the store before that, it asks after
  the deployment and offers one restart.
- A token without *Manage secrets* gets no question. The log of the machine
  names the missing secrets.

If an app cannot start without a value, the deployment fails at its stability
check and names the unit. `sitesolide logs` shows the reason.

These problems stop a deployment:

| Problem | When it stops | What to do or know |
|---|---|---|
| a build secret is missing | before the CLI reads the machine or sends anything | set it on your workstation |
| the workstation's secrets file does not parse | the same | correct the line that the message names |
| another token holds the name, and you did not use `--adopt` (the owner's token for every project) | at the plan, before the questions | that token could deploy code that reads your values, see [commands.md](commands.md) |
| the store's folder is a link, is not a folder, or does not belong to root | before the units and the code | systemd would read through it |
| the store's folders cannot be made | the same | without `files/`, no service of the project starts |
| the build, `install` or the stability check fails | at that step | read the log |

**243/CREDENTIALS.** systemd gives this status to each start of a project whose
`files/` folder is missing, or whose files are too large. Its own message is
"Failed to set up credentials: Protocol error". sitesolide says it in other
words: `<unit> could not load its secret files (243/CREDENTIALS): the store's
files folder is missing, or its files are too large; sitesolide refresh <slug>
lays the folder again`. Run that command, or make the files smaller.

## Generate

Generate a value that only the project checks: a session secret, an internal
token, or a database password before its first use. Do not generate the key of a
provider, such as Stripe or AWS. Set it with `sitesolide secrets set NAME`.

Use `sitesolide secrets generate NAME`, *Generate* in the dashboard, or `g` at
the question of `deploy`. The machine makes 32 random bytes and writes them in
hex. Options: `--bytes`, from 16 to 64, and `--format base64url`, without
padding. **The machine never returns, journals or logs the value.** The owner
can show it later in the dashboard.

If the name already has a value, the command refuses: `NAME is already set;
--replace draws a new value in the store, which overrides it`. With `--replace`,
the old value stops working at the next restart.

## Files read whole

Each service gets the file `gcp.json` of `secrets.files` as
`$CREDENTIALS_DIRECTORY/files_gcp.json`. It is a private copy that belongs to
`site-<slug>`, mode `0400`. systemd adds the `files_` prefix, and you cannot
remove it.

```js
const key = await Bun.file(`${process.env.CREDENTIALS_DIRECTORY}/files_gcp.json`).json()
```

systemd sets `CREDENTIALS_DIRECTORY` in every service and backup command of a
project that has a store. **There is no placeholder for this path.** `validate`
refuses `{credentials}` in an `env` value, a `start` or a backup `command`. `%d`
does not work, because the program receives each `%` unchanged.

- **In code**, read the variable `CREDENTIALS_DIRECTORY`.
- **In `start` or a backup `command`**, write
  `${CREDENTIALS_DIRECTORY}/files_tls.key`. systemd replaces the variable.
- **For a program that reads the path from a variable**, such as
  `GOOGLE_APPLICATION_CREDENTIALS`, use a start script:

  ```sh
  #!/bin/sh
  export GOOGLE_APPLICATION_CREDENTIALS="$CREDENTIALS_DIRECTORY/files_gcp.json"
  exec /srv/sites/engine/app/.venv/bin/uvicorn main:app --port "$PORT"
  ```

Limits and names:

- A project can have 32 files, of 64 KiB each and 512 KiB in total. The machine
  also refuses a set of files that is too large for systemd to load.
- A name has 64 characters at most: letters, digits, `.`, `_` and `-`. It starts
  with a letter or a digit, and contains no `/`.
- You can set a file before the manifest declares it. Every service gets it, and
  the list shows *not declared*.
- If a declared file has no value, the service starts without it, and the list
  shows *missing*. An empty file is *missing* too.

## Who reads and who writes

| Who | What they can do with a project's store |
|---|---|
| The owner, in the unlocked dashboard | list the names, **read a value back** (*Reveal*, for thirty seconds), set, generate, remove, upload and remove files, restore the previous version |
| The owner over SSH, `sitesolide secrets` | list the names, set, generate, remove, set and remove files, also before the first deployment. Never read a value back |
| A token with *Manage secrets* | list the names; set, generate and remove any variable and file of its projects, without an unlock. It can also do so before the first deployment of a project that it may create, and the name then belongs to the token. Never read a value back |
| A token without *Manage secrets* | nothing. The log of the machine names the missing secrets |
| A guest or an agent of the site | nothing |

**Only the owner reads a value back, and only in the unlocked dashboard.** No
route of the token API, no CLI command and no build returns one. Only the owner
sees the size of a file. A token that can write the store can estimate a size
from the refusals. It can also deploy code that reads the values, so protect
such a token as you protect the secrets.

**The steward, which runs as root, decides each request.** The dashboard only
relays them:

- Without an unlock, a compromised dashboard cannot read or change a secret.
- During an unlock, it can read and change the secrets of all the projects, for
  ten minutes.
- It can get an unlock when the owner only signs in, because it sees the
  password, or can turn the passkey prompt into an unlock. See
  [SECURITY.md](../SECURITY.md#what-is-known-and-not-a-vulnerability).

Only the owner can manage the secrets of the dashboard, the portal and the
shared service.

**The services of a project trust each other.** They use one account and one
store, so each one can read the variables and the files of the others. Between
projects, nothing is shared or readable.

## The store on the server

| Path | Owner, mode | Holds |
|---|---|---|
| `/etc/sitesolide/projects/<slug>/` | root, `0700` | the project's store |
| `/etc/sitesolide/projects/<slug>/env` | root, `0600` | the runtime variables, one `NAME=value` per line |
| `/etc/sitesolide/projects/<slug>/files/<name>` | root, `0600` | each file read whole |
| `/var/lib/sitesolide-steward/precedents/projects/<slug>/` | root, `0600` files | the previous version of `env` and of each file |

**Only root reads the store.** systemd reads it before the service changes to
its own account: `env` with `EnvironmentFile=`, and the files with
`LoadCredential=`. The unit of an app hides `/etc/sitesolide` from the service
(`InaccessiblePaths=`), and the processes of other accounts
(`ProtectProc=invisible`). A change of a value never changes a unit.

**Limits**: 8 KiB for a value, 256 KiB for `env`, 64 KiB for a file, 32 files
and 512 KiB of files. A value is one line of valid Unicode, without a null byte.
It contains no Unicode noncharacter (U+FDD0 to U+FDEF, and the last two code
points of a plane), because systemd would then ignore all the variables. The
steward writes nothing of a value that it refuses.

**The folders.** Each deployment of an app and `sitesolide refresh` make the
folders of the store before they write a unit. If you delete one by hand, run
`sitesolide refresh <slug>`. The steward deletes only files in `files/`, never
the folder. The first write also makes the store, so you can set secrets before
the first deployment. Static sites, the dashboard and the portal have no store.

**A name that a token took first.** A token can set secrets for a project that
it may create. If the owner then writes to that store before the first
deployment, the name goes back to the owner. The steward moves the values of the
token to the previous versions, so none stays in effect. The answer lists them
in `takenBack`. `sitesolide deploy --adopt` does the same for a name that a token
holds.

**One previous version.** Before each write, the steward keeps the previous
version of `env` or of the file. In the unlocked dashboard, *Restore previous
version* shows which names appear and disappear, and then restores the
variables. To restore a file, the owner copies its previous version by hand. If
you remove a project and make a new one with the same name, the new store has no
previous version.

**`sitesolide remove`** stops the units, and then deletes the store and its
previous versions.

**The backups contain the secrets.** Each hour, `/etc/sitesolide` and the state
of the steward go into the restic repository of the machine, and into the bucket
if there is one. restic encrypts them before they leave. No page lists or
restores this copy: restore its files by hand, see
[dashboard/src/backup/README.md](../dashboard/src/backup/README.md#the-machines-own-state).
A person who reads `dashboard-backup.env` on the machine has the passphrase and
the keys of the bucket, and so each file of this copy. The dashboard never shows
the passphrase or the secret key.

**The project's *Activity* lists each change**: the person or token, the action
and the name of the variable or file. It never shows a value or its length.

## Build secrets

List a value that the build needs under `secrets.build`, for example the token
of a private CMS or of a package registry. The machine never holds it. The CLI
looks for it in this order:

1. your environment: `CMS_TOKEN=... sitesolide deploy`, or an exported variable.
   An empty value counts as set;
2. `~/.config/sitesolide/secrets/<zone>/<slug>.env` on your workstation. The CLI
   reads only the declared names.

`deploy` prints the source and never the value: `build secret CMS_TOKEN from
your environment`. **If a build secret is missing, the deployment stops before
the CLI reads the machine or sends anything**: `build secrets missing:
CMS_TOKEN`. Export it, or add it to the file. If the file does not parse, the
deployment also stops, with the number of the line and the reason, never the
line. A dry run without a build only prints a warning.

**The build gets a clean environment.** It contains the following. If a name is
there twice, the later one applies:

1. from your environment, only `PATH`, `HOME`, `USER`, `LOGNAME`,
   `SHELL`, `TERM`, `COLORTERM`, `NO_COLOR`, `FORCE_COLOR`, `LANG`,
   `LANGUAGE`, `TZ`, `TMPDIR`, `CI`, the locations of the toolchains
   (`BUN_INSTALL`, `NVM_DIR`, `NVM_BIN`, `VOLTA_HOME`, `PNPM_HOME`,
   `COREPACK_HOME`, `GOPATH`, `GOROOT`, `GOCACHE`, `GOMODCACHE`, `CARGO_HOME`,
   `RUSTUP_HOME`, `JAVA_HOME`, `ANDROID_HOME`, `PYENV_ROOT`, `UV_CACHE_DIR`,
   `DENO_DIR`, `HOMEBREW_PREFIX`, `HOMEBREW_CELLAR`, `HOMEBREW_REPOSITORY`,
   `SDKROOT`, `DEVELOPER_DIR`), and every `LC_*` and `XDG_*`;
2. the manifest's project-level `env`, with its placeholders replaced;
3. the build secrets;
4. the variables that the CLI sets for its own tools.

The build never gets:

- a `SITESOLIDE_*` variable, such as `SITESOLIDE_TOKEN`;
- your `NODE_ENV`: set it in the manifest;
- `SSH_AUTH_SOCK`: this SSH agent holds the key that gives root on your machine,
  and the build runs the code of the folder.

If the build needs another of your variables, such as a proxy or the SSH agent
for a private dependency, name it under `secrets.build`.

`deploy.sh`, which deploys without the CLI, reads build secrets from the
environment only. It puts no value on a command line and reads no store.

A static site can have build secrets, and `env` if it has a `build`. `validate`
refuses `secrets.runtime` and `secrets.files` there, because no service reads
them.

## What your workstation keeps

`~/.config/sitesolide/secrets/<zone>/`, a folder of mode `0700`, holds what your
workstation needs for one installation. The key `vault` of the installation's
entry can name another folder. It contains:

- `<slug>.env`: the project's build secrets and the variables of
  `sitesolide run`;
- the tokens that your command-line tools send to your services.

The sitesolide token is not there. The configuration names its 1Password
reference, see [access.md](access.md#sign-in).

`sitesolide run -- <command>`, in a project's folder, runs a command with each
variable of `<slug>.env` in its environment, without a shell:

```bash
cd my-tool && sitesolide run -- bun scripts/sync.ts
```

The format is that of the store's `env`: one `NAME=value` per line, with no space
around `=`. A value is bare, or fully in single or double quotes. Put a `#`
comment on its own line. If the CLI cannot read a line, it stops and gives the
number and the reason, never the content.

This file is not a copy of the store. If a value is in both places, change it on
the machine and then in the file.

The folder is outside every repository, so `git add` cannot publish it. **An
agent on your workstation can read it.** In a clone of this repository,
`.claude/settings.json` denies this folder to Claude Code. That file has no
effect in your other projects: add the same rule to your own settings.

## The platform's own files

`/etc/sitesolide` also holds four files of the platform. The owner manages them in
the dashboard, in the *Secrets* of the `dashboard` and `portal` sites:

| File | Holds | Read by |
|---|---|---|
| `dashboard.env` | the hash of the dashboard's password | the steward only |
| `portal.env` | the hash of the owner's password for the portal | the portal |
| `dashboard-monitor.env` | the addresses that the monitor pings: the heartbeat and the backup alert | the monitor, from systemd |
| `dashboard-backup.env` | the settings, keys and passphrase of the bucket | the backup run, from systemd |

All four have mode `0600`. `portal.env` belongs to `site-portal`, and the others
to root. The manifests of the dashboard and the portal declare no secret:
`validate` refuses a `secrets` field there, with `dashboard keeps its password
hash in dashboard.env, which the steward reads: it declares no secret`.

These rules apply:

| Rule | Where | Why |
|---|---|---|
| **Change password only**: the dashboard never shows, sets or restores the hash, and deletes the old one | any `PASSWORD_HASH`, in any file. A store refuses this name | an attacker can attack a hash offline, and a restore would make an old password valid again |
| **Hash only**: no other variable | `dashboard.env`, `portal.env` | another variable could change what the service does. Old `OIDC_*` settings in `portal.env` have no effect, and you can remove them: see [upgrading.md](upgrading.md) |
| **Set once**: the dashboard cannot change or remove a value that is set. Change it on the machine, over SSH | `BACKUP_S3_ENDPOINT` and `BACKUP_S3_BUCKET` in `dashboard-backup.env` | a compromised dashboard could send the backups to another bucket |
| **Never shown**: the dashboard can set the value but not read it back | `BACKUP_S3_SECRET_ACCESS_KEY` and `BACKUP_ENCRYPTION_PASSPHRASE` in `dashboard-backup.env` | together they open each copy in the bucket |

`cloudflare.env`, the token that Caddy uses for its certificates, is in
`/etc/caddy`. Change it on the machine.

Projects share no secret. The shared service `api/` sends no mail and makes no
call.

## The dashboard's own password

`sitesolide setup` makes this password and shows it once. Keep it in your
password manager. On a machine that you install by hand, run:

```bash
bin/dashboard-password.sh
```

The script shows the password once, on your terminal, and sends only its hash to
the machine. It writes nothing on your workstation.

- **To change the password**, use *Change password* in the *Secrets* of the
  dashboard site.
- **If you lose it**, run `bin/dashboard-password.sh --replace`.
- **After you register a passkey**, the password no longer signs in or unlocks,
  see [access.md](access.md#the-owners-passkeys).

`dashboard.env` belongs to root, `0600`, and the dashboard's service never
receives it. The steward verifies the password. It gives the dashboard only a
digest of the hash, so that the dashboard sees a change of password when it
starts. A compromised dashboard thus cannot read the hash or write the file. **But
it sees each password that you type.** It can use that password to ask the
steward for a change, until you register a passkey.

`dashboard-backup.env` cannot name a program or a folder: an unlocked dashboard
can write this file, and must not become root in this way. The backup run takes
from it only the settings of the bucket, the retention and its limits, such as
the disk reserve. The installation of
the backups makes the file, empty. See
[dashboard/src/backup/README.md](../dashboard/src/backup/README.md#setting-it-up).

`dashboard-monitor.env` is not readable by the dashboard's service. Without an
unlock, a compromised dashboard cannot read the heartbeat address, and so cannot
ping it to hide a failure. The deployment of the monitor makes the file, empty.
Set the address from the dashboard, see
[monitor/README.md](../monitor/README.md#alerting-healthchecksio-in-five-minutes).

## The token setup reads

`sitesolide setup` needs a Cloudflare token. It reads the token from an
environment variable, from standard input or from a prompt that does not show it.
It takes no option for it, because the shell history and `ps` would keep the
value. It does not store the token on your workstation: keep it in your password
manager.

Setup writes the token on the machine, in `/etc/caddy/cloudflare.env`, root:caddy
`0640`. Caddy uses it for the wildcard certificate. Limit the token to one zone,
with `Zone / Zone / Read` and `Zone / DNS / Edit`. See [setup.md](setup.md).
