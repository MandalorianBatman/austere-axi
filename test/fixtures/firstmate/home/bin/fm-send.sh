#!/bin/sh
# Stands in for firstmate's bin/fm-send.sh. It records its arguments in state/sends.log and answers with outputs
# recorded from the real script (recorded/send-*.stderr, taken in a scratch home with a stubbed terminal):
#   a task with no state/<task>.meta: recorded/send-unknown-task.stderr, exit 1;
#   --resolve-key while a CLOSED file is in the home: recorded/send-closed-key.stderr, exit 1, nothing written;
#   else the text is written as state/<task>.inbox/NNN.msg as the real script does, and the script exits 0 (1 after
#   the write while a FAIL_AFTER file is in the home: the decision close failed after delivery).
rec="$FM_HOME/recorded"
task=$1
log="$FM_HOME/state/sends.log"
mkdir -p "$FM_HOME/state"
echo "fm-send.sh $*" >> "$log"
replay() { sed -e "s#@HOME@#$FM_HOME#g;s#@FM@#$FM_HOME#g" "$rec/$1" >&2; }
if [ ! -e "$FM_HOME/state/$task.meta" ]; then replay send-unknown-task.stderr; exit 1; fi
key=0
for a in "$@"; do [ "$a" = "--resolve-key" ] && key=1; done
if [ "$key" = 1 ] && [ -e "$FM_HOME/CLOSED" ]; then replay send-closed-key.stderr; exit 1; fi
dir="$FM_HOME/state/$task.inbox"
mkdir -p "$dir/handled"
n=$(ls "$dir" "$dir/handled" | grep -c '\.msg$')
n=$((n + 1))
eval "text=\${$#}"
printf '%s' "$text" > "$dir/$(printf '%03d' "$n").msg"
replay send-ok.stderr
if [ -e "$FM_HOME/FAIL_AFTER" ]; then echo "error: decision close failed after delivery" >&2; exit 1; fi
exit 0
