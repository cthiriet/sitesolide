#!/usr/bin/env bash
#
# Regenerates the table of client domains on the VM.
#
#   bin/generate-domains.sh
#
# To be run after any deployment that changes the `domain` of a manifest: it is
# that file, deposited at the project's root on the VM, that this table reads.
# "sitesolide domain --activate" runs it itself, that is the ordinary way of
# switching over, described in docs/install.md; this script stays here for the
# global gesture. The table governs both the routing by Caddy and the
# authorisation by the `ask` endpoint: as long as it is not regenerated, the
# client's domain gets no certificate.
#
# The script holds the lock it shares with the dashboard's gatekeeper and the
# other gestures of the workstation, /run/sitesolide-gatekeeper/caddy.lock, from
# the reading of the manifests to the reload: it validates and reloads Caddy,
# and must not do so in the middle of a gatekeeper transaction, nor produce the
# table from manifests another gesture is in the process of changing. Released
# by the exit trap on every path. Launched by `sitesolide domain` or `remove`,
# which already hold it, it receives their line in CADDY_LOCK_HELD, checks it,
# and neither takes nor releases anything. See bin/cli/caddy-lock.ts.
#
# With manual DNS, it also writes again /etc/caddy/zone-names, the sites
# deployed under the zone, which the ask endpoint allows on demand: a site
# removed drops out of it as its domain drops out of the table. On a zone with
# a DNS provider, that command says so and writes nothing. See bin/cli/tls.ts.
#
# NEVER `caddy stop` nor `caddy start`: only systemctl reload applies a
# configuration. See the Production section of CLAUDE.md.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$REPO_ROOT/bin/config.sh"
sitesolide_require_config
eval "$(bun "$REPO_ROOT/bin/cli/tls.ts")"
[ -n "${ZONE_NAMES_COMMAND:-}" ] || { echo "bin/cli/tls.ts printed nothing: the zone's sites cannot be listed" >&2; exit 1; }

# The table goes through a file of our own on the workstation, and not through a
# shared /tmp/domaines.map that two runs would overwrite one another.
TABLE="$(mktemp)"
CADDY_LOCK=""
on_exit() {
  rm -f "$TABLE"
  if [ -n "$CADDY_LOCK" ]; then
    SITESOLIDE_SERVER="$SITESOLIDE_SERVER" bun "$REPO_ROOT/bin/portal-guard.ts" --lock release "$CADDY_LOCK" || true
    CADDY_LOCK=""
  fi
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ -n "${CADDY_LOCK_HELD:-}" ]; then
  echo "-> Caddy lock: held by the caller ($CADDY_LOCK_HELD)"
  SITESOLIDE_SERVER="$SITESOLIDE_SERVER" bun "$REPO_ROOT/bin/portal-guard.ts" --lock verify "$CADDY_LOCK_HELD" || exit 1
else
  echo "-> Caddy lock"
  CADDY_LOCK="$(SITESOLIDE_SERVER="$SITESOLIDE_SERVER" bun "$REPO_ROOT/bin/portal-guard.ts" --lock take generate-domains $$)" || exit 1
fi

echo "-> generating from the sitesolide.json files"
ssh "$SITESOLIDE_SERVER" "/usr/local/bin/bun run /srv/api/current/scripts/generate-domains.ts" > "$TABLE"

echo "-> table produced"
sed 's/^/   /' "$TABLE"

# The table is installed before the validation: Caddy must see it in its final
# place to resolve the import of the `map` block. On failure, the old one is put
# back and Caddy has never been reloaded.
#
# The validation loads both files systemd hands Caddy, the token and the zone,
# as bin/deploy-caddy.sh does. It used to load the token alone: every address
# of the Caddyfile was then empty, the validation failed whatever the table,
# and no domain could be activated on a machine that keeps its zone in
# /etc/caddy/sitesolide.env. Met activating a domain on 5 October 2026.
#
# The table arrives on standard input and waits, with the copy of the one in
# service, in a folder mktemp makes for this run, removed on every exit, as
# bin/deploy-caddy.sh does. Both used to have a fixed name in /tmp, which any
# account of the machine could lay first: root then installed that file, or,
# its own copy failing over it unnoticed, restored it as the previous table.
# Only the copy this run made is ever restored, and a copy that fails stops
# the run before the table is touched.
ssh "$SITESOLIDE_SERVER" '
  set -e
  WORK="$(mktemp -d /tmp/domaines.XXXXXXXX)"
  trap "rm -rf \"$WORK\"" EXIT
  cat > "$WORK/domaines.map"
  BEFORE=""
  if sudo test -e /etc/caddy/domaines.map; then
    sudo cat /etc/caddy/domaines.map > "$WORK/before"
    BEFORE="yes"
  fi
  sudo install -m 644 -o root -g root "$WORK/domaines.map" /etc/caddy/domaines.map
  if ! sudo bash -c "set -a; . /etc/caddy/cloudflare.env; . /etc/caddy/sitesolide.env; set +a; caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile" >/dev/null 2>&1; then
    if [ -n "$BEFORE" ]; then
      sudo install -m 644 -o root -g root "$WORK/before" /etc/caddy/domaines.map
      echo "invalid configuration, previous table restored" >&2
    else
      echo "invalid configuration, and there was no previous table to restore" >&2
    fi
    exit 1
  fi
  sudo systemctl reload caddy
' < "$TABLE"

echo "-> Caddy reloaded"
# Caddy is reloaded: the check that follows changes nothing, and has no reason
# to keep the gatekeeper waiting.
if [ -n "$CADDY_LOCK" ]; then
  SITESOLIDE_SERVER="$SITESOLIDE_SERVER" bun "$REPO_ROOT/bin/portal-guard.ts" --lock release "$CADDY_LOCK" || true
  CADDY_LOCK=""
fi

# Neither Caddy nor the lock has anything to do with it: only the ask endpoint
# reads the list, and it is renamed into place whole. Caddy is reloaded by
# now: a failure here is said and stops nothing, the table being in service,
# and the next writer of the list writes it whole again.
echo "-> the zone's sites, for the ask endpoint"
if ! ssh "$SITESOLIDE_SERVER" "$ZONE_NAMES_COMMAND" | sed 's/^/   /'; then
  echo "   !! /etc/caddy/zone-names could not be written again: with manual DNS, the ask endpoint allows only the sites it lists" >&2
fi

# sudo: the loopback rule only lets Caddy and root reach the services' ports.
# Without it, this check failed after a successful reload and announced a
# failure that was not one. Measured on 15 September 2026, while removing three
# sites.
ssh "$SITESOLIDE_SERVER" "sudo curl -fsS http://127.0.0.1:3001/health && echo"
