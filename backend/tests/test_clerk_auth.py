from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import pytest

from app import create_app
from auth.session_sync import SessionAccessDenied


@pytest.fixture(autouse=True)
def clerk_test_settings(monkeypatch):
    monkeypatch.setenv("CLERK_SECRET_KEY", "test-secret")
    monkeypatch.setenv("CLERK_ISSUER", "https://test-clerk.example")
    monkeypatch.setenv("CLERK_AUTHORIZED_PARTIES", "https://adaptiq.study")
    monkeypatch.setenv("CLERK_AUDIENCE", "adaptiq-flask-api")


def test_missing_token():
    app = create_app()
    app.config["TESTING"] = True

    client = app.test_client()

    response = client.get("/api/auth/me")

    assert response.status_code == 401
    assert response.json["error"]["code"] == "UNAUTHORIZED"


@pytest.mark.parametrize("origin,status", [
    ("http://localhost:8080", 200),
    ("https://other.example", 401),
    (None, 401),
])
def test_local_dev_provisions_only_for_a_verified_local_origin(monkeypatch, origin, status):
    monkeypatch.setenv("CLERK_LOCAL_DEV_SIGN_IN", "1")
    monkeypatch.setenv("CLERK_SECRET_KEY", "sk_test_placeholder")
    monkeypatch.setenv("CLERK_AUTHORIZED_PARTIES", "http://localhost:8080")
    user = SimpleNamespace(id=uuid4())
    state = SimpleNamespace(is_signed_in=True, payload={
        "iss": "https://test-clerk.example",
        "sub": "user_test",
        "sid": "sess_test",
        "azp": origin,
    })
    with (
        patch(
            "auth.clerk_auth.authenticate_request",
            side_effect=[SimpleNamespace(is_signed_in=False), state],
        ) as authenticate,
        patch("auth.clerk_auth.SessionLocal") as sessions,
        patch("auth.clerk_auth.provision_verified_clerk_user", return_value=user) as provision,
        patch("auth.clerk_auth.resolve_clerk_session", return_value=user),
    ):
        db = sessions.begin.return_value.__enter__.return_value
        db.scalar.return_value = None
        response = create_app().test_client().get(
            "/api/auth/me", base_url="http://localhost:8080",
        )
        assert response.status_code == status
        assert authenticate.call_args_list[0].args[1].audience == "adaptiq-flask-api"
        assert authenticate.call_args.args[1].audience is None
        if status == 200:
            provision.assert_called_once_with(db, "sk_test_placeholder", "user_test")
        else:
            sessions.begin.assert_not_called()



def test_disabled_user():
    app = create_app()
    app.config["TESTING"] = True

    client = app.test_client()

    fake_clerk_state = SimpleNamespace(
        is_signed_in=True,
        payload={
            "sub": "user_test123",
            "sid": "sess_test123",
            "iss": "https://test-clerk.example",
        },
    )

    with (
        patch.dict(
            "os.environ",
            {
                "CLERK_ISSUER": "https://test-clerk.example",
                "CLERK_SECRET_KEY": "test-secret",
                "CLERK_AUTHORIZED_PARTIES": "https://adaptiq.study",
                "CLERK_AUDIENCE": "adaptiq-flask-api",
            },
        ),
        patch(
            "auth.clerk_auth.authenticate_request",
            return_value=fake_clerk_state,
        ),
        patch(
            "auth.clerk_auth.resolve_clerk_session",
            side_effect=SessionAccessDenied(),
        ),
        patch("auth.clerk_auth.SessionLocal"),
    ):
        response = client.get("/api/auth/me")

    assert response.status_code == 401
    assert response.json["error"]["code"] == "SESSION_ACCESS_DENIED"
    assert response.json["sign_in_required"] is True
    assert response.headers["Cache-Control"] == "no-store"

def test_invalid_issuer():
    app = create_app()
    app.config["TESTING"] = True

    client = app.test_client()

    fake_clerk_state = SimpleNamespace(
        is_signed_in=True,
        payload={
            "sub": "user_test123",
            "sid": "sess_test123",
            "iss": "https://wrong-issuer.example",
        },
    )

    with (
        patch.dict(
            "os.environ",
            {
                "CLERK_ISSUER": "https://correct-issuer.example",
                "CLERK_SECRET_KEY": "test-secret",
                "CLERK_AUTHORIZED_PARTIES": "https://adaptiq.study",
            },
        ),
        patch(
            "auth.clerk_auth.authenticate_request",
            return_value=fake_clerk_state,
        ),
        patch("auth.clerk_auth.SessionLocal") as mock_db,
    ):
        response = client.get("/api/auth/me")

        # Invalid issuers must be rejected before database access.
        mock_db.assert_not_called()

    assert response.status_code == 401
    assert response.json["error"]["code"] == "UNAUTHORIZED"


def test_expired_token():
    app = create_app()
    app.config["TESTING"] = True

    client = app.test_client()

    # Simulate Clerk rejecting an expired token.
    fake_clerk_state = SimpleNamespace(
        is_signed_in=False,
        payload=None,
    )

    with (
        patch.dict(
            "os.environ",
            {
                "CLERK_ISSUER": "https://test-clerk.example",
                "CLERK_SECRET_KEY": "test-secret",
                "CLERK_AUTHORIZED_PARTIES": "https://adaptiq.study",
            },
        ),
        patch(
            "auth.clerk_auth.authenticate_request",
            return_value=fake_clerk_state,
        ),
        patch("auth.clerk_auth.SessionLocal") as mock_db,
    ):
        response = client.get(
            "/api/auth/me",
            headers={
                "Authorization": "Bearer expired-test-token"
            },
        )

        # Rejected tokens must not reach the database.
        mock_db.assert_not_called()

    assert response.status_code == 401
    assert response.json["error"]["code"] == "UNAUTHORIZED"


def test_invalid_token_rejected():
    app = create_app()
    app.config["TESTING"] = True

    client = app.test_client()

    # Simulate Clerk rejecting an invalid token.
    fake_clerk_state = SimpleNamespace(
        is_signed_in=False,
        payload=None,
    )

    with (
        patch.dict(
            "os.environ",
            {
                "CLERK_ISSUER": "https://test-clerk.example",
                "CLERK_SECRET_KEY": "test-secret",
                "CLERK_AUTHORIZED_PARTIES": "https://adaptiq.study",
            },
        ),
        patch(
            "auth.clerk_auth.authenticate_request",
            return_value=fake_clerk_state,
        ),
        patch("auth.clerk_auth.SessionLocal") as mock_db,
    ):
        response = client.get(
            "/api/auth/me",
            headers={
                "Authorization": "Bearer invalid-test-token"
            },
        )

        mock_db.assert_not_called()

    assert response.status_code == 401
    assert response.json["error"]["code"] == "UNAUTHORIZED"
