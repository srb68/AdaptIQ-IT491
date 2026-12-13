# AdaptIQ acceptance checklist

Rechecked all 38 tickets on December 12, 2026, against the current local checkout and running Docker stack. The test database and Redis instance were disposable. Coaching tests used mocked AI responses, and the earlier rollout rehearsal used simulated Clerk sessions.

The current backend passed 116 tests, the React frontend passed 6 tests, and the root suites passed 33 Node tests and 9 Python tests. Lint, TypeScript checks, the frontend production build, and both Docker image builds passed. A fresh database migrated to a single Alembic head and a second run applied no further revisions.

The running stack returned HTTP 200 for the homepage, interview studio, account setup, supervisor dashboard and health endpoint. The protected identity, preference and onboarding endpoints returned HTTP 401 to unauthenticated requests. The local database contained a Clerk-linked account, a local session and a recorded sign-in event from local use. These observations cover local session acceptance and audit logging. Verification email delivery, live AI responses, and the complete authenticated browser journeys still need direct checks.

| Checklist item | Implementation and verification | Open criteria |
| --- | --- | --- |
| PY&DS-1 | Input, timing, required fields, sample and privacy rules are documented. | Teammate sign-off on the format and handling. |
| PY&DS-2 | The Python reader validates input, orders transcript timing by answer and handles empty sessions. | |
| PY&DS-3 | Configurable comparison with a personal baseline. Python and browser parity tests passed. | |
| PY&DS-4 | Timed pauses and possible restart cues are covered by fixtures, including missing timing and answer boundaries. | |
| PY&DS-5 | Dashboard JSON includes answer lengths, statuses and timestamped findings. Tests confirm transcript exclusion. | Dashboard handoff with the team. |
| PY&DS-6 | Neutral messages and optional suggestions are present in results. | Team review and enabling the reviewed wording in the dashboard. |
| PY&DS-7 | Labeled synthetic fixtures with a 250 ms tolerance produced 7 matches, 0 misses and 0 false alarms across four pattern types. | Agree on targets and validate on a larger independent dataset. |
| Flask & API Dev-1 and 2 | Redis-backed per-student limits, HTTP 429, Retry-After and fallback handling passed API tests. | |
| Flask & API Dev-3 | 500 ms telemetry windows, final partial batches, buffer disposal and eight-session isolation passed browser simulations. | Telemetry field selection is still proposed for team sign-off. |
| Flask & API Dev-4 and 5 | Queued responses, bounded capacity, idempotency, ownership and 1.5-second pending behavior passed Redis-backed and browser tests. | Live provider verification. |
| Flask & API Dev-6 and 7 | Circuit breaker, slow responses, failure recovery and concurrent students passed with mocked upstream responses. | |
| L&N-1 and 2 | Both images built. The current homepage, practice studio, supervisor dashboard, React setup route and proxied health endpoint returned HTTP 200. Flask ran as a non-root user. | |
| L&N-3 | Compose built and started the frontend, Flask, PostgreSQL and Redis. Migration and permission seeding ran before Flask started. A separate worker started in the isolated rollout rehearsal. | |
| L&N-4 | Workflow covers frontend and backend lint, tests, build, both images and an isolated database. Equivalent local checks passed. | GitHub's latest main run still reflects the earlier failing revision. No active required-check rules were returned for main. A repository administrator needs to apply the checks rule and the fixes need a GitHub run. |
| L&N-5 and A&P-1 | Fresh migration, upgrade from the preferences revision with a saved sample role, and a no-op rerun succeeded. The database retained its sample row. | Custom refresh-token design remains subject to the A&P-3 decision. |
| L&N-6 | SHA-tagged blue/green promotion, deploy lock and active-session continuity passed locally. | The last staging run failed because the SSH target secret was unset. Live staging, HTTPS and live-session continuity require the staging owner. |
| L&N-7 | The disposable rehearsal verified promotion, post-switch health rollback, failed migration isolation and restoring a PostgreSQL backup into a separate instance with the original sample session. | See the recovery runbook for the earlier additive-migration compatibility rehearsal. |
| L&N-8 | The root README covers networking, setup, CI, deployment, health, logs and recovery. | A teammate needs to follow and sign off on the handoff. |
| A&SI-1 and 2 | Clerk registration/sign-in/sign-out launch paths and backend verified identity provisioning have automated coverage. The local instance recorded a real sign-in and created its local account and session. | Live verification email delivery, expiry, resend, and account recovery with a configured Clerk test tenant. |
| A&SI-3 and 4 | Onboarding event and resume APIs, privacy and retention documentation, authenticated preference reads and updates, defaults and account ownership. | Confirm supported preferences with the interview team and verify retention scheduling in staging. |
| A&SI-5 | The React account setup route connects to authenticated preferences and progress endpoints and links to the existing interview studio. The live legacy question setup retains its separate interview draft. | An HTTP smoke check served the route and JavaScript bundles. The headless browser rendering check timed out. Verify rendering and the signed-in flow with a configured Clerk test tenant. |
| A&SI-6 | The optional walkthrough opens over the dashboard on first practice and waits before starting the timer. Tests cover skip/exit, completion, independent accounts, and reopening from Settings without restarting practice. | Manual keyboard and screen-reader walkthrough. |
| A&SI-7 | Onboarding study procedure and automated invalid-input and interrupted-setup checks. | Consent sessions, record timings and completion, check a real screen reader and expired verification link, and recheck any changes made from findings. |
| A&SI-8 | Pseudonymous tester progress dashboard with backend organization checks, permission-aware navigation and consent notice. | Supervisor approval of fields and cohort rollout. |
| A&P-2, 4 and 5 | Protected Flask routes, organization and record ownership checks, session revocation, account disable and logout have automated coverage. | |
| A&P-3 | Clerk-managed renewal and Flask session expiration are implemented. | The checklist specifies a Flask refresh endpoint and custom rotation/reuse detection. These remain open unless the team approves the Clerk design as equivalent. |
| A&P-6, 7 and 8 | React auth provider is mounted for account setup. Frontend tests cover shared refresh and simulated practice continuity. The existing studio retains its session guard. | Verify actual token expiry and recovery in a full signed-in practice session and confirm progress behavior when reauthentication requires leaving the page. |

Implementation references include the [analytics contract](analytics-data-contract.md),
[coaching tests](backend/docs/COACHING.md#run-the-queue-tests),
[session policy](backend/docs/SESSION_MANAGEMENT.md),
[onboarding study](frontend/docs/ASI7_ONBOARDING_STUDY.md),
[staging runbook](deploy/README.md), and [recovery runbook](Recovery.md).
