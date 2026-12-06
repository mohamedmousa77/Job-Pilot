#!/usr/bin/env bash
# Usage: scheduler/agent-test.sh <agent> <task-file>   (runs one specialist headless, unattended, logs to logs/tests)
cd "$(dirname "$0")/.." || exit 1
export JOBSEARCH_UNATTENDED=1
LOG="logs/tests/$(date +%Y%m%d-%H%M)-$1.log"
mapfile -t ALLOWED < <(grep -v '^#' scheduler/allowed-tools.txt | sed '/^$/d')
claude -p --agent "$1" --permission-mode dontAsk --output-format text --allowedTools "${ALLOWED[@]}" < "$2" > "$LOG" 2>&1
echo "exit=$?" >> "$LOG"
