from clerk_backend_api import Clerk
from sqlalchemy import func, select

from auth.session_sync import SessionVerificationUnavailable
from db.models import User


class ClerkAccountLinkRequired(ValueError):
    """The verified email belongs to a different local identity."""


def provision_verified_clerk_user(db, secret_key, clerk_user_id):
    try:
        with Clerk(bearer_auth=secret_key) as clerk:
            user = clerk.users.get(user_id=clerk_user_id, timeout_ms=5000)
    except Exception as exc:
        raise SessionVerificationUnavailable() from exc

    for address in user.email_addresses:
        if (
            address.id == user.primary_email_address_id
            and address.verification
            and address.verification.status == "verified"
        ):
            return sync_clerk_user(db, clerk_user_id, address.email_address)
    return None


def sync_clerk_user(db, clerk_user_id, email):
    """Create or update the database user linked to Clerk."""

    email = email.strip().lower() if isinstance(email, str) else ""
    if not clerk_user_id or not email:
        raise ValueError("Clerk user ID and email are required")

    user = db.scalar(
        select(User).where(
            User.clerk_user_id == clerk_user_id
        )
    )

    if user is not None:
        return user

    # Avoid silently linking an existing account
    # based only on an email address.
    existing_email = db.scalar(
        select(User).where(func.lower(User.email) == email)
    )

    if existing_email is not None:
        raise ClerkAccountLinkRequired(
            "Existing email requires account linking"
        )

    user = User(
        clerk_user_id=clerk_user_id,
        email=email,
        is_active=True,
    )

    db.add(user)
    db.flush()

    return user
