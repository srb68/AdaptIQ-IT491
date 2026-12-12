from datetime import UTC, datetime
from unittest.mock import MagicMock, patch
from uuid import uuid4

from auth.clerk_session_revoke import revoke_all_clerk_sessions
from auth.session_revoke import revoke_all_local_sessions, revoke_local_session
from auth.session_sync import (
    SessionAccessDenied,
    resolve_clerk_session,
)


def test_revoke_existing_session():
    db = MagicMock()
    user_id = uuid4()

    session = MagicMock()
    session.revoked_at = None
    db.scalar.return_value = session

    result = revoke_local_session(
        db, user_id, "sess_test123"
    )

    assert result is True
    assert session.revoked_at is not None
    assert session.revoked_at.tzinfo is not None


def test_revoke_missing_session():
    db = MagicMock()
    db.scalar.return_value = None

    result = revoke_local_session(
        db, uuid4(), "sess_missing"
    )

    assert result is False


def test_revoke_already_revoked_session():
    db = MagicMock()
    original_time = datetime(
        2026, 11, 1, tzinfo=UTC
    )

    session = MagicMock()
    session.revoked_at = original_time
    db.scalar.return_value = session

    result = revoke_local_session(
        db, uuid4(), "sess_revoked"
    )

    assert result is True
    assert session.revoked_at == original_time


def test_revoked_session_cannot_be_resolved(monkeypatch):
    db = MagicMock()
    user_id = uuid4()

    user = MagicMock()
    user.id = user_id
    user.is_active = True

    session = MagicMock()
    session.user_id = user_id
    session.revoked_at = datetime.now(UTC)

    # First db.scalar() finds the user.
    # Second db.scalar() finds the revoked session.
    db.scalar.side_effect = [user, session]
    monkeypatch.setattr(
        "auth.session_sync.get_clerk_session_details",
        lambda session_id: {
            "user_id": user.clerk_user_id,
            "status": "active",
            "created_at": datetime.now(UTC),
        },
    )
    try:
        resolve_clerk_session(
            db, "user_test123", "sess_test123"
        )
        assert False, "Revoked session was accepted"
    except SessionAccessDenied:
        pass


def test_revoke_all_local_sessions():
    db = MagicMock()

    session_one = MagicMock()
    session_one.revoked_at = None

    session_two = MagicMock()
    session_two.revoked_at = None

    db.scalars.return_value.all.return_value = [
        session_one,
        session_two,
    ]

    count = revoke_all_local_sessions(
        db,
        uuid4(),
    )

    assert count == 2
    assert session_one.revoked_at is not None
    assert session_two.revoked_at is not None
    assert session_one.revoked_at == session_two.revoked_at


def test_revoke_all_sessions_missing_user():
    db = MagicMock()

    count = revoke_all_local_sessions(db, None)

    assert count == 0
    db.scalars.assert_not_called()


def test_revoke_all_clerk_sessions():
    from types import SimpleNamespace

    with (
        patch.dict(
            "os.environ",
            {"CLERK_SECRET_KEY": "test_secret"},
        ),
        patch("auth.clerk_session_revoke.Clerk") as mock_clerk,
    ):
        client = mock_clerk.return_value.__enter__.return_value

        client.sessions.list.return_value = [
            SimpleNamespace(id="sess_one"),
            SimpleNamespace(id="sess_two"),
        ]

        count = revoke_all_clerk_sessions("user_test123")

    assert count == 2

    client.sessions.list.assert_called_once_with(
        user_id="user_test123",
        status="active",
        paginated=True,
        limit=100,
        offset=0,
    )

    assert client.sessions.revoke.call_count == 2
    client.sessions.revoke.assert_any_call(
        session_id="sess_one"
    )
    client.sessions.revoke.assert_any_call(
        session_id="sess_two"
    )


def test_revoke_all_clerk_sessions_requires_user():
    with (
        patch.dict(
            "os.environ",
            {"CLERK_SECRET_KEY": "test_secret"},
        ),
        patch("auth.clerk_session_revoke.Clerk") as mock_clerk,
    ):
        try:
            revoke_all_clerk_sessions("")
            assert False, "Missing user ID was accepted"
        except ValueError:
            pass

        mock_clerk.assert_not_called()
