# background

Work that runs without a visitor: a worker, a run every 15 minutes, and a small
page that shows what both wrote.

```bash
sitesolide deploy
```

The project has three services, one of each kind. Each has its own unit, under
the project's account:

- `web` is a server. It listens on port 3041, and Caddy sends it every request
  for `https://background.<your-zone>`. It comes first, so it has the main
  unit, `background.service`.
- `worker` is a worker: `"internal": true` and no `port`. It runs permanently
  and records a beat every ten seconds. If it fails, systemd restarts it, and
  waits longer after each failure, up to five minutes. On SIGTERM, it finishes
  its beat and exits.
- `tally` is scheduled. Its timer, `background.tally.timer`, starts it every
  15 minutes (`*:0/15`). It records one row and exits. `timeout` stops a run
  after one minute.

The deployment does not run `tally`: the first row comes at the next quarter of
an hour. `sitesolide status` shows its last run and its next run.
`sitesolide logs` shows the output of the three services.

When the processor is busy, the worker and the scheduled service get a smaller
share than the sites. `"cpu": "25%"` also limits the worker to a quarter of one
core at all times.

The three services share one SQLite database in `$DATA_DIR`. Each opens its own
connection with the settings of `database.ts`: the page can read while the
worker writes, and two writers wait for each other. The hourly backup copies
the database.

Replace the beat and the tally with your own work. To call another machine,
list its hosts under `egress`, or set `"network": "outbound"`. Without `web`,
the project serves no page, and its address answers with one line of text.
Before you add heavy work, read
[what fits on the machine](../../docs/manifest.md#what-fits-on-the-machine-and-what-does-not).

On a workstation, `bun run worker.ts`, `bun run tally.ts` and `bun run web.ts`
write into `./data`. The manifest excludes this folder from the upload.
