# Custom domains

Every project answers at `https://<slug>.<zone>` from its first deploy. To
serve it on a domain of its own too: declare the domain, deploy, point the
DNS at the server, then switch.

This page is the procedure. [manifest.md](manifest.md#domain) is the
reference for the `domain` key.

## Before you begin

- The owner's SSH access. `sitesolide domain` never runs with a token.
- A project that serves a page. A project that only runs workers or scheduled
  services takes no domain.
- A domain outside your zone. A name under the zone is refused: the wildcard
  already covers it. The zone itself may be declared.
- A server that the internet reaches. An installation made with
  `setup --tailnet-only` refuses `domain`.

## Declare the domain

In `sitesolide.json`:

```json
{
  "slug": "shop",
  "start": "/usr/local/bin/bun run server.ts",
  "domain": { "name": "example.com", "aliases": ["example.net"] }
}
```

- `aliases` is optional.
- A second level name, such as `example.com`, also answers on its `www`.
- An app redirects its other names to `name`, and keeps the path.
- A static site serves the same files on each name.
- A name belongs to one project on the server.

Do not write `active` by hand. `sitesolide domain --activate` writes it.

## Deploy

```bash
sitesolide deploy
```

The server now knows the domain. The site still answers at its preview
address only. A token needs the *Declare a domain* permission to deploy a
manifest with `domain`.

## Point the DNS at the server

At your DNS provider, create an `A` record for `example.com` with the
server's IPv4 address. If the server has an IPv6 address, add an `AAAA`
record too.

Point `www.example.com` and each alias the same way. The CLI checks `name`
only. The other names answer when they resolve to the server.

## Switch to the domain

```bash
sitesolide domain --activate
```

The command:

1. checks that `name` resolves to the server: to the address of the SSH host
   or of the project's preview name, `<slug>.<zone>`, which the zone's
   wildcard points at the server's public address (so a tailnet SSH host
   works too);
2. writes `"active": true` in `sitesolide.json`;
3. puts the manifest on the server;
4. rebuilds the domain table, which authorizes the certificate.

Caddy obtains the certificate at the first HTTPS request, then renews it.

Commit `sitesolide.json` afterwards. If you do not, a later deploy puts the
inactive state back.

`--dry-run` shows every step and changes nothing.

A manifest already at `"active": true` (a first deploy that declared it so)
is not enough: the domain table decides. If the domain is missing from it,
`--activate` builds it; if it is there, the command changes nothing.

`--activate` refuses a domain that does not resolve to the server.
`--force` switches anyway. Use it with care: the certificate authority counts
each refused certificate, and a few refusals can block the name for a week.

## Check it worked

```bash
sitesolide domain
```

```text
-> domain of shop
   declared   example.com (aliases: example.net)
   manifest   active
   table      present
   dns        points to 203.0.113.10
   https      200
```

## Access on the domain

The domain opens as the preview does: Public, Restricted, or Anyone with the
code. On a closed site, `--activate` first checks that Caddy closes the
domain too. If it does not, the command stops and says what to run.

The preview address keeps answering. It tells search engines not to index
it. The domain does not.

## Go back to the preview

```bash
sitesolide domain --deactivate
```

The domain stops answering, and its certificate is no longer renewed. Commit
`sitesolide.json` again.

## What a token's deployment changes

A deployment with a token never switches a domain. The server's value of
`active` stands, whatever the manifest says. A new name or alias stays
inactive until the owner runs `sitesolide domain --activate`. On an active
domain, a token's deployment that adds a name is refused.

## See also

- [The manifest](manifest.md#domain): the `domain` key, and the bare domain.
- [Access and tokens](access.md): who opens the site, on every address.
- [Monitoring](monitoring.md): hear when a site or a certificate fails.
