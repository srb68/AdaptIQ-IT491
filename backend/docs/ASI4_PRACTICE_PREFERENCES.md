# A&SI-4 Practice Preferences API

## Supported preference set and defaults

The supported set for this implementation is:

| Field | Type | Default | Meaning |
|---|---|---|---|
| `target_role` | String, up to 120 characters | `""` | Role the user wants to practice interviewing for. |
| `audio_feedback_enabled` | Boolean | `true` | Enable audio-derived coaching feedback. This does not grant microphone permission. |
| `video_feedback_enabled` | Boolean | `true` | Enable video-derived coaching feedback. This does not grant camera permission. |
| `pacing_prompts_enabled` | Boolean | `true` | Show or speak prompts about interview pacing. |
| `onboarding_completed` | Boolean | `false` | Whether the user has completed initial setup. |

These defaults preserve the current practice experience while allowing the
frontend to opt a user out of individual feedback channels. Device permissions
remain controlled separately by browser prompts and the user.

## Authentication and ownership

Both endpoints require a Clerk-authenticated session and resolve the account on
the server. The request has no user ID field: callers can retrieve and update
only their own row. Responses are marked `Cache-Control: no-store`.

Use the shared `AdaptIQ_API.authenticatedFetch` wrapper so the Clerk session
token is attached by the client. Do not put tokens in request bodies or URLs.

## Retrieve preferences

`GET /api/user/preferences`

The first request creates a row with defaults if the account has not saved
preferences yet.

```json
{
  "target_role": "",
  "audio_feedback_enabled": true,
  "video_feedback_enabled": true,
  "pacing_prompts_enabled": true,
  "onboarding_completed": false,
  "updated_at": "2026-12-12T15:30:00+00:00"
}
```

## Update preferences

`PATCH /api/user/preferences`

Send one or more allowlisted fields. Omitted values remain unchanged.

```json
{
  "target_role": "Data Analyst",
  "audio_feedback_enabled": false,
  "pacing_prompts_enabled": true,
  "onboarding_completed": true
}
```

The response is the complete saved preference object in the same format as the
GET response.

Validation rules:

- `target_role` must be a string; leading and trailing whitespace is removed.
- `target_role` may be empty and must be at most 120 characters.
- Control characters are rejected.
- Feedback preferences and completion status must be JSON booleans (`true` or
  `false`), not strings or numbers.
- Unknown fields and empty update objects are rejected with HTTP 400.
- Database failures return HTTP 503; unauthenticated requests return HTTP 401.

## Persistence

Preferences are stored in `user_practice_preferences`, keyed by the internal
user account ID. Account deletion cascades to the preference row. Apply the
Alembic migration with `alembic upgrade head` before enabling these endpoints.
