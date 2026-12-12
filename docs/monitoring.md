# Monitoring

`sitesolide setup` installs a monitor on the server. It runs every minute.
Without a heartbeat, it writes to the server's journal only.

This page is the operator's guide. [monitor/README.md](../monitor/README.md)
describes every check and how the monitor is built.

## What it checks

| Check | Alerts when |
|---|---|
| Caddy | It is not running, or systemd restarted it on its own in the last 15 minutes. |
| Every served site | No valid HTTPS answer, or a status of 500 or above. A 401 or a redirect counts as an answer. |
| Project services | A service failed, stopped, or crashes in a loop. |
| Scheduled services | The last run failed, or the timer is not active. |
| Platform services | A `sitesolide-*` service failed or crashes in a loop. |
| Certificates | One expires within 14 days. |
| Disk | `/`, `/srv` or `/var` is 90% full. The alert clears below 85%. |
| Memory | Less than 10% is available. The alert clears at 15%. |
| Backups | The last run failed, a project's snapshot failed, or the last run is over 26 hours old. |

The monitor reports a failure after two failed passes in a row, or three
failed passes in five. It writes one line to the journal when a check goes
down and one when it recovers. The dashboard lists what is down.

## The heartbeat

| Variable | What it does |
|---|---|
| `HEARTBEAT_URL` | The monitor pings an outside service every minute. That service alerts you when the pings stop. Only the heartbeat notices that the server itself is down. |

The address must start with `https://`. It is optional.

Only a platform failure sends the heartbeat to `<url>/fail`: Caddy, a disk,
the memory, the bare domain, the dashboard's site, or a reading the monitor
could not take. A failure of one project still pings success, and the ping's
body lists it.

## Create a heartbeat check

1. Sign up at [healthchecks.io](https://healthchecks.io). The free tier is
   enough.
2. Add a check with a period of 1 minute and a grace of 5 minutes.
3. Copy its ping URL, `https://hc-ping.com/<uuid>`. Keep it secret: whoever
   holds it can hide an outage.

## Set the address

1. Open `https://dashboard.<zone>` and go to **Server**.
2. Under **Alerts**, open the **Heartbeat** row and follow its guide.
3. If the guide shows a command, run it on the server once, then check again.
   It creates the empty settings file, which belongs to root. Deploying the
   monitor lays that file, so only a machine whose monitor is older shows it:

   ```bash
   ssh deploy@203.0.113.10 'sudo install -m 600 -o root -g root /dev/null /etc/sitesolide/dashboard-monitor.env'
   ```

4. Paste the ping URL, unlock when asked, and save.

The monitor reads the file at its next pass. Nothing restarts.

The same variable is also in the **dashboard** site's **Secrets**, in the
file `dashboard-monitor.env`. The monitor reads `HEARTBEAT_URL` alone from
that file and ignores any other variable there.

## Check it worked

```bash
ssh deploy@203.0.113.10 'sudo journalctl -u sitesolide-monitor -n 20 -o cat | grep -E "^[0-9]+ checks, " | tail -n 1'
```

```text
41 checks, 0 down, 0 failing; heartbeat ok
```

Look for `heartbeat ok`. The check turns green on healthchecks.io within two
minutes. Without a heartbeat, the line ends with `heartbeat unconfigured`.

To test the heartbeat, stop the monitor's timer. Nothing else stops. After
about six minutes, healthchecks.io reports the check down. Then start the
timer again:

```bash
ssh deploy@203.0.113.10 'sudo systemctl stop sitesolide-monitor.timer'
ssh deploy@203.0.113.10 'sudo systemctl start sitesolide-monitor.timer'
```

## What an alert looks like

The heartbeat's body, which healthchecks.io shows in the check's log. With one
project down, the ping succeeds:

```text
ok for the platform: 1 of 41 checks down, none of them platform-wide
DOWN https://shop.example.com/ answered 502
```

The journal, one line per change:

```text
DOWN site:shop.example.com: https://shop.example.com/ answered 502
RECOVERED site:shop.example.com: https://shop.example.com/ answered 200
```

## See also

- [Backups](backups.md): the snapshots the backup check watches.
- [How it works](concepts.md#updates-and-reboots): updates and reboots.
- [monitor/README.md](../monitor/README.md): every check in detail.
