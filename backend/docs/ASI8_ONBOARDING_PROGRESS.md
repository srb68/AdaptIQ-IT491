# A&SI-8 Tester Onboarding Progress

## Decision

**Approved: an in-app supervisor dashboard backed by PostgreSQL.** The
dashboard reuses the project's organization-scoped permissions and avoids
duplicating tester progress in a separately shared spreadsheet.

## Proposed data fields

| Field | Purpose | Source / constraints |
|---|---|---|
| `tester_id` | Pseudonymous participant identifier | Random UUID; never a name, email, or Clerk ID in the dashboard. |
| `cohort_id` | Which testing cohort the participant joined | Non-identifying project-assigned code. |
| `onboarding_status` | Latest completed milestone | Allowlisted enum: `verified`, `setup_started`, `setup_completed`, `walkthrough_completed`, `walkthrough_skipped`. |
| `last_activity_at` | When the latest accepted milestone was recorded | Server-generated UTC timestamp; do not accept client clocks. |

Do not store disability information, resume or interview content, passwords,
authentication tokens, names, or email addresses in the progress record or
dashboard response. The progress table keeps the authenticated account's
internal UUID only to ensure a participant can update their own row and to
prevent duplicates. It is never returned by the supervisor API. The generated
`tester_id` is the only participant identifier shown to supervisors.

## Access and updates

- Require Clerk authentication for the dashboard and every progress endpoint.
- Add an explicit `onboarding:progress:view` permission. Grant it only to
  approved supervisor roles within their assigned organization. Do not treat
  frontend hiding as authorization; enforce organization membership and the
  permission in Flask on every request.
- Allow a tester to update only their own record. Coaches have read-only access;
  organization admins can correct or delete a row within their organization.
- Keep one progress row per `(organization_id, user_id)` with a database
  unique constraint. The server-issued tester ID remains stable for that row;
  retries resolve through the authenticated account and update that same row.
  Validate
  allowed status transitions so delayed retries cannot move a participant
  backward.
- Generate `last_activity_at` on the server when an update is accepted. A
  repeated same-status update refreshes the timestamp but does not create a
  duplicate row.

## Correction, deletion, and retention

- A tester can request a correction or deletion through the study contact
  provided in the participant notice.
- An organization admin verifies the tester ID, corrects the status through
  the progress endpoint, or deletes the participant row. Do not put correction
  narratives or participant identity into progress fields.
- At cohort close, an organization admin deletes that cohort's rows from the
  dashboard. This is the approved retention point; the progress view has no
  export or long-term archive.
- If a participant opts out, they can decline consent before tracking starts or
  stop using the feature and request deletion through the study supervisor.
  Ensure operational logs do not retain the request payload.

## Participant notice

Show this before creating or updating a progress record:

> We record a random tester ID, your cohort, your onboarding milestone, and the
> time that milestone was reached so project supervisors can find setup
> problems. We do not include your name, email, disability information,
> interview content, password, or authentication token in this progress view.
> The service stores an internal account ID to ensure only your account can
> update your row; it is not shown to supervisors. Only authorized supervisors
> in your organization can view the progress fields. Participation is
> optional; you can stop or request a correction or deletion by contacting
> the study supervisor who shared your tester link. The project deletes cohort
> progress when the cohort closes. Progress tracking does not capture your
> screen, microphone, or interview answers; the practice app may use the camera
> or microphone separately if you enable those features.

The server stores the notice version and acknowledgement timestamp for each
tracked row.

## Implemented policy

- The participant notice is shown before the first record is created. Declining
  keeps the user in practice without sending progress updates.
- `coach` and `organization_admin` receive `onboarding:progress:view` within
  organizations where their roles are assigned. Only `organization_admin`
  receives `onboarding:progress:manage`; candidates can write their own progress.
- Repeated updates use one record per organization/account. Same-status updates
  refresh activity time; delayed earlier statuses cannot move the record
  backward.
- Dashboard responses include only `tester_id`, `cohort_id`,
  `onboarding_status`, and `last_activity_at`.

## Operation

- Open `onboarding-dashboard.html` while signed in. The dashboard lists only
  organizations where the current account has `onboarding:progress:view`.
- Enter a cohort code and copy the generated tester link. The app shows the
  participant notice before sending the first progress update.
- Status updates use the allowlist above and are written by the app after
  verification, setup start/completion, and walkthrough completion or skip.
  Registration and verification-pending states are not collected by this
  implementation.
- Same-state retries are no-ops. A delayed earlier state cannot move progress
  backward. The database's `(organization_id, user_id)` unique constraint
  prevents duplicate tester rows.
- An organization admin can correct an individual status from the dashboard,
  delete one tester row, or filter a cohort and delete its records at cohort
  close. Coaches have read-only access. Corrections change the status and
  activity timestamp; the system does not collect correction narratives.
- Deletion is permanent in the progress table. Cascading deletion of a user or
  organization also removes linked progress. No export/archive is implemented.

## Deployment

1. Apply the Alembic migration with `alembic upgrade head`.
2. Run `python seed_permissions.py` so candidate, coach, and organization admin
   roles receive the scoped permissions in `seed_permissions.py`.
3. Configure `CORS_ALLOWED_ORIGINS` for the deployed frontend and set
   `apiBaseUrl` in the public frontend config. The dashboard defaults to the
   existing local development URLs when these are unset.
4. Ensure only approved cohort codes are placed in tester invite links. Replace
   the generic study-supervisor contact in the participant notice process with
   the contact given to that cohort.
