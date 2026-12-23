# Custom domains

Every project answers at `https://<slug>.<zone>` from its first deploy. To
serve it on a domain of its own too: declare the domain, deploy, point the
DNS at the machine, then switch.

This page is the procedure. [manifest.md](manifest.md#domain) is the
reference for the `domain` key.

## Before you begin

- The owner's SSH access. `sitesolide domain` never runs with a token.
- A project that serves a page. A project that only runs workers or scheduled
  services takes no domain.
- A domain outside your zone. A name under the zone is refused: the wildcard
  already covers it. The zone itself may be declared.
- Visitors whose browser supports TLS 1.3. Caddy refuses older versions.
- A machine that the internet reaches. An installation made with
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
- A name belongs to one project on the machine.

Do not write `active` by hand. `sitesolide domain --activate` writes it.

## Deploy

```bash
sitesolide deploy
```

The machine now knows the domain. The site still answers at its preview
address only. A token needs the *Declare a domain* permission to deploy a
manifest with `domain`.

## Point the DNS at the machine

At your DNS provider, create an `A` record for `example.com` with the
machine's IPv4 address. If the machine has an IPv6 address, add an `AAAA`
record too.

Point `www.example.com` and each alias the same way. The CLI checks `name`
only. The other names answer when they resolve to the machine.

## Switch to the domain

```bash
sitesolide domain --activate
```

The command:

1. checks that `name` resolves to the machine. It compares `name` with the SSH
   host and with `<slug>.<zone>`;
2. writes `"active": true` in `sitesolide.json`;
3. puts the manifest on the machine;
4. rebuilds the domain table, which authorizes the certificate.

Caddy obtains the certificate at the first HTTPS request, then renews it.

Commit `sitesolide.json` afterwards. `sitesolide domain` reads this file. A
deploy does not change the machine's value.

`--dry-run` shows every step and changes nothing.

The domain table decides, not the manifest. If `active` is already `true` and
`name` is not in the table, `--activate` builds the table. If `name` is there,
the command changes nothing.

`--activate` refuses a domain that does not resolve to the machine.
`--force` switches anyway. Use it with care: the certificate authority counts
each refused certificate, and a few refusals can block the name for a week.

## Add an alias to an active domain

`--activate` alone does not add an alias, because `name` is already in the
domain table. Use the owner's token for every project:

1. Add the alias to `sitesolide.json`.
2. Point the alias at the machine in your DNS.
3. Run `sitesolide deploy`.
4. Run `sitesolide domain --deactivate`. The domain stops answering.
5. Run `sitesolide domain --activate`. The domain and the alias answer.
6. Commit `sitesolide.json`.

## Check it worked

```bash
sitesolide domain
```

```text
-> domain of shop
   declared   example.com (aliases: example.net)
   manifest   active
   table      present
   dns        points to the machine (shop.example.org)
   https      200
```

Here, `example.org` is the zone.

## Access on the domain

The domain opens as the preview does: Public, Restricted, or Anyone with the
code. On a closed site, `--activate` first checks that Caddy closes the
domain too. If it does not, the command stops and says what to run.

The preview address continues to answer. It tells search engines not to index
it. The domain does not.

## Go back to the preview

```bash
sitesolide domain --deactivate
```

The domain stops answering, and its certificate is no longer renewed. Commit
`sitesolide.json` again.

## What a token's deployment changes

A deployment never switches a domain. The machine keeps its value of `active`,
whatever the manifest says.

- **The domain is inactive.** A new name stays inactive until the owner runs
  `sitesolide domain --activate`.
- **The domain is active.** Only the owner's token for every project can add a
  name. A deployment with any other token is refused.

## See also

- [The manifest](manifest.md#domain): the `domain` key, and the bare domain.
- [Access and tokens](access.md): who opens the site, on every address.
- [Monitoring](monitoring.md): hear when a site or a certificate fails.
