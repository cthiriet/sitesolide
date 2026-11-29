#!/usr/bin/env bash
#
# Prints one variant of a unit written once for several names.
#
#   infra/render-unit.sh infra/gatekeeper/sitesolide-gatekeeper@.service.in on
#
# A source `*.service.in` holds the lines every variant shares as they stand,
# and each line that differs once per variant, behind `<variant>| `:
#
#   on| Description=Gatekeeper, Restricted %i
#   off| Description=Gatekeeper, Public %i
#
# The variant's own lines come out without the prefix, the other variants'
# lines do not come out, everything else comes out untouched. The deploy
# scripts install what this prints, one file per variant: copies and not
# links, since `%n` is the name systemd resolved. A variant the source does
# not name is refused, rather than printing a unit with no line of its own.
#
# Reads no setting and no machine: the tests render with it too.
set -euo pipefail

if [ "$#" -ne 2 ] || [[ ! "$2" =~ ^[a-z]+$ ]]; then
  echo "usage: infra/render-unit.sh <source.service.in> <variant>" >&2
  exit 2
fi
[ -f "$1" ] || { echo "unit source not found: $1" >&2; exit 1; }
grep -q "^$2| " "$1" || { echo "no variant $2 in $1" >&2; exit 1; }

sed -e "s/^$2| //" -e t -e '/^[a-z][a-z]*| /d' "$1"
