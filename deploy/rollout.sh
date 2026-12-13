#!/usr/bin/env bash
set -euo pipefail
export SHA=${1:?commit required}
export POSTGRES_PASSWORD
POSTGRES_PASSWORD=$(<password)
[[ $POSTGRES_PASSWORD =~ ^[a-zA-Z0-9_-]+$ ]]
for net in adaptiq-data adaptiq-edge; do
  docker network inspect "$net" >/dev/null 2>&1 || docker network create "$net"
done
if ! docker container inspect adaptiq-redis >/dev/null 2>&1; then
  docker run -d --name adaptiq-redis --restart unless-stopped --network adaptiq-data redis:7-alpine
fi
for i in {1..30}; do
  if docker exec adaptiq-redis redis-cli ping | grep -qx PONG; then break; fi
  sleep 1
done
docker exec adaptiq-redis redis-cli ping | grep -qx PONG
if ! docker container inspect adaptiq-db >/dev/null 2>&1; then
  docker run -d --name adaptiq-db --restart unless-stopped --network adaptiq-data \
    -e POSTGRES_USER=adaptiq -e POSTGRES_PASSWORD -v adaptiq-data:/var/lib/postgresql/data postgres:17
fi
for i in {1..30}; do
  if docker exec adaptiq-db pg_isready -h 127.0.0.1 -U adaptiq >/dev/null; then break; fi
  sleep 2
done

mkdir -p gateway
chmod 755 gateway
export SLOT=blue
if grep -qs web-blue gateway/nginx.conf; then SLOT=green; fi
previous_slot=green
if [[ $SLOT == green ]]; then previous_slot=blue; fi
app() { docker compose -p "adaptiq-$SLOT" -f compose.yml "$@"; }
app --profile coaching down
app run --rm --no-deps -T -w /app/backend backend python -m alembic upgrade head
app run --rm --no-deps -T -w /app/backend backend python -m seed_permissions
app up -d --wait --wait-timeout 90

cat >gateway/next <<EOF
pid /tmp/nginx.pid;
events {}
http {
  server {
    listen 8080;
    location / {
      resolver 127.0.0.11 valid=5s;
      set \$web web-$SLOT:8080;
      proxy_pass http://\$web;
      proxy_set_header Host \$host;
      proxy_set_header X-Forwarded-Proto https;
      add_header X-Release $SHA always;
      add_header X-Slot $SLOT always;
    }
  }
}
EOF
chmod 644 gateway/next
image=adaptiq-frontend:$SHA
mount="$(pwd)/gateway:/gateway:ro"
docker run --rm -v "$mount" --entrypoint nginx "$image" -t -c /gateway/next
docker run --rm --network adaptiq-edge --entrypoint sh "$image" -ec "
  wget -qO- http://web-$SLOT:8080/ | grep -i '<html' >/dev/null
  wget -qO- http://web-$SLOT:8080/api/health | grep -q '\"status\":\"ok\"'
"
if [[ -f gateway/nginx.conf ]]; then cp gateway/nginx.conf gateway/previous; fi
rollback() {
  if [[ -f gateway/previous ]]; then
    mv gateway/previous gateway/nginx.conf
    docker kill -s HUP adaptiq-gateway
  else
    docker rm -f adaptiq-gateway
    rm -f gateway/nginx.conf
  fi
}
trap rollback EXIT
mv gateway/next gateway/nginx.conf
if docker container inspect adaptiq-gateway >/dev/null 2>&1; then
  docker kill -s HUP adaptiq-gateway
else
  docker run -d --name adaptiq-gateway --restart unless-stopped --network adaptiq-edge \
    -p 127.0.0.1:8080:8080 -v "$mount" --entrypoint nginx "$image" -c /gateway/nginx.conf -g 'daemon off;'
fi
for i in {1..15}; do
  if curl -fsS --max-time 4 -D headers http://127.0.0.1:8080/api/health | grep -q '"status":"ok"' &&
     grep -qi "^X-Release: $SHA" headers &&
     grep -qi "^X-Slot: $SLOT" headers &&
     curl -fsS --max-time 4 http://127.0.0.1:8080/ | grep -i '<html' >/dev/null; then
    if grep -qE '^ANTHROPIC_API_KEY=.+$' runtime.env; then
      app --profile coaching up -d --no-deps worker
    fi
    docker ps -q --filter "label=com.docker.compose.project=adaptiq-$previous_slot" \
      --filter label=com.docker.compose.service=worker | xargs -r docker stop
    trap - EXIT
    echo "Serving $SHA on $SLOT"
    exit 0
  fi
  sleep 2
done
exit 1
