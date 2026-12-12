import os
from datetime import UTC, datetime

from clerk_backend_api import Clerk


def revoke_clerk_session(clerk_session_id: str):
    """
    Revoke a session using Clerk's Backend API.

    Call only with a session ID obtained from a
    successfully verified Clerk identity.

    Raises an exception if Clerk revocation fails.
    """
    secret_key = os.getenv("CLERK_SECRET_KEY")

    if not secret_key:
        raise RuntimeError(
            "CLERK_SECRET_KEY is not configured"
        )

    if not clerk_session_id:
        raise ValueError(
            "Clerk session ID is required"
        )

    with Clerk(bearer_auth=secret_key) as clerk:
        clerk.sessions.revoke(
            session_id=clerk_session_id
        )

    return True


def revoke_all_clerk_sessions(clerk_user_id: str):
    """
    Revoke all active Clerk sessions belonging to a user.

    Raises an exception if listing or revocation fails.
    The caller must handle partial failures.
    """
    secret_key = os.getenv("CLERK_SECRET_KEY")

    if not secret_key:
        raise RuntimeError("Clerk is not configured")

    if not clerk_user_id:
        raise ValueError("Clerk user ID is required")

    with Clerk(bearer_auth=secret_key) as clerk:
        session_ids = []
        offset = 0
        page_size = 100

        # Collect every page before revoking.
        while True:
            sessions = clerk.sessions.list(
                user_id=clerk_user_id,
                status="active",
                paginated=True,
                limit=page_size,
                offset=offset,
            )

            session_ids.extend(
                session.id for session in sessions
            )

            if len(sessions) < page_size:
                break

            offset += page_size

        for session_id in session_ids:
            clerk.sessions.revoke(session_id=session_id)

    return len(session_ids)


def get_clerk_session_details(clerk_session_id: str):
    """
    Retrieve trusted session details directly from Clerk.

    Raises an exception if Clerk cannot be reached.
    """
    secret_key = os.getenv("CLERK_SECRET_KEY")

    if not secret_key:
        raise RuntimeError("Clerk is not configured")

    if not clerk_session_id:
        raise ValueError("Clerk session ID is required")

    with Clerk(bearer_auth=secret_key) as clerk:
        session = clerk.sessions.get(
            session_id=clerk_session_id
        )

    if session is None:
        raise ValueError("Clerk session not found")

    created_at = session.created_at

    # Normalize a Unix timestamp to a datetime.
    # Handle timestamps expressed in seconds or milliseconds.
    if isinstance(created_at, (int, float)):
        if created_at > 100_000_000_000:
            created_at /= 1000

        created_at = datetime.fromtimestamp(
            created_at,
            tz=UTC,
        )

    return {
        "user_id": session.user_id,
        "status": getattr(
            session.status,
            "value",
            session.status,
        ),
        "created_at": created_at,
    }
