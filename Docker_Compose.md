# Docker Commands

Docker Desktop is a requiremnet in order to run these commands

## Start Service:
docker compose --env-file backend/.env up --build -d

## Stop Service:
docker compose --env-file backend/.env down

## View Service Logs:
docker compose --env-file backend/.env logs -f