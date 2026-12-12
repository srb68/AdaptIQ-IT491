#!/bin/sh
# Sent as the remote SSH command. Standard input carries the release archive.
set -eu
mkdir -p -m 700 adaptiq
cd adaptiq
exec 9>deploy.lock
flock -n -E 75 9
tar xf -
docker load -i images.gz
rm images.gz
bash rollout.sh "${SHA:?}"
