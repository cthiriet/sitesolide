# End-to-end tests for the CLI

These tests run the real CLI from a folder outside the platform. The tests in
`bin/tests/cli-*.test.ts` check the functions that decide.

They cover the commands that use the owner's SSH access:

- `deploy` of a platform component, the dashboard or the portal
  (`deploysOverSsh` in `bin/cli/remote.ts`);
- `setup`, `upgrade` and `refresh`;
- the owner's commands: `lock`, `domain`, `secrets`, `remove`, `status`, `logs`,
  `backups`.

A project does not deploy over SSH. It deploys through the dashboard's API.
`dashboard/tests/installer-*.test.ts` tests the installer, and
`bin/tests/cli-remote.test.ts` tests the API's client.

```bash
bun test bin/tests/e2e/    # all of them, from the root of the repository
```

No test reaches a machine. `bin/test.sh` runs them with the other tests.

## What protects production

Two barriers protect production:

1. Most tests pass `--dry-run`, which prints the commands and does not run them.
2. Every test gives a `SITESOLIDE_SERVER` that does not resolve. If the code
   ignores `--dry-run`, the test fails, and no command reaches a machine.

## The fake machine

`deploy` reads the manifest on the machine, even in a dry run. It refuses a
general access, a former name or a `disabled` that contradicts that manifest.
The tests thus give it a fake machine (`fake-vm.ts`):

- a folder that replaces `/srv/sites` and `/etc/caddy/sites`;
- a fake `ssh` (`fake-ssh.ts`) and a fake `rsync`, first in `PATH`.

The fake `ssh` answers only the test host, and only the reads that it knows. It
records each request, and it refuses all other commands. Both fakes refuse a
call without the options that share one connection (`bin/cli/ssh.ts`).

A test can change the fake machine:

| Function | Effect |
|---|---|
| `acceptWrites` | writes succeed. The fake records them and runs nothing |
| `keepUnits` | an accepted write of a unit goes into the folder, so a second run can read it |
| `pause` | one command waits, so the test can send a signal |
| `onFirstAccepted` | the gatekeeper acts at the first write |
| `setStandings` | sets the state of the services after their restart. By default, all are active |
| `addAccount` | adds a static account. An accepted `useradd` adds one too |
| `setStore` | sets the names of the variables and files in a project's store |

When writes succeed, the zone is a `.invalid` name. The last check, over HTTPS,
thus reaches no one and fails. `bin/tests/cli-services.test.ts` tests the
decisions that come after that check.

**The Caddy lock is real.** The scripts of
`/run/sitesolide-gatekeeper/caddy.lock` run in the fake machine's folder.
`caddy-lock.test.ts` checks that the CLI takes the lock before it reads the
machine, and releases it in every case.

## The store of secrets

The fake machine also replaces the steward's socket for the owner. `store.json`
holds the names of each project's variables and files, never a value.

- **To list a store is a read.** The fake always answers. It can answer as this
  release's steward, as a steward without the store (`404`, `no such route`),
  or as a machine without the socket.
- **To change a store is a write.** The fake refuses it, unless the test accepts
  writes. It records `STORE <method> <route> <slug> <names>`. The value comes on
  standard input, and the fake never records it. The tests check this.
- **To create a store's folders** is a write too. The fake records
  `STORE-PREPARE <slug>`. With `refuseStorePrepare`, it answers that a link is in
  the way. `refresh.test.ts` checks that this command comes before the units.

In a deployment through the API, the installer creates the store.

## The test files

| File | What it tests |
|---|---|
| `deployment.test.ts` | `deploy` of a component, what a deployment refuses, and the owner's commands `lock`, `domain`, `remove` and `secrets` |
| `portal-vm.test.ts` | `deploy` of a component until the first refused write; the portal's block in service; `bin/deploy-caddy.sh` from a temporary repository |
| `caddy-lock.test.ts` | the lock that the CLI, the scripts and the gatekeeper share |
| `deploy-monitor.test.ts` | `bin/deploy-monitor.sh`: it creates the account once |
| `setup.test.ts` | `sitesolide setup`, see below |
| `upgrade.test.ts` | `sitesolide upgrade`, and `deploy --dry-run --compare`, see below |
| `refresh.test.ts` | `sitesolide refresh`, see below |
| `agents.test.ts` | the CLI as an agent uses it: `--json` and `detect` |
| `backups.test.ts` | `sitesolide backups` |
| `cli-disabled-gestures.test.ts` | the commands that refuse a disabled component |
| `generate-domains.test.ts` | `bin/generate-domains.sh`: if Caddy refuses the new table, the previous table comes back |
| `tls-zone.test.ts` | `bin/deploy-caddy.sh` on a machine without a valid TLS policy: it stops before any write |
| `zone-file.test.ts` | the zone file, as systemd reads it and as bash reads it |
| `tailnet-only-caddy.test.ts` | the zone file and the Caddyfile of a tailnet-only installation |
| `binary.test.ts` | the built binary, see below |
| `help.test.ts` | `help` and `--version`, from a checkout |

## Setup

`setup.test.ts` checks these cases:

- `setup` refuses an entry of this zone that names another server, and a name for
  another zone. It does this before any connection.
- It refuses another operating system after one read.
- `--dry-run` checks each step through `sudo -n sh -s <tag>` and changes nothing.

`setup` sends its scripts on standard input. One script holds the Cloudflare
token. The fake `ssh` does not record the scripts, and the tests check that the
token is in no output and in no command line. `bin/tests/cli-setup.test.ts`
tests a full installation, against a model of the machine.

## Upgrade

`upgrade.test.ts` checks these cases:

- `upgrade` refuses to run without a configuration, or with an unknown option.
  It does this before any connection.
- It refuses a machine without sitesolide after one read.
- `--dry-run` reads the machine, then each component through
  `sudo -n sh -s upgrade:<component>:check`. It changes nothing.

The file also runs `deploy --dry-run --compare`, which `upgrade` uses to compare
a component with the machine. `bin/tests/cli-upgrade.test.ts` tests the full
sequence, against the model in `setup-fakes.ts`.

## Refresh

`refresh.test.ts` puts manifests and units in the fake machine, then checks these
cases:

- `refresh` replaces a unit of the previous release, reloads systemd and restarts
  the service.
- It changes nothing for a current unit, for a unit edited by hand, or for a
  manifest that it cannot read.
- `--all` goes through the projects in order, and stops at the first failure.
- `--dry-run` and `--json` work. A token is refused.

After a restart, `refresh` makes an HTTPS check, which fails here because the
zone does not resolve. `bin/tests/cli-refresh.test.ts` tests the decisions and
the final summary.

## Agents

With `--json`, standard output must hold only events, and end with one `result`
or one `error`. `agents.test.ts` checks this for the deployment of a component
and for the commands that read. It also runs `detect` in folders without a
manifest. These folders are the fixtures in `bin/tests/infer/`, which
`cli-infer.test.ts` uses too.

## The binary

`binary.test.ts` builds the binary with `bin/build.ts`. It runs the binary as on
a workstation without Bun, with a new `HOME` and a new cache. `PATH` holds only
the system's tools and the fake `ssh`. It checks that:

- the binary contains no path of the repository;
- two builds of the same tree give the same bytes;
- `--version` and `--help` need nothing else;
- a command that runs a script unpacks the kit once, read-only, and the script
  finds `bun` in the kit;
- the dashboard deploys from a copy of the kit, and the kit does not change.

See `bin/cli/kit.ts`.

## The projects

| Folder | What it covers |
|---|---|
| `projects/component` | a platform component with the shape of the dashboard, the one project that `deploy` sends over SSH |
| `projects/simple-site` | a folder of files, without a build or a service |
| `projects/bun-mixed` | Caddy serves `public/`, and the service gets the other requests |
| `projects/own-domain` | a site before it changes to its own domain |
| `projects/fastapi-app` | Python, without a static page: the service gets every request |
| `projects/api-with-secret` | one runtime secret, `"secrets": ["API_KEY"]`, and outbound network |
| `projects/store-app` | two runtime variables and one file in the store, for `sitesolide secrets` |
| `projects/nightly` | a project whose every service is scheduled. `remove` stops its timers first |

`deployment.test.ts` changes copies of `projects/component` to test what a
deployment refuses:

- a `publicDir` outside the folder, or an empty one;
- a `node_modules` from the workstation;
- a `source` that does not exist.

The test itself creates the empty `public/` and the fake `node_modules`, because
`.gitignore` ignores them.
