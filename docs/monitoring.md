# Monitoring

`sitesolide setup` installs a monitor on the server. It runs every minute.
Without a heartbeat or a webhook, it writes to the server's journal only.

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
failed passes in five. It sends one message when a check goes down and one
when it recovers. All changes of one pass go in one message.

The dashboard also lists what is down.

## The two channels

| Channel | Variable | What it does |
|---|---|---|
| Heartbeat | `HEARTBEAT_URL` | The monitor pings an outside service every minute. That service alerts you when the pings stop. Only this channel notices that the server itself is down. |
| Alert webhook | `ALERT_WEBHOOK_URL` | The monitor posts a message when a check goes down or recovers. |

Both addresses must start with `https://`. Both are optional.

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

## Set the addresses

1. Open `https://dashboard.<zone>` and go to **Server**.
2. Under **Alerts**, open the **Heartbeat** row and follow its guide.
3. If the guide shows a command, run it on the server once, then check again.
   It creates the empty settings file, which belongs to root:

   ```bash
   ssh deploy@203.0.113.10 'sudo install -m 600 -o root -g root /dev/null /etc/sitesolide/dashboard-monitor.env'
   ```

4. Paste the ping URL, unlock when asked, and save.
5. For chat messages, do the same with the **Alert webhook** row.

The monitor reads the file at its next pass. Nothing restarts.

The same variables are also in the **dashboard** site's **Secrets**, in the
file `dashboard-monitor.env`.

## Webhook formats

The message format follows the address:

| Address | Format |
|---|---|
| `hooks.slack.com` | `slack` |
| `discord.com`, `discordapp.com` | `discord` |
| `chat.googleapis.com` | `googlechat` |
| `ntfy.sh` | `text` |
| Any other | `json` |

`ALERT_WEBHOOK_FORMAT` overrides it. Its values are `slack`, `discord`,
`googlechat`, `text` and `json`. Set `text` for a self-hosted ntfy.

An ntfy.sh topic is public. Choose a topic name that nobody can guess.

## Check it worked

```bash
ssh deploy@203.0.113.10 'sudo journalctl -u sitesolide-monitor -n 20 -o cat | grep -E "^[0-9]+ checks, " | tail -n 1'
```

```text
41 checks, 0 down, 0 failing; heartbeat ok, webhook idle
```

Look for `heartbeat ok`. The check turns green on healthchecks.io within two
minutes. Without a webhook, the line ends with `webhook unconfigured`.

To test the heartbeat, stop the monitor's timer. Nothing else stops. After
about six minutes, healthchecks.io reports the check down. Then start the
timer again:

```bash
ssh deploy@203.0.113.10 'sudo systemctl stop sitesolide-monitor.timer'
ssh deploy@203.0.113.10 'sudo systemctl start sitesolide-monitor.timer'
```

## What an alert looks like

```text
sitesolide monitor, example.com: 1 down
DOWN https://shop.example.com/ answered 502 (since 2026-10-04 14:02 UTC)
```

```text
sitesolide monitor, example.com: 1 recovered
RECOVERED https://shop.example.com/ answered 200 (after 8 min)
```

If the webhook refuses a message, the monitor keeps it for the next pass, for
one day and 500 notices at most. The journal then says
`webhook not delivered`.

## See also

- [Backups](backups.md): the snapshots the backup check watches.
- [How it works](concepts.md#updates-and-reboots): updates and reboots.
- [monitor/README.md](../monitor/README.md): every check in detail.
