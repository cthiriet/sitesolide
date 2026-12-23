# portal

The portal is the sign-in in front of every restricted site. There are three
ways in:

- the owner, with a passkey or the owner's password;
- a guest, with a password for one site;
- an agent, with a key for one site.

The steward keeps the registry of guests and agents. The portal reads a copy of
it, the projection. A request header gives the role of the caller to the site:
`admin`, `visitor` or `agent`.

A restricted project has `"portal": true` in its `sitesolide.json` and needs no
code for authentication. Before each request, Caddy asks the portal if the
request may continue (`forward_auth`). If not, the portal answers 401 with its
sign-in page.

```json
{ "portal": true, "portalExempt": ["/webhook/*"] }
```

A preview code, general access *Anyone with the code*, does not use the portal.
`validate()` refuses a project that has both.

## How it works

```
browser --> Caddy, block for shop.<zone>
              |
              +-- forward_auth --> portal 127.0.0.1:3026 /verifier
              |                      200 : the request continues, with X-Sitesolide-*
              |                      401 : the sign-in page, or JSON for an agent key
              |
              +-- /_portal/* --> the portal itself: sign in, sign out, the passkey's handoff
              +-- the rest   --> file_server, or the project's service

browser --> Caddy, block for portal.<zone>
              +-- /sante, /passkey, /passkey/options, /passkey/verify --> the portal

steward (root) --> /etc/sitesolide-portal/access.json, root:site-portal 0640
                   who may open each site, written after every change of access;
                   the portal reads it again whenever it changes

dashboard (site-dashboard) --> portal 127.0.0.1:3026 /admin/audit, never through Caddy
root, the steward's relay   --> portal 127.0.0.1:3026 /admin/access, what the portal reads its access from
```

A visitor signs in on the site itself, at `/_portal/connexion` for a password.
The portal sets a `__Host-portal` cookie **for that site only**, so each site and
each device needs its own sign-in.

**No site shows a sign-out button.** The cookie expires. A site can offer
sign-out with a `POST` to `/_portal/deconnexion` from its own origin. This
deletes the cookie of this host and sends the browser to `/`. It does not change
the cookies of the other sites.

The cookie has three forms. An HMAC-SHA256 signs each one, with a key made from
`data/key` and the hash of the owner's password:

| Holder | Cookie | Signed over | Valid for | To revoke it |
|---|---|---|---|---|
| owner, by password | `<expiry>.<signature>` | the host, the expiry | 30 days | register a passkey: the cookie stops at its next request. Or change the password, or delete `data/key` and restart: both sign everyone out everywhere |
| owner, by passkey | `<expiry>.pk.<passkey>.<signature>` | the host, the expiry, the passkey's reference | 30 days | remove the passkey on the dashboard: the next request is refused |
| guest | `<expiry>.<access>.<signature>` | the host, the expiry, the identifier of the access | 30 days at most, never longer than the access | remove the guest from the site: the next request is refused |

The portal looks up the passkey or the access in the projection at each request,
so a removal is immediate.

## Public or restricted: the portal on and off

**The owner changes the general access** in the site's *Access* section:

- *Restrict* puts the portal in front of the site. It needs no unlock.
- *Make public* removes the portal. It needs the unlock, and you type the slug
  again.
- *Use a code* replaces the portal with a preview code, in one transaction. It
  needs the unlock.

`sitesolide lock` and `unlock` over SSH use the same path. A token never changes
the general access of an existing site.

The dashboard asks the steward, which starts the gatekeeper, a root one-shot. The
gatekeeper writes `/srv/sites/<slug>/sitesolide.json` and
`/etc/caddy/sites/<slug>.caddy`, validates the full configuration and reloads
Caddy. It checks that the site answers as expected and that every other site
still answers. If not, it restores the previous state. See
[dashboard/README.md](../dashboard/README.md).

**The machine then has the correct value, and the repository does not.** The next
`sitesolide deploy` writes it in your `sitesolide.json`: commit it. Until then,
`bin/deploy-caddy.sh`, `domain` and `remove` refuse to contradict the machine.

**The gatekeeper refuses**, and the page shows the reason:

- the portal, which cannot guard itself;
- the dashboard, which must answer if the portal fails;
- the landing project, which has no `sitesolide.json`;
- a static site, for *Restricted* only;
- a site that is turned off: turn it on first;
- a site whose `sitesolide.json` on the machine is absent, invalid or names
  another slug;
- a block that differs from the one the manifest generates, because someone
  edited it or because the last deployment is old;
- *Restricted*, if the portal does not answer with a password hash in place.

A site with its own domain is not refused. The portal closes the preview and the
domain together.

**A Public site keeps its `portalExempt` and its guests.** They have no effect
until the site is Restricted again. The same paths are then exempt, and the same
guests can open the site.

For the first deployment, write `"portal": true` in the manifest and run
`sitesolide deploy`. The deployment puts the portal in front before it sends the
files.

## Password access

A password access gives a guest one site. Only the owner gives it, in the site's
*Access* section or with `sitesolide share <name|email>` over SSH. The owner
chooses an expiry: 24 hours, 7 days (the default), 30 days or none.

- **The steward makes the password at random**, four groups of four characters
  (`Xith-G4r4-nRJs-uDMV`, about 92 bits), and **shows it once**. If the guest
  loses it, remove the access and give it again.
- **The registry and the projection keep only its SHA-256.** A fast hash is
  sufficient, because nobody can guess a random password of this length.
- **The guest types it on the owner's sign-in page.** The portal looks for a
  password access of this site first, and then checks the owner's password. A
  password for another site, expired or removed, counts as a failure.
- **A guest's sign-in does not reset the count of failures**, which also protects
  the owner's password. The owner's sign-in resets it, and so do 24 hours without
  a failure.
- **After its expiry or its removal**, the access is refused at the next request,
  with or without a cookie.
- **The site gets `X-Sitesolide-Role: visitor`**, and no name or email. The owner
  typed them, and nothing verified them.
- **A change of the owner's password** signs the guests out. Their passwords stay
  valid.

## Agent keys

An agent key gives a script or an AI agent one site. The agent sends the key with
each request. There is no cookie and no sign-in page. Only the owner gives a key,
in the site's *Access* section or with `sitesolide share --agent <name>` over SSH,
with the same expiries as a password access.

```bash
curl -H "Sitesolide-Key: $SITESOLIDE_KEY" https://<site>/api/...
```

Put the key in the agent's environment, as `SITESOLIDE_KEY`, from the owner's
secret manager. Never write it on a command line, which the shell history keeps.

- **The steward makes the key at random**, `sak_` and 43 characters of base64url
  (256 bits), and **shows it once**. If you lose it, give it again under the same
  name: the new key replaces the old one. A site can have 20 keys.
- **The registry and the projection keep only its SHA-256.**
- **The header is `Sitesolide-Key`.** The block removes it after the portal's
  answer, so the site does not get the key. The block removes every
  `X-Sitesolide*` header before the portal's check, so do not use
  `X-Sitesolide-Key`. The portal does not use `Authorization`, which the site can
  use for its own tokens.
- **If a request has a key, only the key counts.** The portal refuses an invalid
  key even with the owner's cookie.
- **The answer is JSON**: `401 {"error":"agent key refused"}`, with
  `X-Portal: key`. It is the same for an unknown, removed, expired or malformed
  key, and for the key of another site.
- **A valid key always opens the site.** The portal counts the refusals for each
  site and client. After three, an invalid key gets `429` with `Retry-After`, for
  one hour at most. A valid key from the same client still works.
- **The portal does not check the Origin or the frame.** A browser never sends
  this header by itself, and a page of another origin must first send a
  preflight, which carries no key.
- **The site gets `X-Sitesolide-Role: agent` and `X-Sitesolide-Agent: <name>`.**
  The name has 40 characters at most: letters, digits, `.`, `-` and `_`.
- **The site's block must be of the current generation.** This block sends
  `X-Portal-Agent-Keys: 1` with each check. An older one does not, and does not
  remove the key. The portal then answers `401 {"error":"this site's block
  predates agent keys: deploy the site again"}`. Deploy the site again to correct
  this. **A client can add this header itself on an old block.** A valid key then
  opens the site, and the site gets the key. An invalid key still opens nothing.
- **The block of a site without the portal removes the key too**, from the first
  deployment of the site with this release.

## The owner's passkey

After the owner registers a passkey on the dashboard (see
[dashboard/README.md](../dashboard/README.md#passkeys)), the sign-in page shows
**Sign in with a passkey** first. The password field follows, under *Were you
given a password?*, for the guests.

**The owner's password then opens nothing**, and the cookies that it gave stop at
their next request. The form refuses it as a wrong password, with the same
message, "Password refused.". A site that an attacker controls could copy the
sign-in page and capture a password. It cannot use a passkey, which answers only
the origin of the portal.

**The password works again in these cases**, so that a fault does not lock the
owner out:

- the projection names no passkey for this zone, or the portal cannot read it;
- root removes the last passkey, with `sitesolide passkey remove <id>` over SSH.

**The check of the passkey runs on `portal.<zone>`, never on the site:**

1. The site's `/_portal/passkey` sets a binding cookie and sends the browser to
   the portal, with a sealed flow that names the host of the site.
2. The page of the portal uses `POST /passkey/options` and
   `POST /passkey/verify`.
3. The portal sends the browser back to the site's `/_portal/passkey/complete`,
   with a code. The code works once, for one minute, on this host and in the
   browser that has the binding cookie. It gives only the owner's cookie.

A site on its own domain uses the same steps.

| Measure | Detail |
|---|---|
| Relying party | the zone, so the dashboard's passkey works here |
| Origin | only `https://portal.<zone>`. The portal and the steward refuse an assertion from another host of the zone |
| Public keys | the steward's projection, `/etc/sitesolide-portal/passkeys.json`, with only ids and public keys, read again when it changes. The portal keeps no counter and writes nothing back |
| Algorithms | ES256, EdDSA, RS256 |
| User verification | required |
| Rate limits | for each client: 20 challenges and 10 verifications a minute. **There is no limit for all the clients together.** The portal keeps 10,000 challenges at most and drops the oldest one. The audit records 30 failures a minute at most |
| What it opens | **only the site that asked for it**. The cookie opens no other site and not the dashboard |
| Revocation | remove the passkey on the dashboard. Each site that it opened refuses the next request |

The audit records `portal.signin` with `method: passkey`, and a refusal as
`portal.signin_failed`.

## Who may open a site

The steward decides, and the portal reads. A restricted site opens to:

| Who | Signs in with | `X-Sitesolide-Role` |
|---|---|---|
| the owner | a passkey, or the owner's password while no passkey signs in here | `admin`, on every site |
| a guest of the site | the password made for them | `visitor` |
| an agent of the site | the key made for it, in `Sitesolide-Key` | `agent` |

**Only the owner changes this list**, from the dashboard or with
`sitesolide share` over SSH, which uses the steward's owner socket. The steward
checks each change with one set of rules (`dashboard/src/access/rules.ts`) and
records it in its journal under `owner`. See
[docs/access.md](../docs/access.md).

**The projection.** After each change, the steward writes
`/etc/sitesolide-portal/access.json`, `root:site-portal 0640`. Only root writes
it, and the dashboard's account cannot read it. For each host, `<slug>.<zone>`, it
lists:

- the password accesses: an identifier, the guest, a SHA-256 and an expiry;
- the agent keys: an identifier, a name, a SHA-256 and an expiry.

It never contains a password or a key. The steward writes the projection before
its own registry. If it cannot write the projection, the change has no effect. It
writes the projection again at each start. Each site also has an empty `people`
and `domains`, for an older portal. This portal ignores them.

**The portal reads the file again when it changes.** Before each decision, it
checks the inode, the size and the date of the file. A change applies at the next
request, without a restart and without a change of Caddy.

**If the portal cannot read the projection, no guest and no agent can sign in.**
This applies to a file that is missing, malformed, a link, a folder or larger than
8 MiB. The owner can still open every site. The portal writes the problem once in
its journal (`journalctl -u portal`) and reads the file again when it changes.
`sitesolide share` gives a warning.

`src/email.ts` has the rule for a guest's name or email, and `src/access.ts` the
format of the projection. The dashboard and the steward use the same files. The
portal compares an email exactly, in lowercase, without a quoted local part, a
space or an accent.

## Who came in: the identity headers

When the portal accepts a request, the site gets these headers:

| Header | Value |
|---|---|
| `X-Sitesolide-Role` | `admin` for the owner, `visitor` for a guest, `agent` for an agent key |
| `X-Sitesolide-Agent` | the name of the agent key, only with `agent` |

The portal sets no `X-Sitesolide-User` or `X-Sitesolide-User-Name`.

**A visitor cannot forge them, if the block is of the current generation.** The
block removes each `X-Sitesolide*` and `X_sitesolide*` header of the visitor, on
every path, before it asks the portal. This includes the underscore spellings,
which some app servers read as the same header (`IDENTITY_STRIP` in
`bin/cli/portal.ts`). It then copies the headers of the portal. The block of a
Public site removes them too, so its app gets no role.

**Trust these headers only after you deploy the site with a current block.** An
older block, restricted or not, can leave the headers of the visitor. The
dashboard shows a restricted site that has one. To correct it, deploy the site or
change its general access.

**An exempted path has no role**, because it does not go through the portal.

To read the role in a Bun service:

```ts
Bun.serve({
  port: Number(process.env.PORT),
  hostname: "127.0.0.1",
  fetch(req) {
    const role = req.headers.get("x-sitesolide-role"); // "admin" for the owner, "visitor" for a guest
    if (role !== "admin") return new Response("Read only for guests", { status: 403 });
    return new Response("Hello owner");
  },
});
```

## The admin API

The portal's port also answers two routes. The dashboard uses the audit, and the
steward uses the access:

| Route | What it does |
|---|---|
| `GET /admin/access` | `{ "reading", "writtenAt" }`. `reading` is `steward` (the portal reads the projection) or `unreadable` (it cannot, or there is none). `writtenAt` is the date of the projection, or null |
| `GET /admin/audit?limit=&before=` | the audit, most recent first, by pages |

**These routes have no secret.** The [loopback
rule](../docs/concepts.md#the-loopback-rule) protects them: only root, Caddy and
`site-dashboard` reach the port. The steward has no network. It uses
`sitesolide-portal-relay`, a socket that only root opens, which forwards to this
port only. No route here changes who may open a site.

**Caddy never forwards a visitor to them:**

- A restricted site forwards only `/_portal/*` and the check at `/verifier`.
- The portal's own host forwards only `/sante`, `/passkey`, `/passkey/options`
  and `/passkey/verify`, and refuses an ambiguous path with 400.
- The routes also refuse a request with `X-Forwarded-For` or `X-Portal-Hote`,
  which Caddy adds.

To read them on the machine, run
`sudo curl http://127.0.0.1:3026/admin/access`.

## The audit

The portal writes the table `audit` of its own database. The columns are those of
every component: `id`, `at` (ISO 8601 UTC), `actor`, `action`, `target` and
`detail` (JSON).

| Action | Actor | Detail |
|---|---|---|
| `portal.signin` | `owner`; for a guest, the email, or `password:<id>` if the guest has a name | `method`: `password`, `passkey` or `password-access`; `name` for a guest with a name; `count` when repeated |
| `portal.signin_failed` | `anonymous` | `method`; for a passkey, the `reason`, for example `removed-passkey` |
| `portal.key_refused` | `anonymous` | `method`: `agent-key` |
| `portal.signout` | the holder of the cookie, as for a sign-in | none, or `count` when repeated |

Rows of older releases can have other actions, such as `sharing.update` and
`guest.create`, and other methods. The steward's journal records the changes of
access. The dashboard's *Activity* shows both.

The audit never contains a password, a key, a code or a token. These limits apply:

- **Refused passwords and agent keys**: one row for each attempt that the portal
  checks. After three failures, a client must wait, and an attempt during the wait
  makes no row.
- **Refused passkeys**: 30 rows a minute at most.
- **No row**: an accepted request with an agent key, an unknown handoff code, and
  a sign-out by a person who was not signed in.
- **Repeated sign-ins and sign-outs**: one row for each actor, site and minute,
  with the number in `detail.count`.
- **Retention**: 180 days and 100,000 rows. The limit of rows never deletes a row
  of the last 30 days, so the file can become larger.

## The page

`src/page.ts` is the template of the sign-in page and of the preview code page.
The gatekeeper writes the code page in `/srv/garde/<slug>/` when a site opens with
a code. To see it, run:

```bash
bun run lock-page ./somewhere.html
```

Do not commit this file: it contains the contact address of the installation.

The CSS and the fonts are inline, because the code page answers every URL of the
host. `scripts/page-fonts.ts` writes `src/page-fonts.ts` from the dashboard's
fonts, and the CSP permits them with `font-src data:`. `bun run home-page` writes
`public/index.html`, the page of the portal's own host: commit it. A test fails if
it differs from the template.

The passkey button is a link and not a form, because the CSP's
`form-action 'self'` refuses a redirect to the portal's host.

## What surprises people

- **The 401 is the sign-in page**, not a redirect. Its header
  `X-Portal: connexion` identifies it. `sitesolide deploy` needs this header for a
  restricted site: a 200 is an error. `deploy-caddy.sh` accepts only 200 and 401,
  and restores the previous configuration for any other code. A front end can
  reload the page when a `fetch` gets this header.
- **A request that changes state must have the exact `Origin` of the site**, or it
  gets 403. This is the CSRF protection of every restricted site. It also applies
  to a WebSocket handshake. A client that is not a browser must send the `Origin`
  too. An agent key does not need it.
- **Only its own origin can show a restricted site in a frame.** The portal
  answers 403 if `Sec-Fetch-Dest` is a frame and `Sec-Fetch-Site` is not
  `same-origin`. A browser that sends no `Sec-Fetch-*` header is not stopped. No
  page can show the sign-in page in a frame. A public site chooses its own rule,
  see [the manifest's `headers`](../docs/manifest.md#headers).
- **`X-Portal-Hote` comes from Caddy, never from the visitor.** The block
  overwrites it. It names the host of the browser, which signs the cookie. On the
  portal's own host, no route reads it.
- **A site's own domain uses the guests of the site.** Its block sends
  `X-Portal-Hote: <domain> <slug>.<zone>`. Each address needs its own sign-in. The
  two addresses share the count of failed passwords.
- **A restricted site trusts Caddy.** This needs the loopback rule,
  `bin/deploy-loopback.sh`. Without it, any service on the machine can reach the
  port of the site and forge the headers.
- **`deploy` puts the portal in front before the files.** It sends nothing if the
  portal does not answer with a password hash in place.
- **An exempted path is public.** The site must check these requests itself, for
  example the signature of a webhook.
- **An ambiguous path gets 400.** Caddy decodes `%2f` and removes `..` before it
  compares a path, but a service reads the raw path. Without this refusal, a path
  could look exempt and reach another route.
- **If the portal stops, the restricted sites answer 502** and show nothing. During
  a short restart, Caddy waits (`lb_try_duration`). A restart cancels the passkey
  sign-ins in progress.
- **Keep one `route` in the block**, with its lines in the same order. Do not put
  `request_header -X-Sitesolide*` in the `(<slug>-routes)` or `(commun)` snippets,
  which restricted blocks import: it can remove the headers of the portal.

## What the portal does not protect

- **A password that a guest types on a site.** An XSS fault, or a site that an
  attacker controls, can capture it. It opens only that site. The owner's password
  has the same risk until a passkey signs in here, and it opens every restricted
  site.
- **A compromised portal opens every restricted site.** It does not give the data
  of the sites, the certificates, or the sites with a preview code. It cannot
  change the registry or the projection, which belong to root, and it records no
  change of access.
- **A compromised dashboard.**
  - Without an unlock, it can restrict a site and remove a guest or an agent. The
    steward checks and records these changes.
  - During an unlock, it can also give access to guests and agents, and make a
    site public. It sees each password and key that it gives.
  - It can get an unlock when the owner only signs in. It sees the typed password,
    or it turns the passkey prompt into an unlock. See
    [SECURITY.md](../SECURITY.md#what-is-known-and-not-a-vulnerability).
  - To change the owner's password, it also needs a passkey assertion or the
    dashboard's password. It can capture that proof from the owner.
  - It never sees a password hash or the identifier of an access. It never changes
    Caddy itself: the gatekeeper applies its own rules.
- **A stolen token** gives access to nobody: no route lets a token change who may
  open a site. Revoke it on the *Tokens* page.
- **A sign-out** closes one site only. The cookies of the other sites stay valid
  until they expire.
- **The server of a site gets the visitor's cookie**, but its JavaScript cannot
  read it (`HttpOnly`). A compromised site can use the cookies of its visitors on
  itself, and not on another site.
- **Failures are counted in memory**, for each site and client, and a restart
  clears them. A client that sends wrong passwords must wait, for one hour at
  most. Other clients are not affected, and cookies stay valid.
- **The portal checks the owner's password for one request at a time**, with 64 MiB
  of memory. Eight more requests can wait, one for each client. The others must try
  again.
- **The portal keeps 10,000 handoff codes at most.** If an attacker fills them, new
  passkey sign-ins wait until codes expire, after one minute. Nothing opens.

## Password

This is the owner's password for the restricted sites. `sitesolide setup` makes
it, writes its hash in `portal.env` and shows the password once. If `portal.env`
is missing, the portal starts and lets nobody in. To make it:

1. In the dashboard, open the *Secrets* of the `portal` site.
2. Create `portal.env`.
3. Use *Change password*. The dashboard shows the password once.
4. Use *Restart service*.

The steward creates the file as `site-portal:site-portal 0600`. If the file has
another owner or mode, the dashboard shows it as unmanaged, with the command that
corrects it. It does not change such a file.

**To change the password**, use *Change password* on the same page. Confirm with a
passkey, or with the dashboard's password if no passkey is registered. Let the
steward make the new password, or choose one of 16 characters or more. Then use
*Restart service*. The change signs everyone out, guests included. The steward
deletes the old hash, and you cannot restore it.

`portal.env` contains only this hash. The steward refuses any other variable. Old
`OIDC_*` settings have no effect, and you can remove them on the same page, see
[docs/upgrading.md](../docs/upgrading.md).

On your workstation, give the hash on the command line. `bun --env-file` expands
the `$` of an argon2id hash:

```bash
PASSWORD_HASH="$(bun -e 'console.log(await Bun.password.hash("test"))')" bun run dev
```

## Tests

```bash
bun run check                                            # decisions, routes, database, page, the whole sign-in flow, typing
bun test ../bin/tests/cli-portal-caddy.test.ts           # the generated fragment, in a real Caddy
bun test ../bin/tests/cli-portal-identity-caddy.test.ts  # the identity headers, in a real Caddy
```

The two `bin/tests` files run a real Caddy on your workstation. They prove the
order of its directives, on which the protection of the headers and of the admin
API depends.
