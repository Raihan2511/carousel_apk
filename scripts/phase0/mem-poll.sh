#!/usr/bin/env bash
# P0-5: poll the app's PSS every 250 ms until Ctrl-C (or $1 seconds), print the peak.
# Usage: scripts/phase0/mem-poll.sh [seconds] [package]
set -u
DUR="${1:-0}"; PKG="${2:-com.raihan2511.carouselstudio}"
peak=0; samples=0; start=$(date +%s)
trap 'echo; echo "samples=$samples peak_pss_kb=$peak peak_pss_mb=$((peak/1024))"; exit 0' INT TERM
while :; do
  kb=$(adb shell dumpsys meminfo "$PKG" 2>/dev/null | awk '/TOTAL PSS:/{print $3; exit}')
  if [[ "$kb" =~ ^[0-9]+$ ]]; then
    samples=$((samples+1)); (( kb > peak )) && peak=$kb
    printf "\rpss=%6d MB  peak=%6d MB  samples=%d" $((kb/1024)) $((peak/1024)) $samples
  fi
  if (( DUR > 0 )) && (( $(date +%s) - start >= DUR )); then kill -INT $$; fi
  sleep 0.25
done
