# A&SI-3 Onboarding Activity

## Events and fields

The backend records only these event types:

| Event | Fields | When recorded |
|---|---|---|
| `sign_in` | Event type, server timestamp | After Clerk validates a signed-in session. A keyed fingerprint of the verified Clerk session ID deduplicates repeats; the session ID and token are not stored. |
| `onboarding_started` | Event type, server timestamp | When a user enters the setup wizard. |
| `step_completed` | Event type, step ID, server timestamp | When the user continues past a setup step or starts practice from the final step. |
| `step_skipped` | Event type, step ID, server timestamp | When the user chooses “Skip this step.” |
| `onboarding_completed` | Event type, server timestamp | When the user starts the interview after setup. |

Step IDs are restricted to `job_details`, `interview_type`, and `customize`.
Every event also has an internal random event ID and an account foreign key.
The event API accepts no client timestamp or free-form payload. Event records do
not contain names, email addresses, passwords, verification links, access or
refresh tokens, resume text, interview questions, or interview answers.

## Resume state

`onboarding_states` stores a random tester ID, the last completed step, the
current onboarding status, and the time the state last changed. When a signed-in
user returns to setup, the app resumes at the step after the last completed or
skipped step. Guests can use setup but their activity is not sent to the API.
Step completion events are queued in the current browser tab and retried after
sign-in or reconnection; each event has a random idempotency key.

## Access

- A signed-in participant can read their own resume state and submit events for
  their own account. Clerk authentication resolves the account; the client
  cannot choose another account ID.
- Coaches and organization administrators with the
  `onboarding:activity:view` permission can read pseudonymous events for users
  who belong to their organization. The response contains a random tester ID,
  event type, allowlisted step ID, and server timestamp. It excludes account
  IDs, names, and email addresses.
- The permission is checked by Flask against the caller's organization role on
  every request. Seed the new permission with `python seed_permissions.py`.
- Database operators can access stored event and resume state as part of their
  normal privileged database access. Such access should be limited to approved
  project operators and audited under the deployment's database policy.

## Retention and corrections

Event records are retained for 90 days. Expired events are pruned during event
ingest and by scheduling `python prune_onboarding_events.py` at least daily.
The compact resume state remains until the user account is deleted; account
deletion cascades to both tables. A user can restart onboarding, which resets
the saved step after a completed flow. Corrections to historical events are
not supported; an inaccurate event expires within 90 days. The user-facing
resume state can be corrected by the project database operator if necessary.

## Deployment

1. Apply the migration with `alembic upgrade head`.
2. Run `python seed_permissions.py` to grant the activity-view permission to
   coaches and organization administrators.
3. Set the browser-safe `apiBaseUrl` in `config.js` for the deployed backend.
4. Set `CORS_ALLOWED_ORIGINS` to the deployed frontend origin or origins.
5. Schedule `python prune_onboarding_events.py` to run daily. Ingest also
   deletes expired rows as a backup.
