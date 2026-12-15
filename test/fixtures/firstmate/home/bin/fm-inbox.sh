#!/bin/sh
# Stands in for firstmate's bin/fm-inbox.sh. It records its arguments, and a note's words from stdin, in
# state/answers.log, and answers with outputs recorded from the real script (recorded/, one file per case).
#   note --json: recorded/note-sample.json (exit 0), or note-exit3.json (exit 3) while the home has an UNWOKEN file;
#   a FAIL_NOTE file makes it refuse as the real one does an empty note (exit 1).
#   announce --json: recorded/announce.json (exit 0), or exit 3 while UNWOKEN is there.
#   receipts: state/receipts.json when a test wrote one, else recorded/receipts-empty.json. ready: state/ready.json, else recorded/ready-held.json (a session holding the lock: ready-sample.json is the free-lock reading the real script gave, and ready-held.json is its shape with held, healthy and can_receive true).
rec="$FM_HOME/recorded"
log="$FM_HOME/state/answers.log"
mkdir -p "$FM_HOME/state"
sub=$1
case "$sub" in
  note)
    echo "fm-inbox.sh $*" >> "$log"
    body=$(cat)
    printf '%s\n' "$body" >> "$log"
    if [ -e "$FM_HOME/FAIL_NOTE" ]; then echo "fm-inbox: refusing to queue an empty note" >&2; exit 1; fi
    n=$(cat "$FM_HOME/state/stub-seq" 2>/dev/null || echo 0)
    n=$((n + 1))
    echo "$n" > "$FM_HOME/state/stub-seq"
    # The request id replays: the same one is the same note.
    req=""
    while [ $# -gt 0 ]; do
      if [ "$1" = "--request-id" ]; then req=$2; fi
      shift
    done
    seen="$FM_HOME/state/stub-req-$req"
    if [ -n "$req" ] && [ -e "$seen" ]; then id=$(cat "$seen"); else id="1797362916-stub$n"; fi
    [ -n "$req" ] && echo "$id" > "$seen"
    file=note-sample.json
    [ -e "$FM_HOME/UNWOKEN" ] && file=note-exit3.json
    sed -e "s/1797362916-g7WivA/$id/;s/1797364090-TNzSpH/$id/;s/austere-sample-3/$req/;s/austere-card-x/$req/" "$rec/$file"
    [ -e "$FM_HOME/UNWOKEN" ] && exit 3
    exit 0
    ;;
  announce)
    echo "fm-inbox.sh $*" >> "$log"
    [ -e "$FM_HOME/UNWOKEN" ] && exit 3
    eval "id=\${$#}"
    sed -e "s/1797364090-TNzSpH/$id/" "$rec/announce.json"
    ;;
  receipts)
    echo "fm-inbox.sh $*" >> "$log.reads"
    if [ -e "$FM_HOME/state/receipts.json" ]; then cat "$FM_HOME/state/receipts.json"; else cat "$rec/receipts-empty.json"; fi
    ;;
  ready)
    if [ -e "$FM_HOME/state/ready.json" ]; then cat "$FM_HOME/state/ready.json"; else cat "$rec/ready-held.json"; fi
    ;;
  *)
    echo "fm-inbox.sh $*" >> "$log"
    echo "saved"
    ;;
esac
