# infra

This folder holds what the machine runs beside the projects: Caddy's
configuration, and the systemd units of the platform's services.
[docs/concepts.md](../docs/concepts.md) describes the architecture.

| Path | What it holds | Placed by |
|---|---|---|
| `caddy/` | the Caddyfile and its snippets; the drop-in `caddy.service.d/override.conf`; `build.sh`, which builds Caddy with the DNS module of the zone from pinned versions | `bin/deploy-caddy.sh` for the Caddyfile, `sitesolide setup` for all; run `build.sh` by hand to upgrade Caddy |
| `gatekeeper/` | the units that change Caddy for the dashboard | `bin/deploy-gatekeeper.sh` |
| `steward/` | the root service that writes secrets for the dashboard, and its relay to the portal's admin API | `bin/deploy-steward.sh` |
| `collector/` | the service and the timer that write the machine's snapshot for the dashboard | `bin/deploy-collector.sh` |
| `loopback/` | the nftables rule that isolates the services on the loopback | `bin/deploy-loopback.sh` |
| `monitor/` | the monitor's unit and timer, see [monitor/README.md](../monitor/README.md) | `bin/deploy-monitor.sh` |
| `backup/` | the units of the hourly backup and of a restore; `restic-release.sh`, with the pinned version and fingerprints of restic | `bin/deploy-backup.sh` |
| `installer/` | the units that install, rename, turn off and delete a project; the `tmpfiles.d` file that makes their folders in `/run` at boot | `bin/deploy-installer.sh` |
| `egress/` | the proxy that lets a project reach only the hosts that it lists | `bin/deploy-egress.sh` |
| `render-unit.sh` | prints one variant of a `*.service.in` unit | `bin/deploy-gatekeeper.sh` and `bin/deploy-installer.sh` run it; it is not on the machine |

The owner orders the machine from a provider. `sitesolide setup` then hardens it
and installs the platform. The machine must run Debian 13. See
[docs/setup.md](../docs/setup.md).

## The zone's TLS policy

The Caddyfile does not say how Caddy gets the zone's certificates. That depends
on the zone's DNS provider. The policy is in `/etc/caddy/tls-zone.caddy`, a file
of the machine that holds one whole `tls { }` block. `sitesolide setup` writes
it for Cloudflare, the only provider that it supports (`bin/cli/tls.ts`). The
file is `root:root`, `0644`.

| DNS | `tls-zone.caddy` | Certificates |
|---|---|---|
| Cloudflare | `dns cloudflare {env.CLOUDFLARE_API_TOKEN}` | one for `*.<zone>` and one for the zone, through a DNS-01 challenge |

An older machine can hold the `dns <module>` line of another provider.
`bin/deploy-caddy.sh` accepts that line.

Two snippets import the file:

| Snippet | Used by | Key exchange |
|---|---|---|
| `(tls-zone)` | the zone's own block and the sites | X25519MLKEM768, then X25519 |
| `(tls-zone-strict)` | the dashboard and the portal | X25519MLKEM768 only |

Both snippets accept TLS 1.3 only. A client without X25519MLKEM768 can open a
site, but it cannot open the dashboard or the portal. The on-demand block for
custom domains does not import the file. It accepts TLS 1.3 only, with the same
key exchange as `(tls-zone)`.

**The file holds no credential.** It names one as `{env.NAME}`, which Caddy
reads from its environment when it runs. The token is in
`/etc/caddy/cloudflare.env`, which systemd gives to Caddy. `tlsZoneContent`
refuses the form `{$NAME}`. With that form, Caddy would write the value into the
configuration that its admin API shows.

**Without the file, the whole configuration is invalid.** This is deliberate.
With Caddy's default policy, the wildcard certificate cannot renew. Thus
`bin/deploy-caddy.sh` reads the file before any write. It stops if the file is
missing, or if it does not recognise the policy. A policy must be a closed
`tls {` block with a `dns <module>` line. The script never changes the file.

**A new policy restarts Caddy.** A reload does not load a new binary or a new
environment file. `sitesolide setup` does these steps:

1. It takes the Caddy lock and writes the policy.
2. It validates the configuration.
3. It restarts Caddy.

If a step fails, it puts the previous file back and restarts Caddy with it. If
the policy does not change, it does nothing. A new token for the same provider
also restarts Caddy (`caddyRestartScript` in `bin/cli/tls.ts`).

**The ask endpoint** allows on-demand certificates for the zone, its `www` and
the custom domains. It refuses all other names of the zone, because the wildcard
certificate covers them (`api/src/zone.ts`).

## Caddy's restart policy

Caddy's package installs a unit without `Restart=`, and the default of systemd
is `no`. After a `caddy stop`, Caddy exits normally and systemd does not start
it again. The drop-in `caddy.service.d/override.conf` corrects this:

| Directive | Effect |
|---|---|
| `Restart=always` | systemd starts Caddy again after each exit, normal or not. Only a stop through systemd (`systemctl stop`, a restart, a shutdown) keeps it stopped |
| `RestartSec=2s` | the first restart comes after two seconds |
| `RestartSteps=4`, `RestartMaxDelaySec=30s` | if Caddy cannot start, the delay increases to 30 seconds. An older systemd than 254 ignores both |
| `StartLimitIntervalSec=0`, in `[Unit]` | systemd never stops trying |

The comment in the drop-in gives the reasons. To apply the file, run
`sudo systemctl daemon-reload`. Caddy does not restart. The steps are in
[monitor/README.md](../monitor/README.md#deployment).

`caddy stop` and `caddy start` stay forbidden on the production machine. See
[AGENTS.md](../AGENTS.md#caddy-stop-and-caddy-start-are-forbidden-on-that-machine).

### The proof, on a test VM

Never run these commands on the machine that serves the sites. Use a Debian 13
test VM with the `caddy` package and the drop-in. Caddy starts only if
`/etc/caddy/cloudflare.env` and `/etc/caddy/sitesolide.env` exist. They can be
empty.

```bash
# 1. A stop through the admin API: systemd starts Caddy again.
sudo curl -s -X POST http://127.0.0.1:2019/stop      # what `caddy stop` sends
sleep 5
systemctl show caddy -p NRestarts -p ActiveState -p Result -p MainPID
# expected: NRestarts=1, ActiveState=active, Result=success, a new MainPID

# 2. A stop through systemd: Caddy stays stopped.
sudo systemctl stop caddy
sleep 5
systemctl show caddy -p NRestarts -p ActiveState     # expected: ActiveState=inactive
sudo systemctl start caddy                           # sets NRestarts to 0

# 3. After four automatic restarts, the delay is 30 seconds.
for i in 1 2 3 4; do sudo curl -s -X POST http://127.0.0.1:2019/stop; sleep 20; done
systemctl show caddy -p NRestarts -p RestartUSecNext -p ActiveState
# expected: NRestarts=4, RestartUSecNext=30s, ActiveState=active
sudo systemctl restart caddy                         # sets the delay to 2 seconds again
```
