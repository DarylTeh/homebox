#!/bin/bash
# Usage: bash sweep.sh '<opts json>' ['<opts json>' ...]
# Scores each filter setting on the HDB listing photos and on the general interiors.
T=.local-test/tools
for o in "$@"; do
  QUIET=1 OPTS="$o" node $T/predict.cjs $T/raw_sg.json $T/_sg.json .local-test/sg100
  QUIET=1 OPTS="$o" node $T/predict.cjs $T/raw100b.json $T/_cm.json .local-test/pg100
  sg=$(node $T/score.cjs .local-test/gt-sg $T/_sg.json | sed -n '2,3p' | sed 's/  */ /g' | tr '\n' ' ')
  cm=$(node $T/score.cjs .local-test/gt $T/_cm.json | sed -n '2,3p' | sed 's/  */ /g' | tr '\n' ' ')
  echo "$o"
  echo "   HDB:     $sg"
  echo "   general: $cm"
done
