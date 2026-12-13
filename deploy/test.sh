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
docker run --rm -i --entrypoint sh "adaptiq-backend:$SHA" -ec '
  cd /tmp
  mkdir adaptiq
  cat >receive.sh
  exec 8>adaptiq/deploy.lock
  flock -n 8
  status=0
  sh receive.sh 8>&- </dev/null || status=$?
  test "$status" = 75
  echo "Concurrent deployment rejected before extraction"
' <receive.sh
export POSTGRES_PASSWORD
POSTGRES_PASSWORD=$(<password)
bash rollout.sh "$SHA"
before=$(session start)
bash rollout.sh "$SHA"
export SLOT=green
after=$(session resume)
[[ -n $before && $before == "$after" ]]
echo "Active session, user and absolute expiry preserved"
for service in frontend backend; do
  id=$(docker compose -p "adaptiq-$SLOT" ps -q "$service")
  [[ $(docker inspect -f '{{.Config.Image}}' "$id") == "adaptiq-$service:$SHA" ]]
done
echo "Both running images have the commit tag"
curl -fsS http://127.0.0.1:8080/account-setup | grep -q '<title>Practice setup'
curl -fsS http://127.0.0.1:8080/app.html | grep '<title>AdaptIQ' >/dev/null

check_green() {
  for attempt in {1..15}; do
    if curl -fsS -D headers http://127.0.0.1:8080/api/health | grep -q '"status":"ok"' &&
       grep -qi "^X-Release: $SHA" headers && grep -qi '^X-Slot: green' headers; then
      return 0
    fi
    sleep 1
  done
  return 1
}
check_green

# Reject the real HTTP response only after the proxy has switched to blue.
mkdir probes
cat >probes/curl <<'EOF'
#!/usr/bin/env bash
"$REAL_CURL" "$@" || exit 1
if grep -qi '^X-Slot: blue' headers; then
  echo "Rejected blue response" >&2
  exit 1
fi
EOF
chmod +x probes/curl
if REAL_CURL=$(command -v curl) PATH="$PWD/probes:$PATH" bash rollout.sh "$SHA" >rollback.log 2>&1; then
  echo "Expected a failed health check"
  exit 1
fi
grep -q 'Rejected blue response' rollback.log
check_green
[[ $(session resume) == "$before" ]]
echo "Health failure restored green with the original session"

docker run -d --name adaptiq-recovery-db --network adaptiq-data \
  -e POSTGRES_USER=adaptiq -e POSTGRES_PASSWORD postgres:17
trap 'docker rm -f adaptiq-recovery-db >/dev/null' EXIT
for attempt in {1..30}; do
  if docker exec adaptiq-recovery-db pg_isready -h 127.0.0.1 -U adaptiq >/dev/null; then break; fi
  sleep 1
done
docker exec adaptiq-db pg_dump -Fc -U adaptiq adaptiq |
  docker exec -i adaptiq-recovery-db pg_restore --exit-on-error -U adaptiq -d adaptiq
restored=$(docker compose -p "adaptiq-$SLOT" exec -T \
  -e "DATABASE_URL=postgresql+psycopg://adaptiq:$POSTGRES_PASSWORD@adaptiq-recovery-db/adaptiq" \
  backend python - resume <session.py)
[[ $restored == "$before" ]]
echo "Restored PostgreSQL backup preserved the sample session"

# Simulate an unknown schema revision on the disposable database.
docker exec adaptiq-db psql -U adaptiq -v ON_ERROR_STOP=1 \
  -c "UPDATE alembic_version SET version_num='unknown_revision'"
if bash rollout.sh "$SHA" >failure.log 2>&1; then
  echo "Expected migration failure"
  exit 1
fi
grep -F unknown_revision failure.log
check_green
echo "Migration failure left green serving traffic"
