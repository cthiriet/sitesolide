#!/usr/bin/env bash
#
# Deploys the Caddy configuration to the VM.
#
#   bin/deploy-caddy.sh                    the Caddyfile: deposits, validates,
#                                          reloads, verifies
#   bin/deploy-caddy.sh <slug>.caddy ...   the Caddyfile and those blocks
#   bin/deploy-caddy.sh --dry-run [...]    shows what would change, touches nothing
#
# The Caddyfile imports /etc/caddy/sites/*.caddy, one block per project, and
# the pair is validated together on the machine, with the blocks already in
# service there. A block leaves only when it is given: `sitesolide deploy`
# passes the one it has just generated for its project, and nothing else. The
# blocks of the other projects are the machine's, and a deployment of one site
# never rewrites another's.
#
# WHAT IS NOT DEPOSITED HERE: /etc/caddy/locks/*.caddy, written by the
# dashboard's gatekeeper from the codes that live on the VM, and
# /etc/caddy/domaines.map, produced by bin/generate-domains.sh. Overwriting
# them from the workstation would reopen locked previews.
#
# WHAT IS NEVER LAID HERE: /etc/caddy/tls-zone.caddy, the zone's TLS policy,
# which the Caddyfile imports by name and `sitesolide setup` lays from the DNS
# it was given (bin/cli/tls.ts). A machine without it stops before any write.
#
# WHAT STOPS THE SCRIPT BEFORE ANY WRITE: a block given whose door contradicts
# the manifest the VM carries for its site. The portal of a deployed site is set
# from the dashboard, and the VM is the source of truth: the script refuses to
# contradict it and points to `sitesolide deploy`, which reads the door there.
# And, when this run deposits the Caddyfile, a bare domain still served from
# /srv/sites/<zone>/public, the block of the Caddyfile from before 0.14, which
# no project's domain replaces yet, or a bare domain a project declares over a
# shared service whose ask endpoint refuses it.
#
# WHAT KEEPS IT ALONE ON CADDY: the lock it shares with the dashboard's
# gatekeeper, /run/sitesolide-gatekeeper/caddy.lock, taken before the guard and
# released at the very end, verification and restore included, on every path.
# Without it, a portal set from the dashboard between the guard and the deposit,
# or during the verification, was overwritten by the deposit or by the rsync
# --delete of the restore, and the site served in the clear without anything
# saying so. Launched by a gesture that already holds the lock, `sitesolide
# deploy` or `remove`, the script receives its line in
# CADDY_LOCK_HELD: it checks on the VM that the holder really is that one, and
# neither takes nor releases anything. In a dry run, it takes nothing, writing
# nothing. See bin/cli/caddy-lock.ts.
#
# WHAT IS NEVER USED: caddy stop and caddy start. They address the
# administration API 127.0.0.1:2019, hence production, whatever the --config
# passed as an argument, and have already cut the three sites. See the
# Production section of CLAUDE.md. Only systemctl reload applies a
# configuration, and it does so without an outage.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$REPO_ROOT/bin/config.sh"
sitesolide_require_config

# The zone's TLS policy, from bin/cli/tls.ts, the module setup lays it with:
# the file, the reading of the machine's state and the command that lists the
# zone's sites. Evaluated as bin/config.sh
# evaluates the settings; a module that printed nothing stops here.
eval "$(bun "$REPO_ROOT/bin/cli/tls.ts")"
[ -n "${TLS_ZONE_STATE_COMMAND:-}" ] || { echo "bin/cli/tls.ts printed nothing: the zone's TLS policy is unknown" >&2; exit 1; }

DRY_RUN=""
BLOCKS=()
for argument in "$@"; do
  case "$argument" in
    --dry-run) DRY_RUN="yes" ;;
    *.caddy)
      [ -f "$argument" ] || { echo "not found: $argument" >&2; exit 1; }
      [[ "$(basename "$argument")" =~ ^[a-z0-9][a-z0-9-]*\.caddy$ ]] || { echo "unexpected block name: $argument" >&2; exit 1; }
      BLOCKS+=("$argument")
      ;;
    *) echo "usage: bin/deploy-caddy.sh [--dry-run] [<slug>.caddy ...]" >&2; exit 2 ;;
  esac
done

# A fragment to remove from the VM, named by `sitesolide remove`. This script
# never deletes an orphan by itself, and the block of a removed project
# therefore stayed loaded, its service stopped behind it. Measured on 15
# September 2026 while removing a project. The removal goes through the same
# transaction as the rest: backup, validation, reload, verification, restore at
# the slightest failure, the backup still containing the fragment.
SITESOLIDE_REMOVE="${SITESOLIDE_REMOVE:-}"
if [ -n "$SITESOLIDE_REMOVE" ] && ! [[ "$SITESOLIDE_REMOVE" =~ ^[a-z0-9][a-z0-9-]*\.caddy$ ]]; then
  echo "unexpected SITESOLIDE_REMOVE: $SITESOLIDE_REMOVE" >&2
  exit 1
fi

# The zone file's content, compared with the machine's below, and written
# twice: once before the unit check on a first install, and on every run that
# deposits.
#
# TWO READERS, ONE MEANING, as for cloudflare.env (caddyEnvironmentText in
# bin/cli/setup.ts): systemd loads the file as an EnvironmentFile, and this
# script, bin/generate-domains.sh and the CLI source it with bash, as root, to
# validate Caddy's configuration. Written raw, a zone, an email or a contact
# address holding `;` or `$(...)` was a command there. Each is refused unless
# made of letters, digits and `_ - . / : + = @ % ,` alone, which means the same
# to both readers, whatever wrote it into the configuration, and is
# single-quoted on top of that, which both read literally.
#
# The text of the file is what a machine in service already holds: one
# character changed in it, a comment's included, and the next run deposits it
# everywhere, reloads Caddy and restarts the shared service and the steward.
# That is why its last comment still names api/src/zone-names.ts, the file
# that held the tailnet-only variable until manual DNS was removed, which is
# api/src/tailnet-only.ts now: bin/tests/cloudflare-golden.test.ts holds the
# text to the byte.
zone_file() {
  local name
  for name in SITESOLIDE_ZONE SITESOLIDE_EMAIL SITESOLIDE_CONTACT; do
    if ! [[ "${!name:-}" =~ ^[A-Za-z0-9_./:+=@%,-]*$ ]]; then
      echo "!! $name cannot be written to /etc/caddy/sitesolide.env: only letters, digits and _ - . / : + = @ % , are accepted" >&2
      echo "   nothing was changed; correct it in config.json in the configuration folder" >&2
      return 1
    fi
  done
  cat <<ENVFILE
# Generated by bin/deploy-caddy.sh from ~/.config/sitesolide/config.json.
# Do not edit by hand: the next deposit overwrites it.
#
# The three names Caddy substitutes in its file, before it reads it. The prefix
# keeps a name as short as a zone or a contact address out of the way of the
# environment of whoever installs this software.
#
# SITESOLIDE_ZONE is read twice over: Caddy substitutes it, and the services
# that load this file read it as an ordinary variable, the shared service
# first, whose ask endpoint refuses on demand any name of the zone the wildcard
# already covers. One line is enough, the value being the same.
SITESOLIDE_ZONE='$SITESOLIDE_ZONE'
SITESOLIDE_ACME_EMAIL='$SITESOLIDE_EMAIL'
SITESOLIDE_SLUG=$SLUG_LABEL
SITESOLIDE_CONTACT='${SITESOLIDE_CONTACT:-}'
#
# 1 on a machine reached over its tailnet alone (setup --tailnet-only), empty
# otherwise, written either way so that no file systemd loads before this one
# sets it. The shared service refuses every name on demand, no authority
# reaching the machine, the monitor probes no name that would need one, and a
# deployment refuses a domain. See api/src/zone-names.ts. Caddy substitutes it
# too: www.<zone> answers 404 there rather than send to a bare domain that
# never answers, and the reload that follows a new zone file applies it.
SITESOLIDE_TAILNET_ONLY=${SITESOLIDE_TAILNET_ONLY:-}
ENVFILE
}
# Refused here, before anything is read from the machine or sent to it.
zone_file > /dev/null

CADDYFILE="$REPO_ROOT/infra/caddy/Caddyfile"
[ -f "$CADDYFILE" ] || { echo "not found: $CADDYFILE" >&2; exit 1; }

echo "-> to deposit"
echo "   infra/caddy/Caddyfile"
for block in ${BLOCKS[@]+"${BLOCKS[@]}"}; do echo "   $(basename "$block")"; done

# --- what would change ---------------------------------------------------------

# A connection that fails must not pass for a difference. Without this check,
# compare() reads no remote fingerprint, concludes that everything must be
# deposited, and the script announces imaginary changes before failing further
# on at the first write. Measured on 19 August 2026, ssh agent unreachable.
if ! ssh -o BatchMode=yes -o ConnectTimeout=10 "$SITESOLIDE_SERVER" true 2>/dev/null; then
  echo "!! $SITESOLIDE_SERVER unreachable: ssh key loaded?" >&2
  exit 1
fi

# --- the mode the machine records ----------------------------------------------

# A tailnet-only machine says so in its zone file, SITESOLIDE_TAILNET_ONLY=1.
# A configuration that lacks the mode, copied to another workstation or
# written again by hand, would write that line empty below: certificates on
# demand again, www sent to a bare domain nobody reaches. Refused here, before
# the slightest write, whoever called the script: setup, upgrade, a deploy or
# a removal. Only that line is read, grep -q printing nothing of the file; an
# answer that is neither word, a connection that failed, stops too. The same
# reading as MACHINE_MODE_COMMAND in bin/cli/tailnet-only.ts.
MACHINE_MODE="$(ssh "$SITESOLIDE_SERVER" "if grep -qx SITESOLIDE_TAILNET_ONLY=1 /etc/caddy/sitesolide.env 2>/dev/null; then echo tailnet-only; else echo public; fi" || true)"
case "$MACHINE_MODE" in
  public) ;;
  tailnet-only)
    if [ -z "${SITESOLIDE_TAILNET_ONLY:-}" ]; then
      cat >&2 <<EOF
!! STOP: $SITESOLIDE_SERVER is a tailnet-only installation, and the configuration does not say so
   /etc/caddy/sitesolide.env on the machine says SITESOLIDE_TAILNET_ONLY=1; this deposit would make it public
   nothing was changed
   to keep it tailnet-only: add "tailnetOnly": "true" to config.json in the configuration folder, then run the same command again
   to make it public on purpose: see docs/setup.md#a-tailnet-only-installation---tailnet-only
EOF
      exit 1
    fi
    ;;
  *)
    echo "!! cannot read the mode of $SITESOLIDE_SERVER: nothing was changed" >&2
    exit 1
    ;;
esac

# --- the lock shared with the gatekeeper ---------------------------------------

# Taken before the guard, which reads the doors, and released by the exit trap:
# the gatekeeper can no longer change a door between the read and the deposit,
# nor during the verification and the restore, which put back a backup taken
# here. INT and TERM go through exit so that the EXIT trap releases the lock on
# an interruption too; the exit code stays the one of the path followed.
#
# The holder line is only kept once the take is confirmed: releasing somebody
# else's lock is exactly what the release refuses to do.
CADDY_LOCK=""
release_caddy_lock() {
  [ -n "$CADDY_LOCK" ] || return 0
  SITESOLIDE_SERVER="$SITESOLIDE_SERVER" bun "$REPO_ROOT/bin/portal-guard.ts" --lock release "$CADDY_LOCK" || true
  CADDY_LOCK=""
}
trap release_caddy_lock EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ -z "$DRY_RUN" ]; then
  if [ -n "${CADDY_LOCK_HELD:-}" ]; then
    echo "-> Caddy lock: held by the caller ($CADDY_LOCK_HELD)"
    SITESOLIDE_SERVER="$SITESOLIDE_SERVER" bun "$REPO_ROOT/bin/portal-guard.ts" --lock verify "$CADDY_LOCK_HELD" || exit 1
  else
    echo "-> Caddy lock"
    CADDY_LOCK="$(SITESOLIDE_SERVER="$SITESOLIDE_SERVER" bun "$REPO_ROOT/bin/portal-guard.ts" --lock take deploy-caddy $$)" || exit 1
  fi
fi

# --- the portal set from the dashboard -----------------------------------------

# The dashboard sets and removes a site's portal on the VM: it rewrites the
# deposited manifest and the block in service. A block generated elsewhere and
# deposited here without looking would silently remove a door set from the
# dashboard, and the site would be served in the clear, or would set back one
# that the dashboard has removed.
#
# The VM is the source of truth. Each block given is confronted with the
# deposited manifest of its site, all read over a single connection, and any
# contradiction stops the script here, before the slightest write and even
# before the comparison of the fingerprints. An unreadable read stops it too.
# The gesture that reconciles is `sitesolide deploy` in the site's folder: it
# reads the VM's door and generates the block from it. With no block given,
# only the Caddyfile leaves, and there is nothing to confront.
# See bin/portal-guard.ts and bin/cli/portal-vm.ts.
if [ "${#BLOCKS[@]}" -gt 0 ]; then
  echo "-> portal: the blocks given confronted with the deposited manifests"
  SITESOLIDE_SERVER="$SITESOLIDE_SERVER" SITESOLIDE_REMOVE="$SITESOLIDE_REMOVE" bun "$REPO_ROOT/bin/portal-guard.ts" "${BLOCKS[@]}" >/dev/null || exit 1
fi

echo "-> differences with the VM"
DIFFERENCES=""
compare() {
  local local_file="$1" remote="$2"
  local a b
  a="$(shasum -a 256 "$local_file" | cut -d' ' -f1)"
  b="$(ssh "$SITESOLIDE_SERVER" "sudo shasum -a 256 $remote 2>/dev/null" | cut -d' ' -f1 || true)"
  if [ "$a" = "$b" ]; then
    echo "   unchanged  $remote"
  else
    echo "   TO DEPOSIT $remote"
    DIFFERENCES="yes"
  fi
}
compare "$CADDYFILE" /etc/caddy/Caddyfile
CADDYFILE_TO_DEPOSIT="$DIFFERENCES"
for block in ${BLOCKS[@]+"${BLOCKS[@]}"}; do compare "$block" "/etc/caddy/sites/$(basename "$block")"; done

# The zone file too: what it says changes with the workstation's
# configuration, tailnet-only above all, and not only with a new Caddyfile.
# The services that read it as ordinary variables read it when they start:
# the shared service and the steward, long running, are restarted once it
# changed, further down; the monitor and the installer runs start afresh.
ZONE_FILE_TO_DEPOSIT=""
zone_file_local="$(zone_file | shasum -a 256 | cut -d' ' -f1)"
zone_file_remote="$(ssh "$SITESOLIDE_SERVER" "sudo shasum -a 256 /etc/caddy/sitesolide.env 2>/dev/null" | cut -d' ' -f1 || true)"
if [ "$zone_file_local" = "$zone_file_remote" ]; then
  echo "   unchanged  /etc/caddy/sitesolide.env"
else
  echo "   TO DEPOSIT /etc/caddy/sitesolide.env"
  DIFFERENCES="yes"
  ZONE_FILE_TO_DEPOSIT="yes"
fi

# The zone's TLS policy, which the Caddyfile imports by name: a missing file
# fails the whole configuration, for every site. Present, it is the machine's
# and never compared, setup alone lays it. Missing, nothing says which policy
# the zone needs, and guessing one would aim a DNS challenge at credentials
# the machine may not have. Present but holding no policy, empty or cut
# short, it would validate and leave the zone to Caddy's default issuers:
# that stops too. An answer that is none of these, a connection that failed,
# stops here as well, before the slightest write.
TLS_ZONE_STATE="$(ssh "$SITESOLIDE_SERVER" "$TLS_ZONE_STATE_COMMAND" || true)"
case "$TLS_ZONE_STATE" in
  "$TLS_ZONE_DNS") ;;
  "$TLS_ZONE_UNRECOGNISED")
    cat >&2 <<EOF
!! STOP: $TLS_ZONE_FILE holds no TLS policy this release recognises: empty,
   cut short, or edited. Caddy would validate it all the same and put the zone
   under its default issuers, where the wildcard cannot renew.
   sitesolide setup lays it again from the DNS it is given. Nothing was changed.
   A machine set up with manual DNS, removed, holds its on_demand policy there:
   this release deposits nothing on it, see docs/upgrading.md.
EOF
    exit 1
    ;;
  "$TLS_ZONE_NONE")
    cat >&2 <<EOF
!! STOP: $TLS_ZONE_FILE is missing: nothing on the machine says which TLS
   policy the zone needs. The Caddyfile imports that file by name, and
   validates nowhere without it. sitesolide setup lays it from the DNS it is
   given. Nothing was changed.
EOF
    exit 1
    ;;
  *)
    echo "!! the state of $TLS_ZONE_FILE could not be read on $SITESOLIDE_SERVER: ${TLS_ZONE_STATE:-no answer}" >&2
    exit 1
    ;;
esac

# The bare domain used to have a block of its own in the Caddyfile, serving
# /srv/sites/<zone>/public, a folder no deployment writes. This Caddyfile has
# none: the bare domain is the domain of the project that declares the zone,
# and the table routes it. Deposited over a Caddyfile from before, it would
# take that folder off the bare domain, which no line of the table replaces,
# and the verification, which queries the bare domain only once the table
# routes it, would not see it go. Said here, before the slightest write: what
# to do is a deployment, not a Caddyfile. Only when this run deposits the
# Caddyfile: over this one already in service, the folder is served by
# nothing whatever the run does, and a project's block must still go out. A
# connection that fails stops here too.
#
# A bare domain a project declares is certified on demand by this Caddyfile,
# and the ask endpoint of a shared service from before 0.14 refuses it as
# covered by the wildcard: deposited over it, the reload would leave the bare
# domain without a certificate until that service is deployed, which
# `sitesolide upgrade` does first. Asked of the endpoint itself, as Caddy
# asks it, as root, the loopback rule letting only Caddy and root reach it.
BARE_STATE="$(ssh "$SITESOLIDE_SERVER" "
  if awk -v zone=$SITESOLIDE_ZONE '\$1 == zone { found = 1 } END { exit !found }' /etc/caddy/domaines.map 2>/dev/null; then echo declared
  elif [ -n \"\$(ls -A /srv/sites/$SITESOLIDE_ZONE/public 2>/dev/null)\" ]; then echo stranded
  else echo none; fi" || true)"
case "$BARE_STATE" in
  none) ;;
  declared)
    # A tailnet-only machine certifies nothing on demand, the bare domain
    # included, and its ask endpoint refuses it on purpose: nothing to wait
    # for, and nothing the deposit takes away.
    if [ -n "${SITESOLIDE_TAILNET_ONLY:-}" ]; then
      echo "   note: $SITESOLIDE_ZONE is a project's domain, which a tailnet-only installation does not serve: no certificate authority reaches the machine, see docs/setup.md"
    elif [ -n "$CADDYFILE_TO_DEPOSIT" ]; then
      asked="$(ssh "$SITESOLIDE_SERVER" "sudo curl -s -o /dev/null -w '%{http_code}' --max-time 5 'http://127.0.0.1:3001/interne/domaine-autorise?domain=$SITESOLIDE_ZONE'" || true)"
      if [ "$asked" != 200 ]; then
        cat >&2 <<EOF
!! STOP: $SITESOLIDE_ZONE is a project's domain, which this Caddyfile certifies
   on demand, and the shared service in service does not allow it (its ask
   endpoint answered ${asked:-nothing}). Deposited, it would leave the bare
   domain without a certificate. Deploy the shared service first,
   bin/deploy-api.sh, or run sitesolide upgrade, which does. Nothing was changed.
EOF
        exit 1
      fi
    fi
    ;;
  stranded)
    if [ -z "$CADDYFILE_TO_DEPOSIT" ]; then
      echo "   note: /srv/sites/$SITESOLIDE_ZONE/public is served by nothing, the bare domain being a project's domain since 0.14: see docs/upgrading.md"
    else
      cat >&2 <<EOF
!! STOP: /srv/sites/$SITESOLIDE_ZONE/public is served on the bare domain by a
   block of the Caddyfile in service, which this Caddyfile no longer has.
   Deposited, it would leave $SITESOLIDE_ZONE answering 404.
   Make that site a project that declares the zone as its domain,
   "domain": { "name": "$SITESOLIDE_ZONE" }, deploy it and activate it with
   sitesolide domain --activate; or empty the folder if nothing should be
   served there. See docs/upgrading.md. Nothing was changed.
EOF
      exit 1
    fi
    ;;
  *)
    echo "!! what serves the bare domain could not be read on $SITESOLIDE_SERVER: ${BARE_STATE:-no answer}" >&2
    exit 1
    ;;
esac

if [ -n "$SITESOLIDE_REMOVE" ]; then
  if ssh "$SITESOLIDE_SERVER" "sudo test -e /etc/caddy/sites/$SITESOLIDE_REMOVE"; then
    echo "   TO REMOVE  /etc/caddy/sites/$SITESOLIDE_REMOVE"
    DIFFERENCES="yes"
  else
    echo "   already gone /etc/caddy/sites/$SITESOLIDE_REMOVE"
  fi
fi

# The blocks in service whose site the machine no longer carries. They are not
# deleted, the folder also holding manual backups, but they are named: a block
# left behind its site is exactly what made a subdomain return 502 on 19 August
# 2026, without anything reporting it before the final verification. The
# machine says which sites exist, no list kept on the workstation does.
ORPHANS="$(ssh "$SITESOLIDE_SERVER" 'for block in /etc/caddy/sites/*.caddy; do [ -e "$block" ] || continue; slug=$(basename "$block" .caddy); [ -d "/srv/sites/$slug" ] || echo "$slug.caddy"; done' | grep -vx "$SITESOLIDE_REMOVE" || true)"
if [ -n "$ORPHANS" ]; then
  echo "-> blocks in service whose site the machine no longer carries"
  printf '%s\n' "$ORPHANS" | sed 's|^|   ORPHAN /etc/caddy/sites/|'
  echo "   remove them by hand if they no longer serve: their block stays loaded"
fi

if [ -z "$DIFFERENCES" ]; then
  echo "-> nothing to do, the VM already carries this configuration"
  exit 0
fi

if [ -n "$DRY_RUN" ]; then
  echo "-> dry run, nothing was touched"
  exit 0
fi

# --- deposit, validation, reload -----------------------------------------------

# THE GUARD THAT AVOIDS A TOTAL OUTAGE.
#
# The Caddyfile and the fragments no longer write the zone but
# {$SITESOLIDE_ZONE}, which Caddy substitutes BY READING ITS OWN ENVIRONMENT.
# The validation below sources /etc/caddy/sitesolide.env by hand and would
# therefore pass without proving anything, whereas `systemctl reload` addresses
# the process in service: if its unit does not load that file, it would load a
# configuration whose addresses are all empty, and EVERY site of the machine
# would fall.
#
# A reload never reads the unit again. The file is therefore set once, by hand,
# with a restart:
#
#   sudo cp infra/caddy/caddy.service.d/override.conf \
#     /etc/systemd/system/caddy.service.d/override.conf
#   sudo systemctl daemon-reload && sudo systemctl restart caddy

# A FIRST INSTALL CANNOT GET PAST THE CHECK BELOW ON ITS OWN. The unit has to
# load /etc/caddy/sitesolide.env, and this script writes that file further
# down: on a fresh machine the override's restart fails for want of a file
# that only this script would have written. The Caddyfile also imports
# /etc/caddy/domaines.map by name, which only bin/generate-domains.sh writes,
# and a named import of a missing file fails the whole configuration. Both are
# laid here when absent, the zone file with the content of every run and the
# table empty, which serves no customer domain. Neither changes a running
# Caddy, which reads its environment only when it starts and its table only on
# a reload; on a machine that has them, this does nothing.
if ! ssh "$SITESOLIDE_SERVER" "test -f /etc/caddy/sitesolide.env && test -f /etc/caddy/domaines.map"; then
  echo "-> first install: the zone file and an empty domain table, where missing"
  zone_file | ssh "$SITESOLIDE_SERVER" "test -f /etc/caddy/sitesolide.env || sudo install -m 644 -o root -g root /dev/stdin /etc/caddy/sitesolide.env"
  ssh "$SITESOLIDE_SERVER" "test -f /etc/caddy/domaines.map || sudo install -m 644 -o root -g root /dev/null /etc/caddy/domaines.map"
fi

echo "-> does Caddy's unit load the zone variables?"
LOADED="$(ssh "$SITESOLIDE_SERVER" "systemctl show caddy --property=EnvironmentFiles --value" || true)"
if ! grep -q "/etc/caddy/sitesolide.env" <<<"$LOADED"; then
  cat >&2 <<EOF
!! STOP: the caddy.service unit does not load /etc/caddy/sitesolide.env.
   The Caddyfile reads \$SITESOLIDE_ZONE; without that file in the process
   environment, the reload would set a configuration with empty addresses and
   every site would fall. A reload never reads the unit again.

   On the VM, once:
     sudo mkdir -p /etc/systemd/system/caddy.service.d
     sudo cp override.conf /etc/systemd/system/caddy.service.d/override.conf
     sudo systemctl daemon-reload && sudo systemctl restart caddy

   The override is in infra/caddy/caddy.service.d/override.conf.
   EnvironmentFiles seen: ${LOADED:-none}
EOF
  exit 1
fi

# One backup per run, timestamped, kept on the VM. It serves the automatic
# recovery further down, and the one made by hand the next day.
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="/var/backups/caddy/$TIMESTAMP"

echo "-> backup to $BACKUP"
ssh "$SITESOLIDE_SERVER" "sudo mkdir -p $BACKUP/sites \
  && sudo cp /etc/caddy/Caddyfile $BACKUP/ \
  && sudo cp /etc/caddy/sitesolide.env $BACKUP/ 2>/dev/null \
  ; sudo cp -r /etc/caddy/sites/. $BACKUP/sites/ 2>/dev/null || true"

# The Caddyfile in service before this run: the package's own on a first
# install, which names no zone. Its certificates do not exist yet, and the
# verification further down has to give the authority time to issue them.
FIRST_INSTALL=""
ssh "$SITESOLIDE_SERVER" "sudo grep -q SITESOLIDE_ZONE $BACKUP/Caddyfile" || FIRST_INSTALL=1

echo "-> deposit"
WORK="$(ssh "$SITESOLIDE_SERVER" 'mktemp -d /tmp/caddy.XXXXXXXX')"
# One transfer for all of them, each under its own name: a block's ends in
# .caddy, so none lands on the Caddyfile.
rsync -a "$CADDYFILE" ${BLOCKS[@]+"${BLOCKS[@]}"} "$SITESOLIDE_SERVER:$WORK/"

# The variables Caddy substitutes in the Caddyfile BEFORE reading it: the zone,
# the contact address of the authority, and the placeholder that carries the
# slug in the wildcard block. They come from the workstation's configuration,
# never from the repository, which names no machine. systemd provides them to
# the service through EnvironmentFile, like the Cloudflare token, and the
# validation below loads them the same way. See
# infra/caddy/caddy.service.d/override.conf. Written by the remote shell,
# without a local temporary: setting a second EXIT trap here to clean up a
# mktemp would replace the one that releases the Caddy lock, and the lock would
# stay taken.
zone_file | ssh "$SITESOLIDE_SERVER" "cat > $WORK/sitesolide.env"

ssh "$SITESOLIDE_SERVER" "
  set -e
  sudo install -m 644 -o root -g root $WORK/Caddyfile /etc/caddy/Caddyfile
  sudo install -m 644 -o root -g root $WORK/sitesolide.env /etc/caddy/sitesolide.env
  sudo mkdir -p /etc/caddy/sites
  for f in $WORK/*.caddy; do
    [ -e \"\$f\" ] || continue
    sudo install -m 644 -o root -g root \"\$f\" /etc/caddy/sites/\$(basename \"\$f\")
  done
  ${SITESOLIDE_REMOVE:+sudo rm -f /etc/caddy/sites/$SITESOLIDE_REMOVE}
"

# The two long-running services that judge with the zone file read it once,
# when they start: the shared service, whose ask endpoint refuses every name
# on a tailnet-only machine, and the steward, which plans a deployment with
# the installer's rules, a domain refused there among them. A new file is read
# by a restart, before Caddy asks anything under the new configuration.
# try-restart starts nothing where a service is not running yet, a first
# install among them. Its failure is said and stops nothing: Caddy refuses
# any name on demand while the shared service is down, and bin/deploy-api.sh
# and bin/deploy-steward.sh start them again.
restart_readers() {
  ssh "$SITESOLIDE_SERVER" "sudo systemctl try-restart sitesolide-api sitesolide-steward" \
    || echo "!! the shared service or the steward did not restart: it still reads the previous zone file, run sitesolide upgrade" >&2
}
if [ -n "$ZONE_FILE_TO_DEPOSIT" ]; then
  echo "-> the shared service and the steward, restarted to read the zone file"
  restart_readers
fi

# The validation loads the Cloudflare token and the zone's variables from the
# same files as systemd.
# Without it, the DNS module refuses a perfectly healthy configuration by
# announcing an empty token: the message makes one believe in a breakdown that
# does not exist, and it has already wasted time in the middle of an outage.
echo "-> validation, with the token as systemd provides it"
# Puts the previous configuration back and reloads it. Called at every failure,
# and it must succeed even when everything else has failed: no `set -e` must be
# able to interrupt it, hence the `|| true` and the absence of a pipe.
restore() {
  echo "!! restoring $BACKUP" >&2
  if ssh "$SITESOLIDE_SERVER" "
    set -e
    sudo cp $BACKUP/Caddyfile /etc/caddy/Caddyfile
    [ -f $BACKUP/sitesolide.env ] && sudo cp $BACKUP/sitesolide.env /etc/caddy/sitesolide.env || true

    # --delete, and not a cp over the top. A cp puts the old files back but
    # leaves those the deposit had just added: the restore announced itself
    # satisfied while leaving in service a fragment nobody had validated.
    # Measured on 19 August 2026, where a block pointing at a service never
    # deployed survived the failure and returned 502 on its address.
    #
    # The guard is not decorative: an empty backup, for want of a folder on the
    # first run, would empty /etc/caddy/sites with --delete.
    if [ -n \"\$(ls -A $BACKUP/sites 2>/dev/null)\" ]; then
      sudo rsync -a --delete $BACKUP/sites/ /etc/caddy/sites/
    fi

    sudo systemctl reload caddy
  "; then
    [ -z "$ZONE_FILE_TO_DEPOSIT" ] || restart_readers
    echo "!! previous configuration in service" >&2
  else
    echo "!! THE RESTORE FAILED. Intervene by hand:" >&2
    echo "   ssh $SITESOLIDE_SERVER 'sudo cp $BACKUP/Caddyfile /etc/caddy/Caddyfile && sudo systemctl reload caddy'" >&2
  fi
  ssh "$SITESOLIDE_SERVER" "sudo rm -rf $WORK" >/dev/null 2>&1 || true
}

# The output is kept in order to show it in case of a refusal. It is NOT taken
# again by a second call piped to tail: with `set -o pipefail`, that pipe
# returned the non-zero code of caddy validate, `set -e` killed the script on
# the spot, and the restore below never took place. The broken configuration
# then stayed on the disk while Caddy was still serving the old one from its
# memory, until the first restart. Measured in real conditions.
VALIDATION="$(ssh "$SITESOLIDE_SERVER" "sudo bash -c 'set -a; . /etc/caddy/cloudflare.env; . /etc/caddy/sitesolide.env; set +a; caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile' 2>&1" || true)"
if ! grep -q "Valid configuration" <<<"$VALIDATION"; then
  echo "!! configuration refused by caddy validate" >&2
  grep -iE "^Error|error:" <<<"$VALIDATION" | tail -3 >&2 || tail -3 <<<"$VALIDATION" >&2
  restore
  exit 1
fi

echo "-> reload"
if ! ssh "$SITESOLIDE_SERVER" "sudo systemctl reload caddy"; then
  echo "!! reload refused" >&2
  restore
  exit 1
fi

ssh "$SITESOLIDE_SERVER" "sudo rm -rf $WORK" >/dev/null 2>&1 || true

# --- verification --------------------------------------------------------------

# A "systemctl is-active" is not enough: Caddy can run while serving a
# configuration that no longer answers on a domain. The sites are queried.
echo "-> verification"
ADDRESSES=()
# The bare domain is queried like any project, only when it serves something:
# the table routes it to a folder whose public/ is not empty or whose service
# is active. A fresh machine has no project declaring it yet, its address
# answers 404 by design, and a verification that counted it would undo a
# correct first install. www, which only sends to it, is queried with it, and
# expected to send.
# A tailnet-only machine serves neither, its bare domain having no
# certificate, and its www answering 404: see docs/setup.md.
if [ -z "${SITESOLIDE_TAILNET_ONLY:-}" ] && ssh "$SITESOLIDE_SERVER" "
  folder=\$(awk -v zone=$SITESOLIDE_ZONE '\$1 == zone { print \$2; exit }' /etc/caddy/domaines.map 2>/dev/null)
  [ -n \"\$folder\" ] && { [ -n \"\$(ls -A /srv/sites/\$folder/public 2>/dev/null)\" ] || systemctl is-active --quiet \"\$folder\"; }"; then
  ADDRESSES+=("https://$SITESOLIDE_ZONE/" "https://www.$SITESOLIDE_ZONE/")
fi
WWW_ADDRESS="https://www.$SITESOLIDE_ZONE/"
BARE_ADDRESS="https://$SITESOLIDE_ZONE/"

# The addresses queried are those of the projects REALLY served, read on the VM
# and not inferred from the repository. A folder of sites/ never deployed has no
# folder over there: querying it would make a perfectly healthy deployment fail,
# the wildcard returning 404 on a missing folder, and restore() would cancel
# everything.
#
# Measured on 19 August 2026 with a project present in the repository for days
# and never put online. The list drawn from the repository could not know it.
#
# This source also holds for the projects deployed from another repository,
# which bin/sitesolide.ts installs without adding anything under sites/.
while IFS= read -r slug; do
  [ -n "$slug" ] || continue

  # The landing serves the bare domain: it is already covered above by its two
  # addresses, and its server folder carries the domain's name. Without this
  # skip, https://<zone>.<zone>/ would be queried.
  [ "$slug" = "$SITESOLIDE_ZONE" ] && continue

  # The site whose block this run removes is not checked: `sitesolide remove`
  # takes an open app's block down first, while its service still runs, and
  # its address then falls to the wildcard block, which serves a public/ that
  # is empty or absent. A 404, and the removal undone: measured on the test
  # machine on 4 October 2026, for an app with no publicDir.
  [ -n "$SITESOLIDE_REMOVE" ] && [ "$slug.caddy" = "$SITESOLIDE_REMOVE" ] && continue

  ADDRESSES+=("https://$slug.$SITESOLIDE_ZONE/")
done < <(ssh "$SITESOLIDE_SERVER" '
  # A folder is not enough: the project must SERVE something, a public/ that is
  # not empty or an active service. A project deployed halfway, whose directory
  # tree exists but where nothing answers, would return 404 and would make a
  # perfectly healthy Caddy deployment fail.
  #
  # That case came up on 19 August 2026: a project refused in the middle of its
  # deployment, for want of a secret, already had its folder. The reload of
  # Caddy had nothing to do with it.
  #
  # On a machine with no project yet the glob matches nothing and stays
  # literal: the slug became "*", `systemctl is-active "*"` matched Caddy
  # itself, and https://*.<zone>/ was queried and failed a first install.
  for folder in /srv/sites/*/; do
    [ -d "$folder" ] || continue
    slug=$(basename "$folder")
    if [ -n "$(ls -A "$folder/public" 2>/dev/null)" ] || systemctl is-active --quiet "$slug"; then
      echo "$slug"
    fi
  done')

# curl already writes 000 when it gets no answer, and exits non-zero: an
# `|| echo 000` appended a second one, the code read 000000, and the wait below
# for a first install's certificates never started.
# A test installation's certificates are Let's Encrypt staging's, which no
# store trusts: its probes, which carry nothing secret and read a status
# alone, accept them unverified (setup --acme staging).
probe() {
  if [ "${SITESOLIDE_ACME:-}" = staging ]; then
    curl -sS -k -o /dev/null --max-time 15 -w '%{http_code}' "$1" 2>/dev/null || true
  else
    curl -sS -o /dev/null --max-time 15 -w '%{http_code}' "$1" 2>/dev/null || true
  fi
}

# A name certified on demand may have no certificate yet: the probe's
# handshake is the one that obtains it, through HTTP-01 or TLS-ALPN-01, and
# the authority may take longer than a probe waits. Those addresses are probed
# last, and a 000 there is waited for FIRST_CERTIFICATE_S, from
# bin/cli/tls.ts, but only while every other address has answered: a
# configuration that broke the sites already served is restored without
# waiting for anything.
FRESH=" "
# The bare domain's certificate moved from the zone's policy to on demand with
# 0.14: deposited over a Caddyfile from before, this one may leave the first
# handshake after the reload to obtain it. Its www too, which an app's block
# certifies on demand. Waited for the same way.
if [ -n "$CADDYFILE_TO_DEPOSIT" ]; then
  FRESH="${FRESH}https://$SITESOLIDE_ZONE/ https://www.$SITESOLIDE_ZONE/ "
fi
ORDERED=()
for address in ${ADDRESSES[@]+"${ADDRESSES[@]}"}; do
  if [[ "$FRESH" != *" $address "* ]]; then ORDERED+=("$address"); fi
done
for address in ${ADDRESSES[@]+"${ADDRESSES[@]}"}; do
  if [[ "$FRESH" == *" $address "* ]]; then ORDERED+=("$address"); fi
done

FAILURES=0
NOTHING_AT_ROOT=""
for address in ${ORDERED[@]+"${ORDERED[@]}"}; do
  code="$(probe "$address")"
  # On a first install a 000 is most often a certificate the authority has not
  # issued yet: the wildcard over DNS-01 takes a minute. Two minutes of patience
  # there, and only there: on a machine already serving, a 000 is an outage,
  # and every second spent waiting is a second every site stays down.
  patience=0
  if [ -n "$FIRST_INSTALL" ]; then
    patience=120
  elif [ "$FAILURES" -eq 0 ] && [[ "$FRESH" == *" $address "* ]]; then
    patience="$FIRST_CERTIFICATE_S"
    if [ "$code" = 000 ]; then
      echo "   $address: no answer yet; its name is certified on demand, its first certificate is waited for up to $patience s"
    fi
  fi
  waited=0
  while [ "$code" = 000 ] && [ "$waited" -lt "$patience" ]; do
    sleep 5
    waited=$((waited + 5))
    code="$(probe "$address")"
  done
  # www sends to the bare domain and serves nothing: its one right answer is
  # that permanent redirect, which on any other address would be a failure.
  if [ "$address" = "$WWW_ADDRESS" ]; then
    case "$code" in
      301 | 308) printf "   %-44s %s (to the bare domain)\n" "$address" "$code" ;;
      *) printf "   %-44s %s  FAILED, expected a redirect to the bare domain\n" "$address" "$code"; FAILURES=$((FAILURES + 1)) ;;
    esac
    continue
  fi
  # The project that declares the zone may send the bare domain elsewhere, a
  # repository or another site: a redirect is its answer there, and counting
  # it a failure undid every change of the Caddyfile on such a machine
  # (measured on 29 November 2026, a `remove` restored twice). Only there:
  # a project's own address still has to answer 200 or 401.
  if [ "$address" = "$BARE_ADDRESS" ]; then
    case "$code" in
      301 | 302 | 307 | 308) printf "   %-44s %s (a redirect, from the project that serves it)\n" "$address" "$code"; continue ;;
    esac
  fi
  case "$code" in
    # 401 is the intended behaviour of a site that opens with a code, see
    # api/src/locks.ts, and of a site behind the portal, see portal/README.md.
    200) printf "   %-44s %s\n" "$address" "$code" ;;
    401) printf "   %-44s %s (closed: lock or portal)\n" "$address" "$code" ;;
    # A 404 at the root most often means nothing is served there: an app
    # that answers only its routes, a publicDir without its index.html. It
    # stays a failure, and says so plainly (docs/manifest.md, under start).
    404) printf "   %-44s %s  FAILED, nothing served at /\n" "$address" "$code"; FAILURES=$((FAILURES + 1)); NOTHING_AT_ROOT=1 ;;
    *)   printf "   %-44s %s  FAILED\n" "$address" "$code"; FAILURES=$((FAILURES + 1)) ;;
  esac
done

if [ "$FAILURES" -gt 0 ]; then
  echo "!! $FAILURES address(es) no longer answer" >&2
  if [ -n "$NOTHING_AT_ROOT" ]; then
    echo "   a 404 at / means nothing is served at the site's root: make it answer 200, from the app, which receives / unless the manifest has routes, or from an index.html in publicDir (docs/manifest.md, under start)" >&2
  fi
  restore
  exit 1
fi

echo "-> in service. Previous backup: $BACKUP"
# The lock is released by the exit trap, here as on every other path.
