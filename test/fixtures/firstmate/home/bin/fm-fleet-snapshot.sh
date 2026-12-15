#!/bin/sh
# Stands in for firstmate's bin/fm-fleet-snapshot.sh: prints the recorded snapshot, and marks the cache dir it was
# given (the real one writes its summary cache there).
[ -n "$FM_SNAPSHOT_CACHE_DIR" ] && : > "$FM_SNAPSHOT_CACHE_DIR/fixture-ran"
cat "$(dirname "$0")/../snapshot.json"
