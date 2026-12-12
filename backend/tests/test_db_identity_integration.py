import uuid
from datetime import UTC, datetime, timedelta

import pytest

from auth.db_identity import validate_clerk_identity
from db.models import Session, User


@pytest.fixture
def identity(db):
    now = datetime.now(UTC)

    user = User(
        id=uuid.uuid4(),
        clerk_user_id=f"user_test_{uuid.uuid4().hex}",
        email=f"test_{uuid.uuid4().hex}@example.com",
        is_active=True,
    )

    db.add(user)
    db.flush()

    session = Session(
        id=uuid.uuid4(),
        user_id=user.id,
        clerk_session_id=f"sess_test_{uuid.uuid4().hex}",
        expires_at=now + timedelta(hours=2),
        idle_expires_at=now + timedelta(minutes=30),
    )

    db.add(session)
    db.flush()

    return user, session


def test_valid_identity(db, identity):
    user, session = identity

    result = validate_clerk_identity(
        db, user.clerk_user_id, session.clerk_session_id
    )

    assert result is not None
    assert result.id == user.id


def test_disabled_user(db, identity):
    user, session = identity
    user.is_active = False
    db.flush()

    assert validate_clerk_identity(
        db, user.clerk_user_id, session.clerk_session_id
    ) is None


def test_revoked_session(db, identity):
    user, session = identity
    session.revoked_at = datetime.now(UTC)
    db.flush()

    assert validate_clerk_identity(
        db, user.clerk_user_id, session.clerk_session_id
    ) is None



def test_expired_session(db, identity):
    user, session = identity

    session.created_at = (
        datetime.now(UTC) - timedelta(days=2)
    )
    session.expires_at = (
        datetime.now(UTC) - timedelta(days=1)
    )
    session.idle_expires_at = (
        datetime.now(UTC) - timedelta(days=1, hours=1)
    )

    db.flush()

    assert validate_clerk_identity(
        db, user.clerk_user_id, session.clerk_session_id
    ) is None



def test_idle_timeout(db, identity):
    user, session = identity

    now = datetime.now(UTC)

    # Simulate a session created two hours ago.
    session.created_at = now - timedelta(hours=2)

    # Its inactivity deadline passed one minute ago.
    session.idle_expires_at = now - timedelta(minutes=1)

    # The overall session is still valid.
    session.expires_at = now + timedelta(hours=2)

    db.flush()

    assert validate_clerk_identity(
        db,
        user.clerk_user_id,
        session.clerk_session_id,
    ) is None



def test_session_owner_mismatch(db, identity):
    _user, session = identity

    other_user = User(
        id=uuid.uuid4(),
        clerk_user_id=f"user_other_{uuid.uuid4().hex}",
        email=f"other_{uuid.uuid4().hex}@example.com",
        is_active=True,
    )

    db.add(other_user)
    db.flush()

    # Try to pair another user's Clerk identity
    # with the original user's session.
    assert validate_clerk_identity(
        db,
        other_user.clerk_user_id,
        session.clerk_session_id,
    ) is None
