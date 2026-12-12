from types import SimpleNamespace
from unittest.mock import patch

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
