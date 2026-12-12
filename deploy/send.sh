#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ ${TARGET:?} != -* && ${DB_PASSWORD:?} =~ ^[a-zA-Z0-9_-]+$ ]]
latest=$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)
if [[ $latest != "$GITHUB_SHA" ]]; then
  echo "Skipping superseded commit $GITHUB_SHA"
  exit 0
fi
cd "$RUNNER_TEMP"
printf '%s\n' "${KEY:?}" >identity
printf '%s\n' "${HOST_KEYS:?}" >known_hosts
printf '%s\n' "$DB_PASSWORD" >password
printf '%s\n' "${APP_ENV:?}" >runtime.env
trap 'rm -f identity known_hosts password runtime.env' EXIT
tar cf - images.gz password runtime.env -C "$GITHUB_WORKSPACE/deploy" compose.yml rollout.sh |
  ssh -T -i identity -o IdentitiesOnly=yes -o BatchMode=yes \
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$PWD/known_hosts" "$TARGET" "
      set -eu
      mkdir -p -m 700 adaptiq
      cd adaptiq
      exec 9>deploy.lock
      flock -n 9
      tar xf -
      docker load -i images.gz
      rm images.gz
      bash rollout.sh $GITHUB_SHA
    "
