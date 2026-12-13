import os
from functools import wraps

from clerk_backend_api import (
    AuthenticateRequestOptions,
    authenticate_request,
)
from dotenv import load_dotenv
from flask import current_app, g, jsonify, request
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from auth.clerk_sync import ClerkAccountLinkRequired, provision_verified_clerk_user
from auth.session_sync import (
    SessionAccessDenied,
    SessionVerificationUnavailable,
    resolve_clerk_session,
)
from db.connection import SessionLocal
from db.models import User

load_dotenv()



def auth_error(code, message, status):
    """Return a consistent authentication error."""
    response = jsonify({
        "error": {
            "code": code,
            "message": message,
        },
        "sign_in_required": status == 401,
    })

    response.status_code = status
    response.headers["Cache-Control"] = "no-store"

    if status == 401:
        response.headers["WWW-Authenticate"] = "Bearer"

    return response


def clerk_required(view):
    """Require a valid Clerk token and PostgreSQL session."""

    @wraps(view)
    def wrapper(*args, **kwargs):
        secret_key = os.getenv("CLERK_SECRET_KEY")

        authorized_parties = [
            origin.strip()
            for origin in os.getenv(
                "CLERK_AUTHORIZED_PARTIES", ""
            ).split(",")
            if origin.strip()
        ]
        local_origins = {"http://localhost:8080", "http://127.0.0.1:8080"}
        local_dev = (
            os.getenv("CLERK_LOCAL_DEV_SIGN_IN") == "1"
            and (secret_key or "").startswith("sk_test_")
            and f"http://{request.host}" in local_origins
        )

        if (
            not secret_key
            or not authorized_parties
            or (not local_dev and not os.getenv("CLERK_AUDIENCE"))
        ):
            return auth_error(
                "AUTH_NOT_CONFIGURED",
                "Authentication unavailable",
                503,
            )

        # Verify the Clerk-issued token.
        try:
            audience = os.getenv("CLERK_AUDIENCE")
            state = authenticate_request(
                request,
                AuthenticateRequestOptions(
                    secret_key=secret_key,
                    authorized_parties=authorized_parties,
                    audience=audience,
                    accepts_token=["session_token"],
                ),
            )
            if local_dev and audience and not state.is_signed_in:
                # PyJWT accepts an absent audience here and rejects a token with an unexpected one.
                state = authenticate_request(
                    request,
                    AuthenticateRequestOptions(
                        secret_key=secret_key,
                        authorized_parties=authorized_parties,
                        accepts_token=["session_token"],
                    ),
                )
        except Exception:  # noqa: BLE001 - Return an authentication service error for Clerk SDK failures.
            return auth_error(
                "AUTH_SERVICE_ERROR",
                "Authentication unavailable",
                503,
            )

        if not state.is_signed_in:
            if local_dev and request.headers.get("Authorization"):
                reason = getattr(state, "reason", None)
                current_app.logger.warning("Local Clerk token rejected: %s", getattr(reason, "name", "unknown"))
            return auth_error(
                "UNAUTHORIZED",
                "Invalid or expired authentication",
                401,
            )


        # These claims come from the Clerk-verified token.
        payload = state.payload or {}
        if local_dev and payload.get("azp") not in local_origins.intersection(authorized_parties):
            return auth_error("UNAUTHORIZED", "Invalid authentication origin", 401)

        expected_issuer = os.getenv("CLERK_ISSUER")

        if not expected_issuer:
            return auth_error(
                "AUTH_NOT_CONFIGURED",
                "Authentication unavailable",
                503,
            )

        if payload.get("iss") != expected_issuer:
            if local_dev:
                current_app.logger.warning("Local Clerk token issuer did not match CLERK_ISSUER")
            return auth_error(
                "UNAUTHORIZED",
                "Invalid authentication token",
                401,
            )

        clerk_user_id = payload.get("sub")
        clerk_session_id = payload.get("sid")

        if not clerk_user_id or not clerk_session_id:
            return auth_error(
                "UNAUTHORIZED",
                "Missing authenticated identity",
                401,
            )

        # Validate user and session in PostgreSQL.

        # Validate the verified Clerk identity in PostgreSQL.
        try:
            with SessionLocal.begin() as db:
                if (
                    local_dev
                    and db.scalar(select(User.id).where(User.clerk_user_id == clerk_user_id)) is None
                    and not provision_verified_clerk_user(db, secret_key, clerk_user_id)
                ):
                    return auth_error("EMAIL_VERIFICATION_REQUIRED", "Verify your primary email to continue.", 403)
                user = resolve_clerk_session(
                    db,
                    clerk_user_id,
                    clerk_session_id,
                )

                # Store the authenticated identity for
                # use by protected Flask routes.
                g.user_id = user.id
                g.clerk_user_id = clerk_user_id
                g.clerk_session_id = clerk_session_id

        except ClerkAccountLinkRequired:
            return auth_error("ACCOUNT_LINK_REQUIRED", "This email belongs to another account.", 409)
        except SessionAccessDenied:
            if local_dev:
                current_app.logger.warning("Local Clerk session was rejected by the account/session policy")
            return auth_error(
                "SESSION_ACCESS_DENIED",
                "Your account or session is no longer authorized. Please sign in again.",
                401,
            )
        except SessionVerificationUnavailable:
            return auth_error(
                "SESSION_VERIFICATION_UNAVAILABLE",
                "Unable to verify your session. Please try again.",
                503,
            )

        except SQLAlchemyError:
            return auth_error(
                "DATABASE_UNAVAILABLE",
                "Authentication temporarily unavailable",
                503,
            )

        return view(*args, **kwargs)

    return wrapper
