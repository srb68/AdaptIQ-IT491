from sqlalchemy import select

from auth.clerk_session_revoke import (
    revoke_all_clerk_sessions,
)
from auth.session_revoke import (
    disable_user_and_revoke_sessions,
)
from db.connection import SessionLocal
from db.models import User


def disable_account(user_id):
    """
    Disable an account and revoke all its sessions.

    Only call from a trusted administrative workflow
    after checking authorization.
    """
    with SessionLocal.begin() as db:
        user = db.scalar(
            select(User)
            .where(User.id == user_id)
            .with_for_update()
        )

        if user is None:
            return False

        clerk_user_id = user.clerk_user_id

        disable_user_and_revoke_sessions(
            db,
            user_id,
        )

    # Local account is already disabled.
    # Clerk revocation is attempted afterward.
    if clerk_user_id:
        revoke_all_clerk_sessions(clerk_user_id)

    return True
