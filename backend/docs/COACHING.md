# Coaching API

`POST /api/v1/coaching` queues feedback for a signed-in student and returns `202 Accepted` while a separate worker prepares it. Help requests, automatic in-session tips, and feedback on coding results use the same queue and share one quota per student. Guest practice uses built-in tips.

## Local setup

Set up Clerk and PostgreSQL using [the Clerk setup guide](../../CLERK_SETUP.md). Complete student provisioning and verify that a signed-in request to `/api/auth/me` succeeds. Install the backend dependencies from `backend/requirements.txt` and add these settings to the backend environment.

| Variable | Purpose |
| --- | --- |
| `REDIS_URL` | Redis connection shared by the Flask processes and the coaching worker, for example `redis://127.0.0.1:6379/0`. |
| `COACHING_RATE_LIMIT_COUNT` | Positive integer. Defaults to 10 admitted requests per student. |
| `COACHING_RATE_LIMIT_WINDOW_SECONDS` | Positive integer. Defaults to 60 seconds. |
| `COACHING_QUEUE_LIMIT` | Maximum total waiting and claimed requests across students. Defaults to 50. |
| `COACHING_JOB_TTL_SECONDS` | How long each job and its feedback stay useful after admission. Defaults to 45 seconds. |
| `COACHING_CIRCUIT_FAILURE_THRESHOLD` | Consecutive failed or slow provider calls that trigger a pause. Defaults to 3. |
| `COACHING_CIRCUIT_PAUSE_SECONDS` | How long to pause new provider calls. Defaults to 30 seconds. |
| `COACHING_CIRCUIT_SLOW_RESPONSE_MS` | Provider calls at or above this duration count as slow. Defaults to 5000 milliseconds. |
| `ANTHROPIC_API_KEY` | Server-side key used by the worker. Flask checks that the key is configured before admitting a job. |

Start Redis, then run these commands in separate terminals from `backend`.

```powershell
python -m flask --app app:create_app run
python -m coaching_worker
```

From the repository root, run `python -B local_server.py` and open `http://localhost:8000`. The preview forwards coaching submissions, status checks, and cancellations to Flask. Use `--api-port` if Flask uses a different port. In deployment, run the worker as a separate process with the same Redis configuration, and proxy `/api/v1/coaching` and its job paths to Flask.

## Submit and retrieve feedback

Authenticate submission, polling, and cancellation with a token from the same Clerk sign-in session. Flask verifies the Clerk and PostgreSQL identity for each request. A job belongs to the authenticated student, their Clerk session, and the interview UUID. A different student, Clerk session, or interview gets `404` when looking up that job.

Send JSON to `POST /api/v1/coaching` with two UUIDs. Generate `interviewSessionId` once when the interview starts. Generate `requestId` once per logical request and reuse it with the same coaching context if the submission has to be retried.

```json
{
  "interviewSessionId": "cd96c8cd-4005-4851-a468-b23624c8898b",
  "requestId": "0caf564c-5373-4f31-b7ae-0e67c673784d",
  "requestType": "help",
  "questionText": "Tell me about a project."
}
```

`help` uses `questionText`. `intervention` uses `flagType` and an optional `ces` score. `sandbox_feedback` uses `sandboxResult` with `passed` and `total` plus optional `timeComplexity` and `spaceComplexity`. All types accept `profileId` and `weaknesses`. Help and intervention requests can also include a bounded `transcript` and `resumeExcerpt`. The body limit is 16 KiB.

For `202`, the response body has `status: "pending"`, `interviewSessionId`, `requestId`, `expiresInMs`, and `message`. Poll the relative path in `Location` using an authenticated `GET` after the number of seconds in `Retry-After`. The first poll is due in one second, with later pending replies allowing up to two seconds. The path is `/api/v1/coaching/{interviewSessionId}/{requestId}`. The job can be waiting or claimed while the status is pending. A completed job returns `200` with `status: "completed"`, both IDs, and `text`. An identical retry of the original POST returns the same job's status or outcome. Reusing an ID with different coaching context returns `409` with `COACHING_REQUEST_CONFLICT`.

## Student waiting limit

If feedback is still outstanding 1.5 seconds after a coaching request starts, the interview displays “Feedback is taking a little longer. You can keep practicing.” The timer covers authentication, submission, and polling. Flask acknowledges an accepted job immediately with `202`, and the worker continues in the background. Feedback appears when it is ready for the current question. A question change, interview end, or the job's original expiration can end that work as described below.

Queue and provider failures return `status: "unavailable"` with the error response. Flask records the request method, HTTP status, outcome, and duration in milliseconds at INFO level, with server failures at WARNING. The worker records the outcome and duration of each claimed job. These timing records contain only operational fields.

| Outcome | HTTP response |
| --- | --- |
| Student quota reached | `429 COACHING_RATE_LIMITED` with `Retry-After`. |
| Queue full | `503 COACHING_QUEUE_FULL` with `Retry-After`. The job was declined and the student's quota was preserved. |
| Redis unavailable | `503 COACHING_QUEUE_UNAVAILABLE`. Flask cannot admit or retrieve jobs while Redis is unavailable. |
| Redis URL or worker key missing at submission | `503 COACHING_NOT_CONFIGURED`. |
| Provider request failed or provider calls are paused | `502 COACHING_PROVIDER_UNAVAILABLE` with “Coaching feedback is temporarily unavailable.” Treat this as terminal and keep practicing. |
| Feedback expired or was cancelled | `410 COACHING_REQUEST_EXPIRED`. Stop polling. |
| Job missing or owned by another student, Clerk session, or interview | `404 COACHING_REQUEST_NOT_FOUND`. |

## AI service recovery

Flask and the worker share the circuit breaker for Anthropic in Redis. The worker counts timeouts, provider errors, invalid responses, and slow responses as consecutive failures in completion order. A healthy response clears the count. A slow response can still supply feedback if its job is current.

Once the threshold is reached, new submissions get the unavailable response before they spend any quota. Jobs already queued get that response through polling if a worker claims them during the pause. Previously completed results are still available until their usual expiration.

The first job claimed after the pause tests recovery. Other calls stay paused during its 60-second lease. A healthy probe resumes normal calls. A failed or slow probe starts another pause. If the lease expires before the worker records an outcome, the next job can test recovery. Start Flask and all workers with the same positive integer circuit settings and Redis connection.

## Capacity and freshness

Redis atomically checks the request ID, the student's quota, and available capacity before enqueueing. An admitted job spends one request even if it later fails, expires, or is cancelled. Polling and duplicate submissions are free. The first admitted request starts the quota window.

Jobs expire at the original deadline, including completed results. The worker skips expired waiting jobs and discards results that arrive too late. On a question change or interview end, the browser stops polling, ignores late replies, and attempts `DELETE` on the job path. An owner cancellation returns `204` and immediately discards queued input or completed feedback. A worker that already claimed a job can finish its provider request, and the result is discarded. That claim occupies its slot until the worker finishes or the original deadline expires.

Each claim is processed at most once. If a worker exits after claiming a job, it stays pending until its original deadline, when the slot becomes available again. Redis removes the prompt on claim, cancellation, or expiration. The job retains its request fingerprint and state for five minutes after the deadline so an expired retry can return `410` without starting the work again. Once that record expires, the old job is unknown. The browser uses a fresh request ID when the student explicitly asks for a new tip.

## Run the queue tests

Start a test Redis instance and run the coaching suite from `backend`.

```powershell
python -m pip install -r requirements-dev.txt
$env:TEST_REDIS_URL = 'redis://127.0.0.1:6379/0'
python -m pytest tests/test_coaching.py -q
```

Use `-k simultaneous_students` to run the three concurrent coaching tests. The tests use isolated Redis keys, mocked Clerk identities, and mocked Anthropic responses. The pull request backend checks supply a Redis service.

Run the telemetry and practice-flow tests with Node.js 24 from the repository root.

```powershell
node --test tests/telemetry-batches.test.js tests/practice-flow.test.js
```

### Simultaneous practice results

A local run passed all 17 coaching tests against Redis 7 and all 23 telemetry and practice-flow tests. The three concurrent coaching tests also passed five consecutive runs. They simulate eight students across two Flask app instances, with two background worker threads in the queue capacity scenario.

| Safeguard | Observed result |
| --- | --- |
| Student rate limit | Nine simultaneous submissions came from eight students. One student exceeded a two-request quota across sign-in sessions and received `429` with a `Retry-After` consistent with the quota window. The other seven students were admitted. |
| Background work, duplicates, and capacity | Two students polled for pending feedback while both worker slots were occupied. Their duplicate submissions reused the same jobs, and six new submissions received `503 COACHING_QUEUE_FULL`. Each completed result contained only its owner's coaching context. A rejected student could submit again once capacity returned. |
| AI fallback and recovery | A simulated slow response and upstream error opened the shared breaker. Seven initial jobs returned `502`, and eight new submissions received the same fallback while paused. A successful probe after simulated pause expiry let the remaining seven requests complete. |
| Telemetry isolation | Eight interviews received interleaved audio and gaze samples. Each published a separate 500 ms batch with its own session ID and summary values. |
