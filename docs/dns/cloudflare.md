# Cloudflare

`sitesolide setup` uses
[Cloudflare's API](https://developers.cloudflare.com/api/) to point the zone at
the machine. It also builds Caddy with the Cloudflare module, which gets and
renews the zone's wildcard certificate with a DNS-01 challenge.

Cloudflare is the only supported DNS provider. If another provider serves your
zone, move its DNS to Cloudflare first. See [setup.md](../setup.md#dns).

```console
$ read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN
$ sitesolide setup root@203.0.113.10 --zone example.com --email you@example.com
```

## The zone

The zone must be in your Cloudflare account. At the registrar, its NS records
must name Cloudflare's servers, `<name>.ns.cloudflare.com`.

You can use a whole domain, such as `example.com`, or a name inside it, such as
`apps.example.com`. For a name inside a domain, setup finds the parent zone and
writes `apps.example.com` and `*.apps.example.com` there.

## The token

Create an **API token** for this zone only. Do not use the Global API Key. The
token stays on the machine, because Caddy needs it to renew the certificate.

1. Open [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens)
   and click *Create Token*. Use the *Edit zone DNS* template or *Create Custom
   Token*.
2. Set the permissions `Zone / Zone / Read` and `Zone / DNS / Edit`.
3. Under *Zone Resources*, select *Include*, *Specific zone* and this zone.
4. Click *Continue to summary*, then *Create Token*.
5. Put the token in your password manager, not in a file. Cloudflare shows it
   only once.

Give the token to setup in one of three ways:

- in `CLOUDFLARE_API_TOKEN`;
- on standard input, with `--cloudflare-token-stdin`;
- at the prompt, which does not show it.

An account-owned token also works if it can read the zone.

To change the token, run `sitesolide setup` again with the new one. Setup
replaces the token on the machine and restarts Caddy.

## What setup makes

| Name | Type | Content |
|---|---|---|
| `<zone>` | A | the machine's IPv4, DNS only, TTL auto |
| `*.<zone>` | A | the same |
| `<zone>` | AAAA | the machine's IPv6, if it has one |
| `*.<zone>` | AAAA | the same |

Setup keeps a record that is already correct. It stops, and writes nothing, if
one of these names has:

- a record that points elsewhere;
- a CNAME;
- an AAAA record when the machine has no IPv6;
- a record proxied through Cloudflare.

To replace these records, use `--dns-replace`. Setup never changes mail or text
records.

With `--tailnet-only`, the records contain the machine's tailnet addresses.

With `--skip-dns`, setup writes no record. It lists the records, and waits until
you create them. It still needs the token, for the certificate.

## What stays on the machine

- `/etc/caddy/cloudflare.env`, root:caddy 0640, contains only
  `CLOUDFLARE_API_TOKEN=`.
- `/etc/caddy/tls-zone.caddy` contains the `tls` block that each block of the
  zone imports:

  ```text
  tls {
  	dns cloudflare {env.CLOUDFLARE_API_TOKEN}
  }
  ```

The module is `github.com/caddy-dns/cloudflare`. `infra/caddy/build.sh` sets its
version.

## Tests

`SITESOLIDE_CLOUDFLARE_API` makes setup use another address than
`https://api.cloudflare.com/client/v4`. The local mock,
`bin/tests/cloudflare-mock.ts`, uses it. The address must be https, or http on
the loopback.
