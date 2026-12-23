# api

The shared service, on local port 3001. Only Caddy calls it. It decides if Caddy
can get a certificate for a name. This folder also has the code for two files
that the service does not write: the domain table (`src/table.ts`) and the
preview locks (`src/locks.ts`).

This is not the API that deploys projects. For that one, see
[docs/access.md](../docs/access.md#the-api-for-an-agent-without-the-cli).

This service never receives a form. Each project handles its own forms in its
own service, so a fault or an intrusion stays in one project. Add nothing else
to this service.

## The `ask` endpoint

```
GET /interne/domaine-autorise?domain=example.com
```

Caddy calls it **during the TLS handshake**, before it asks for a certificate for
a domain that it does not know. A `200` permits the certificate. Any other answer
refuses it, and so does no answer.

This endpoint protects `on_demand_tls`. Without it, anyone who points a DNS record
at the machine could get certificates in your name and use up the ACME limits. It
refuses by default:

| Case | Answer | Why |
|---|---|---|
| A domain that is not in the table | 403 | no project declares it |
| A subdomain of the zone | 403 | the wildcard certificate covers it |
| An invalid hostname, an IP address | 403 | no certificate is possible |

The zone and its `www` are permitted, see below. On a tailnet-only installation,
every name is refused: no certificate authority reaches the machine.

- The endpoint makes no network request. It reads the table from the disk at most
  once every ten seconds.
- If the service stops, no customer domain gets or renews its certificate. The
  unit therefore has `Restart=always` and `Before=caddy.service`.

## The zone's own names

The certificate of the zone follows its TLS policy, `/etc/caddy/tls-zone.caddy`
(`bin/cli/tls.ts`). `sitesolide setup` writes this file, and the `(tls-zone)`
snippet of the Caddyfile imports it. The policy gives one wildcard certificate,
with a DNS-01 challenge. This service does not read the policy. It decides from
the name alone (`src/zone.ts`).

| Name | Answer | Why |
|---|---|---|
| `<zone>` and `www.<zone>` | permitted | the wildcard does not cover the bare domain. The project that declares it, or its app, also takes `www`. Their number never increases |
| any other name under the zone | refused, `covered by the wildcard` | a second certificate for a covered name counts against the limits of the authority |

Caddy routes each permitted name:

- the zone goes to the block of the customer domains, or to the app that declares
  it;
- its `www` goes to the wildcard block, which redirects to the bare domain, or to
  the block of that app.

A name with two or more labels under the zone is always refused: the wildcard
matches one label only. The table of customer domains never decides a name of the
zone.

## The domain table

`bin/generate-domains.sh` makes `/etc/caddy/domaines.map` from the
`sitesolide.json` files on the machine. Caddy routes with this table, and this
service permits certificates with it. A domain is therefore never certified
without a route, and never routed without a permission.

If the file cannot be read, the last known table stays in use. If the file is
absent, the table is empty.

## The preview-lock fragment

`src/locks.ts` makes the Caddy fragment that closes a site behind a code. This
service does not write it. The gatekeeper of the dashboard writes it to
`/etc/caddy/locks/verrous.caddy` (dashboard/src/gatekeeper/), for the *Access*
section of a site and for `sitesolide lock`.

The wildcard block imports the fragment. The block of every app
(`/etc/caddy/sites/<slug>.caddy`) must import it too: this block has priority over
the wildcard block. Without the import, the code does not close the app.

The fragment comes from two files:

| Source | Content | Location |
|---|---|---|
| `/srv/sites/<slug>/sitesolide.json` | `"lock": true`, the request | on the machine. The next `sitesolide deploy` writes it into the repository of the project |
| `/etc/caddy/locks-codes.json` | `{ "<slug>": "A7B2K9" }`, the code | on the machine only, with mode `0600`, for the deployment account |

The gatekeeper makes the code with `generateCode`. It writes the two files and the
fragment, checks the configuration, reloads Caddy and checks the site. If a step
fails, it restores everything. A new code needs no commit.

Two cases stop the generation, and nothing in service changes:

- a lock without a valid code;
- a code for a manifest that asks for no lock.

`src/locks.ts` has no disk access. It has the alphabet of the code, the
validation, the cookie name, the Caddy text, and the format of the codes file. The
gatekeeper reads and writes the files.

The code is not a cryptographic secret: Caddy compares it in clear text. The
gatekeeper writes the fragment with mode `0640`, for root and the group of Caddy,
because the service of a project can read `/etc/caddy`. The top of `src/locks.ts`
says what the lock does not protect.

## Local development

```bash
bun install
DOMAINS_FILE=./domaines.map bun run dev
curl "http://127.0.0.1:3001/interne/domaine-autorise?domain=example.com"
```

## Tests

```bash
bun test      # certificate decisions, domain table, locks, routes
bun run check # the tests, then the type check
```

The code in `src/` takes its clock and its file path as parameters, so the tests
do not wait and open no port. They cover the refusal by default, subdomains that
are not declared, the ten-second window and the limit on log lines.
`tests/zone.test.ts` covers the names of the zone and a tailnet-only installation.

`/health` returns the number of domains in the table. Use it after a deployment to
check that the service read the table.

## Deployment

```bash
bin/deploy-api.sh
```

The code goes to `/srv/api/releases/<timestamp>-<commit>`. The `current` symlink
puts a release in service. To go back, point the link at the previous release and
restart the service.
