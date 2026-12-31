# Backups and restore

The machine snapshots every app's data folder each hour into a restic
repository on its own disk. You restore one project at a time from the
dashboard. A copy to a bucket is optional, and off until you configure it.

`sitesolide setup` installs backups. If a machine has none, run
`sitesolide setup` again.

This page is the operator's guide.
[dashboard/src/backup/README.md](../dashboard/src/backup/README.md) describes
the component in full.

## What is saved

- **Each app's data folder**, `/srv/sites/<slug>/data`, which the app reads as
  `DATA_DIR`.
- **SQLite databases**, copied consistently while the app writes.
- **The machine's own state**: the secrets, the access lists and Caddy's
  settings. Nobody restores it from the dashboard: see
  [The machine's own state](../dashboard/src/backup/README.md#the-machines-own-state).

- **The deployed code** of every project: its app, its public files and the
  manifest on the machine, which holds the project's general access. A snapshot
  is taken when a project changes, or once a day. It leaves out what the
  manifest's `install` makes, such as `node_modules`. See
  [The deployed code](../dashboard/src/backup/README.md#the-deployed-code).

No data is saved for:

- a static site, which has no data folder;
- an app whose data folder is missing or empty;
- an app whose manifest says `"backup": false`. See
  [manifest.md](manifest.md#backup);
- the `unsaved/` folder of an app whose manifest says `"unsaved": true`. See
  [manifest.md](manifest.md#unsaved).

A running PostgreSQL or MongoDB in the data folder fails the snapshot, unless
its service declares a backup command. See
[A service's backup command](manifest.md#a-services-backup-command).

## How long snapshots are kept

A run starts every hour. A run missed while the machine was off starts at
boot.

The machine keeps the newest snapshot of each of:

- the last 24 hours that have one;
- the last 7 days;
- the last 4 weeks.

It also keeps the last 3 snapshots taken before a restore.

To change these counts, set `BACKUP_KEEP_HOURLY`, `BACKUP_KEEP_DAILY`,
`BACKUP_KEEP_WEEKLY` or `BACKUP_KEEP_PRE_RESTORE` in
`/etc/sitesolide/dashboard-backup.env`.

A run refuses a snapshot that would leave less than 1 GiB free on the disk.
`BACKUP_DISK_RESERVE`, in bytes, changes that reserve.

## List the snapshots

From the project's folder, over the owner's SSH access:

```bash
sitesolide backups
```

```text
=== backups of notes ===
TAKEN                 KIND          SIZE      ADDED     WHERE
2026-10-20 13:00 UTC  scheduled     12 MB     24 KB     server, offsite
2026-10-20 12:00 UTC  scheduled     12 MB     3.7 MB    server
```

The command only reads. A token cannot run it.

## Restore a snapshot

1. Open the project in the dashboard, then its **Backups** section.
2. Click *Restore* on a snapshot, and unlock when asked.
3. Type the project's slug to confirm.

The machine then does this:

1. It extracts the snapshot. If the snapshot does not read, nothing changes.
2. It stops the project's services.
3. It saves the current data as a *Before restore* snapshot. Restore that
   snapshot to undo the restore.
4. It swaps the data and starts the services.
5. If a service does not come back, it puts the previous data back.

On a server in service, the dashboard and the portal are restored by hand only. See
[Restoring by hand](../dashboard/src/backup/README.md#restoring-by-hand-when-the-dashboard-does-not-answer).

## Get an alert when a backup fails

By default, a failed backup shows on the dashboard and in the machine's journal
only. To receive an alert, set the **Backup alert** on the dashboard's
**Server** page. See [The backup alert](monitoring.md#the-backup-alert).

## Copy snapshots to a bucket

Until you configure a bucket, the snapshots stay on the machine's own disk. If
you lose the machine, you lose its backups.

### Create the bucket

Use any S3-compatible storage. Create a private bucket and a key limited to
that bucket. The key must read, write, list and delete. On Backblaze B2, do not
give it the right to delete: see [below](#a-backblaze-b2-key-that-cannot-delete).

| Provider | Endpoint | Region |
|---|---|---|
| Hetzner Object Storage | `https://<location>.your-objectstorage.com` | the location |
| Cloudflare R2 | `https://<account-id>.r2.cloudflarestorage.com` | `auto` |
| Backblaze B2 | `https://s3.<region>.backblazeb2.com` | the region |

The endpoint must start with `https://`.

#### A Backblaze B2 key that cannot delete

On B2, restic only hides the files that it removes. It does not need the
capability `deleteFiles`. Without this capability, a person who steals the key
from the machine cannot erase the hidden versions.

The B2 console always adds `deleteFiles` to a *Read and Write* key. Create the
key with the [B2 command-line tool](https://www.backblaze.com/docs/cloud-storage-command-line-tools):

```bash
b2 key create --bucket <bucket> sitesolide-backup listBuckets,listFiles,readFiles,writeFiles
```

Then set the lifecycle rule of the bucket, which erases the hidden versions
after 30 days. See
[Versions and deletions](../dashboard/src/backup/README.md#the-offsite-copy).

### Set the values

1. Open `https://dashboard.<zone>` and go to **Server**.
2. Under **Backups**, open the **Offsite copy** row and follow its guide.
3. If the guide shows a command, run it on the machine once, then check again.
   It creates the empty settings file, which belongs to root:

   ```bash
   ssh deploy@203.0.113.10 'sudo install -m 600 -o root -g root /dev/null /etc/sitesolide/dashboard-backup.env'
   ```

4. Type the bucket's details, unlock when asked, and save.

| Variable | Value |
|---|---|
| `BACKUP_S3_ENDPOINT` | The provider's HTTPS endpoint. |
| `BACKUP_S3_BUCKET` | The bucket's name. |
| `BACKUP_S3_ACCESS_KEY_ID` | The key's ID. |
| `BACKUP_S3_SECRET_ACCESS_KEY` | The key's secret. |
| `BACKUP_ENCRYPTION_PASSPHRASE` | A passphrase of 16 characters or more. The guide can generate one. |
| `BACKUP_S3_REGION` | Optional. The region, if the provider has one. |
| `BACKUP_S3_PREFIX` | Optional. `sitesolide` by default. Use one prefix for each machine that shares a bucket. |

The same variables are also in the **dashboard** site's **Secrets**, in the
file `dashboard-backup.env`.

Store the passphrase in your password manager at once, with the endpoint, the
bucket, the region and the prefix. Without the passphrase, nobody can read
the copy.

The dashboard never shows `BACKUP_S3_SECRET_ACCESS_KEY` or
`BACKUP_ENCRYPTION_PASSPHRASE` again. To read them, open the file on the
machine over SSH.

Do not change the passphrase in the dashboard only: the copy to the bucket
stops. First follow
[the steps to change it](../dashboard/src/backup/README.md#the-offsite-copy).

The next hourly run reads the file. Nothing restarts. restic encrypts each
snapshot on the machine before it leaves.

The dashboard sets the endpoint and the bucket once. To move the copies to
another bucket, edit the file on the machine:

```bash
ssh deploy@203.0.113.10 'sudoedit /etc/sitesolide/dashboard-backup.env'
```

### Check it worked

Start a run now and read its status:

```bash
ssh deploy@203.0.113.10 'sudo systemctl start sitesolide-backup.service; sudo cat /var/lib/sitesolide-backup/last-run.json'
```

The status says `"ok": true`, and `sitesolide backups` lists the snapshots as
`server, offsite`.

Then recover one snapshot from a workstation, once. The commands are in
[Restoring by hand](../dashboard/src/backup/README.md#restoring-by-hand-when-the-dashboard-does-not-answer).
They need stock restic and the passphrase only.

## Rebuild a lost server

One command puts everything back on a new server: the sites and their code,
their data, their secrets, the access lists, the passwords and the
passkeys. It needs the offsite copy.

**If the server was compromised, not lost**, do not use its code or its secrets:
see [After an attack](#after-an-attack).

Have these ready, from your password manager:

- the bucket's endpoint, name, region and prefix;
- a key that reads the bucket: its id and its secret;
- the encryption passphrase. Without it, nobody can read the backups.

On your workstation you need the [`sitesolide` CLI](setup.md), an SSH key that
opens the new server, and `restic` 0.17 or later: `brew install restic`, or a
release from [restic.net](https://restic.net). The one of an older Debian or
Ubuntu can be too old.

1. **Look at the plan.** This reads the bucket and changes nothing. It needs no
   server. Run it once now, to know that your passphrase is the right one.

   ```bash
   sitesolide restore --dry-run
   ```

   The command asks for the values above. To give them without the questions,
   export the variables of [Set the values](#set-the-values).

   Read the lines that start with `!!`: they say what comes back otherwise than
   it was.

2. **Make sure that the old server is off.** Two servers must not write the same
   backups.

3. **Restore** on a new Debian 13 server:

   ```bash
   sitesolide restore root@<address>
   ```

   The new server can have the address of the old one. The command sends the
   passphrase to this server: if your provider shows the fingerprint of its host
   key, give it with `--host-key`.

   The command shows the plan again and asks you to type the address of the
   server. Then it
   installs sitesolide, moves the DNS records to the new server, puts back the
   access, and then each project: its data first, then its code, then its start.
   A Restricted site stays closed the whole time. A project that you turned off
   stays off.

4. **Read the result.** The command lists each project and says what is left for
   you. If a project failed, or if the command stopped, run the same command
   again: it continues where it stopped, from the same snapshots. It does not
   touch what you changed in between: a project that you deployed or removed, a
   setting. If you deployed a project whose data had not come back, restore its
   data from the dashboard's *Backups*.

The command gives the options `--user`, `--email`, `--ssh-from`, `--tailscale`,
`--host-key` and `--skip-dns` to [`setup`](setup.md). It takes Cloudflare's
token from the backup. To use another token, set `CLOUDFLARE_API_TOKEN`.

To come back to an earlier moment, use `--at`, in UTC. The command takes the
last snapshots at or before that time. A day alone means the end of that day:

```bash
sitesolide restore root@<address> --at 2026-12-20
sitesolide restore root@<address> --at 2026-12-20T14:00
```

### What does not come back

- The code of a site that opened with one, in a backup of release 0.23.0 or
  before. The site stays closed: an app comes back Restricted, a static site
  comes back turned off.
- The changes made after the last snapshot, one hour at most in normal
  operation.
- The data of a project with `"backup": false`: the project starts empty. The
  same for the `unsaved/` folder of a project.
- What you installed on the server by hand, for example PostgreSQL. A project that
  needs it does not start. Install it, then run the same command again.
- The limits of SSH, `--ssh-from` or `--ssh-interface`. They are in the
  configuration of your workstation. From a new workstation, give them again: if
  not, port 22 answers everyone.
- A Caddy block that you edited by hand.
- The DNS records other than the zone's own and `*.<zone>`: the domain of a
  project, or a name of the zone with a record of its own. Point them at the new
  server yourself.
- The firewall ports that you opened by hand for `publicPorts`.
- The server's place in a tailnet. Give a new key: `TS_AUTHKEY=... sitesolide
  restore root@<address> --tailscale`. If only the tailnet could open the
  dashboard, run `sitesolide upgrade --dashboard-tailnet` after the restore.
- A site on the bare zone that you installed by hand.
- The server's own copies of the snapshots. The ones in the bucket stay, and the
  new server keeps them for 30 days.

### After an attack

The code and the secrets of a compromised server are not safe. The attacker also
has the server's Cloudflare token, the key of the bucket and the passphrase. Take
only the data from the backups:

1. Turn the old server off.
2. Revoke its Cloudflare token and the key of its bucket. Make a new token, and a
   key that only reads the bucket.
3. Remove the zone's entry from `~/.config/sitesolide/config.json`, which names
   the old server. Keep its `ssh` lines: give them again to `setup`.
4. Install a new server: `sitesolide setup root@<address> --zone <zone> --email
   <you> --dns-replace`.
5. Create new secrets for each project, then deploy each project from its
   repository. Set its general access again before you go to step 6: a new
   deployment can be Public.
6. Put back the data from before the attack. Give the time, not only the day:

   ```bash
   sitesolide restore --data-only --at 2026-12-20T09:00
   ```

7. Configure the offsite copy again, with **a new bucket, a new key and a new
   passphrase**. Until then, nothing leaves the new server. Change the addresses
   of the heartbeats.

The time of a snapshot is what the server wrote: an attacker who had the key can
write a false one. In your provider's console, make sure that the files of the
bucket's `snapshots/` folder are not newer than the date that you trust.

`--data-only` works on the server that your configuration names, and on the
projects that this server has. It saves the current data first, as a
*before-restore* snapshot. If a project does not start on the restored data, its
current data comes back. If a project fails, run the same command again within a
day: it leaves alone the projects that it put back.

### By hand

To take one file out of the backups, or to rebuild without this command, see
[The machine's own state](../dashboard/src/backup/README.md#the-machines-own-state)
and [The deployed code](../dashboard/src/backup/README.md#the-deployed-code).

## When a backup fails

The [monitor](monitoring.md) alerts when the last run failed, when a
project's snapshot failed, or when the last run is over 26 hours old.

The project's **Backups** section shows the failure. The journal has the
detail:

```bash
ssh deploy@203.0.113.10 'sudo journalctl -u sitesolide-backup -n 100'
```

## See also

- [The manifest](manifest.md#backup): the `backup` key and a service's backup
  command.
- [Monitoring](monitoring.md): hear when a snapshot fails.
- [How it works](concepts.md#backups): who may read what during a backup.
