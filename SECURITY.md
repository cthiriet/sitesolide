# Security

## Reporting a vulnerability

**Report it privately, through GitHub.** Open the repository's *Security* tab
and use *Report a vulnerability*, or go to
<https://github.com/cthiriet/sitesolide/security/advisories/new>. Only the
maintainer receives the report. The private advisory is also the place to
discuss the fix.

Do not open a public issue, a pull request or a discussion for a
vulnerability. One machine serves all the projects of an installation. A hole
that is public before its fix exposes every installation.

In the report, give:

- the version, from `sitesolide --version`, or the commit;
- the component: the CLI, `setup`, a generated unit or Caddy block, the
  portal, the dashboard, the steward, the gatekeeper, the installer, the
  shared service, the egress proxy, the backups or the monitor;
- the attacker, in the terms of
  [docs/concepts.md](docs/concepts.md#who-may-touch-what): a visitor, a guest
  with password access, a token, a project's own code, or a component that is
  already compromised;
- what the attacker reaches that the table does not allow, and the steps.

One person maintains this project and answers each report after reading it.
The fix ships in a new release. [docs/upgrading.md](docs/upgrading.md) gives
the manual steps of the upgrade. The advisory is published after the release
and credits the reporter, unless the reporter refuses.

## Supported versions

Only the latest release is supported. Fixes are not backported. To get a fix,
upgrade the installation: see [docs/upgrading.md](docs/upgrading.md).

## Scope

The threat model is [Who may touch what](docs/concepts.md#who-may-touch-what).
Each component has one job. A way to make a component do more is in scope, in
particular:

- a project's service that reads the files or the secrets of another project,
  reaches the service of another project over the loopback, or listens on a
  port reserved to Caddy, the portal or the egress proxy;
- a way past the portal, a preview code or a site's general access;
- a forged `X-Sitesolide-Role` or `X-Sitesolide-Agent` header that a
  restricted site receives, or an agent key that reaches the site behind a
  block of the current generation;
- a guest, a token or an agent that does more than its permissions: a password
  access or an agent key that opens another site or the dashboard, a token
  that gives access to a person or reaches a project outside its scope;
- a secret's value that a token, the build or a command over SSH reads back;
  only the owner may do this, in the unlocked dashboard;
- a compromised component that reaches further than its section of the threat
  model;
- a project that reaches a host its manifest does not list, see
  [egress/README.md](egress/README.md#threat-model);
- a backup copy, an extraction or a restore that touches the data of another
  project or of root;
- a sign-in to the dashboard, or an unlock, without a passkey after one is
  registered, or with an assertion made for an origin other than the
  dashboard's or the portal's;
- a passkey registered without the owner's unlock or root's link;
- a machine that `setup` or `deploy` leaves weaker than the documentation
  says.

For more detail, read the dashboard's
[threat model of access](dashboard/README.md#threat-model), the portal's
[What the portal does not protect](portal/README.md#what-the-portal-does-not-protect)
and the egress proxy's [threat model](egress/README.md#threat-model).

## What is known, and not a vulnerability

These are known limits of the design. Do not report them as vulnerabilities.

### The machine

- **All projects share one kernel.** A system account and systemd's directives
  confine each project. There is no container and no user namespace. A filter
  allows only the system calls of systemd's `@system-service` set, which
  includes files, sockets, processes and memory. A kernel exploit through these
  calls, or an escape from systemd's confinement, gives root on the machine and
  access to every project.
- **The owner's SSH account has sudo without a password, for every command.**
  A person who holds its key controls the machine. The CLI sends scripts to a
  root shell, so a list of allowed commands would not limit this account.
  Protect the key and port 22, see [docs/ssh.md](docs/ssh.md). sshd accepts
  keys only, for this account only. You can use a security key and close port
  22 to the internet. The residual risk: a stolen key, or an unlocked agent on
  the workstation, gives root for as long as the attacker can reach port 22.
- **Port 22 is open to the internet by default**, for keys only, behind
  fail2ban. To narrow it in ufw, use `--ssh-from` or
  `--ssh-interface tailscale0`. To narrow the provider's firewall, use the
  provider's console. sitesolide does not narrow either one unless you ask.
- **The services of one project trust each other.** They use the same account
  and receive the same variables and files. Each one can read the environment
  and the files of the others through `/proc`. You cannot limit a secret to one
  service. Between projects, these reads are denied.
- **A project can slow its neighbours.** Workers and scheduled services give
  priority to the sites. A server has no CPU limit unless its manifest sets
  `cpu`.
- **A project can send any data to the hosts that its manifest lists.** The
  list is the boundary.

### Cryptography

- **The key exchanges are post-quantum, except for some clients of the
  sites.** Caddy accepts TLS 1.3 only.
  - The dashboard, its API and the portal accept only the hybrid exchange
    X25519MLKEM768. They refuse a client without it, for example an iPhone
    before iOS 26 or a curl built on LibreSSL, such as macOS's own. On such a
    machine, `deploy.sh` needs another curl, or you can use the CLI.
  - The sites prefer the same hybrid exchange, but also accept X25519. The
    crawlers that make link previews need it. The residual risk: an attacker
    can record the traffic between a site and a client without the hybrid, and
    decrypt it later with a quantum computer. TLS 1.3 signs the negotiation, so
    an attacker cannot force a client that has the hybrid down to X25519.
  - sshd accepts only a hybrid key exchange, ML-KEM or NTRU Prime with X25519.
- **The signatures are not post-quantum.** An attacker can forge them with a
  quantum computer, or with a new weakness in their mathematics. The attacker
  must do so at the time of the attack: a recording is not sufficient.
  These are classical: the certificates (ECDSA), the passkeys (ES256, EdDSA or
  RS256), the SSH host and user keys, the release attestations and the
  signatures of apt. Tailscale's WireGuard is classical too, key exchange
  included. The TLS and SSH connections inside a tailnet have the protection
  described above.
- **The symmetric and hash algorithms are**: AES-256 for the backups, Argon2id
  for the passwords of the dashboard and the portal, SHA-256 for the stored
  tokens, guest passwords and agent keys, and HMAC-SHA256 for the portal's
  cookies.

### The tailnet

- **The tailnet carries packets. It does not authenticate the owner.** With
  `--tailscale`, OpenSSH still checks the key, and Tailscale SSH stays off. A
  person who controls the Tailscale account can add a device to the tailnet,
  unless you use Tailnet Lock. That device still needs the key to log in.
- **On tailscale0, the policy of the tailnet is the firewall, not ufw.**
  Tailscale's chain `ts-input` runs before the rules of ufw and accepts every
  packet from tailscale0. `--ssh-interface` and `--tailnet-only` close the
  ports on the other interfaces only. The policy decides which devices reach
  each port that listens on all addresses or on the tailnet's address. Name
  `tcp:22` and `tcp:443` in the policy, and assert them in its `tests`, see
  [docs/setup.md](docs/setup.md#on-tailscale0-the-tailnets-policy-is-the-firewall).
  Setup turns off LLMNR in systemd-resolved, which otherwise listens on every
  interface.
- **`--tailnet-only` hides the sites, not their names.** The DNS records are
  public and give the addresses of the tailnet. Certificate Transparency logs
  show the wildcard certificate, but not the names of the sites. ufw closes 80
  and 443 on every interface except tailscale0. A device that the policy lets
  in reaches every site, the portal and the dashboard, each behind its own
  sign-in. The machine records this mode. If the configuration of a workstation
  does not agree, the CLI refuses to continue, and the machine does not become
  public. See
  [docs/setup.md](docs/setup.md#a-tailnet-only-installation---tailnet-only).

### Access

- **A preview code has 50 bits, and nothing limits the attempts.** It has ten
  characters. An old code of six characters has about 30 bits and stays valid
  until its owner uses *New code*. A code stops a casual visitor, not an
  attacker. Use *Restricted* for a site that needs authentication, see
  [api/src/locks.ts](api/src/locks.ts).
- **Root's passkey link is valid for 15 minutes, once.** A person who reads it
  from the terminal before its use can register a passkey and sign in as the
  owner. Root over SSH already controls the machine.
- **A compromised dashboard sees the passwords typed into it.** It sees each
  password at sign-in, at unlock and in *Change password*. While no passkey is
  registered, it can use such a password to unlock and to change a password. A
  passkey gives it no password. It cannot read the hash of the owner's
  password: only the steward reads that file, which belongs to root. The
  dashboard gets only a SHA-256 of the text of the hash. This digest cannot test
  a guessed password, because the salt is not known. Releases up to 0.20 kept
  the hash in the environment of the dashboard. After a compromise of one of
  those, change the password.
- **A compromised dashboard can turn any passkey prompt into an unlock.** The
  signature of a passkey does not name the purpose of the challenge. The
  dashboard asks the steward for the challenge and shows it to the browser. It
  can thus ask for an unlock when the owner only signs in. With that unlock, it
  can read every secret that the dashboard can show, and register its own
  passkey. The steward's journal records the unlock and the passkey, and the
  *Server* page lists the passkey. To remove it, use
  `sitesolide passkey remove <id>` over SSH.

### Third parties and downloads

- **sitesolide trusts** Cloudflare and its DNS token, the cloud provider and its
  console, and the provider of the bucket for availability. The bucket's
  provider cannot read the backups, because restic encrypts them on the
  machine. sitesolide does not stop a person who controls one of these parties.
- **`setup` downloads this software**, over HTTPS:
  - Bun, at the release that `bin/cli/pins.ts` pins, checked against its pinned
    SHA-256;
  - restic, at the release that `infra/backup/restic-release.sh` pins. The
    workstation downloads it and checks the archive and the binary against
    their pinned SHA-256 before it sends them to the machine;
  - Caddy's apt repository, and Tailscale's with `--tailscale`. Setup refuses a
    signing key whose fingerprint is not the expected one;
  - the sources of Caddy, its Cloudflare module and xcaddy, and the Go
    toolchain, at the versions that `infra/caddy/build.sh` pins. The machine
    builds Caddy. Debian's `golang-go` starts the build and checks each
    download against Go's checksum database.
- **sitesolide's own releases** come from two jobs. One job builds them with a
  token that can only read. The other publishes them, and runs no code of the
  repository or of npm. It never overwrites the files of a release. Each file
  has a provenance attestation, signed through Sigstore. `install.sh` checks it
  with `gh attestation verify` if gh is signed in. If not, it checks only the
  checksums of the release itself.

Report a vulnerability in Bun, Caddy, systemd, restic or Debian to its
maintainers. Report a fault in the way sitesolide configures them here.
