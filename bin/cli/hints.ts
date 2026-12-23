/**
 * What to do next, for every refusal the CLI can print: the `hint` of an
 * `error` event under `--json`.
 *
 * The messages already say what went wrong, and their details often say what
 * to do, in prose written for a person who knows the machine. An agent needs
 * the one action it can take, and needs to know the actions it must not take:
 * re-running with `--force`, touching the server by hand, guessing a secret.
 * Each hint says both when both matter.
 *
 * Kept in one table, read by the output layer, rather than written at each of
 * the fifty call sites of `die`: the refusals stay worded where they are, and
 * the human output does not change. `bin/tests/cli-hints.test.ts` reads every
 * literal `die(` of bin/sitesolide.ts and fails on one this table does not
 * cover, so a new refusal cannot ship without its hint.
 *
 * The order matters: the first pattern that matches wins, so the narrower ones
 * come first.
 *
 * Pure: returns text.
 */
import { FIRST_BLOCK, servicePortsProse } from "./manifest";

/** The first block of the services' ports, where a port works on every machine. */
const FIRST_BLOCK_PROSE = `${FIRST_BLOCK.first} to ${FIRST_BLOCK.last}`;

/** A read over SSH that failed, whatever it was reading. */
const READ_FAILED =
  "a read over SSH failed, nothing was changed: run the same command again; if it fails twice, check that `ssh <server> true` connects without a prompt (load the key with ssh-add)";

/** A build secret in neither the environment nor the workstation's file. */
const BUILD_SECRET_MISSING =
  "a value the build needs, named under secrets.build, is in neither your environment nor the workstation's file the details name: ask the user to export it, or to add it to that file; nothing was sent; never put its value in the repository, sitesolide.json or a command line, and never a value read from the conversation";

/** The workstation's file of build secrets, malformed. */
const BUILD_SECRETS_UNREADABLE =
  "the user fixes the line the message names in that file, one KEY=value per line; never read, print or rewrite the file yourself: it holds credentials; nothing was sent";

/** A store folder that is a link or no folder. */
const STORE_REFUSED =
  "a folder of the project's store on the machine is a link or a file: tell the owner of the machine, who looks at the path named; never move, delete or replace it yourself; nothing was installed";

/** A unit that exited 243. */
const CREDENTIALS_FAILED =
  "the project's store has no files folder, or its files are too large for systemd: run `sitesolide refresh <slug>` (the owner's), which lays the folder again; if it persists, remove a large file with `sitesolide secrets remove-file NAME`; never create anything on the machine by hand";

/** Someone else holds the lock shared with the dashboard's gatekeeper. */
const LOCK_BUSY = "someone else is changing Caddy right now: wait a minute, then run the same command again";

export const HINTS: ReadonlyArray<readonly [RegExp, string]> = [
  // --- restore, bin/cli/restore.ts
  [/^usage: sitesolide restore/, "run sitesolide restore --dry-run first: it needs no machine and changes nothing; then the owner gives the new machine as user@host"],
  [/^the bucket's settings are (missing|not valid)|^nothing was typed$/, "the owner types them at a terminal, or exports the variables `details` names from their password manager: never ask for a key or the passphrase in a conversation, never put one on a command line"],
  [/^the passphrase does not open these backups/, "the owner looks for the passphrase in their password manager: nothing else opens the backups, and nobody can reset it"],
  [/^the bucket (holds no backups at this address|could not be read)/, "check the endpoint, the bucket, the region and the prefix with the owner, and that the key may read; nothing was changed"],
  [/^a restore is confirmed at a terminal/, "show the owner the plan of --dry-run: they decide, and run it themselves, or say to add --yes; it moves the zone's DNS records to the new machine"],
  [/^the restore stopped on the server: /, "read the message: it says what to do, and what was left as it was; never delete anything on the server to get past it"],
  [/project\(s\) could not be put back$/, "read each reason in `details` and the project's logs on the server, then run the same command again: it tries those alone"],
  // --- setup: first, since a step's failure may quote a message of the
  // patterns below, a domain that does not resolve for one
  [/^the former names of .* differ on the server: /, "run `sitesolide deploy` in the project's folder first, which writes the server's former names into sitesolide.json, commit it, then run the same command again; never edit formerSlugs by hand"],
  [/says "disabled": true, which only the machine writes$/, "remove the disabled field from sitesolide.json, then run the same command again; to turn the project off, the owner runs sitesolide disable or uses the dashboard"],
  [/^acme is not valid: |^setup: --acme is not valid: /, "pass --acme staging for a test installation, or leave it out for production: nothing else is a certificate authority setup knows"],
  [/^usage: sitesolide setup|^setup: .* is not valid: /, "pass the machine as user@host and the options it needs: sitesolide setup root@<address> --zone <dns.zone> --email <address>; docs/setup.md lists them all"],
  [/^the configuration names another (server|zone|account)/, "do not edit, move or delete that configuration: its entry may point at a machine in service; a second installation is an entry of its own, under its own zone, which setup adds, then named with --on <zone> on every command; ask the owner when unsure"],
  [/is the configured server, installed without setup/, "this machine is in service: do not run setup on it, and never remove the configuration to get past this; the steps in `details` are the owner's to run by hand, following docs/upgrading.md"],
  [/^cannot reach .* over SSH/, "check the address and that the machine is up, then that `ssh <user@host> true` connects without a prompt (load the key with ssh-add); a refused connection may be a fail2ban ban, which lapses after 10 minutes: never retry in a loop; then run the same command again"],
  [/^setup stopped at [a-z0-9-]+: the connection to the machine was refused or dropped/, "the machine stopped answering ssh, most likely fail2ban banning this workstation: never retry in a loop; wait 10 minutes for the ban to lapse, or have the owner run `sudo fail2ban-client status sshd` from the provider's console, then run the same command again"],
  [/^cannot read .*: the preflight/, "the machine answered something setup does not recognise: check that `ssh <user@host> true` gives a plain shell, then run the same command again"],
  [/, not Debian 13$/, "create a Debian 13 machine and run setup on it: setup installs nothing else"],
  [/has no sudo without a password$/, "connect as root, or give that account passwordless sudo first; setup never types a password"],
  [/^unsupported architecture/, "create an amd64 or arm64 machine: Caddy and Bun are installed for those"],
  [/free on \/ of .*, setup needs/, "free some disk on the machine, or create one with a larger disk, then run the same command again"],
  [/already serves the zone /, "check --zone: never set up a machine over the zone it already serves; ask the owner"],
  [/IPv4 is private/, "give the machine's public IPv4 as the host, sitesolide setup root@<public address>"],
  [/has no tailnet address: tailscale ip/, "the owner puts the machine in the tailnet first: Tailscale installed, `tailscale up` with a tag, the node signed under Tailnet Lock; then run the same command again; never drop --tailnet-only to get past this, it would publish the machine's other address"],
  [/is a tailnet-only installation, and .* does not say so/, "the configuration lost the mode the machine records: add \"tailnetOnly\": \"true\" to the config.json the message names, then run the same command again; never empty SITESOLIDE_TAILNET_ONLY on the machine to get past this, it makes the machine public, the owner's decision alone"],
  [/no [A-Za-z0-9 ().-]+ credentials$|given is not one: it has characters|refused the credentials given/, "the owner sets the variable `details` names in the environment, or pipes the token to --cloudflare-token-stdin, scoped to the zone alone, since it is laid on the machine; never pass it as an argument nor print it"],
  [/Cloudflare token is not/, "the owner creates a token at dash.cloudflare.com/profile/api-tokens with Zone / Zone / Read and Zone / DNS / Edit on the zone, then runs setup again with it; never print it"],
  [/no Cloudflare zone the token can read/, "check --zone, and that the token covers that zone; then run the same command again"],
  [/^setup stopped at dns: records that point elsewhere/, "do not re-run with --dns-replace on your own: show the records in `details` to the owner, who decides whether they may be replaced"],
  [/^setup stopped at resolution: /, "the records exist but this workstation does not see them yet: wait a few minutes, then run the same command again; it resumes there"],
  [/^setup: the ssh access is not valid/, "give --ssh-from networks without host bits, 203.0.113.0/24, and --ssh-interface an interface name, tailscale0; never --ssh-public unless the owner asks for ssh open to all"],
  [/^the Tailscale auth key .* is not one/, "the owner makes a tagged, pre-approved auth key in the tailnet's admin console and sets TS_AUTHKEY, or pipes it to --tailscale-key-stdin; never pass it as an argument nor print it"],
  [/does not present the host key SHA256:/, "stop: do not connect, do not run ssh-keygen -R; show `details` to the owner, who reads the fingerprint again in the provider's console"],
  [/^known_hosts records another host key for /, "stop: do not connect, do not run ssh-keygen -R yourself; show `details` to the owner, who reads the fingerprint again in the provider's console and decides which key is the machine's"],
  [/^--host-key cannot be checked here/, "install OpenSSH's client tools on this workstation, ssh-keyscan and ssh-keygen, then run the same command again"],
  [/stopped at (firewall|ssh-firewall): public ssh stays open/, "nothing was changed: connect by the path that stays open first, the configuration's server set to the machine's tailnet name or address, then run the same command again; never --ssh-public to get past this"],
  [/^setup stopped at tailscale: no Tailscale auth key/, "the owner sets TS_AUTHKEY, or pipes the key to --tailscale-key-stdin, a tagged and pre-approved key; never pass it as an argument nor print it"],
  [/^setup stopped at tailscale: /, "read `details` and the tailscaled journal (`inspect`); the auth key must be allowed to apply the tag; then run the same command again"],
  [/^setup stopped at ssh: /, "sshd was not left half changed, `details` say how it stands: check that `ssh <deploy user>@<host> sudo -n true` works, then run the same command again; never edit sshd's configuration by hand to get past this"],
  [/^setup stopped at /, "read `details`: they name what failed and the command that shows more; fix that cause, then run the same setup command again, which resumes at that step; never change the machine by hand to get past a check"],

  // --- upgrade: the same machinery as setup, on a machine in service
  [/^usage: sitesolide upgrade/, "run `sitesolide upgrade --dry-run` to see what would change, then `sitesolide upgrade` on the owner's decision; with several installations in the configuration, name the one to upgrade with --on <zone>"],
  [/has no sudo without a password, which upgrade needs$/, "check that the configuration names the account setup made, deploy by default, which has sudo without a password; never type a password for it, and never change sudo's configuration on the machine to get past this"],
  [/^the configured server is not user@host/, "the owner sets the server as user@host with `sitesolide init --server <user@host> --zone <dns.zone> --email <address>`; never guess the account"],
  [/^cannot read what .* has installed/, READ_FAILED],
  [/^nothing of sitesolide is installed on /, "upgrade only brings installed components up to date: check that the configuration names the intended machine, and ask the owner; installing a machine is `sitesolide setup`, on the owner's decision; never point the configuration at another machine to get past this"],
  [/^upgrade stopped at [a-z0-9-]+: the connection to the machine was refused or dropped/, "the machine stopped answering ssh: never retry in a loop; wait 10 minutes for a possible fail2ban ban to lapse, then run `sitesolide upgrade` once"],
  [/^upgrade stopped at [a-z0-9-]+: could not tell whether it is done/, "a read failed, nothing was changed by that component: run `sitesolide upgrade` again; if it fails twice, read `details` and check that `ssh <server> true` connects without a prompt"],
  [/^upgrade stopped at [a-z0-9-]+: .*no longer matches the manifest/, "do not re-run with --force on your own: a file on the server was edited by hand; show the differing lines in `details` to the owner, who decides"],
  [/^upgrade stopped at /, "read `details`: they name the component, the end of what its script printed and the command that shows more; fix that cause, then run `sitesolide upgrade` again, which resumes at that component; never change the machine by hand to get past a check"],

  // --- refresh: a project's units, generated again from the manifest on the server
  [/^usage: sitesolide refresh/, "name one deployed project, `sitesolide refresh <slug>`, or every one with `--all`, and nothing else; `sitesolide refresh --all --dry-run` shows what would be written, changing nothing"],
  [/'s manifest on the server does not read: nothing was changed for it$/, "nothing was changed for that project: the manifest its last deployment left on the server is refused by this release, `details` say why; the owner deploys it again from its folder with `sitesolide deploy`, which writes a current one; never edit the manifest on the server by hand"],
  [/'s units are named like a service of the server that deploy did not write/, "nothing was changed for that project: a unit of its name belongs to something else on the server, `details` say which; tell the owner, and never remove, rename or mask anything on the server to make room"],
  [/ is not deployed on the server$/, "check the slug: `sitesolide status` lists the projects the server carries; refresh only rewrites the units of a project already deployed, which `sitesolide deploy` does from its folder"],
  [/^refresh stopped at [a-z0-9-]+: .* changed on the server during this refresh/, "a deployment or the dashboard changed the project while refresh ran, and nothing was written for it: run the same command again, once"],
  [/^refresh stopped at [a-z0-9-]+: .*try again in a moment/, LOCK_BUSY],
  [/^refresh stopped at [a-z0-9-]+: cannot take the Caddy lock/, "the lock could not be taken, nothing was written for that project: run the same command again; if it fails twice, check that `ssh <server> true` connects without a prompt"],
  [/^refresh stopped at [a-z0-9-]+: (cannot tell whether|cannot read|read refused)/, READ_FAILED],
  [/^refresh stopped at /, "`details` say what was written for the project named, and whether its services run under it now: read `sitesolide logs --json` in that project's folder to see why it failed, and tell the owner, since the port rules or the system-call filter of the new units may refuse something the service does; the projects after it were not touched; never run refresh again in a loop, nor edit a unit on the server by hand"],

  // --- the project folder and its manifest
  [/^no sitesolide\.json in .*: inferred one shown above/, "review the manifest shown in the `inferred` event, then run `sitesolide deploy --yes` to write it and deploy, or `sitesolide detect --write` to write it without deploying"],
  [/already exists on the server, and this folder has no sitesolide\.json/, "pick another name with --slug <name>; never deploy over a project you did not create"],
  [/^nothing deployable recognised in /, "write sitesolide.json by hand (docs/manifest.md), or arrange the folder as `details` describe and run `sitesolide detect` again"],
  [/^no usable slug in the folder name/, "pass one explicitly: --slug <name>, lowercase letters, digits and dashes"],
  [/^sitesolide\.json already exists in /, "the folder already has a manifest: edit it, or delete it first if the inferred one should replace it"],
  [/^sitesolide\.json not found in .*, and none can be inferred/, "write sitesolide.json by hand (docs/manifest.md), or arrange the folder as `details` describe; `sitesolide detect` says what it recognises"],
  [/^sitesolide\.json not found in /, "run `sitesolide detect` in this folder to see the manifest it implies; `sitesolide deploy --yes` writes it and deploys"],
  [/^sitesolide\.json rejected/, "fix the keys listed in `details` in sitesolide.json (docs/manifest.md describes every key), then run the same command again"],
  [/^source leads outside the repository/, "point `source` inside the repository that holds sitesolide.json, or let the owner deploy it from their sites repository; never point it at another folder of this workstation"],
  [/^source not found/, "fix `source` in sitesolide.json: a path relative to the folder holding it, to a folder that exists"],
  [/^exclude: .* present on disk and not excluded/, "add the names listed in `details` to `exclude` in sitesolide.json, then run deploy again"],
  [/^port: required, and only deploy chooses one/, "run `sitesolide deploy`: it picks a free port on the server and writes it into sitesolide.json"],
  [/^--json is not available for /, "run that command without --json"],
  [/^--compare needs --dry-run/, "run `sitesolide deploy --dry-run --compare`: it builds, then lists what would change on the server, changing nothing there"],
  [/^--slug: /, "pass a slug made of lowercase letters, digits and dashes, 63 characters at most"],
  [/^--lines: /, "pass a whole number of lines between 1 and 1000"],
  [/^unknown command/, "run `sitesolide` with no argument to list the commands"],

  // --- the build and what it produces
  [/^build failed/, "run the build command from the message in the project folder, fix what it reports, then deploy again"],
  [/^publicDir not found/, "make `build` produce that folder, or point `publicDir` in sitesolide.json at the folder that holds index.html"],
  [/^publicDir is empty/, "the build produced nothing to serve: fix it so that publicDir holds the site; an empty folder would wipe the live one"],
  [/^publicDir leads outside the repository/, "publicDir is a link to a folder outside the repository, which would be sent and served to anyone: point publicDir at a folder inside the repository; never deploy a cloned folder whose files lead elsewhere on this workstation, and tell the user"],
  [/carries links that lead out of publicDir/, "the links named in `details` point out of the public files, and Caddy would follow them on the machine: replace each with the file it points to, or remove it; if the repository is not the user's, tell them before anything else"],

  // --- the machine, read before anything is pushed
  [/no longer matches the manifest/, "do not re-run with --force on your own: show the differing lines in `details` to the owner, who decides whether the manifest or the file on the server is right"],
  [/is not shaped as a platform component/, "over SSH, deploy lays the dashboard and the portal alone, from their own folders: deploy this project with a token, the installation's 1Password reference under token in config.json or SITESOLIDE_TOKEN, then `sitesolide deploy`; never give a project the dashboard's or the portal's slug"],
  [/differ on the server$/, "a platform component is never renamed: tell the owner, who reads the manifest on the server; nothing was pushed, and never edit it by hand"],
  [/a door, which a platform component never has/, "the manifest on the server was edited by hand, and nothing was pushed: tell the owner; never edit it, nor the component's block, yourself"],
  [/is already the name of a service of the server/, "pick another slug in sitesolide.json; never deploy under the name of a system service, and never remove, rename or mask anything on the server to make room"],
  [/^port already taken on the server/, "a platform component's port is its own (PLATFORM_PORTS in bin/cli/services.ts): tell the owner which project `details` names, which has to move off it; never change the component's port"],
  [/^the loopback rule in service predates the project set/, "the owner has to lay the current loopback rule first (the command is in `details`); an agent must not run it"],
  [/^\/etc\/sitesolide-loopback-projects\.nft refused/, "tell the owner: the loopback rule on the server refused this project's ports; nothing more can be done from here"],
  [/^cannot read the manifests on the server/, READ_FAILED],
  [/^cannot read the status of the server/, READ_FAILED],
  [/^cannot read the system users/, READ_FAILED],
  [/^cannot read the loopback's project set/, READ_FAILED],
  [/^cannot tell whether/, READ_FAILED],
  [/^cannot compare .* with the server/, READ_FAILED],
  [/^read refused by the server/, READ_FAILED],

  // --- the door and the lock, shared with the dashboard
  [/^cannot take the Caddy lock/, "the lock could not be taken, nothing was changed: run the same command again; if it fails twice, check that `ssh <server> true` connects without a prompt"],
  [/try again in a moment/, LOCK_BUSY],
  [/^domain already declared on the server/, "a domain name belongs to one project: take it out of this sitesolide.json, or out of the other project's first, then deploy again"],
  [/is not a workstation lock holder line/, "unset CADDY_LOCK_HELD in this environment, then run the command again"],
  [/changed from the dashboard during this deploy/, "the server changed while deploy ran: run `sitesolide deploy` again"],
  [/was given a code again while it was being removed/, "its general access changed from the dashboard meanwhile, and nothing was removed: run the same `sitesolide remove --confirm <slug>` again, which takes it back to Public first"],
  [/cannot change a site's general access yet/, "the machine predates the code being set through the gatekeeper: the owner runs `sitesolide upgrade`, then this command again; never edit the codes file or the locks on the machine by hand"],
  [/^general access of .* changed from the dashboard/, "run `sitesolide deploy` in the project's folder first, so that sitesolide.json follows the server, then run this command again"],
  [/is closed, and what Caddy serves would not close its domain/, "the owner brings what Caddy serves up to date first, `sitesolide deploy` in this folder for an app or `sitesolide upgrade` for a static site, as the message says, then runs this command again; never switch the domain by hand"],
  [/^the portal is not ready/, "the portal has to be deployed before a site can sit behind it: ask the owner, or remove `portal` from sitesolide.json"],
  [/^interrupted by /, "the run was interrupted between two steps: run the same command again"],

  // --- secrets: never in the repository
  [/^build secrets missing: /, BUILD_SECRET_MISSING],
  [/^the build secrets file does not read: /, BUILD_SECRETS_UNREADABLE],
  [/ is held by .*: sitesolide deploy --adopt takes the name back/, "a token holds this name, and nothing was sent: pick another slug in sitesolide.json, or ask the owner, who alone decides to take the name back with `sitesolide deploy --adopt`; never add --adopt on your own, it drops the token's hold"],
  [/^the store of secrets cannot be laid: /, STORE_REFUSED],
  [/store of secrets cannot be laid, which its units load/, STORE_REFUSED],
  [/^cannot tell whether the store's folders of /, READ_FAILED],
  [/could not load its secret files \(243\/CREDENTIALS\)/, CREDENTIALS_FAILED],
  [/is a static site: no service reads a store/, "a static site keeps no secret on the server: a value its build needs is named under secrets.build in sitesolide.json, and the user exports it, or keeps it in ~/.config/sitesolide/secrets/<slug>.env; never put the value in the repository"],
  [/keeps its password hash in .*\.env, read by (its unit|the steward)/, "the dashboard's and the portal's password is changed with Change password, in the dashboard, by the owner; there is nothing to run here"],
  [/^secrets are managed in the Secrets section/, "the dashboard and the portal keep their password hash in a file of their own: the owner changes it with Change password, in the dashboard at the address in the message; there is nothing to run here"],
  [/^a service is restarted from the dashboard/, "the owner restarts it with Restart service, in the project's Overview on the dashboard at the address in the message; there is nothing to run here, and never a systemctl restart by hand over SSH"],
  [/^usage: sitesolide run/, "pass the command after a double dash: sitesolide run -- <command>"],
  [/^missing from the vault/, "only the owner can put that file in the workstation's vault, at the path in the message; never write a secret yourself"],
  [/^the vault's file does not read: /, "the user fixes the line the message names in that file, one KEY=value per line; never read, print or rewrite the file yourself: it holds credentials"],
  [/^run: .* is not on the PATH/, "name the command as a shell would find it, or by its absolute path, after the double dash"],

  // --- after the push
  [/^install failed/, "read the `output` events just before this error: install runs as the project's account, in the walls `details` describe; run the command in the project folder to reproduce it, move a step that writes outside app/ into build, then deploy again"],
  [/^write refused/, "the server refused a write over SSH: check that the deployment account still has sudo, then run the same command again"],
  [/should answer the portal's 401/, "the site answers anyone although sitesolide.json says Restricted: tell the owner at once, and deploy nothing else until it is fixed"],
  [/answered 404: nothing is served at the site's root/, "make / answer 200: an app without `routes` receives / and must answer it; with `routes`, or for a static site, put an index.html in publicDir (docs/manifest.md, under start); a redirect does not count either; then deploy again"],
  [/unreachable: /, "the deployment is installed but the address did not answer: read `sitesolide logs --json`, then `sitesolide status --json`, and fix the service before deploying again"],
  [/^unexpected response: /, "the service answers with an error after the deployment: read `sitesolide logs --json` to find why, fix the code, then deploy again"],
  [/^a service fell after its restart/, "the new code is in place and a service stopped or was restarted by systemd within seconds: read `sitesolide logs --json` to find why, fix the code or what it needs (a secret, a variable, a service it calls), then deploy again"],
  [/^failed \([0-9]+\): /, "read the `output` events just before this error, they carry the failing command's own message; fix that cause, then run the same command again"],

  // --- domains and removal: the owner's decisions
  [/^no domain declared in the manifest/, "declare the owner's domain first in sitesolide.json: \"domain\": { \"name\": \"example.com\", \"active\": false }"],
  [/does not resolve to /, "point the domain's DNS record at the server, wait for it to propagate, then run this again; --force only on the owner's explicit decision"],
  [/^usage: sitesolide rename/, "run it in the project's folder with the new name, lowercase letters, digits and dashes: sitesolide rename <new-slug>"],
  [/^the new name: /, "pick a name of lowercase letters, digits and dashes that the machine does not keep for itself; nothing was changed"],
  [/already has that name$/, "nothing to rename: the project already answers under that name"],
  [/^removal needs the slug typed back/, "re-run with --confirm <slug>, and only if the owner asked for this project to be removed: what it wrote since the last backup is lost for good"],

  // --- the binary's kit, see bin/cli/kit.ts
  [/^cannot unpack the kit into /, "the binary could not write its scripts into the folder the message names: free some disk space or fix that folder's permissions, or set XDG_CACHE_HOME to a writable folder, then run the same command again"],
  [/^the kit embedded in this binary /, "the binary is damaged: install the release again with install.sh, then run the same command again"],
  [/^this binary carries no kit/, "this binary was compiled without bin/build.ts: install a release with install.sh, or build one with `bun bin/build.ts`"],
  [/^the kit has no component named /, "name one of the kit's components, a folder holding a sitesolide.json: dashboard, portal"],

  // --- the workstation's configuration
  [/^missing settings: /, "the owner has to run `sitesolide init` once on this workstation; never guess the server or the zone"],
  [/describes several installations, and none was named/, "name the installation on the command, --on <zone> with one of the zones the message lists, the one the user means; never pick one yourself, and ask the user when unsure"],
  [/^no installation named /, "name one of the installations the details list with --on <zone>, the one the user means; never add or edit an entry of the configuration to get past this"],
  [/^the installation .* names another zone: /, "the owner fixes the entry the message names, its key being its zone; never guess which of the two is meant"],
  [/is not a 1Password reference: a token is never written in the configuration$/, "never print or copy the value; tell the owner, who replaces it with the token's op:// reference and revokes the token if it was a real one"],
  [/^op could not read |^op, the 1Password CLI, is not on the PATH/, "the user signs in to 1Password (op signin) or fixes the reference, then runs the same command again; never ask for the token itself, and never write it into a file"],
  [/^--on needs the zone|^--on given twice/, "give --on once, followed by the zone of one installation of config.json"],
  [/^--zone names .*, and --on or SITESOLIDE_ON |^--on or SITESOLIDE_ON names .*, and setup was asked for the zone /, "name one installation: the same zone in both, or only one of them"],
  [/^token is not a 1Password reference/, "give init the token's op:// reference, never the token; if a real token was typed, it is in the shell's history: revoke it on the dashboard's Tokens page"],
  [/ is required$/, "pass every setting: sitesolide init --server <user@host> --zone <dns.zone> --email <address>"],
];

/**
 * The hints of a run through the dashboard's control API, by the code its
 * refusal carries: the API's own (docs/access.md), the installer's for a
 * deployment that failed on the machine, and the CLI's for what it refuses
 * before a request leaves. Their messages are worded on the machine, where no
 * pattern of HINTS reads them; a code this table lacks falls back to them.
 * `share` reports by code, over the
 * owner's SSH too: bin/tests/cli-hints.test.ts fails on a code of
 * bin/cli/access.ts this table lacks, and on one of bin/cli/remote.ts, whose
 * `secrets` and `restart` add their own.
 */
export const REMOTE_HINTS: Readonly<Record<string, string>> = {
  // --- refused before a request leaves
  "unknown-option": "run the command without that option; `details` lists the ones it takes with a token",
  "needs-ssh": "this command is the owner's: ask the owner of the machine to run it; with a token, only deploy, status, logs, secrets, restart and login run",
  "value-in-arguments":
    "never put a secret's value on a command line: the user runs `sitesolide secrets set NAME` in their terminal and types it at the prompt; a value you generate yourself, a random key, you may pipe to `sitesolide secrets set NAME --stdin`; never a value read from the conversation; if a real value was on that line, tell the user to change it at its source",
  "needs-stdin":
    "nothing prompts here: ask the user to run `sitesolide secrets set NAME` in their own terminal and type the value; a value you generate yourself, a random key, you may pipe to `sitesolide secrets set NAME --stdin`; never a value read from the conversation",
  "stdin-is-terminal":
    "standard input is a terminal, where a value would show as it is typed: a value you generate yourself, a random key, you pipe to `sitesolide secrets set NAME --stdin`; otherwise the user runs `sitesolide secrets set NAME` without --stdin in their own terminal and types the value at the prompt, which does not echo it; never a value read from the conversation",
  "looks-like-value":
    "what stands where the variable's name goes looks like a secret's value: if it was one, tell the user it may now be in the shell's history and has to be changed at its source; then run `sitesolide secrets set NAME` with the variable's real name, the user typing the value at the prompt, or a value you generate yourself piped to --stdin; never a value read from the conversation; a variable really named so is set by the user from the dashboard's Secrets section",
  cancelled: "nothing was sent: run the same command again once the value is at hand",
  usage: "run one of the commands `details` lists",
  // --- the control API
  unauthenticated: "the token is missing, unknown, expired or revoked: ask the owner of the machine for one, kept in 1Password and named by its op:// reference under token in config.json, or SITESOLIDE_TOKEN, then run `sitesolide login` to check it (the owner mints their own on the dashboard's Tokens page); never guess a token or borrow another one",
  "too-many-attempts": "wait the seconds `details` names, then run the same command once; never retry in a loop",
  "out-of-scope": "this may not be done by whoever asks: change what the message names (in sitesolide.json for a deployment, in the command for access), or ask the owner of the machine, who may widen the token or do it themselves; never pick another slug, role or token to get around it, nor another file for a secret",
  reserved:
    "the slug belongs to the platform, or a removed project left its backups or its store of secrets under it: pick another one in sitesolide.json; only the owner of the machine frees such a name, never a token",
  "invalid-manifest": "fix every point of `details` in sitesolide.json (docs/manifest.md), then deploy again",
  invalid: "fix what the message names, then run the same command again",
  "not-found": "nothing by that name: check the slug in sitesolide.json, and the address in the command (`sitesolide share` lists the guests); with a token, `sitesolide status` lists the projects it reaches",
  busy: "a deployment of this project is already running, the token's previous restart is still under way, or the machine is busy with other changes: wait for it to finish, then run the same command again once; never retry in a loop",
  unmanaged:
    "the file on the machine was written by hand, in a form the dashboard does not rewrite, and nothing was changed: tell the owner of the machine, who fixes it from the dashboard's Secrets section; never work around it",
  "restart-failed":
    "the service did not hold after its restart: read `sitesolide logs --json` to see why, fix the cause, a value the user sets again with `sitesolide secrets set NAME` or the code deployed again, then run `sitesolide restart` once; a change of secrets made with it is already written; never restart in a loop",
  "too-large": "exclude dependencies, caches and build leftovers in sitesolide.json: the machine installs the dependencies itself",
  expired: "the archive arrived too late: run `sitesolide deploy` again",
  "not-available": "the machine does not carry what this needs yet, the control API, the access registry or the store of secrets by token: tell the owner of the machine, with the message, which names what to update; nothing more can be done from here until then",
  failure: "something broke on the machine: tell the owner of the machine, with the message; do not retry in a loop",
  unreachable:
    "the dashboard did not answer: check the network and the address (the installation's api in config.json, or SITESOLIDE_API), then run the same command again; a dashboard closed to its tailnet (docs/ssh.md) answers the tailnet's devices alone, so ask the owner whether this workstation is in it rather than look for another address",
  unconfirmed:
    "the change was sent and its answer never came, so it may be written: run `sitesolide secrets --json` to read the store's names, then run the same set or remove once more, which is harmless; never retry in a loop; if the dashboard stays unreachable, check the network and the address (the installation's api in config.json, or SITESOLIDE_API)",
  unreadable: "the address answered with something that is not the control API: check the installation's api in config.json, or SITESOLIDE_API, which `sitesolide login` checks too",
  // --- access, over the owner's SSH
  "ssh-failed": "a command over SSH failed, nothing was changed: run the same command again; if it fails twice, check that `ssh <server> true` connects without a prompt (load the key with ssh-add)",
  "steward-outdated": "the steward on the machine predates what this command needs, guests or the store of secrets: run `sitesolide upgrade` from this workstation, then the same command again",
  // --- the store of secrets, see bin/cli/store-cli.ts
  "build-secret-missing": BUILD_SECRET_MISSING,
  "build-secrets-unreadable": BUILD_SECRETS_UNREADABLE,
  "store-refused": STORE_REFUSED,
  "store-failed":
    "the machine could not lay the project's store of secrets, which its units load: tell the owner of the machine, with the message; nothing was served; never create anything on the machine by hand, nor deploy again in a loop",
  "store-not-yours":
    "the project's store was not made by this token's own write: a token's creation never takes another's store; do not retry, tell the owner of the machine",
  "taken-meanwhile": "the project was deployed on the machine after this creation was accepted; pick another slug, or ask the owner",
  "already-present":
    "the name already has a value: leave it, or, only if the user asks for a new one, they run `sitesolide secrets generate NAME --replace` themselves, which stops the old value working at the next restart",
  locked: "this change needs the dashboard's unlock: make it from the dashboard, or over the owner's SSH",
  "not-ready": "the machine is beginning its access registry: run the same command again in a minute; if it lasts, tell the owner of the machine, who reads the steward's log",
  "too-many-changes": "too many changes of access this hour: wait, then run the same command again; never retry in a loop",
  "log-full": "the access log is full of recent changes, which are kept 180 days: nobody more is let in until older ones age out, while removing and lowering still work; the owner may still change access from their workstation, with sitesolide share",
  // --- a deployment that failed on the machine
  "install-failed": "run the install command from the message in the project folder, fix what it reports, then deploy again",
  "edited-by-hand": "do not re-run with --force on your own: tell the owner of the machine, who reads the file and decides; only the owner's own token for every project carries --force",
  "system-unit": "pick another slug in sitesolide.json: this one names a service of the machine",
  "caddy-busy": LOCK_BUSY,
  "access-changed": "the project's general access changed from the dashboard while the deployment ran: deploy again",
  "port-taken": `delete \`port\` from sitesolide.json and let the machine choose one, or pick a free one of ${servicePortsProse()}`,
  "second-block-closed": `the owner of the machine has to open the second block of service ports first, as the message says; until then, set \`port\` in sitesolide.json to a free port of ${FIRST_BLOCK_PROSE}`,
  "domain-taken": "a domain name belongs to one project: take it out of this sitesolide.json, or ask the owner to take it out of the project that declares it",
  "no-port": "the owner has to free a port by removing a project the machine no longer needs",
  "bundle-refused": "replace symbolic links and special files with the files they point to, or exclude them in sitesolide.json, then deploy again",
  "public-empty": "make the build produce the site in publicDir: an empty folder would wipe the live one",
  "fingerprint-failed": "nothing served changed: read the reason, fix the public files it names, deploy again; or remove fingerprint from sitesolide.json",
  "storage-refused": "nothing served changed: deploy again with the sitesolide CLI, which sends the files the machine lacks; deploy.sh does not carry a storage folder",
  "portal-not-ready": "the portal has to be deployed first: tell the owner of the machine",
  "service-failed": "read `sitesolide logs --json` to see why the service did not start, fix the code, then deploy again",
  "verify-failed": "a 404 means nothing answers at /: make it answer 200, from the app, which receives / unless the manifest has routes, or from an index.html in publicDir (docs/manifest.md, under start); otherwise read `sitesolide logs --json`; a site declared Restricted that answers anyone must be reported to the owner of the machine at once",
  "machine-unreadable": "the machine could not be read, nothing was changed: deploy again in a minute, then tell the owner of the machine if it persists",
  // --- a DNS provider's credentials, see bin/cli/credentials.ts
  "no-provider-token": "the owner creates credentials as `details` says, then sets the variables the message names, signs in with the provider's own CLI, or pipes them to --token-stdin; never put a credential in a command line, a file of the repository or a message, and never guess or borrow one",
  "provider-endpoint": "unset the SITESOLIDE_<PROVIDER>_API variable the message names: it only serves tests, and credentials only leave over https, or over http to the loopback",
};

/** The hint of a refusal through the API: its code's, or what its message says. */
export function hintForFailure(code: string, message: string): string {
  return Object.hasOwn(REMOTE_HINTS, code) ? REMOTE_HINTS[code]! : hintFor(message);
}

/** What a refusal no pattern covers gets: never a workaround. */
export const DEFAULT_HINT =
  "read `message` and `details`, fix the cause they name, then run the same command again; never work around a refusal with --force or by changing the server by hand";

export function hintFor(message: string): string {
  for (const [pattern, hint] of HINTS) {
    if (pattern.test(message)) return hint;
  }
  return DEFAULT_HINT;
}
