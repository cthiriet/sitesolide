# SSH access

The owner reaches the machine over SSH, and so does nobody else: `setup`,
`upgrade`, `passkey link` and every script of `bin/` that talks to the machine
go through it. This page covers who may reach port 22, the sshd settings
setup lays, the tailnet that lets port 22 and the dashboard close to the
internet, the host key, and the way back in when that path fails.

## Who reaches port 22

Port 22 is filtered at two places, and each is set in its own:

| Where | Set by | Read by |
|---|---|---|
| ufw, on the machine | `sitesolide setup` and `sitesolide upgrade` | `sudo ufw status` |
| the provider's firewall, before the machine, where there is one | you, in the provider's console | the provider's console |

By default ufw lets everyone in, keys only. Three options, of `setup` for a
machine being installed and of `upgrade` for one in service, change that:

| Option | ufw lets port 22 in |
|---|---|
| `--ssh-from 203.0.113.0/24,2001:db8::/32` | from these networks alone, twenty at most; an address stands for its /32 or /128 |
| `--ssh-interface tailscale0` | on this interface alone, whatever the source, which is what a tailnet needs: closed on every other; on tailscale0 itself the tailnet's policy decides, see [below](#before-setup-the-tailnets-settings) |
| `--ssh-public` | from everywhere again: the break-glass |

`--ssh-from` and `--ssh-interface` go together, and the rule then lets in
either. What they give is recorded in `~/.config/sitesolide/config.json`, as
`sshFrom` and `sshInterface`, and `sitesolide init` run again keeps both. Every
later run of `setup` or `upgrade` reads that record: **a run without the
options never widens what is in place**, and only `--ssh-public` opens port 22
to everyone again, which also drops the record. Options given replace the
record as a whole, and the rules with it: a network or an interface an earlier
run opened and this one does not name is closed, a `ufw limit` on the port
included, and the step fails rather than call the port closed while any other
rule lets ssh in.

The web ports are never touched by any of these: 80 and 443 stay open to
all, unless the installation is tailnet only, `setup --tailnet-only`, which
closes them on every interface but tailscale0, see
[setup.md](setup.md#a-tailnet-only-installation---tailnet-only).

**ufw does not filter tailscale0.** Tailscale's own chain, `ts-input`,
runs before ufw's and accepts every packet that arrives on tailscale0. A
rule on tailscale0 is what closes a port everywhere else; on the tailnet,
the tailnet's policy is the one filter, for port 22 and every other port.

### Nothing closes the path it came in by

Restricting port 22 is refused unless the run's own connection arrives by a
path that stays open. Setup, and upgrade alike, read `$SSH_CONNECTION` on the machine, the
client's address and the local one, and the interface that local address sits
on. Connected to the public address from your home, `--ssh-interface
tailscale0` stops at the firewall step:

```text
setup stopped at firewall: public ssh stays open: this connection comes from 198.51.100.2 on eth0, which ssh on tailscale0 only would refuse
```

Nothing has changed at that point. Connect over the path that stays open, the
tailnet name in the configuration's server, and run it again. The restricted
rules are added first and the public ones deleted after, so the connection
running the change never loses its rule; ufw keeps established connections
anyway.

### At the provider's firewall

sitesolide never touches a provider's firewall: its rules are edited in the
provider's console, by you. The inbound rule for TCP 22 takes the same
networks as `--ssh-from`, or is removed once the owner comes in over a
tailnet, which needs no inbound port; the rules for TCP 80 and 443 stay open
to all. Nothing there checks the path you came in by: narrow ufw first, with
`setup` or `upgrade`, which do, and prove a login before you narrow the
provider's rule to the same networks. Putting the rule back for everyone, in
the same console, is the way back in.

## The sshd settings

Setup writes `/etc/ssh/sshd_config.d/00-sitesolide.conf`, read before every
other file of that folder since sshd keeps the first value it reads:

| Setting | Why |
|---|---|
| `PermitRootLogin no`, `AllowUsers <deploy account>` | one account logs in, and it is the owner's |
| `PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `AuthenticationMethods publickey` | keys only |
| `MaxAuthTries 5`, `LoginGraceTime 30` | an attempt is short |
| no X11, agent, TCP or stream forwarding, no tunnel, no user environment | nothing in sitesolide uses them, and each is a way through the machine |
| `PubkeyAuthOptions touch-required` | a security key must be touched for every login |
| `KexAlgorithms`, `Ciphers`, `MACs` | post-quantum hybrid key exchange alone (`mlkem768x25519-sha256`, `sntrup761x25519-sha512`), so that a recorded session stays closed the day elliptic curves fall; 256-bit ciphers, AEAD first, then AES-CTR, and encrypt-then-MAC MACs alone |

The algorithms are those of OpenSSH 10, Debian 13's; a client older than
OpenSSH 8.5, or one that knows no post-quantum key exchange, cannot log in. `sshd -t` checks the drop-in before any reload, a
timer withdraws it two minutes later unless a second new login proves it, and
the drop-in in place before is what the timer puts back. `sitesolide upgrade`
brings the same drop-in to a machine installed by an earlier release, the
component `ssh`, with the configuration's account in `AllowUsers`.

`MaxAuthTries 5` counts every key the agent offers: an agent holding more than
five keys fails before it reaches the right one. Name the key in
`~/.ssh/config`, `IdentityFile` with `IdentitiesOnly yes`.

### A security key

A FIDO2 key keeps the private key on the device, and asks for a touch on
every login:

```bash
ssh-keygen -t ed25519-sk -O resident -O verify-required -C "owner security key"
```

Add the `.pub` to the deploy account's `~/.ssh/authorized_keys`, check that a
login works with it, then remove the plain key. `touch-required` applies to
such keys only; a plain key is not affected. For sshd to demand the PIN as
well as the touch, write `verify-required` before the key on its line of
`authorized_keys`.

### One connection for a run

`sitesolide upgrade` and `deploy` of a component run `ssh` and `rsync` some
two hundred times. They share one connection: the first command opens it and
logs in as `ssh` always does, with your configuration, your agent, the keys
it offers and the host key checked against `known_hosts`; the next ones go
through it without logging in again, and it closes by itself 60 seconds after
the last one (`ControlMaster=auto`, `ControlPersist=60`, set in
`bin/cli/ssh.ts` for the CLI and the scripts of `bin/` alike). Thirty commands
in a row took 2.3 s on their own and 0.3 s shared, against a server on the
same machine, where a connection costs the least.

What it means for you:

- **A security key is touched once a run**, and once more after a pause of
  over a minute, not at every command.
- **For those 60 seconds the connection stays open**: a process of your
  account can reach the machine through it without the key or the agent. Its
  socket is in a folder of your account alone, mode 0700,
  `$XDG_RUNTIME_DIR/sitesolide-ssh`, or `~/.cache/sitesolide/ssh` where there
  is no runtime directory. To close it at once:
  `ssh -O exit -o ControlPath=<folder>/%C <server>`.
- **Nothing depends on it.** A socket whose connection died is found dead and
  the command connects on its own. Where the folder cannot be made, or its
  path is too long for a socket, past 45 characters, every command connects
  on its own.

`sitesolide setup`, and the steps of `upgrade` that change sshd or the
firewall, do not share it: each of their commands logs in anew, which is how
they prove that a new login is still accepted. Nor do the commands of the
Caddy lock, which give themselves ten seconds to connect: that bound holds
on a connection of their own, not on a shared one whose network died.

If the network drops in the middle of a run, the commands that follow wait on
the shared connection until it gives up, as a command of its own would wait
to connect; the connection is gone a minute after the last of them, and the
next run opens a new one.

## A tailnet

A tailnet is the way to close port 22 to the internet altogether: Tailscale
gives the machine an address only the tailnet's devices reach, over
WireGuard, with no inbound port, and OpenSSH stays the one that authenticates,
on the machine's own keys. **Tailscale SSH is never turned on**: it would move
the decision of who logs in from `authorized_keys` to the tailnet's policy,
and setup checks it is off on every run.

### Before setup: the tailnet's settings

In the tailnet's admin console:

1. **A tag for servers.** In the policy file, `"tagOwners": { "tag:server":
   ["autogroup:admin"] }`. A tagged device's key does not expire, so the
   machine does not drop off the tailnet after 180 days.
2. **A policy that lets your devices reach it, and not the other way round.**
   Tailscale's grants are one-way: let `autogroup:member` reach `tag:server` on
   `tcp:22`, and grant `tag:server` nothing towards your own devices. A
   compromised server then reaches none of them.

   ```json
   "grants": [
     { "src": ["autogroup:member"], "dst": ["tag:server"], "ip": ["tcp:22"] }
   ]
   ```

   Remove the default grant that lets every device reach every other, or the
   server reaches your laptop through it. On tailscale0 this policy is the
   firewall, ufw's rules applying to the other interfaces alone: name the
   ports, `tcp:443` too when the sites or the dashboard answer the tailnet,
   and assert them with the policy's `tests`, see
   [setup.md](setup.md#on-tailscale0-the-tailnets-policy-is-the-firewall).
3. **Tailnet Lock**, under *Settings*, signs every new device with a key held
   by your own devices: whoever takes over the Tailscale account still cannot
   add a node to the tailnet. Sign the machine's node once it has joined:
   `tailscale lock sign <node key>` from a signing device.
4. **An auth key**, under *Settings*, *Keys*: one use, pre-approved, tagged
   `tag:server`, valid for an hour. It is a credential: it lives in your
   password manager or in the environment of the one command that uses it.

### Setup with `--tailscale`

```bash
TS_AUTHKEY=... sitesolide setup root@203.0.113.10 --zone <your zone> --email <you> --tailscale
op read "op://<vault>/<item>/credential" | sitesolide setup root@203.0.113.10 --zone <your zone> --email <you> --tailscale --tailscale-key-stdin
```

The key comes from `TS_AUTHKEY` or standard input, never from an argument,
where `ps` would show it. It reaches the machine on the ssh session's standard
input, is written to a file in `/run` readable by root alone for `tailscale up
--auth-key=file:...`, and is removed at once; setup prints it nowhere, and a
failure's output has it replaced by `[key]`. The key is asked for only while
the machine is not in a tailnet: a later run needs none.

The step, after the hardening and before Caddy, adds Tailscale's apt
repository, its signing key checked against its published fingerprint, installs
`tailscale`, joins with `--advertise-tags=tag:server` (`--tailscale-tag`
names another), and sets `--ssh=false`, `--accept-dns=false` and
`--accept-routes=false`: the machine keeps its own resolver and routes. The tag
is recorded in the configuration as `tailscale`. It also adds Tailscale's
repository to those the security updates take,
`/etc/apt/apt.conf.d/52sitesolide-tailscale`: once port 22 is closed the daemon
is the one way in, and Debian's updates alone would leave it at the version
setup installed.

### A machine already in service

Setup only changes a machine it is installing. One in service joins with
`upgrade`, which takes the same three options and runs the same step:

```bash
TS_AUTHKEY=... sitesolide upgrade --tailscale
```

The tag is recorded in the configuration, and every later `upgrade` checks
that the machine is still in the tailnet with it and that Tailscale SSH is
still off. Under Tailnet Lock the machine has no connectivity until its node
is signed: `ssh deploy@<machine> sudo tailscale lock status` prints the
command to run on a signing device.

### Closing port 22 to the internet

Joining changes nothing about port 22. Closing it is a second run, over the
tailnet:

```bash
sitesolide init --server deploy@<machine's tailnet name> --zone <your zone> --email <you>
ssh deploy@<machine's tailnet name> true
sitesolide upgrade --ssh-interface tailscale0
```

`upgrade` closes it in ufw; at the provider's firewall, remove the inbound
rule for TCP 22 in its console. Setup given the tailnet name would only read:
its record of the install names the public address. Then, from a network
outside the tailnet, `nc -vz -w 5 203.0.113.10 22` times out.

### The dashboard on the tailnet alone

The dashboard holds every project's secrets and is what a team token deploys
through, on a login page the whole internet can try. Once the machine is in a
tailnet, that page can answer the tailnet alone:

1. **Let your devices reach port 443 of the machine**, in the tailnet's policy,
   beside the grant for `tcp:22`: `"ip": ["tcp:22", "tcp:443"]`.
2. **Point the dashboard's name at the machine's tailnet address**, where the
   zone is served: one record, DNS only and not proxied, and no AAAA beside it.
   `ssh deploy@<machine's tailnet name> tailscale ip -4` prints the address.

   ```text
   dashboard.<your zone>  A  100.x.y.z
   ```

   A tailnet address in a public zone tells an outsider nothing they can
   reach. The name stays, so the certificate, the passkeys and the address
   every token was given stay what they were.
3. **Close it**:

   ```bash
   sitesolide upgrade --dashboard-tailnet
   ```

The run refuses, with nothing changed, until the machine itself resolves the
name to its tailnet address. It then lays one file among those every site
block imports, `/etc/caddy/locks/00-dashboard-tailnet.caddy`, which cuts any
request for the dashboard whose peer is neither a tailnet address nor the
machine itself, reloads Caddy, and proves it from the machine: answered by the
name and on the loopback, where the monitor asks, cut on the public address. A
proof failing puts the previous state back. A project the machine hosts still
reaches the dashboard's login on the loopback, as it always could: what this
closes is the internet.

The file is the record, on the machine and nowhere else: a later `upgrade`
from any workstation leaves the dashboard closed, and only
`sitesolide upgrade --dashboard-public` removes the file. Point the name back
to the public address then, or delete its record so that the zone's wildcard
answers.

A tailnet-only installation, `setup --tailnet-only`, needs none of this: its
every name points at the tailnet address already, ufw closes 80 and 443 on
every other interface, and the tailnet's policy decides on tailscale0.

**What it costs.** Everything that talks to the dashboard must be in the
tailnet: your browser, `sitesolide login`, and every deploy by token, an
agent's or a colleague's. The sites themselves, their portal and their preview
codes are untouched: they stay on ports 80 and 443 for everyone.

## The host key

`ssh` accepts a host key it has never seen, on first contact, and refuses a
changed one after: the first contact is the one to check.

- In the provider's console, a terminal on the machine's screen,
  `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` prints the machine's own
  fingerprint.
- `sitesolide setup --host-key SHA256:...` takes that fingerprint, read in the
  console before any login: setup reads the keys the machine presents, refuses
  when none has that fingerprint, and writes the matching one alone into
  `~/.ssh/known_hosts`. A host already in `known_hosts` must be recorded there
  under that fingerprint: setup refuses when it is not, before any login,
  since ssh would go on with the key it recorded on an earlier first contact,
  which nobody checked. If the console shows the fingerprint you gave,
  `ssh-keygen -R <host>` forgets the recorded key, and the same command pins
  the right one.

A tailnet name is a new host for ssh: its first login over the tailnet records
the same key under the new name, and `ssh-keygen -lF <name>` shows it is the
same fingerprint.

## The way back in

Every change on this page can lock you out if the path that stays open fails:
the tailnet down, its account suspended, the device that held the key lost.
These need no SSH, from the cheapest:

1. **The provider's firewall.** When port 22 is closed there and not in ufw:
   in the provider's console, a rule for TCP 22 from `0.0.0.0/0` and `::/0`.
   The provider's own CLI does the same, Hetzner's for instance:

   ```bash
   hcloud firewall add-rule <firewall> --direction in --protocol tcp --port 22 --source-ips 0.0.0.0/0 --source-ips ::/0
   ```

2. **The provider's console**, a terminal on the machine's screen, for ufw or
   sshd. It logs in with a password, and no account setup makes has one: set
   one for root before you need it, over SSH, and keep it in your password
   manager. sshd refuses root and passwords whatever it is.

   ```bash
   ssh deploy@<machine> sudo passwd root
   ```

   Then, in the console, as root: `ufw allow 22/tcp` opens port 22 to all in
   ufw; `rm /etc/ssh/sshd_config.d/00-sitesolide.conf && systemctl reload ssh`
   undoes the drop-in. Once back in, `sitesolide upgrade --ssh-public` makes
   the configuration agree. `rm /etc/caddy/locks/00-dashboard-tailnet.caddy
   && systemctl reload caddy` opens the dashboard to all again, which
   `sitesolide upgrade --dashboard-public` then agrees with.
3. **The rescue system**, Hetzner's or the provider's equivalent, when the
   console is no help: the machine reboots into a system of the provider's,
   reached with an SSH key given then, and the disk is mounted and edited from
   there. Every site is down meanwhile.

   ```bash
   hcloud server enable-rescue <name> --ssh-key <key name>
   hcloud server reboot <name>
   ```

Try the first two before you close anything, while SSH still works: see
[upgrading.md](upgrading.md#ssh-closes-to-the-internet).
