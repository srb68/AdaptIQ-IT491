# Docker Compose

Run these commands from the repository root. Copy `.env.example` to `.env`
for local configuration. See [the root README](README.md#run-the-container-stack)
for Clerk and coaching settings.

```sh
docker compose up -d --build --wait
docker compose ps -a
docker compose logs -f
docker compose down
```
