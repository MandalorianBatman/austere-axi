#!/bin/sh
# Stands in for firstmate's bin/fm-inbox.sh: records its arguments in state/answers.log.
echo "fm-inbox.sh $*" >> "$FM_HOME/state/answers.log"
echo "saved"
