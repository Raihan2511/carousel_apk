#!/usr/bin/env bash
# P0-5: poll the app's PSS every 250 ms until Ctrl-C (or $1 seconds), print the peak.
# Usage: scripts/phase0/mem-poll.sh [seconds] [package]
# Exits 1 if it never got a sample, so an empty run cannot pass as a result.
set -u
DUR="${1:-0}"; PKG="${2:-com.raihan2511.carouselstudio}"
peak=0; samples=0; start=$(date +%s)
# Zero samples means adb or the app was not there: an invalid run, not a 0 MB peak.
finish() {
  echo
  echo "samples=$samples peak_pss_kb=$peak peak_pss_mb=$((peak/1024))"
  if (( samples == 0 )); then
    echo "INVALID RUN: no PSS samples (is the device connected and $PKG running?)" >&2
    exit 1
  fi
  exit 0
}
trap finish INT TERM
while :; do
  kb=$(adb shell dumpsys meminfo "$PKG" 2>/dev/null | awk '/TOTAL PSS:/{print $3; exit}')
  if [[ "$kb" =~ ^[0-9]+$ ]]; then
    samples=$((samples+1)); (( kb > peak )) && peak=$kb
    printf "\rpss=%6d MB  peak=%6d MB  samples=%d" $((kb/1024)) $((peak/1024)) $samples
  fi
  # Call finish directly: a background job started by a non-interactive shell
  # ignores SIGINT, so `kill -INT $$` never ended it (found running 18 h later).
  if (( DUR > 0 )) && (( $(date +%s) - start >= DUR )); then finish; fi
  sleep 0.25
done
