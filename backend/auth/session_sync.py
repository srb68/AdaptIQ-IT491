from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from auth.clerk_session_revoke import get_clerk_session_details
from db.models import Session, User


class SessionAccessDenied(Exception):
    pass

class SessionVerificationUnavailable(Exception):
    pass

def resolve_clerk_session(
    db,
    clerk_user_id: str,
    clerk_session_id: str,
):
    """
    Resolve a verified Clerk identity to a local session.

    Call only AFTER Clerk has verified the token.
    The caller manages the database transaction.
    """
    if not clerk_user_id or not clerk_session_id:
        raise SessionAccessDenied()

    now = datetime.now(UTC)

    # Lock the user so concurrent requests cannot
    # create duplicate local sessions.
    user = db.scalar(
        select(User)
        .where(User.clerk_user_id == clerk_user_id)
        .with_for_update()
    )

    if user is None or not user.is_active:
        raise SessionAccessDenied()

    # Check the session directly with Clerk.
    # Fail closed if Clerk cannot verify it.
    try:
        details = get_clerk_session_details(
            clerk_session_id
        )
    except Exception as exc:
        raise SessionVerificationUnavailable() from exc

    # Ensure the Clerk session belongs to this user
    # and remains active.
    if (
        details["user_id"] != clerk_user_id
        or details["status"] != "active"
    ):
        raise SessionAccessDenied()

    created_at = details["created_at"]

    # Never accept a missing or invalid creation time.
    if not isinstance(created_at, datetime):
        raise SessionVerificationUnavailable()

    if created_at.tzinfo is None:
        raise SessionVerificationUnavailable()

    # Reject sessions that existed before logout-all.
    cutoff = user.sessions_revoked_before

    if cutoff is not None:
        if cutoff.tzinfo is None:
            raise SessionVerificationUnavailable()

        if created_at <= cutoff:
            raise SessionAccessDenied()

    session = db.scalar(
        select(Session).where(
            Session.clerk_session_id == clerk_session_id
        )
    )

    if session is None:
        # Initial local session policy. Coordinate these
        # values with the team's Clerk session settings.
        session = Session(
            user_id=user.id,
            clerk_session_id=clerk_session_id,
            expires_at=now + timedelta(hours=8),
            idle_expires_at=now + timedelta(minutes=30),
            last_activity_at=now,
        )

        db.add(session)
        db.flush()

    else:
        if session.user_id != user.id:
            raise SessionAccessDenied()

        if session.revoked_at is not None:
            raise SessionAccessDenied()

        if session.expires_at <= now:
            raise SessionAccessDenied()

        if session.idle_expires_at <= now:
            raise SessionAccessDenied()

        session.last_activity_at = now
        session.idle_expires_at = min(
            now + timedelta(minutes=30),
            session.expires_at,
        )

    return user
