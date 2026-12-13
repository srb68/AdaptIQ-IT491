# AdaptIQ Flask Authentication

## Overview

AdaptIQ uses Clerk for user authentication and PostgreSQL
for application-specific user and session validation.

Protected Flask endpoints use the `@clerk_required` decorator.

## Authentication flow

1. The frontend uses Clerk's sign-up/sign-in components to create or authenticate
   an account. Clerk retains the session in the browser and handles email
   verification, verification link expiry, single-use links, resend throttling,
   and password-recovery flows. A trusted provider that confirms its email does
   not need another verification email.
2. Clerk issues an authenticated session token.
3. The frontend sends the token to the Flask backend.
4. Flask verifies the token using Clerk's Python SDK.
5. Flask validates the user and session in PostgreSQL.
6. The protected endpoint executes only if authorization succeeds. The local
   account is provisioned only after Clerk reports a verified primary email.

## Protecting Coaching Routes

Justin can protect a Flask route using:

```python
from flask import Blueprint, g, jsonify
from auth.clerk_auth import clerk_required

coaching_bp = Blueprint("coaching", __name__)

@coaching_bp.get("/api/coaching/profile")
@clerk_required
def coaching_profile():
    return jsonify({
        "user_id": str(g.user_id),
        "authenticated": True,
    })
```

The blueprint must also be registered in the shared Flask application.

## Authenticated Identity

After successful authentication:

- `g.user_id` contains the internal PostgreSQL user UUID.
- `g.clerk_user_id` contains the verified Clerk user ID.
- `g.clerk_session_id` contains the verified Clerk session ID.

Use `g.user_id` to scope database queries to the authenticated user.

Authentication alone does not grant access to other users'
coaching records. Routes must enforce ownership and authorization.
The browser's application-tracker data is stored under a Clerk-user-specific
local key; any server-side account or setup data must be queried using
`g.user_id` and enforce ownership in the route/database query.

## Email verification gate

Every endpoint protected by `@clerk_required` requires a local account linked
to a verified Clerk primary email. This currently covers `/api/auth/me`, both
logout endpoints, organization permission lookups, and any future protected
feature route. Configure new protected routes with `@clerk_required`.
`/api/health` and `/api/rate-limit-demo` are public and do not expose account
data.

Configure Clerk webhooks for `user.created` and `user.updated`. Unverified
creation events are acknowledged but do not provision an account; a verified
update provisions it. Clerk's sign-up UI provides the resend action and the
recovery step for expired or invalid verification links.

## Authentication Errors

The backend returns structured JSON errors:

- `401 UNAUTHORIZED`: Missing, invalid, or expired authentication.
- `403 ACCESS_DENIED`: Account or local session is not authorized.
- `503 AUTH_NOT_CONFIGURED`: Authentication configuration missing.
- `503 DATABASE_UNAVAILABLE`: Authentication database unavailable.

## Environment Configuration

Required backend environment variables:

- `DATABASE_URL`
- `CLERK_SECRET_KEY`
- `CLERK_ISSUER`
- `CLERK_AUDIENCE`
- `CLERK_AUTHORIZED_PARTIES`

Webhook synchronization additionally requires:

- `CLERK_WEBHOOK_SIGNING_SECRET`

Never commit actual credentials to Git.

## Testing

Run the backend tests:

```bash
python -m pytest tests/ -v
```

## Integration Notes

Clerk user records are synchronized to PostgreSQL through
verified account events.

The frontend must send supported Clerk session tokens.

The frontend and backend teams must agree on the token
audience and authorized origins.

Live Clerk sign-in, webhook delivery, and account lifecycle
integration must be verified before production deployment.
