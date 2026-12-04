#!/usr/bin/env bash
# Runs every browser/API suite against a throwaway database.
#
# A fresh server per script is not fussiness: registration is limited to 10 accounts per
# hour per IP in memory, and every script creates a handful. Reusing one server makes the
# later suites fail with a registration timeout that looks like a product bug.
set -u
cd "$(dirname "$0")"

PORT="${PORT:-4010}"
R="http://127.0.0.1:$PORT"

# A missing Playwright install makes every browser suite fail with an import error, which reads
# like sixteen broken features. Say what is wrong once and stop.
if [ ! -d node_modules/playwright ] && [ ! -d node_modules ]; then
  echo "tests/node_modules is missing. Run: cd tests && npm i playwright && npx playwright install firefox"
  exit 2
fi
SUITES="${*:-apitest pollanon ui saved mobile audio call captest offline retry pollui avatars groupcall clearall update polish layout messaging profiles upload shells premium russian video-note call-watch}"
fails=0
server_pid=""

stop_server() {
  if [ -n "$server_pid" ]; then
    kill "$server_pid" 2>/dev/null
    wait "$server_pid" 2>/dev/null
    server_pid=""
  fi
  sleep 0.6
}

for suite in $SUITES; do
  [ -f "$suite.mjs" ] || { echo "\n!! $suite.mjs missing"; fails=$((fails + 1)); continue; }
  stop_server
  dir="/tmp/nest-suite-$suite"
  rm -rf "$dir"
  echo "\n######## $suite ########"
  # No setsid/ss: this runner is used from Git Bash on Windows too, where neither exists.
  # The subshell changes directory only; `exec` makes server_pid the node process itself so
  # stop_server can end it reliably.
  ( cd .. && DATA_DIR="$dir" PORT="$PORT" exec node server.js > "$dir.log" 2>&1 < /dev/null ) &
  server_pid=$!
  for _ in $(seq 1 60); do
    curl -sf "$R/api/version" > /dev/null 2>&1 && break
    sleep 0.25
  done
  if ! R="$R" DATA_DIR="$dir" node "$suite.mjs"; then
    fails=$((fails + 1))
    echo "!! $suite FAILED"
  fi
done

stop_server
echo "\n================================"
if [ "$fails" -eq 0 ]; then echo "all suites passed"; else echo "$fails suite(s) failed"; fi
exit "$fails"
