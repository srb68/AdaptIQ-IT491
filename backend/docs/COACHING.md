# Coaching API

`POST /api/v1/coaching` streams coaching feedback for a signed-in student. It uses the same Clerk and PostgreSQL identity checks as `/api/auth/me`. Help requests, automatic in-session tips, and feedback on coding results share one quota per student.

## Local setup

Set up Clerk and PostgreSQL using [the Clerk setup guide](../../CLERK_SETUP.md). Complete student provisioning and verify that a signed-in request to `/api/auth/me` succeeds. Install the backend dependencies from `backend/requirements.txt` and add these settings to the backend environment.

| Variable | Purpose |
| --- | --- |
| `REDIS_URL` | Redis connection shared by all Flask workers, for example `redis://127.0.0.1:6379/0`. |
| `COACHING_RATE_LIMIT_COUNT` | Positive integer. Defaults to 10 admitted requests per student. |
| `COACHING_RATE_LIMIT_WINDOW_SECONDS` | Positive integer. Defaults to 60 seconds. |
| `ANTHROPIC_API_KEY` | Server-side key used by Flask for in-session coaching. |

Start Flask on port 5000 from `backend` with `python -m flask --app app:create_app run`. From the repository root, run `python -B local_server.py` and open `http://localhost:8000`. The preview server forwards the coaching route to Flask. Use `--api-port` if Flask uses a different port. Deployed frontends should forward the same path to Flask and allow streaming through their reverse proxy.

## Request and quota behavior

Send JSON with `requestType` set to `help`, `intervention`, or `sandbox_feedback`, plus the relevant context. Help uses `questionText`. Interventions use `flagType` and an optional `ces` score. Coding feedback uses `sandboxResult` with `passed` and `total`, and optional `timeComplexity` and `spaceComplexity`. Any request can include `profileId` and a list of supported `weaknesses`. Help and interventions can include a bounded transcript and resume excerpt. The body limit is 16 KiB. Successful responses use `text/event-stream`.

The first admitted request starts the Redis window. Admitted requests count even if Anthropic subsequently fails. When the student reaches the limit, Flask returns `429` and a `Retry-After` header without contacting Anthropic. The window expiration makes the full quota available again. Redis stores the student's quota counter and its expiration.

If Redis is unavailable, Flask returns `503` with `COACHING_QUOTA_UNAVAILABLE` and skips Anthropic. A missing Redis URL or Anthropic key returns `503` with `COACHING_NOT_CONFIGURED`. When Redis becomes available again, Flask resumes checking the counters Redis holds. Guest practice still uses built-in coaching messages.

## Verify the quota

With the backend dependencies and `pytest` installed, set `TEST_REDIS_URL` to an isolated Redis instance and run `python -m pytest tests/test_coaching.py -q` from `backend`. The suite simulates Clerk and Anthropic. The Redis integration test sends concurrent requests through two Flask app instances and verifies the shared limit, independent student quotas, and expiration.
