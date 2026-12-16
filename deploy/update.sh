#!/bin/sh
# Installs the newest tested version (the "live" branch). Goes back if it does not start.
# Run every minute by cron on Linux. Windows uses update.ps1.
log() { echo "$(date '+%F %T') $*"; }
main() {
  cd "$(dirname "$0")/.." || exit 1
  exec 9> .git/suvai-update.lock
  if command -v flock > /dev/null; then flock -n 9 || exit 0; fi
  docker info > /dev/null 2>&1 || { log "Docker is not running, will try again"; exit 0; }
  git fetch -q origin live || { log "Could not reach GitHub, will try again"; exit 0; }
  want=$(git rev-parse origin/live); have=$(git rev-parse HEAD)
  [ "$want" = "$have" ] && exit 0
  [ "$(cat .deploy-bad 2> /dev/null)" = "$want" ] && exit 0
  log "Updating to $want"
  git checkout -q --detach "$want" || { log "Files here were edited by hand. Undo those edits: git status"; exit 1; }
  if ! APP_VERSION=$want docker compose build -q; then
    log "Build failed, will try again. The old version is still running"
    git checkout -q --detach "$have"; exit 1
  fi
  if APP_VERSION=$want docker compose up -d --wait --wait-timeout 90; then
    rm -f .deploy-bad; log "Now running $want"
    docker image prune -f --filter label=app=suvai-map > /dev/null
  else
    log "The new version did not start. Going back to $have"
    echo "$want" > .deploy-bad
    git checkout -q --detach "$have"
    APP_VERSION=$have docker compose up -d --build --wait --wait-timeout 90 && log "Back on $have"
    exit 1
  fi
  exit 0
}
main "$@"
