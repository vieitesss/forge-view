#!/bin/bash
# PROTOTYPE, throwaway (GitHub issue #82). Drives each layout in a private tmux server and saves what it
# draws as frames/<layout>-<size>-<step>-<name>.txt. Run it from anywhere: bash prototype/repo-view/frames.sh [D]
# With a layout's letter it draws that one again and leaves the others' frames as they are.
only=${1:-}
cd "$(dirname "$0")/../.." || exit 1
out=prototype/repo-view/frames
mkdir -p "$out" && rm -f "$out/$only"*.txt
tm() { tmux -L "forge-view-proto82-$$" "$@"; }
trap 'tm kill-server 2>/dev/null' EXIT

start() { # start LAYOUT SIZE
  layout=$1 size=$2 step=0
  tm kill-server 2>/dev/null
  tm -f /dev/null new-session -d -s p -x "${size%x*}" -y "${size#*x}" "bun prototype/repo-view/main.ts $layout"
  tm set -g status off
  until tm capture-pane -t =p: -p | grep -q "PROTO "; do sleep 0.1; done
  sleep 0.8 # the README's code takes its colours
}
snap() { # snap NAME KEY...
  local name=$1 key
  shift
  for key in "$@"; do tm send-keys -t =p: "$key"; sleep 0.08; done
  sleep 0.3
  step=$((step + 1))
  tm capture-pane -t =p: -p >"$out/$layout-$size-$step-$name.txt"
}

for size in 170x45 150x32 120x35 80x24; do
  start D $size
  snap readme
  snap history g h
  snap commit-one Enter
  snap commit-one-moved g h j j
  snap commit-two j Enter
  snap commit-two-diff g d
  snap commit-two-message m
  snap commit-two-files g f
  snap esc-one g h Escape
  snap files g f j j j j l j j j j
  snap file j j j j Enter
  snap file-others-row g f k k k
  snap esc-to-readme Escape
  snap hidden-history H
  snap hidden-files H F
  snap hidden-both H
  snap commit-hidden H g h Enter H
  snap shown-again H F
  snap prs 2 j
  snap prs-closed c
  snap item Enter
  snap issues Escape 3
  snap back-to-code 1
  snap help '?'
  [ $size = 150x32 ] && continue
  [ "$only" = D ] && continue

  start A $size
  snap readme
  snap readme-table d d d d d d
  snap files 2 j j j j Enter
  snap file j j j j j j j j Enter
  snap back-to-tree Escape
  snap history 3 j j
  snap commit-diff Enter
  snap back-to-history Escape
  snap prs 4 j
  snap links L
  snap item Escape l
  snap issues-closed Escape 5 c
  snap untrack-question x

  start B $size
  snap readme
  snap readme-table d d d d d d
  snap tree g f j j j j Enter
  snap file j j j j j j j j Enter
  snap back-to-tree Escape
  snap history Tab Tab j j
  snap commit-diff Enter
  snap back-to-history Escape
  snap panes-hidden F H
  snap items-prs 1 j
  snap item Enter
  snap items-issues Escape g i
  snap back-to-code 0

  start C $size
  snap readme
  snap readme-table d d d d d d
  snap sidebar-files g g Tab
  snap full-tree Enter j j j j Enter
  snap file j j j j j j j j Enter
  snap back-to-overview Escape Escape
  snap sidebar-history Tab j j
  snap full-history Enter
  snap commit-diff Enter
  snap sidebar-prs Escape Escape Tab j
  snap full-prs Enter
  snap item Enter
  snap full-issues Escape Escape 2
done
ls "$out" | wc -l
