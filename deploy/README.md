# Staging

Use a dedicated x86-64 Linux host with Docker Engine enabled at boot, Docker Compose v2.30+, Bash, curl, tar, flock, SSH and outbound access to Docker Hub. Give a dedicated SSH account Docker access (equivalent to root), a private home directory and the deploy public key. Forward the staging HTTPS origin to 127.0.0.1:8080 on this host. Keep the same origin and Clerk instance across releases. Reserve space for two application stacks and the compressed image transfer.

Create the GitHub Actions environment `staging`, restrict it to main, and set these environment secrets.

| Secret | Value |
|---|---|
| STAGING_SSH_TARGET | deploy-user@hostname on port 22 |
| STAGING_SSH_KEY | Multiline private key for that account |
| STAGING_KNOWN_HOSTS | OpenSSH host key line verified with the host administrator |
| STAGING_POSTGRES_PASSWORD | Stable random hex string, e.g. output of `openssl rand -hex 32` |
| STAGING_BACKEND_ENV | Raw multiline KEY=value entries for CLERK_SECRET_KEY, CLERK_AUTHORIZED_PARTIES (staging origin), CLERK_AUDIENCE, CLERK_ISSUER and CLERK_WEBHOOK_SIGNING_SECRET |

Set the environment variable `STAGING_CLERK_PUBLISHABLE_KEY` for Vite builds. Use fresh staging credentials. Keep DATABASE_URL out of the raw environment file. The rollout supplies it. Runtime credentials stay in the account's private ~/adaptiq directory and Docker container configuration.

For staging coaching, add `ANTHROPIC_API_KEY` and any optional coaching settings to `STAGING_BACKEND_ENV`. The rollout provisions a private Redis instance shared by Flask and the worker. It starts the active slot's worker after the gateway probes pass. Queue data expires and can be lost if Redis restarts.

Protect main against direct pushes if only merges should deploy. Each main push runs the checks again. The deployment job transfers SHA-tagged images over SSH. The first deployment provisions PostgreSQL 17 with a new named volume `adaptiq-data`. Import any existing staging database before cutover. Back up that volume and coordinate password rotation with PostgreSQL.

Each rollout replaces the inactive stack, runs Alembic once, seeds permissions, then checks the candidate before reloading Nginx. Use backward-compatible migrations because the existing stack serves traffic during upgrades. Failed post-switch probes restore the prior proxy configuration when available. Database changes remain in place. Inspect ~/adaptiq/gateway/nginx.conf and `docker ps` to identify the live stack. Monitor disk space and prune obsolete images periodically.

## Session verification

The disposable CI rehearsal checks the remote lock, running image tags and PostgreSQL session continuity with a simulated active Clerk response. It rejects health responses after traffic reaches the new slot and verifies that the gateway returns to the previous healthy slot with the same session. Finally it introduces an unknown migration revision and checks that traffic stays on the healthy slot. Never run the rehearsal on staging.

For live verification, use a test account with a valid Clerk session. Call /api/auth/me with its current bearer token before and after deployment using the application's token helper. Confirm HTTP 200, unchanged clerk_user_id and clerk_session_id, and a changed X-Release matching the deployed SHA. Allow normal token renewal. Confirm logout still denies access. Record the release and result without tokens. See [session policy](../backend/docs/SESSION_MANAGEMENT.md).
