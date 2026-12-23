# egress

This proxy controls what an app may reach outside the machine.

**`egress`** in a project's `sitesolide.json` lists the hosts that the project
may reach. The unit of the project blocks every address except the loopback.
The HTTP clients of the project use this proxy, which opens the listed hosts
and refuses the others. For the other two values, no network (`"localhost"`)
and the whole internet (`"outbound"`), see
[docs/manifest.md](../docs/manifest.md#egress), which also describes the key.

The proxy is optional, see [Deployment](#deployment).

## How a connection goes

```
service of shop               site-shop, IPAddressDeny=any, IPAddressAllow=127.0.0.1 ::1
   |  HTTPS_PROXY=http://127.0.0.1:3128
   |  CONNECT api.example.com:443
   v
egress proxy                  sitesolide-egress, server.ts
   |-- /proc/net/tcp           the uid of the caller's socket   -> site-shop -> shop
   |-- /srv/sites/shop/sitesolide.json    is api.example.com:443 in `egress`?
   |-- resolves api.example.com, judges EVERY address           private, loopback, metadata...
   `-- connects to an address it judged, answers 200, then pipes the bytes
```

**The proxy has two ports.** On 3128, it pipes bytes and does not read them
([src/proxy.ts](src/proxy.ts)). On 3129, it answers two read-only routes, for
the dashboard only ([src/status.ts](src/status.ts)). Both ports are outside the
blocks that the [loopback rule](../docs/concepts.md#the-loopback-rule) closes,
3000 to 3099 and 21000 to 29999. They share one set of limits, for the
connections and for the waiting bytes ([src/admission.ts](src/admission.ts)).

**No project can listen on these ports.** Each generated unit has
`SocketBindDeny=3128-3129`. Without it, a project could take the port during a
restart of the proxy and receive the calls of the others. A project has this
line from its first deployment with that generator (`bin/cli/unit.ts`).

**Plain HTTP** in absolute form, from `HTTP_PROXY`, passes the same checks. The
proxy writes the request head again with `Connection: close`, and then pipes
the bytes. The next bytes on this connection reach only the address that the
proxy checked.

## Who is calling

The proxy does not trust the data that the caller sends to identify itself. It
asks the kernel. `/proc/net/tcp` and `/proc/net/tcp6` give the uid of each TCP
socket, and `/etc/passwd` changes this uid into `site-<slug>`. There is no token
that a project could leak.

The proxy refuses the caller if:

- no line, or two lines that disagree, match the socket;
- the uid has no account;
- the account is not `site-<slug>`.

This works because every project is in the network namespace of the host, and
because the unit of the proxy hides neither its sockets nor `/proc/net`. Do not
add `PrivateNetwork` or `ProcSubset=pid` to this unit.
[tests/unit-file.test.ts](tests/unit-file.test.ts) refuses them.

## Which clients go through it

For a project that declares `egress`, the unit sets `HTTPS_PROXY`, `HTTP_PROXY`
and `NO_PROXY`, in upper and lower case. A client that does not read them cannot
connect, because the network is closed.

| Client | Reads the variables |
|---|---|
| Bun's `fetch` | yes, both spellings, and `NO_PROXY` |
| curl | yes; for plain HTTP only the lowercase `http_proxy`, which the unit sets |
| Go's `net/http` | yes, the default transport uses `ProxyFromEnvironment` |
| Python's `requests` and `urllib` | yes |
| Node's built-in `fetch` | **no**, by default: pass a proxy agent, or check whether your Node version honours `NODE_USE_ENV_PROXY=1` |

`NO_PROXY` contains `localhost`, `127.0.0.1` and `::1`, where the services of a
project call each other.

## When a change applies

A new list applies at the next connection. The proxy checks the manifest of the
caller at each request, and reads it again if it changed. `deploy` writes the
manifests, mode `0644`, in folders of mode `0755`. The service of a project
cannot change its own manifest.

The proxy reads only the `egress` key. If it cannot read an entry of the list, it
ignores that entry. This can only make the list shorter.

## Installs without the outbound permission

This applies to the `install` command of a manifest that a token without the
outbound permission deploys. The command reaches only the loopback, and its
proxy variables point here. The proxy then opens the package registries for the
account of the project, in addition to its own `egress`. The list is
`INSTALL_REGISTRIES` in [bin/cli/egress.ts](../bin/cli/egress.ts): npm, Yarn,
PyPI, crates.io, Go and RubyGems, over HTTPS. A new project reaches only the
registries.

The installer opens and closes this access with a file,
`/srv/sites/<slug>/.installing`, which belongs to root, mode `0644`. The file
holds a deadline, 20 minutes ahead at most. The proxy reads it at each request.
It ignores a link, a file that does not belong to root, and a deadline that has
passed or is too far ahead. If the installer stops before it deletes the file,
the access closes at the deadline.

During the install, the services of the project can also reach the registries,
because they use the same account.

If the proxy is not on the machine, the install cannot connect. The log of the
deployment then tells you to run `bin/deploy-egress.sh`, or to use a token with
the outbound permission.

## Audit

The proxy writes the table `audit` of `/var/lib/sitesolide-egress/egress.db`. It
has the same columns as the audit of the other components: `at`, `actor`,
`action`, `target`, `detail`. It never holds the value of a header.

| Action | Actor | Target | When |
|---|---|---|---|
| `egress.denied` | `system` | the project, or null when the caller is not one | one row a minute for each project and destination, with the count. At most 50 such rows a minute; one more row counts the others |

The proxy keeps the rows for 90 days. The dashboard reads them on the status
port, with `GET /audit` and `GET /status`. The proxy answers these routes only
to the `site-dashboard` account, which it identifies as it does each caller.

## Threat model

**What it stops.**

- **An app that reaches a host outside its list.** The kernel drops a direct
  connection (`IPAddressDeny=any`). The proxy refuses the other connections,
  with a sentence that names the host and the manifest. The sentence is in the
  status line and in the body, because some clients show only the status line.
  For example, Bun's `fetch` shows
  `Proxy refused to open a tunnel: 403 egress: refused, ...`.
- **An app that sends data in DNS names.** The app has no DNS. The proxy
  resolves only the listed hosts.
- **A listed name that points inside the machine or its network** (SSRF). The
  proxy checks every address of the DNS answer. It refuses the host if one
  address is the loopback, private, CGNAT, link-local, multicast, reserved or
  the metadata service of the cloud. It then connects to an address that it
  checked, without a second resolution. For the private, CGNAT, link-local
  (metadata included) and multicast ranges, the unit also refuses the
  connection at the kernel. **For the loopback and the reserved ranges, the
  code is the only protection.**
- **A listed name that points at the public address of the machine.** The proxy
  reads the addresses of the interfaces every 30 seconds and refuses them. If a
  read fails, it keeps the last good list. Without a list, it refuses every
  connection. The code is the only protection here too, because the unit cannot
  know these addresses. Some providers, such as AWS and GCP, translate the
  public address and do not put it on an interface. The proxy then does not
  refuse it: the connection leaves the machine and comes back through the
  provider's firewall.
- **A project that pretends to be another.** The kernel gives the uid.
- **A project that answers in place of the proxy.** Its unit cannot bind 3128 or
  3129.
- **A project that stops the proxy for the others.** The [limits](#limits)
  bound the connections and the waiting bytes of each project, on both ports
  together, from the moment the kernel names it.

**What it does not stop.**

- **An invalid certificate inside a tunnel.** TLS goes from the app to the host,
  and the proxy does not check it. The client of the app must check the
  certificate.
- **Data sent to a host on the list.** The proxy does not read TLS. An allowed
  API that stores data, such as a paste service or an issue tracker, can receive
  anything. Keep the list short.
- **A wildcard over a domain where each person can get a subdomain**, such as
  `*.github.io` or `*.herokuapp.com`. Such an entry opens hosts that you do not
  control. Validation refuses `*.com`, but it does not know every public suffix:
  it accepts `*.co.uk`.
- **Some projects that slow the others.** Four projects that each hold 8 MiB of
  unread bytes reach the limit of the proxy, 32 MiB. No tunnel is then read
  until half of it drains. Eight projects with 128 connections each use all of
  the 1024 connections.
- **A compromised proxy.** It runs as its own account, with no capability and a
  read-only system. It cannot see `/etc/sitesolide`, the files of Caddy, or the
  state of the steward and the gatekeeper. **But only its code applies the
  lists: the unit lets it reach any public address, not only the listed hosts.**
- **The person who deploys.** `deploy` writes the manifest, and so the list.
- **`"network": "outbound"`**, which the proxy does not limit. The manifest
  refuses it with `egress`.
- **Root** on the machine.

## Limits

| What | Value |
|---|---|
| Open connections, all projects, both ports together | 1024, then 503 |
| Open connections per project, both ports together, counted once the kernel names the caller, before its head | 128, then 503 |
| Request head, on either port | 16 KiB, 10 s to arrive |
| Idle tunnel, or an answer of the status port that is not read | closed after 10 min with no byte delivered either way; a byte sent to a closed side does not count |
| Connection, resolution | 10 s, 5 s; an address that answers later is closed at once |
| Bytes waiting for one side of a tunnel | 64 KiB, then the other side is no longer read |
| Bytes waiting in all of one project's connections, both ports | 8 MiB, then none of them is read until half has drained |
| Bytes waiting in the whole proxy, both ports | 32 MiB, then no connection is read until half has drained |
| Bytes sent before a tunnel opens | 2 MiB per connection, then 400 |
| A refused connection, after the answer | read and dropped until the client closes, 1 s and 64 KiB at most, then cut; 1024 at a time per port, then closed at once |
| Refused pairs held between two audit writes | 10 000, the rest only counted |
| Memory of the unit | 256 MiB |

The limits above keep the waiting bytes under 100 MiB in total, see the
calculation in [src/proxy.ts](src/proxy.ts). `buffered` in `/status` gives the
bytes that wait now.

After a refusal, the proxy continues to read for a short time, so that the
client receives the answer and not a reset. Before you change how the code
pauses or closes a socket, read [src/sockets.ts](src/sockets.ts). It works
around behaviour of Bun.

## Deployment

The proxy changes nothing until you install it. A project changes only after you
add `egress` to its manifest and deploy it. If the proxy does not run, `deploy`
refuses such a project before it sends anything.

1. **Check that the two ports are free**, on the machine:

   ```bash
   ssh <server> "ss -ltn '( sport = :3128 or sport = :3129 )'"   # nothing but the header
   ```

   `bin/deploy-egress.sh` checks this again and stops if another process
   listens.

2. **Install the proxy**:

   ```bash
   bin/deploy-egress.sh
   ```

   The script builds `egress.js`, makes the `sitesolide-egress` account if it
   does not exist, installs the file and the unit, and starts the service. It
   then checks that:

   - the installed file is the file that it built;
   - the service listens on 127.0.0.1:3128 and :3129;
   - `site-dashboard` gets 200 on `/status`, which proves that the proxy
     identifies its callers;
   - `nobody` gets 403 on `/status` and on a CONNECT.

   If a check fails, the script stops and prints the command that shows the
   journal. It does not change Caddy or a site.

3. **Check that the proxy reads the addresses of the machine.** The script does
   not check this:

   ```bash
   ssh <server> "sudo -u site-dashboard curl -s http://127.0.0.1:3129/status"
   ```

   `ownAddresses` must be a number. If it is `null`, the proxy cannot read the
   interfaces, and it refuses every connection with a 503. In that case, check
   `RestrictAddressFamilies` and `SystemCallFilter` in the unit.

4. **Move a project.** Add `egress` to its manifest, remove
   `"network": "outbound"` if it is there, and run `sitesolide deploy`. Then look
   for refusals, which name the host, in the journal and as `egress.denied` in
   the dashboard's *Activity*:

   ```bash
   ssh <server> "sudo journalctl -u <slug> -n 50"
   ```

**After a change of the proxy**, run the script again. `sitesolide deploy` never
updates the proxy.

| What changes | The command |
|---|---|
| `egress/`, `infra/egress/`, `bin/cli/egress.ts` | `bin/deploy-egress.sh` |

**To remove the proxy:**

1. In each project that uses it, replace `egress` with `"network": "outbound"`
   or with no key, and deploy the project. A project that still points at a
   stopped proxy reaches nothing.
2. Remove the service:

   ```bash
   ssh <server> "sudo systemctl disable --now sitesolide-egress \
     && sudo rm /etc/systemd/system/sitesolide-egress.service /usr/local/lib/sitesolide/egress.js \
     && sudo systemctl daemon-reload"
   ```

3. `/var/lib/sitesolide-egress` stays, with the audit. Delete it by hand if you
   do not install the proxy again.

## Local development

```bash
bun install
DATA_DIR=/tmp/egress SITES_DIR=/tmp/egress/sites \
  PROXY_PORT=4128 STATUS_PORT=4129 bun server.ts
```

On a workstation without `/proc/net`, the proxy knows no caller and refuses all
of them. The integration tests give the caller themselves.

## Tests

```bash
bun run check   # tests, then type checking
```

To test the parser of `/proc/net` on the tables of a real kernel, in a
container:

```bash
EGRESS_KERNEL_TEST=1 bun test tests/proc-kernel.test.ts
```
