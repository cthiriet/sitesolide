# SSH access

Only the owner uses SSH to reach the machine. `setup`, `upgrade`,
`passkey link` and the scripts of `bin/` that reach the machine use it.

## Who reaches port 22

Two firewalls filter port 22. Set each one in its own place:

| Firewall | Set it with | Read it with |
|---|---|---|
| ufw, on the machine | `sitesolide setup` and `sitesolide upgrade` | `sudo ufw status` |
| the provider's firewall, if there is one | the provider's console | the provider's console |

By default, ufw accepts connections from everywhere, and sshd accepts keys
only. Three options change this. Use them with `setup` for a machine that you
install, and with `upgrade` for a machine in service:

| Option | ufw accepts port 22 |
|---|---|
| `--ssh-from 203.0.113.0/24,2001:db8::/32` | from these networks only, 20 at most. An address without a prefix is a /32 or a /128 |
| `--ssh-interface tailscale0` | on this interface only, from each source. It closes the port on the other interfaces. On tailscale0, the policy of the tailnet decides, see [below](#before-setup-the-tailnets-settings) |
| `--ssh-public` | from everywhere again. Use it to recover access |

- You can use `--ssh-from` and `--ssh-interface` together. The rules then
  accept either one.
- The CLI records them in `~/.config/sitesolide/config.json`, as `sshFrom` and
  `sshInterface`. `sitesolide init` keeps both.
- **A run without these options never opens the port more.** It uses the
  record. Only `--ssh-public` opens port 22 to everyone, and it deletes the
  record.
- New options replace the full record and its rules. The run closes a network
  or an interface that the options do not name, and removes a `ufw limit` rule
  on the port. If another rule still accepts SSH, the step fails.

These options do not change ports 80 and 443, which stay open to everyone. In
a tailnet-only installation, `setup --tailnet-only` closes them on every
interface except tailscale0, see
[setup.md](setup.md#a-tailnet-only-installation---tailnet-only).

**ufw does not filter tailscale0.** Tailscale's own chain, `ts-input`, runs
before the rules of ufw and accepts every packet from tailscale0. A ufw rule on
tailscale0 closes a port on the other interfaces only. On the tailnet, its
policy is the only filter, for port 22 and for each other port.

### Nothing closes the path it came in by

`setup` and `upgrade` refuse to restrict port 22 if this closes the path of
their own connection. They read `$SSH_CONNECTION` and the interface of the local
address. For example, `--ssh-interface tailscale0` stops at the firewall step if
you connect to the public address:

```text
setup stopped at firewall: public ssh stays open: this connection comes from 198.51.100.2 on eth0, which ssh on tailscale0 only would refuse
```

At that point, nothing has changed. To continue:

1. Put the tailnet name of the machine in the `server` of the configuration.
2. Run the command again.

The run adds the new rules before it deletes the public ones, so its connection
stays open.

### At the provider's firewall

sitesolide never changes the provider's firewall. Change it yourself, in this
order:

1. Narrow ufw first, with `setup` or `upgrade`. They check your path. The
   provider's console does not.
2. Prove that a new login works.
3. In the provider's console, limit the inbound rule for TCP 22 to the networks
   of `--ssh-from`. If you connect over a tailnet, remove the rule: a tailnet
   needs no inbound port.
4. Keep the rules for TCP 80 and 443 open to everyone.

To recover access, open the rule for TCP 22 again in the same console.

## The sshd settings

Setup writes `/etc/ssh/sshd_config.d/00-sitesolide.conf`. sshd keeps the first
value that it reads, and it reads this file before the others of the folder.

| Setting | Effect |
|---|---|
| `PermitRootLogin no`, `AllowUsers <deploy account>` | only the owner's account logs in |
| `PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `AuthenticationMethods publickey` | keys only |
| `MaxAuthTries 5`, `LoginGraceTime 30` | limits on each attempt |
| no X11, agent, TCP or stream forwarding, no tunnel, no user environment | sitesolide does not use them |
| `PubkeyAuthOptions touch-required` | a security key needs a touch for each login |
| `KexAlgorithms`, `Ciphers`, `MACs` | only a post-quantum hybrid key exchange (`mlkem768x25519-sha256`, `sntrup761x25519-sha512`), 256-bit ciphers (AEAD, then AES-CTR) and encrypt-then-MAC |

Your client must be OpenSSH 8.5 or later, or know one of these key exchanges.

Setup checks the file with `sshd -t` before it reloads sshd. It then proves
that a new login works. If there is no proof after two minutes, a timer restores
the previous file. `sitesolide upgrade` brings the same file to a machine that
an earlier release installed, in the component `ssh`. `AllowUsers` then names
the account of the configuration.

`MaxAuthTries 5` counts each key that your agent offers. If the agent has more
than five keys, the login can fail before the correct key. Name the key in
`~/.ssh/config`, with `IdentityFile` and `IdentitiesOnly yes`.

### A security key

A FIDO2 key keeps the private key on the device and needs a touch for each
login.

1. Make the key:

   ```bash
   ssh-keygen -t ed25519-sk -O resident -O verify-required -C "owner security key"
   ```

2. Add the `.pub` file to `~/.ssh/authorized_keys` of the deploy account.
3. To make sshd ask for the PIN too, write `verify-required` before the key on
   its line.
4. Prove that a login works with the security key.
5. Remove the plain key. `touch-required` has no effect on a plain key.

### One connection for a run

`sitesolide upgrade` and the deployment of a component use one SSH connection
for their commands. The first command logs in with your configuration, your
keys and the check of the host key. The connection closes 60 seconds after the
last command.

- You touch a security key once for each run, and again after a pause of more
  than one minute.
- **During those 60 seconds, a process of your account can use the connection
  without the key.** The socket is in a folder of mode 0700,
  `$XDG_RUNTIME_DIR/sitesolide-ssh`, or `~/.cache/sitesolide/ssh` if there is no
  runtime directory. To close the connection now, run
  `ssh -O exit -o ControlPath=<folder>/%C <server>`.
- If the CLI cannot make the folder, or if its path is longer than 45
  characters, each command opens its own connection. This also occurs if the
  shared connection is dead.
- If the network fails during a run, the commands wait until the connection
  stops. The next run opens a new one.

These commands always open their own connection: `sitesolide setup`, the steps
of `upgrade` that change sshd or the firewall, and the commands of the Caddy
lock. The first two prove in this way that a new login works.

## A tailnet

Use a tailnet to close port 22 to the internet. Tailscale gives the machine an
address that only the devices of the tailnet reach, over WireGuard, with no
inbound port. OpenSSH still checks your key. **sitesolide never turns on
Tailscale SSH**, which would let the policy of the tailnet decide who logs in.
Setup checks on each run that it is off.

### Before setup: the tailnet's settings

In the admin console of the tailnet:

1. **Make a tag for servers.** In the policy file, add
   `"tagOwners": { "tag:server": ["autogroup:admin"] }`. The key of a tagged
   device does not expire, so the machine stays in the tailnet.
2. **Let your devices reach the machine, and not the opposite.** Grants go one
   way. Grant `tag:server` nothing towards your devices: a compromised server
   then cannot reach them.

   ```json
   "grants": [
     { "src": ["autogroup:member"], "dst": ["tag:server"], "ip": ["tcp:22"] }
   ]
   ```

   Remove the default grant, which lets each device reach all the others. Add
   `tcp:443` if the sites or the dashboard answer on the tailnet. Assert the
   ports in the `tests` of the policy: on tailscale0 this policy is the
   firewall, see
   [setup.md](setup.md#on-tailscale0-the-tailnets-policy-is-the-firewall).
3. **Turn on Tailnet Lock**, in *Settings*. Your own devices then sign each new
   device, so a person who controls the Tailscale account cannot add one. After
   the machine joins, sign its node from a signing device, with
   `tailscale lock sign <node key>`.
4. **Make an auth key**, in *Settings*, *Keys*: one use, pre-approved, tagged
   `tag:server`, valid for one hour. Keep it in your password manager, or in
   the environment of the one command that uses it.

### Setup with `--tailscale`

```bash
TS_AUTHKEY=... sitesolide setup root@203.0.113.10 --zone <your zone> --email <you> --tailscale
op read "op://<vault>/<item>/credential" | sitesolide setup root@203.0.113.10 --zone <your zone> --email <you> --tailscale --tailscale-key-stdin
```

Setup reads the key from `TS_AUTHKEY` or from standard input, never from an
argument, which `ps` would show. The key goes to the machine on the standard
input of SSH. Setup writes it to a file in `/run` that only root can read, and
deletes the file after `tailscale up`. It never prints the key, and an error
message shows `[key]` in its place. Setup needs the key only while the machine
is not in a tailnet.

This step runs after the hardening and before Caddy. It:

- adds Tailscale's apt repository, after a check of the fingerprint of its
  signing key, and installs `tailscale`;
- joins the tailnet with `tag:server`, or with the tag of `--tailscale-tag`,
  and records the tag as `tailscale` in the configuration;
- sets `--ssh=false`, `--accept-dns=false` and `--accept-routes=false`, so the
  machine keeps its own resolver and routes;
- adds Tailscale's repository to the automatic security updates, in
  `/etc/apt/apt.conf.d/52sitesolide-tailscale`.

### A machine already in service

Setup changes only a machine that it installs. For a machine in service, use
`upgrade`, with the same three options:

```bash
TS_AUTHKEY=... sitesolide upgrade --tailscale
```

The CLI records the tag. Each later `upgrade` checks that the machine is still
in the tailnet with this tag, and that Tailscale SSH is off. With Tailnet Lock,
the machine has no connectivity until you sign its node. To get the command,
run `ssh deploy@<machine> sudo tailscale lock status`.

### Closing port 22 to the internet

The tailnet does not close port 22. Close it in a second run, over the tailnet:

1. Change the server of the configuration, prove a login, and close the port in
   ufw:

   ```bash
   sitesolide init --server deploy@<machine's tailnet name> --zone <your zone> --email <you>
   ssh deploy@<machine's tailnet name> true
   sitesolide upgrade --ssh-interface tailscale0
   ```

   Use `upgrade`, not `setup`. The record of `setup` names the public address,
   so `setup` with the tailnet name only reads.
2. In the provider's console, remove the inbound rule for TCP 22.
3. From a network outside the tailnet, run `nc -vz -w 5 203.0.113.10 22`. It
   must time out.

### The dashboard on the tailnet alone

The dashboard gives access to the secrets of the projects, and each deployment
goes through it. By default, the internet can reach its sign-in page. After the
machine joins a tailnet, you can limit the dashboard to the tailnet:

1. **Let your devices reach port 443 of the machine**, in the policy of the
   tailnet: `"ip": ["tcp:22", "tcp:443"]`.
2. **Point the name of the dashboard at the tailnet address of the machine.**
   Make one record in the zone, DNS only and not proxied, with no AAAA record.
   To get the address, run `ssh deploy@<machine's tailnet name> tailscale ip -4`.

   ```text
   dashboard.<your zone>  A  100.x.y.z
   ```

   The name does not change, so the certificate, the passkeys and the tokens
   stay valid.
3. **Close it**:

   ```bash
   sitesolide upgrade --dashboard-tailnet
   ```

The run changes nothing until the machine itself resolves the name to its
tailnet address. It then writes `/etc/caddy/locks/00-dashboard-tailnet.caddy`
and reloads Caddy. This file cuts each request for the dashboard that does not
come from a tailnet address or from the machine itself. The run proves that the
dashboard answers by its name and on the loopback, and not on the public
address. If a proof fails, the run restores the previous state.

**This closes the dashboard to the internet, not to the projects.** A project
on the machine can still reach the sign-in page of the dashboard on the
loopback.

The file is the only record. A later `upgrade` from any workstation keeps the
dashboard closed. To open it again, run `sitesolide upgrade --dashboard-public`.
Then point the name at the public address, or delete its record so that the
wildcard of the zone answers.

After this change, each client of the dashboard must be in the tailnet: your
browser, `sitesolide login`, and each deployment by an agent or a colleague.
The sites, the portal and the preview codes stay open on ports 80 and 443.

A tailnet-only installation, `setup --tailnet-only`, does not need these steps.
Its names already give the tailnet address, ufw closes 80 and 443 on the other
interfaces, and the policy of the tailnet decides on tailscale0.

## The host key

`ssh` accepts an unknown host key at the first connection and refuses a changed
key after that. Check the first one:

1. In the provider's console, open a terminal on the machine. Run
   `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` to print the fingerprint.
2. Give it to setup with `sitesolide setup --host-key SHA256:...`. Before the
   first login, setup reads the keys of the machine. It refuses if none has this
   fingerprint. If one has it, setup writes only that key to
   `~/.ssh/known_hosts`.
3. If `~/.ssh/known_hosts` already has another key for this host, setup refuses
   before any login. Check the fingerprint in the console again. If it is
   correct, run `ssh-keygen -R <host>` and then the same command.

A tailnet name is a new host for `ssh`. The first login over the tailnet records
the same key under the new name. Run `ssh-keygen -lF <name>` to check that the
fingerprint is the same.

## The way back in

A change on this page can lock you out if the remaining path fails: the tailnet
is down, its account is suspended, or you lose the device that holds the key.
These ways need no SSH. Try them in this order:

1. **The provider's firewall**, if port 22 is closed there and open in ufw. In
   the provider's console, add a rule for TCP 22 from `0.0.0.0/0` and `::/0`.
   You can also use the CLI of the provider, for example Hetzner's:

   ```bash
   hcloud firewall add-rule <firewall> --direction in --protocol tcp --port 22 --source-ips 0.0.0.0/0 --source-ips ::/0
   ```

2. **The provider's console**, a terminal on the machine, for ufw or sshd. The
   console needs a password, and setup gives none to any account. Set one for
   root before you need it, and keep it in your password manager. sshd still
   refuses root and passwords.

   ```bash
   ssh deploy@<machine> sudo passwd root
   ```

   Then, in the console, as root:

   - To open port 22 in ufw, run `ufw allow 22/tcp`.
   - To remove the sshd settings, run
     `rm /etc/ssh/sshd_config.d/00-sitesolide.conf && systemctl reload ssh`.
   - To open the dashboard to everyone, run
     `rm /etc/caddy/locks/00-dashboard-tailnet.caddy && systemctl reload caddy`.

   After you recover access, run `sitesolide upgrade --ssh-public`, so that the
   configuration agrees. If you opened the dashboard, run
   `sitesolide upgrade --dashboard-public` too.
3. **The rescue system** of the provider, if the console does not help. The
   machine starts another system, which you reach with an SSH key that you give
   then. Mount the disk and edit the files. The sites are down during this time.

   ```bash
   hcloud server enable-rescue <name> --ssh-key <key name>
   hcloud server reboot <name>
   ```

Try the first two ways before you close a port, while SSH still works, see
[upgrading.md](upgrading.md#ssh-closes-to-the-internet).
