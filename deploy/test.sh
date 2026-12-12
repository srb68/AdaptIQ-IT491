#!/usr/bin/env bash
# Only on an ephemeral GitHub runner.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${TEST_RUNNER:-} == github-hosted ]]
if docker container inspect adaptiq-db >/dev/null 2>&1 || docker volume inspect adaptiq-data >/dev/null 2>&1; then
  echo "Refusing to use existing database"
  exit 1
fi
cd "$(dirname "$0")"
openssl rand -hex 32 >password
touch runtime.env
session() {
  docker compose -p "adaptiq-$SLOT" exec -T backend python - "$1" <session.py
}
export SHA=$GITHUB_SHA SLOT=blue
export POSTGRES_PASSWORD
POSTGRES_PASSWORD=$(<password)
bash rollout.sh "$SHA"
before=$(session start)
bash rollout.sh "$SHA"
export SLOT=green
after=$(session resume)
[[ -n $before && $before == "$after" ]]
echo "Active session, user and absolute expiry preserved"

# Simulate an unknown schema revision on the disposable database.
docker exec adaptiq-db psql -U adaptiq -v ON_ERROR_STOP=1 \
  -c "UPDATE alembic_version SET version_num='unknown_revision'"
if bash rollout.sh "$SHA" >failure.log 2>&1; then
  echo "Expected migration failure"
  exit 1
fi
grep -F unknown_revision failure.log
curl -fsS -D headers http://127.0.0.1:8080/api/health
grep -i '^X-Slot: green' headers
