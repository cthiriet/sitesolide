# monitor

The monitor checks the machine every minute: Caddy, each site over HTTPS, the
projects' services, the disk, the memory, the certificates and the last backup.
It reports each fault **once** when it starts and **once** when it ends, in the
journal and on the dashboard. It also pings an outside service, the heartbeat,
which tells you when the machine itself is dead.

systemd starts Caddy again after a crash
([infra/README.md](../infra/README.md#caddys-restart-policy)). The monitor tells
you that it occurred, and reports the faults that a restart does not correct.

`sitesolide setup` installs the monitor. Only the heartbeat is optional. Without
it, the monitor writes to the journal and to the dashboard's status, and no
alert leaves the machine.

## What it checks

| Check | How | Severity | Fails when |
|---|---|---|---|
| Caddy | `systemctl show caddy.service` | critical | it is not `active` or `reloading` |
| Caddy's automatic restarts | `NRestarts`, compared with the last run | warning | systemd restarted Caddy in the last 15 minutes |
| each site | `GET https://<host>/` on `127.0.0.1:443`, with the certificate verified for `<host>` | critical | no answer, a failed handshake, or a status of 500 or more |
| certificates | the certificate that Caddy serves for the bare domain, the wildcard and each custom domain | warning | it expires in less than 14 days |
| the projects' units | `systemctl list-units --type=service,timer`: each `<slug>.service`, `<slug>.<name>.service` and `sitesolide-landing.service`, but not the scheduled services | critical | the unit failed, stopped, or restarts in a loop (`activating (auto-restart)`) |
| a scheduled service | the same list: a `<slug>.<name>.service` with a loaded `<slug>.<name>.timer` | warning | its last run failed (`failed`). `inactive` between two runs is normal |
| a project's timers | the same list: each `<slug>.<name>.timer` | critical | it is not `active`, so the service does not run again |
| the platform's units | each other `sitesolide-*.service` | warning | the unit failed or restarts in a loop |
| disk | `statfs` on `/`, `/srv` and `/var`, one result for each device | critical | 90 % is used. It clears below 85 % |
| memory | `MemAvailable` in `/proc/meminfo` | warning | less than 10 % is available. It clears at 15 % |
| backups | `/var/lib/sitesolide-backup/last-run.json`, if it exists | warning | the last run failed, a project failed, or the last run ended more than 26 hours ago; the daily check of a repository failed, or there was none for 72 hours |
| where projects can listen (`binds`) | the `SocketBindDeny` of each service unit in `/etc/systemd/system`, and `/etc/sitesolide-loopback.nft` | critical when the second block of service ports is open, a warning before | the unit of a `site-` account lacks a line of `DENIED_BINDS` (bin/cli/unit.ts), or its file changed and systemd did not reload it. The project could then listen on the port of another project |
| what listens on the second block | the sockets on ports 21000 to 29999 in `/proc/net/tcp` and `tcp6`, compared with each project's `sitesolide.json` | the same | no project declares the port, or the socket belongs to another account than the project's |
| the monitor itself | its own readings and the heartbeat's address | warning | it could not take a reading, or the address is not valid |

**The list of sites comes from the machine, not from the projects.** It has three
parts: `<slug>.<zone>` for each folder in `/srv/sites`, the bare domain and its
`www`, and the custom domains in `/etc/caddy/domaines.map`. A status below 500
is an answer. The `401` of a site with a preview code, or the portal's redirect,
proves that Caddy serves the host with a valid certificate.

**On a tailnet-only installation**, the monitor does not check the bare domain or
the custom domains, because no certificate authority can reach the machine. It
reads only the wildcard certificate. `SITESOLIDE_TAILNET_ONLY=1` in
`/etc/caddy/sitesolide.env` sets this mode. See
[docs/setup.md](../docs/setup.md#a-tailnet-only-installation---tailnet-only).

**The monitor reads each certificate once.** All the previews use the wildcard
certificate. The bare domain and each custom domain have their own.

**A scheduled service is `inactive` between its runs.** The monitor recognises it
by its loaded timer, not by the manifest. A failed run gives a warning until a
run succeeds. A stopped timer is critical, because nothing else shows that the
service does not run. `active (elapsed)` is normal: the schedule has no more
dates. If all the services of a project are scheduled, its main unit stays
`active (exited)`, which is normal too.

The monitor does not check the platform's own timers. Other signs show that they
stopped: no heartbeat, an old snapshot on the dashboard, or an old backup.

**When Caddy is down, the monitor does not probe the sites.** You get one alert,
not one for each site.

**All the probes together have 25 seconds.** Eight run at the same time, with
five seconds each. A probe starts only if five seconds remain. The monitor counts
the others in the journal (`3 not checked`) and in the status, and keeps their
last state. The next run starts with the sites that fail, then with those that
waited longest.

## How it alerts

**An alert needs two failures in a row, or three failures in five runs.** Thus a
deployment that restarts a service gives no alert. You get an alert after two to
three minutes, or within five minutes for a fault that comes and goes.

**A recovery needs two successes in a row.** Between the alert and the recovery,
the monitor is silent. The disk and the memory clear at a different value than
the one that started the alert, so they do not alternate. If a site is removed
while it is down, the monitor writes `CLEARED` once.

**A reading that fails is not a failure of the thing.** If `systemctl` does not
answer, no check changes state. The monitor reports one warning about itself.

Only the heartbeats leave the machine. Their addresses are in
`/etc/sitesolide/dashboard-monitor.env`, which the dashboard edits:

| Variable | What it does |
|---|---|
| `HEARTBEAT_URL` | the ping URL of a service such as [healthchecks.io](https://healthchecks.io). Each run pings the URL if the platform works, or `<url>/fail` if it does not. The body lists what is down. The service alerts you when the pings stop |
| `BACKUP_HEARTBEAT_URL` | the ping URL of a second check, for the backups only. Each run pings the URL if the backup check holds, or `<url>/fail` if it does not, or if the server has no backup status |

**Only the platform fails the heartbeat.** The platform is: Caddy, a disk, the
memory, the monitor's own readings, the bare domain and the dashboard's site. The
two checks on where projects listen also fail it when they are critical. All
other faults ping success: the site or unit of a project, a certificate, a backup, a restart
of Caddy.

The reason is the outside service. It alerts once when a check fails, and not
again until the check recovers. If one broken project held the heartbeat on
`/fail`, you would not know that the machine died. These faults are in the
dashboard, in the journal and in the body of each ping.

**The backups have a heartbeat of their own for this reason.** It can stay on
`/fail` for days and hide nothing. The monitor refuses the address of the
platform's heartbeat there and reports a warning about itself: the backups' ping
would turn the shared check green while the platform is down.

**The address is a secret.** The monitor never writes it in the journal, in the
status or in an error. It must be `https`. The monitor refuses `http` and reports
a warning about itself.

**The monitor reads only these two variables from that file.** It ignores each other
variable, because a web page edits the file. The unit reads
`/etc/caddy/sitesolide.env` after it, and the last file wins. Thus the zone and
the tailnet-only mode always come from Caddy's file.

These variables move the paths that the tests use: `SITES_DIR`, `DOMAINS_FILE`,
`PROBE_ADDRESS`, `PROBE_PORT`, `DISK_PATHS`, `BACKUP_STATUS_FILE`,
`STATE_DIRECTORY`, `UNITS_FOLDER`, `LOOPBACK_FILE`, `ACCOUNTS_FILE` and
`PROC_NET_TCP`. The monitor reads them only with `--test-tree`, which the unit
never passes.

## What an alert looks like

The body of the heartbeat, with a project down. The ping succeeds:

```
ok for the platform: 1 of 41 checks down, none of them platform-wide
DOWN https://shop.example.com/ answered 502
```

With the platform down, the ping goes to `/fail`, with the platform first:

```
down: 2 of 41 checks
DOWN Caddy is inactive (dead), result success
DOWN https://shop.example.com/ answered 502
```

The journal, `sudo journalctl -u sitesolide-monitor`, has one line for each
notice and one summary for each run:

```
DOWN site:shop.example.com: https://shop.example.com/ answered 502
41 checks, 1 down, 0 failing; heartbeat ok
```

The dashboard shows the fault beside the site, for example
`https://shop.example.com/ answered 502 (monitor, for 12 min)`. It does not
repeat the projects' units, the disk and the memory, which it checks itself. If
the status is older than five minutes, it shows "Monitor silent".

## Alerting: healthchecks.io in five minutes

The free plan is sufficient.

1. Sign up at [healthchecks.io](https://healthchecks.io). It sends its alerts to
   your email.
2. Select **Add Check**. Give it the name of the machine. Set the schedule to
   *Simple*, **Period 1 minute, Grace 5 minutes**. If the machine dies, you get
   an alert within six minutes.
3. Copy the ping URL, `https://hc-ping.com/<uuid>`. Keep it secret: a person who
   has it can hide that the machine is down.
4. If `/etc/sitesolide/dashboard-monitor.env` is missing, run
   `bin/deploy-monitor.sh` again. The script creates the file, empty. The
   dashboard cannot create it.
5. In the dashboard, open *Server*. On *Heartbeat*, select *Set up* and paste the
   ping URL. The monitor reads it at its next run, within one minute. You do not
   restart anything.
6. Within two minutes, the check is green on healthchecks.io. The summary in the
   journal ends with `heartbeat ok`:

   ```bash
   sudo journalctl -u sitesolide-monitor -n 20 -o cat | grep -E '^[0-9]+ checks, ' | tail -n 1
   ```

To test the alert, stop the monitor's timer and wait six minutes. Then start it
again:

```bash
ssh you@your-machine 'sudo systemctl stop sitesolide-monitor.timer'
ssh you@your-machine 'sudo systemctl start sitesolide-monitor.timer'
```

## What it may read, and what it holds

The monitor runs as `sitesolide-monitor`, a system account of its own. The
account has no capability, no home and no login shell, and the system is
read-only for it (`infra/monitor/sitesolide-monitor.service`).

Do not use `DynamicUser=yes` in this unit. dbus-daemon cannot resolve a dynamic
account, so each `systemctl show` fails and the monitor checks no unit.

Every account of the machine can read what the monitor reads:

| What | Why |
|---|---|
| `systemctl show`, `systemctl list-units` | the state of the units, over D-Bus |
| the names in `/etc/systemd/system`; `/etc/sitesolide-loopback.nft` | which units to check, and whether the second block of service ports is open |
| `/proc/net/tcp` and `tcp6`; `/etc/passwd`; `/srv/sites/<slug>/sitesolide.json` | what listens on the second block, with which account, and which project declares the port. The monitor reads a manifest only when a program listens there |
| the names in `/srv/sites`; `/etc/caddy/domaines.map` | which sites exist |
| `/proc/meminfo`, `statfs` | the memory and the disk |
| `127.0.0.1:443` | Caddy, as a visitor. The monitor never uses the admin API |
| `/var/lib/sitesolide-backup/last-run.json` | the status of the backups, which holds no secret |

Its state is in `/var/lib/sitesolide-monitor/`, `0700`, which only the account and
root can open. `state.json` holds its memory between two runs. `status.json` is
for the dashboard. `/etc/sitesolide/dashboard-monitor.env` is root's, `0600`:
systemd reads it before it starts the monitor as its account.

## The status the dashboard reads

`src/status.ts` writes `status.json`, and `dashboard/src/monitor.ts` reads it.
`dashboard/tests/monitor.test.ts` checks both sides:

```json
{
  "version": 1,
  "generatedAt": 1791130920000,
  "zone": "example.com",
  "checks": 41,
  "down": [
    { "id": "site:shop.example.com", "kind": "site", "label": "shop.example.com", "severity": "critical",
      "slug": "shop", "summary": "https://shop.example.com/ answered 502", "since": 1791130200000 }
  ],
  "heartbeat": "ok",
  "backupHeartbeat": "unconfigured",
  "unchecked": 0
}
```

You can add a field, but never rename one: the dashboard and the monitor deploy
separately.

**The collector does not copy the file as it is.** It runs as root, and the
folder belongs to the monitor's account. A link at `status.json` could thus make
root copy a secret into the dashboard's snapshot. The collector applies these
rules:

- It does not follow a link.
- The file must be a regular file with one name, smaller than 1 MiB, and with the
  same owner as its folder.
- It writes only the fields that `dashboard/src/monitor.ts` knows. Name a new
  field there, or the page does not get it.

If it refuses the file, the dashboard shows the reason. See
[dashboard/README.md](../dashboard/README.md).

## Code

| File | What it holds |
|---|---|
| `monitor.ts` | the entry point that the unit runs |
| `src/checks.ts` | the decisions: limits, results, summaries. Pure |
| `src/alerts.ts` | the state machine that decides when to alert. Pure |
| `src/hosts.ts` | the list of hosts, from what the machine declares. Pure |
| `src/notify.ts` | the requests of the heartbeat and their text |
| `src/status.ts`, `src/store.ts` | the status for the dashboard, and the memory between runs |
| `src/config.ts` | the environment |
| `src/machine.ts` | the readings |
| `src/run.ts` | one run, in order |

```bash
bun install
bun run check   # tests, then type checking
```

The tests need no machine. They use an HTTPS server and a heartbeat receiver on
the loopback, and a `systemctl` that answers from files. They also use a real
Caddy with `admin off` on free ports.

## Deployment

`sitesolide setup` and `sitesolide upgrade` do these steps. Use this procedure
only to deploy the monitor by itself.

**1. Caddy's restart policy.** The monitor does not need it, but it prevents a
long outage. See [infra/README.md](../infra/README.md#caddys-restart-policy).

```bash
scp infra/caddy/caddy.service.d/override.conf you@your-machine:/tmp/override.conf
ssh you@your-machine 'systemctl show caddy -p MainPID'   # note the PID
ssh you@your-machine 'sudo install -m 644 -o root -g root /tmp/override.conf /etc/systemd/system/caddy.service.d/override.conf && sudo systemctl daemon-reload'
ssh you@your-machine 'systemctl show caddy -p Restart -p RestartUSec -p RestartSteps -p RestartMaxDelayUSec -p StartLimitIntervalUSec -p MainPID -p ActiveState'
```

Check for `Restart=always`, `RestartUSec=2s`, `RestartSteps=4`,
`RestartMaxDelayUSec=30s`, `StartLimitIntervalUSec=0`, `ActiveState=active` and
**the same `MainPID`**: Caddy did not restart. To roll back, install the previous
`override.conf` from git and run `sudo systemctl daemon-reload`.

**2. The platform.** `bin/deploy-caddy.sh` must run first, because the unit reads
`/etc/caddy/sitesolide.env`. Deploy the steward, the dashboard and the collector
to see the monitor's results on the dashboard
([dashboard/README.md](../dashboard/README.md#deployment-in-this-order)).

**3. The monitor:**

```bash
bin/deploy-monitor.sh
```

The script builds the monitor, creates its account and its settings file if they
are missing, then installs the code and the units. It runs the monitor once, and
starts the timer only if that run succeeds. Check:

```bash
ssh you@your-machine 'systemctl list-timers sitesolide-monitor.timer'
ssh you@your-machine "sudo journalctl -u sitesolide-monitor -n 20 -o cat | grep -E '^[0-9]+ checks, ' | tail -n 1"
```

The summary is `N checks, 0 down, 0 failing; heartbeat <state>`. At the first
run, a fault shows as `failing`. The alert comes at the second run, one minute
later.

**4. The heartbeat**, which is optional. See
[Alerting](#alerting-healthchecksio-in-five-minutes).

**To update**, run `bin/deploy-monitor.sh` again after a change in `monitor/` or
`infra/monitor/`. `sitesolide deploy` never changes the monitor. The monitor and
the dashboard accept the files of an older release.

**Upgrading from the dynamic account.** An old release ran the unit with
`DynamicUser=yes`. `bin/deploy-monitor.sh` gives the state to the static account,
and systemd moves the folder out of `/var/lib/private` at the first run. Do
nothing by hand.

**To roll back:**

```bash
ssh you@your-machine 'sudo systemctl disable --now sitesolide-monitor.timer'
ssh you@your-machine 'sudo rm -f /etc/systemd/system/sitesolide-monitor.service /etc/systemd/system/sitesolide-monitor.timer /usr/local/lib/sitesolide/monitor.js && sudo systemctl daemon-reload'
ssh you@your-machine 'sudo rm -rf /var/lib/sitesolide-monitor /var/lib/private/sitesolide-monitor && sudo userdel sitesolide-monitor'
```

Remove the state too, or the dashboard shows "Monitor silent".
`/etc/sitesolide/dashboard-monitor.env` stays, because it holds the address of
the heartbeat. Delete it by hand if you do not need it. Pause the check on
healthchecks.io, or it reports that the machine is down.

## Verification on a test VM

The tests cannot prove what systemd does. Run these commands on a **test VM,
never on the machine that serves the sites**. Install the platform on it first
([docs/install.md](../docs/install.md)).

```bash
# The monitor runs in its sandbox, as its account.
sudo systemctl start sitesolide-monitor.service
systemctl show sitesolide-monitor.service -p Result -p User -p DynamicUser   # Result=success, User=sitesolide-monitor, DynamicUser=no
sudo journalctl -u sitesolide-monitor -n 20 -o cat              # "N checks, ...", and no "could not run fully"
sudo stat -c '%F %U:%G %a' /var/lib/sitesolide-monitor          # directory sitesolide-monitor:sitesolide-monitor 700
systemd-analyze security sitesolide-monitor.service             # the exposure score

# The monitor gets its setting, although its account cannot read the file.
echo 'HEARTBEAT_URL=https://hc-ping.com/<a test check>' | sudo tee /etc/sitesolide/dashboard-monitor.env > /dev/null
sudo systemctl start sitesolide-monitor.service
sudo journalctl -u sitesolide-monitor -n 20 -o cat | grep -E '^[0-9]+ checks, ' | tail -n 1   # ends with "heartbeat ok"

# A project is down: DOWN, then RECOVERED. The heartbeat stays ok.
sudo systemctl stop <a test project>          # within 3 minutes: DOWN
sudo systemctl start <a test project>         # within 3 minutes: RECOVERED

# A timer is stopped: DOWN, critical. The heartbeat stays ok.
sudo systemctl stop <a test project>.<its scheduled service>.timer
sudo systemctl start <a test project>.<its scheduled service>.timer

# Caddy stops through its admin API: a warning about the restart, not Caddy down.
sudo curl -X POST http://127.0.0.1:2019/stop
systemctl show caddy -p NRestarts -p ActiveState               # NRestarts=1, ActiveState=active

# Caddy stops through systemd: DOWN Caddy, and the heartbeat goes to /fail.
sudo systemctl stop caddy
sudo systemctl start caddy

# The collector gives the status to the dashboard.
sudo systemctl start sitesolide-collector.service
sudo grep -o '"monitor":"{\\"[a-z]*' /srv/sites/dashboard/data/state.json  # "monitor":"{\"version

# The collector refuses a link at status.json.
sudo ln -sf /etc/sitesolide/dashboard-monitor.env /var/lib/sitesolide-monitor/status.json
sudo systemctl start sitesolide-collector.service
sudo grep -o '"monitor":"{\\"[a-z]*' /srv/sites/dashboard/data/state.json  # "monitor":"{\"refused
sudo rm /var/lib/sitesolide-monitor/status.json && sudo systemctl start sitesolide-monitor.service
```
