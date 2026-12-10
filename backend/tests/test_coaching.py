import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest
from redis.exceptions import ConnectionError

from app import create_app


HELP = {"requestType": "help", "questionText": "Tell me about a project."}
STREAM = b'data: {"type":"content_block_delta","delta":{"text":"Try an example."}}\n\n'


@pytest.fixture
def coaching_apps(monkeypatch):
    monkeypatch.setenv("CLERK_SECRET_KEY", "test-secret")
    monkeypatch.setenv("CLERK_AUDIENCE", "test-api")
    monkeypatch.setenv("CLERK_ISSUER", "https://test.example")
    monkeypatch.setenv("CLERK_AUTHORIZED_PARTIES", "http://localhost:8000")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-ai-key")
    monkeypatch.delenv("REDIS_URL", raising=False)
    sent = []
    apps = []

    def authenticate(req, options):
        token = req.headers.get("Authorization", "").removeprefix("Bearer ")
        user, _, session = token.partition("/")
        return SimpleNamespace(
            is_signed_in=bool(user and session),
            payload={"sub": user, "sid": session, "iss": "https://test.example"},
        )

    def identity(db, user, session):
        return SimpleNamespace(id=f"db-{user}")

    def anthropic(req):
        sent.append(req)
        return httpx.Response(200, stream=httpx.ByteStream(STREAM))

    monkeypatch.setattr("auth.clerk_auth.authenticate_request", authenticate)
    monkeypatch.setattr("auth.clerk_auth.resolve_clerk_session", identity)

    def make_app():
        app = create_app()
        app.extensions["coaching_http"].close()
        app.extensions["coaching_http"] = httpx.Client(transport=httpx.MockTransport(anthropic))
        apps.append(app)
        return app

    yield make_app, sent
    for app in apps:
        app.extensions["coaching_http"].close()
        if limiter := app.extensions.get("coaching_limiter"):
            limiter.redis_client.close()


def post(app, user="student", session="session-1", body=HELP):
    with app.test_client() as client:
        return client.post(
            "/api/v1/coaching",
            json=body,
            headers={"Authorization": f"Bearer {user}/{session}"},
            buffered=True,
        )


def test_coaching_stream_uses_server_credentials_and_reports_quota(coaching_apps):
    make_app, sent = coaching_apps
    app = make_app()
    limiter = Mock()
    limiter.consume.side_effect = [None, 8]
    app.extensions["coaching_limiter"] = limiter

    weaknesses = ["stuttering", "eye_contact", "distraction", "speaking_too_fast", "anxiety"]
    response = post(app, body={**HELP, "profileId": "custom:" + "+".join(weaknesses), "weaknesses": weaknesses})
    assert response.status_code == 200
    assert response.mimetype == "text/event-stream"
    assert response.data == STREAM
    assert sent[0].headers["x-api-key"] == "test-ai-key"
    assert HELP["questionText"] in json.loads(sent[0].content)["messages"][0]["content"]

    response = post(app, session="session-2", body={"requestType": "intervention", "flagType": "FOCUS_DRIFT"})
    assert response.status_code == 429
    assert response.headers["Retry-After"] == "8"
    assert len(sent) == 1
    assert [call.args for call in limiter.consume.call_args_list] == [("db-student",), ("db-student",)]


def test_coaching_rejects_unsigned_and_invalid_requests_before_quota(coaching_apps):
    make_app, sent = coaching_apps
    app = make_app()
    limiter = Mock()
    app.extensions["coaching_limiter"] = limiter

    assert app.test_client().post("/api/v1/coaching", json=HELP).status_code == 401
    assert post(app, body={"requestType": "help"}).status_code == 400
    assert post(app, body={"requestType": "intervention", "flagType": "flag", "ces": True}).status_code == 400
    assert post(app, body={**HELP, "resumeExcerpt": "x" * (16 * 1024)}).status_code == 413
    limiter.consume.assert_not_called()
    assert sent == []


def test_redis_outage_prevents_any_provider_request(coaching_apps):
    make_app, sent = coaching_apps
    app = make_app()
    limiter = Mock()
    limiter.consume.side_effect = ConnectionError("test Redis outage")
    app.extensions["coaching_limiter"] = limiter

    response = post(app)
    assert response.status_code == 503
    assert response.json["error"]["code"] == "COACHING_QUOTA_UNAVAILABLE"
    assert sent == []


@pytest.mark.skipif(not os.getenv("TEST_REDIS_URL"), reason="Set TEST_REDIS_URL to test with Redis")
def test_redis_quota_is_atomic_across_flask_apps_and_expires(coaching_apps, monkeypatch):
    make_app, sent = coaching_apps
    monkeypatch.setenv("REDIS_URL", os.environ["TEST_REDIS_URL"])
    monkeypatch.setenv("COACHING_RATE_LIMIT_COUNT", "3")
    monkeypatch.setenv("COACHING_RATE_LIMIT_WINDOW_SECONDS", "3")
    apps = [make_app(), make_app()]
    student = uuid4().hex

    def request_as_student(attempt):
        return post(apps[attempt % 2], student, f"session-{attempt}")

    with ThreadPoolExecutor(max_workers=8) as workers:
        responses = list(workers.map(request_as_student, range(8)))

    assert sorted(response.status_code for response in responses) == [200] * 3 + [429] * 5
    assert all(int(response.headers["Retry-After"]) > 0 for response in responses if response.status_code == 429)
    assert len(sent) == 3
    assert post(apps[1], uuid4().hex).status_code == 200

    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        time.sleep(0.1)
        if post(apps[0], student).status_code == 200:
            break
    else:
        pytest.fail("Student quota did not reset after the Redis window expired")
    assert len(sent) == 5
