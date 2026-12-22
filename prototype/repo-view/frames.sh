#!/bin/bash
# PROTOTYPE, throwaway (GitHub issue #82). Drives each layout in a private tmux server and saves what it
# draws as frames/<layout>-<size>-<step>-<name>.txt. Run it from anywhere: bash prototype/repo-view/frames.sh
cd "$(dirname "$0")/../.." || exit 1
out=prototype/repo-view/frames
rm -rf "$out" && mkdir -p "$out"
tm() { tmux -L "forge-view-proto82-$$" "$@"; }
trap 'tm kill-server 2>/dev/null' EXIT

start() { # start LAYOUT SIZE
  layout=$1 size=$2 step=0
  tm kill-server 2>/dev/null
  tm -f /dev/null new-session -d -s p -x "${size%x*}" -y "${size#*x}" "bun prototype/repo-view/main.ts $layout"
  tm set -g status off
  until tm capture-pane -t =p: -p | grep -q "next layout"; do sleep 0.1; done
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

for size in 170x45 120x35 80x24; do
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
