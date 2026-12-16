#!/bin/sh
# One-time setup on a Linux server: starts the app and checks for updates every minute.
set -e
cd "$(dirname "$0")/.."
if [ ! -f .env ]; then
  pw=$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
  sed "s/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD=$pw/" .env.example > .env
  chmod 600 .env
  echo "Made .env with a random ADMIN_PASSWORD. Open the file to see it."
fi
APP_VERSION=$(git rev-parse HEAD) docker compose up -d --build --wait --wait-timeout 90
job="* * * * * sh '$PWD/deploy/update.sh' >> '$PWD/update.log' 2>&1"
{ crontab -l 2> /dev/null | grep -vF "$PWD/deploy/update.sh" || true; echo "$job"; } | crontab -
echo "Running. Open http://localhost:$(sed -n 's/^PORT_ON_HOST=//p' .env)"
