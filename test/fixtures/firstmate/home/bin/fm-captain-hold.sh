#!/bin/sh
# Stands in for firstmate's bin/fm-captain-hold.sh: records its arguments, and the decision file's words, in
# state/answers.log. FAIL_ANSWER in the home makes it refuse, as the real one does a task that is not held.
log="$FM_HOME/state/answers.log"
if [ -e "$FM_HOME/FAIL_ANSWER" ]; then echo "task $2 is not held for the captain" >&2; exit 1; fi
echo "fm-captain-hold.sh $*" >> "$log"
[ "$3" = "--decision-file" ] && cat "$4" >> "$log"
echo "answered: $2"
