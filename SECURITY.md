# Security

## Reporting a vulnerability

**Privately, through GitHub**: the repository's *Security* tab, *Report a
vulnerability*, or directly
<https://github.com/cthiriet/sitesolide/security/advisories/new>. The report
reaches the maintainer alone, and the fix is discussed in the same private
advisory.

Please do not open a public issue, a pull request or a discussion for a
vulnerability: on a platform that serves every project from one machine, a
hole made public before its fix is open on every installation at once.

A useful report says:

- the version, from `sitesolide --version`, or the commit;
- the component: the CLI, `setup`, a generated unit or Caddy block, the
  portal, the dashboard, the steward, the gatekeeper, the installer, the
  shared service, the egress proxy, the backups, the monitor;
- who the attacker is, in the terms of
  [docs/concepts.md](docs/concepts.md#who-may-touch-what): a visitor, a
  guest with password access, a token, a project's own code, a component
  already compromised;
- what they reach that the table says they should not, and the steps to get
  there.

One person maintains this project. A report is answered as soon as it is
read; a fix ships as a new release, with what the upgrade leaves by hand in
[docs/upgrading.md](docs/upgrading.md), and the advisory is published once
that release is out, crediting the reporter unless they ask otherwise.

## Supported versions

The latest release. Fixes are not backported: an installation upgrades to the
release that carries the fix, see [docs/upgrading.md](docs/upgrading.md).

## Scope

The threat model is [Who may touch what](docs/concepts.md#who-may-touch-what):
each component has one job, and anything that lets one do more is in scope.
In particular:

- a project's service reading another project's files or secrets, reaching
  another project's service over the loopback, or listening on a port
  reserved to Caddy, the portal or the egress proxy;
- getting past the portal, a preview lock or a site's general access, or
  forging the `X-Sitesolide-Role` or `X-Sitesolide-Agent` header a
  restricted site trusts, or an agent key reaching the site behind the portal;
- a guest, a token or an agent doing more than it was given: a password
  access or an agent key opening another site or the dashboard, reading a secret's value
  back as anyone but the owner in the unlocked dashboard, a token or the
  build included, a token giving anyone access or reaching a project it was
  not granted;
- a compromised component, the dashboard, the portal, a project, reaching
  further than its section of the threat model says;
- a project reaching a host its manifest does not list, see
  [egress/README.md](egress/README.md#threat-model);
- a backup copy, extraction or restore touching another project's data or
  root's;
- signing in to the dashboard or unlocking it as the owner without a
  passkey once one is registered, with an assertion made for another origin
  than the dashboard's or the portal's, or registering a passkey without
  the owner's unlock or root's link;
- `setup` or `deploy` leaving the machine weaker than the documentation says.

The sections that go further: the dashboard's
[threat model of access](dashboard/README.md#threat-model), the portal's
[What the portal does not protect](portal/README.md#what-the-portal-does-not-protect),
and the egress proxy's.

## What is known, and not a vulnerability

These are limits of the design, stated so that nobody spends a weekend
proving them:

- **One kernel.** Every project runs on the same kernel, confined by a system
  account and systemd's directives, with no container and no user namespace.
  Its system calls are filtered to systemd's `@system-service` set, which
  narrows the kernel it reaches without closing it: files, sockets, processes
  and memory remain. A kernel exploit through what is left, or an escape from
  systemd's confinement, gets root on the machine and every project on it.
- **The owner's SSH account has passwordless sudo, for every command.**
  Whoever holds its key holds the machine; that is what "only the owner
  holds SSH" means. It is not narrowed to a list of commands because the CLI
  works by sending a script on standard input to `sudo -n sh -s`, for setup's
  and upgrade's checks and runs alike: a rule allowing `sh` is a rule
  allowing everything, and a fixed list of wrapper scripts would have to be
  upgraded before every upgrade that changes them, by the very sudo it
  restricts. A password for sudo would be typed over SSH on every run, or
  stored on the workstation beside the key, and would stop nobody who holds
  the key and waits for the next run. What protects the machine is therefore
  the key and the path to port 22: keys only, the deploy account alone in
  `AllowUsers`, a security key where the owner uses one, and port 22 closed
  to the internet behind a tailnet where the owner chooses to, see
  [docs/ssh.md](docs/ssh.md). The residual risk: a stolen workstation key,
  unlocked agent included, is root on the machine for as long as port 22
  reaches it.
- **Post-quantum: the key exchanges are, the signatures are not yet.** What
  is recorded today and decrypted later is closed: Caddy serves TLS 1.3 alone
  and the hybrid X25519MLKEM768 (RFC 10024), which every current browser,
  curl with OpenSSL 3.5 and Bun speak, and sshd accepts a hybrid key exchange
  alone, ML-KEM or NTRU Prime beside X25519. The platform's own components,
  the dashboard, its API and the portal, take the hybrid alone: a client
  without it is refused, an iPhone from before iOS 26, or a curl built on
  LibreSSL as macOS's own, where `deploy.sh` needs another curl or the CLI.
  The sites take the hybrid first, then X25519 for a client without it, the
  link-preview crawlers (X, Slack, LinkedIn) among them, which a hybrid
  alone left with no card for any shared link. A client that knows the
  hybrid still gets it: the server picks the first curve of its list the
  client offers, and TLS 1.3 signs the negotiation, so nobody in the middle
  pushes it down. The residual risk: a site's traffic with a client that
  knows no hybrid can be recorded and decrypted later, where before that
  client had no connection at all. What rests on a secret alone is
  untouched by a quantum computer at these sizes: the backups (AES-256),
  the passwords (Argon2id), the tokens and cookies (SHA-256). What
  authenticates is still classical, because nothing public issues or reads
  anything else: the certificates (ECDSA, Let's Encrypt), the passkeys (ES256,
  EdDSA), the SSH host and user keys (Ed25519), the release's attestation and
  apt's signatures. Tailscale's WireGuard is classical too, exchange included,
  and what crosses a tailnet here is TLS or SSH, hybrid inside it. Forging a
  signature takes the break at the time of the attack, not a recording, which
  is why the exchange came first. That break is no longer a quantum computer
  alone: the advisories of December 2026 speak of weaknesses found in the
  mathematics of some cryptography in use, which the NIST post-quantum
  standards do not share, so the signatures are the open part and not a
  distant one. Each moves when its issuer does: ML-DSA or Merkle Tree
  Certificates at the authority, a post-quantum key type in OpenSSH and in
  WebAuthn.
- **Port 22 is open to the internet by default**, keys only, behind
  fail2ban. `--ssh-from` and `--ssh-interface tailscale0` narrow it in ufw,
  and the owner narrows a provider's firewall in its console; nothing narrows
  it without being asked.
- **A tailnet is trusted to deliver packets, not to authenticate.** With
  `--tailscale`, OpenSSH still checks the key, and Tailscale SSH stays off;
  whoever controls the Tailscale account can add a device to the tailnet,
  which Tailnet Lock prevents, and still needs the key to log in.
- **On tailscale0, the tailnet's policy is the firewall, not ufw.**
  Tailscale's chain `ts-input` runs before ufw's and accepts every packet
  arriving on tailscale0: the rules on tailscale0 that `--ssh-interface` and
  `--tailnet-only` lay close the ports on every other interface and filter
  nothing on the tailnet. Every port the machine listens on, on all its
  addresses or the tailnet's, reaches whatever device the policy lets reach it, so
  the policy names the ports, `tcp:22` and `tcp:443`, and its `tests` assert
  it, see [docs/setup.md](docs/setup.md#on-tailscale0-the-tailnets-policy-is-the-firewall).
  Setup turns off systemd-resolved's LLMNR, which listens on every
  interface by default.
- **`--tailnet-only` hides the sites, not their names.** The records of a
  tailnet-only installation are public and point at its tailnet addresses,
  and ufw closes 80 and 443 on every interface but tailscale0: what the
  tailnet's policy lets reach the machine reaches every site, the portal and
  the dashboard, each still behind its own sign-in. The mode lives on the
  machine as well as in the workstation's configuration, and a configuration
  that lacks it is refused rather than allowed to make the machine public. The certificates go on being published
  in Certificate Transparency logs, a wildcard alone, see
  [docs/setup.md](docs/setup.md#a-tailnet-only-installation---tailnet-only).
- **A preview code is 50 bits, and nothing limits the attempts.** Ten
  characters, out of reach of a script that guesses without being counted;
  a site locked with an earlier six-character code, about 30 bits, keeps it
  until its owner draws a *New code*. It keeps a passing visitor out,
  not an adversary, see
  [api/src/locks.ts](api/src/locks.ts); use Restricted for anything that
  deserves authentication.
- **The services of one project trust each other.** They run as the same
  account and receive the same secrets, variables and files, and each can
  read the other's environment and copy of the files through `/proc`: no
  secret is scoped to one service. Between projects, those reads are
  denied.
- **A project can slow its neighbours.** Workers and scheduled services yield
  the processor to the sites, but a server has no CPU cap unless its manifest
  sets `cpu`.
- **A project sends what it likes to the hosts its manifest lists.** The list
  is the boundary.
- **Root's passkey link is the owner's credential for fifteen minutes.**
  Whoever reads it from the terminal before it is used registers a passkey
  and signs in as the owner; root over SSH already holds the machine.
- **A compromised dashboard sees the passwords typed into it, never their
  hash.** The owner's argon2id hash stays in root's file, which the steward
  alone reads: the dashboard's process, the one that faces the internet, is
  told whether a password is configured and a SHA-256 of the hash's text,
  by which it notices a password change, and holds nothing to crack
  offline. That digest gives no test of a guessed password: the salt a
  guess is checked with is inside what it hides. What a dashboard taken
  over does see is every password typed while it is, at sign-in, unlock
  and *Change password*, as it carries them to the steward; a passkey
  leaves it nothing to carry. Releases up to 0.20 kept the hash in that
  process's environment: after a compromise of one of them, change the
  password.
- **A compromised dashboard turns any passkey prompt the owner answers into
  an unlock.** What an authenticator signs names the challenge, the origin
  and the relying party, not what the challenge was issued for: the steward
  binds a challenge to sign-in or to unlock by its id, and the dashboard is
  what asks for it and shows it to the browser. A dashboard taken over
  therefore asks the steward for an unlock's challenge and presents it at
  the owner's next sign-in: the exposure is every passkey ceremony the owner
  completes on it, a plain sign-in included, not the unlock alone. With that
  unlock it reads every secret and registers a passkey of its own. The
  unlock and the passkey are in the steward's journal, the passkey on the
  *Server* page; root removes it with `sitesolide passkey remove`.
- **What sitesolide trusts**: Cloudflare and its DNS
  token, the cloud provider and its console, the bucket's provider for
  availability (not for confidentiality: restic encrypts on the machine).
  Whoever controls one of them is not stopped here.
- **What `setup` downloads**, as root, over HTTPS: Bun's release zip, at the
  version `bin/cli/pins.ts` pins and refused unless its SHA-256 is the
  pinned one; Caddy's apt repository, its key refused unless it is the one
  `bin/cli/pins.ts` pins by fingerprint; and the
  sources of Caddy, its Cloudflare module, xcaddy and Go's toolchain, at the
  versions `infra/caddy/build.sh` pins, each checked against Go's checksum
  database before Caddy is built on the machine. sitesolide's own releases are
  built by a job whose token only reads, and published by another that runs
  no code of the repository nor of npm, never overwriting a release's files;
  each file carries a provenance attestation, signed through Sigstore, which
  `install.sh` checks with `gh attestation verify` when gh is signed in, and
  otherwise checks against the release's own checksums alone. With
  `--tailscale`, setup adds Tailscale's apt repository, its key refused
  unless it is the one Tailscale publishes by fingerprint.

A vulnerability in Bun, Caddy, systemd, restic or Debian belongs to their
maintainers. How sitesolide configures them belongs here.
