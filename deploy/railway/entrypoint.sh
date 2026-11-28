#!/bin/sh
# austere on Railway (docs/railway.md). Starts as root, then runs everything as `node`:
#   1. refuses to start unless /state is the volume's mount point: a wrong mount path would write to the
#      container's own disk, and the next deploy would erase it;
#   2. gives /state to node, only when its owner is wrong (Railway mounts volumes as root);
#   3. logs in the multica CLI from MULTICA_PAT through stdin, never argv, and only to the private backend;
#      unsets MULTICA_PAT first, so no process, the server included, inherits it;
#   4. execs the server as node.
set -eu
log() { echo "austere-entrypoint: $*"; }
as_node() { setpriv --reuid=node --regid=node --init-groups "$@"; }

[ "$(id -u)" = 0 ] || { log "must start as root"; exit 1; }
state="${AUSTERE_AXI_STATE_DIR:-/state}"
mountpoint -q "$state" || { log "$state is not a mount point: attach the service's volume at $state"; exit 1; }
[ "$(stat -c %u:%g "$state")" = "$(id -u node):$(id -g node)" ] || chown -R node:node "$state"

pat="${MULTICA_PAT:-}"
unset MULTICA_PAT
case "${MULTICA_SERVER_URL:-}" in
  http://backend.railway.internal:8080) ;;
  *) [ -z "$pat" ] || log "multica login skipped: MULTICA_SERVER_URL is not the private backend URL"; pat= ;;
esac
if [ -n "$pat" ]; then
  # Every boot logs in again, so a rotated token takes effect on the next deploy. The CLI's output is
  # not logged: `multica auth status` and friends print part of the token.
  if printf '%s\n' "$pat" | as_node multica login --token >/dev/null 2>&1; then
    log "multica login: ok (token ending ${pat#"${pat%????}"})"
  else
    log "multica login: failed (token ending ${pat#"${pat%????}"}); the hub runs without Multica"
  fi
fi
pat=

exec setpriv --reuid=node --regid=node --init-groups austere-axi "$@"
