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
  `DATA_DIR`. Code and public files are not saved: the next deploy puts them
  back.
- **SQLite databases**, copied consistently while the app writes.
- **The machine's own state**: the secrets, the access lists and Caddy's
  settings. Nobody restores it from the dashboard: see
  [The machine's own state](../dashboard/src/backup/README.md#the-machines-own-state).

Not saved:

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

The dashboard and the portal are restored by hand only. See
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
