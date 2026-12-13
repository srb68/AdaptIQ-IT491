import json
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from math import ceil
from threading import Barrier, Event
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest
from redis import Redis
from redis.exceptions import ConnectionError

from app import create_app
from coaching_queue import CoachingQueue
from coaching_worker import process_next

SIMULATED_STUDENTS = tuple(f"student-{number}" for number in range(1, 9))


def help_request(**extra):
    return {
        "interviewSessionId": str(uuid4()),
        "requestId": str(uuid4()),
        "requestType": "help",
        "questionText": "Tell me about a project.",
        **extra,
    }


def api(app, method, path, body=None, *, user="student", clerk_session="session-1"):
    with app.test_client() as client:
        headers = {"Authorization": f"Bearer {user}/{clerk_session}"} if user else {}
        return client.open(path, method=method, json=body, headers=headers)


def post(app, body=None, **auth):
    return api(app, "POST", "/api/v1/coaching", body if body is not None else help_request(), **auth)


def post_together(apps, submissions, **auth):
    ready = Barrier(len(submissions), timeout=10)

    def submit(index, submission):
        student, body = submission
        ready.wait()
        return post(apps[index % len(apps)], body, user=student, **auth)

    with ThreadPoolExecutor(max_workers=len(submissions)) as workers:
        return list(workers.map(submit, range(len(submissions)), submissions))


def feedback_response(text):
    return httpx.Response(200, json={"content": [{"type": "text", "text": text}]})


def wait_until(condition):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if condition():
            return True
        time.sleep(0.05)
    return False


@pytest.fixture
def make_app(monkeypatch):
    monkeypatch.setenv("CLERK_SECRET_KEY", "test-secret")
    monkeypatch.setenv("CLERK_AUDIENCE", "test-api")
    monkeypatch.setenv("CLERK_ISSUER", "https://test.example")
    monkeypatch.setenv("CLERK_AUTHORIZED_PARTIES", "http://localhost:8000")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-ai-key")
    monkeypatch.delenv("REDIS_URL", raising=False)

    def authenticate(req, options):
        token = req.headers.get("Authorization", "").removeprefix("Bearer ")
        user, _, session = token.partition("/")
        return SimpleNamespace(
            is_signed_in=bool(user and session),
            payload={"sub": user, "sid": session, "iss": "https://test.example"},
        )

    def identity(db, user, session):
        return SimpleNamespace(id=f"db-{user}")

    monkeypatch.setattr("auth.clerk_auth.authenticate_request", authenticate)
    monkeypatch.setattr("auth.clerk_auth.resolve_clerk_session", identity)
    monkeypatch.setattr("auth.clerk_auth.SessionLocal", SimpleNamespace(begin=nullcontext))

    def factory(queue=None):
        app = create_app()
        app.extensions["coaching_queue"] = queue
        return app

    return factory


@pytest.fixture
def make_queue():
    redis_url = os.getenv("TEST_REDIS_URL")
    if not redis_url:
        pytest.skip("Set TEST_REDIS_URL to test with Redis")
    prefix = f"adaptiq:coaching:test:{uuid4().hex}"
    clients = []

    def factory(**settings):
        redis_client = Redis.from_url(redis_url, decode_responses=True, socket_timeout=2)
        clients.append(redis_client)
        return CoachingQueue(redis_client, **{
            "capacity": 50, "freshness_seconds": 45, "quota_limit": 10,
            "quota_window_seconds": 60, **settings, "prefix": prefix,
        })

    yield factory
    if clients:
        keys = list(clients[0].scan_iter(match=f"{prefix}:*"))
        if keys:
            clients[0].delete(*keys)
    for client in clients:
        client.close()


def test_invalid_or_unsigned_requests_never_enter_the_queue(make_app):
    queue = Mock()
    app = make_app(queue)
    assert post(app, user=None).status_code == 401
    assert post(app, help_request(questionText="")).status_code == 400
    assert post(app, help_request(requestId="invalid-id")).status_code == 400
    assert post(app, help_request(interviewSessionId="")).status_code == 400
    assert post(app, help_request(requestType="intervention", flagType="flag", ces=True)).status_code == 400
    assert post(app, help_request(resumeExcerpt="x" * (16 * 1024))).status_code == 413
    queue.submit.assert_not_called()


def test_coaching_unavailable_without_config_or_redis(make_app):
    assert post(make_app()).json["error"]["code"] == "COACHING_NOT_CONFIGURED"
    queue = Mock()
    queue.submit.side_effect = ConnectionError("test outage")
    response = post(make_app(queue))
    assert response.status_code == 503
    assert response.json["status"] == "unavailable"
    assert response.json["error"]["code"] == "COACHING_QUEUE_UNAVAILABLE"


def test_pending_response_has_helpful_status_and_records_only_timing_and_outcome(make_app, caplog, monkeypatch):
    queue = Mock()
    queue.submit.return_value = ["pending", 45000]
    app = make_app(queue)
    body = help_request(transcript="synthetic private transcript")
    monkeypatch.setattr("coaching.monotonic", iter([10.0, 11.5]).__next__)

    with caplog.at_level(logging.INFO, logger=app.logger.name):
        pending = post(app, body)

    assert pending.status_code == 202
    assert pending.json["status"] == "pending"
    assert pending.json["message"] == "Feedback is taking a little longer. You can keep practicing."
    queue.read.assert_not_called()
    assert "method=POST status=202 outcome=pending duration_ms=1500" in caplog.text
    assert body["transcript"] not in caplog.text
    assert body["interviewSessionId"] not in caplog.text
    assert body["requestId"] not in caplog.text


def test_coaching_returns_pending_and_worker_completes_only_for_its_owner(make_app, make_queue):
    first, second = make_app(make_queue()), make_app(make_queue())
    worker_queue = make_queue()
    sent = []
    body = help_request(profileId="custom:stuttering+eye_contact", weaknesses=["stuttering", "eye_contact"])

    pending = post(first, body)
    location = pending.headers["Location"]
    assert pending.status_code == 202
    assert pending.headers["Cache-Control"] == "no-store"
    assert pending.headers["Retry-After"] == "1"
    assert location == f"/api/v1/coaching/{body['interviewSessionId']}/{body['requestId']}"
    assert pending.json == {
        "status": "pending", "requestId": body["requestId"],
        "interviewSessionId": body["interviewSessionId"], "expiresInMs": 45000,
        "message": "Feedback is taking a little longer. You can keep practicing.",
    }
    poll = api(second, "GET", location)
    assert poll.status_code == 202
    assert poll.headers["Retry-After"] == "2"
    assert api(second, "GET", location, user=None).status_code == 401

    def anthropic(req):
        sent.append(req)
        assert api(second, "GET", location).status_code == 202
        return httpx.Response(200, json={"content": [{"type": "text", "text": "Try an example."}]})

    with httpx.Client(transport=httpx.MockTransport(anthropic)) as client:
        assert process_next(worker_queue, client, "worker-test-key") is True
        assert process_next(worker_queue, client, "worker-test-key") is False

    completed = api(second, "GET", location)
    assert completed.status_code == 200
    assert completed.json == {
        "status": "completed", "requestId": body["requestId"],
        "interviewSessionId": body["interviewSessionId"], "text": "Try an example.",
    }
    assert api(second, "GET", location, user="another-student").status_code == 404
    assert api(second, "GET", location, clerk_session="session-2").status_code == 404
    assert api(second, "GET", location.replace(body["interviewSessionId"], str(uuid4()))).status_code == 404
    assert post(first, body).json == completed.json
    assert len(sent) == 1
    assert sent[0].headers["x-api-key"] == "worker-test-key"
    assert body["questionText"] in json.loads(sent[0].content)["messages"][0]["content"]


def test_concurrent_duplicates_do_not_spend_quota_or_create_extra_work(make_app, make_queue):
    apps = [make_app(make_queue(quota_limit=1, quota_window_seconds=3)) for _ in range(2)]
    body = help_request()
    with ThreadPoolExecutor(max_workers=8) as workers:
        responses = list(workers.map(lambda attempt: post(apps[attempt % 2], body), range(8)))
    assert all(response.status_code == 202 for response in responses)
    assert len({response.headers["Location"] for response in responses}) == 1
    assert post(apps[0], {**body, "questionText": "Different context"}).status_code == 409

    another_job = help_request()
    limited = post(apps[1], another_job, clerk_session="session-2")
    assert limited.status_code == 429
    assert int(limited.headers["Retry-After"]) > 0

    queues = [make_queue(), make_queue()]
    with ThreadPoolExecutor(max_workers=2) as workers:
        claimed = list(workers.map(lambda queue: queue.claim(), queues))
    assert sum(job is not None for job in claimed) == 1

    assert post(apps[1], user="another-student").status_code == 202
    assert wait_until(lambda: post(apps[1], another_job).status_code == 202)


def test_capacity_includes_claimed_work_and_cancelled_feedback_is_discarded(make_app, make_queue):
    queue = make_queue(capacity=1, quota_limit=1)
    app = make_app(queue)
    first_body = help_request()
    second_body = help_request()
    first = post(app, first_body)
    busy = post(app, second_body, user="second")
    assert busy.status_code == 503
    assert busy.json["error"]["code"] == "COACHING_QUEUE_FULL"
    assert int(busy.headers["Retry-After"]) > 0

    location = first.headers["Location"]
    assert api(app, "DELETE", location, user="second").status_code == 404
    assert api(app, "DELETE", location).status_code == 204
    assert post(app, first_body).status_code == 410
    assert queue.claim() is None

    second = post(app, second_body, user="second")
    assert second.status_code == 202
    location = second.headers["Location"]
    job = queue.claim()
    assert job is not None
    assert post(app, user="third").status_code == 503
    assert api(app, "DELETE", location, user="second").status_code == 204
    assert post(app, user="third").status_code == 503
    queue.finish(job, "Discard this response")
    assert api(app, "GET", location, user="second").status_code == 410
    assert post(app, user="third").status_code == 202


def test_expiry_releases_waiting_and_abandoned_claims_without_retrying(make_app, make_queue):
    queue = make_queue(capacity=2, freshness_seconds=1)
    app = make_app(queue)
    locations = [post(app).headers["Location"] for _ in range(2)]
    abandoned = queue.claim()
    assert abandoned is not None
    assert wait_until(lambda: all(api(app, "GET", path).status_code == 410 for path in locations))

    with httpx.Client(transport=httpx.MockTransport(Mock(side_effect=AssertionError("Expired job ran")))) as client:
        assert process_next(queue, client, "worker-test-key") is False
    queue.finish(abandoned, "Too late")
    assert api(app, "GET", locations[0]).status_code == 410
    assert post(app).status_code == 202


@pytest.mark.parametrize(("failure", "outcome"), [
    ("http_error", "provider_failed"),
    ("malformed_json", "provider_failed"),
    ("timeout", "provider_timeout"),
])
def test_provider_error_is_terminal_and_does_not_retry(make_app, make_queue, caplog, monkeypatch, failure, outcome):
    queue = make_queue()
    app = make_app(queue)
    body = help_request(transcript="synthetic private transcript")
    path = post(app, body).headers["Location"]
    provider_details = "synthetic private provider response"
    monkeypatch.setattr("coaching_worker.monotonic", iter([10.0, 11.75]).__next__)

    def anthropic(request):
        if failure == "timeout":
            raise httpx.ReadTimeout(provider_details, request=request)
        return httpx.Response(503 if failure == "http_error" else 200, text=provider_details)

    with caplog.at_level(logging.INFO, logger="coaching_worker"), httpx.Client(transport=httpx.MockTransport(anthropic)) as client:
        assert process_next(queue, client, "worker-test-key") is True
        assert process_next(queue, client, "worker-test-key") is False
    result = api(app, "GET", path)
    assert result.status_code == 502
    assert result.json["status"] == "unavailable"
    assert result.json["error"]["code"] == "COACHING_PROVIDER_UNAVAILABLE"
    assert post(app, body).status_code == 502
    assert f"outcome={outcome} duration_ms=1750" in caplog.text
    assert body["transcript"] not in caplog.text
    assert provider_details not in caplog.text


def test_circuit_counts_consecutive_errors_and_slow_responses(make_app, make_queue, monkeypatch):
    queue = make_queue(circuit_failure_threshold=2, circuit_slow_response_ms=1000)
    app = make_app(queue)
    times = iter([0.0, 0.25, 1.0, 1.25, 2.0, 3.0, 4.0, 4.25])
    monkeypatch.setattr("coaching_worker.monotonic", times.__next__)
    good_content = {"content": [{"type": "text", "text": "Try an example."}]}
    provider = Mock(side_effect=[
        httpx.Response(503),
        httpx.Response(200, json=good_content),
        httpx.Response(200, json=good_content),
        httpx.ReadTimeout("synthetic timeout"),
    ])

    with httpx.Client(transport=httpx.MockTransport(provider)) as client:
        for expected in (502, 200, 200, 502):
            pending = post(app)
            assert pending.status_code == 202
            assert process_next(queue, client, "worker-test-key") is True
            assert api(app, "GET", pending.headers["Location"]).status_code == expected

    paused = post(app)
    assert paused.status_code == 502
    assert paused.json == {
        "status": "unavailable",
        "error": {
            "code": "COACHING_PROVIDER_UNAVAILABLE",
            "message": "Coaching feedback is temporarily unavailable.",
        },
    }
    assert post(make_app(make_queue(upstream_service="other-service"))).status_code == 202


def test_circuit_pauses_queued_jobs_and_limits_recovery_to_one_worker(make_app, make_queue):
    queue, other_worker = (make_queue(circuit_failure_threshold=1, quota_limit=1) for _ in range(2))
    app, other_app = make_app(queue), make_app(other_worker)
    assert post(app, user="failed").status_code == 202
    failed = queue.claim()
    waiting = post(other_app, user="waiting")
    assert waiting.status_code == 202
    queue.finish(failed, None, provider_healthy=False)

    body = help_request()
    assert post(other_app, body, user="retrying").status_code == 502
    never_call = httpx.MockTransport(Mock(side_effect=AssertionError("Provider should be paused")))
    with httpx.Client(transport=never_call) as paused_client:
        assert process_next(other_worker, paused_client, "worker-test-key") is True
        assert api(other_app, "GET", waiting.headers["Location"], user="waiting").status_code == 502

        queue.redis_client.hset(queue.circuit, "blocked_until", 1)
        candidates = [(user, post(app, user=user).headers["Location"]) for user in ("first", "second")]
        started, release = Event(), Event()

        def probe(request):
            started.set()
            assert release.wait(5)
            return httpx.Response(200, json={"content": [{"type": "text", "text": "Try an example."}]})

        with httpx.Client(transport=httpx.MockTransport(probe)) as probe_client, ThreadPoolExecutor(1) as executor:
            result = executor.submit(process_next, queue, probe_client, "worker-test-key")
            try:
                assert started.wait(5)
                assert process_next(other_worker, paused_client, "worker-test-key") is True
                assert post(other_app, body, user="retrying").status_code == 502
            finally:
                release.set()
            assert result.result() is True
            retry = post(other_app, body, user="retrying")
            assert retry.status_code == 202
            assert process_next(other_worker, probe_client, "worker-test-key") is True

    results = [api(app, "GET", path, user=user).status_code for user, path in candidates]
    assert sorted(results) == [200, 502]
    assert api(other_app, "GET", retry.headers["Location"], user="retrying").status_code == 200


def test_failed_probe_restarts_pause_and_stale_results_are_ignored(make_app, make_queue):
    queue = make_queue(circuit_failure_threshold=1, circuit_pause_seconds=17)
    app = make_app(queue)
    assert post(app).status_code == 202
    in_flight = queue.claim()
    assert post(app).status_code == 202
    queue.finish(queue.claim(), None, provider_healthy=False)

    queue.redis_client.hset(queue.circuit, "blocked_until", 1)
    assert post(app).status_code == 202
    seconds, micros = queue.redis_client.time()
    queue.finish(queue.claim(), None, provider_healthy=False)
    assert post(app).status_code == 502
    assert int(queue.redis_client.hget(queue.circuit, "blocked_until")) >= seconds * 1000 + micros // 1000 + 17000

    queue.redis_client.hset(queue.circuit, "blocked_until", 1)
    assert post(app).status_code == 202
    expired_probe = queue.claim()
    queue.redis_client.hset(queue.circuit, "blocked_until", 1)
    assert post(app).status_code == 202
    queue.finish(queue.claim(), "Recovered", provider_healthy=True)
    queue.finish(in_flight, None, provider_healthy=False)
    queue.finish(expired_probe, None, provider_healthy=False)
    assert post(app).status_code == 202


def test_late_worker_cannot_finish_a_new_claim_after_idempotency_record_expires(make_app, make_queue):
    queue = make_queue(capacity=1, freshness_seconds=1)
    app = make_app(queue)
    body = help_request()
    path = post(app, body).headers["Location"]
    original = queue.claim()
    assert original is not None
    # Shorten the metadata retention in the test to avoid a five-minute wait.
    queue.redis_client.pexpire(original.key, queue.freshness_ms)
    assert wait_until(lambda: not queue.redis_client.exists(original.key))

    assert post(app, {**body, "questionText": "Replacement request"}).status_code == 202
    replacement = queue.claim()
    assert replacement is not None
    queue.finish(original, "Stale feedback")
    assert api(app, "GET", path).status_code == 202
    assert post(app, user="other-student").status_code == 503
    queue.finish(replacement, "Current feedback")
    assert api(app, "GET", path).json["text"] == "Current feedback"


def test_simultaneous_students_are_rate_limited_per_student_across_sessions(make_app, make_queue):
    window_seconds = 30
    apps = [make_app(make_queue(quota_limit=2, quota_window_seconds=window_seconds)) for _ in range(2)]
    busy_student, *other_students = SIMULATED_STUDENTS

    started_at = time.monotonic()
    assert post(apps[0], user=busy_student).status_code == 202
    submissions = [(student, help_request()) for student in (busy_student, busy_student, *other_students)]
    responses = post_together(apps, submissions, clerk_session="session-2")
    elapsed_seconds = ceil(time.monotonic() - started_at)

    at_limit, over_limit = sorted(responses[:2], key=lambda response: response.status_code)
    assert at_limit.status_code == 202
    assert over_limit.status_code == 429
    assert over_limit.json == {
        "error": {"code": "COACHING_RATE_LIMITED", "message": "Coaching request limit reached."},
    }
    retry_after = int(over_limit.headers["Retry-After"])
    assert max(1, window_seconds - elapsed_seconds) <= retry_after <= window_seconds
    assert [response.status_code for response in responses[2:]] == [202] * len(other_students)


def test_simultaneous_students_can_poll_and_retry_when_the_queue_is_full(make_app, make_queue):
    settings = {"capacity": 2, "quota_limit": 1}
    apps = [make_app(make_queue(**settings)) for _ in range(2)]
    worker_queues = [make_queue(**settings) for _ in range(2)]
    shared_ids = help_request()
    submissions = [
        (student, {**shared_ids, "questionText": f"How should {student} prepare?"})
        for student in SIMULATED_STUDENTS
    ]
    active = submissions[:2]
    accepted = post_together(apps, active)
    assert [response.status_code for response in accepted] == [202, 202]
    location = accepted[0].headers["Location"]
    assert accepted[1].headers["Location"] == location

    provider_started = Barrier(3, timeout=10)
    release_provider = Event()

    def anthropic(request):
        provider_started.wait()
        assert release_provider.wait(10)
        prompt = json.loads(request.content)["messages"][0]["content"]
        return feedback_response(prompt)

    with httpx.Client(transport=httpx.MockTransport(anthropic)) as client, ThreadPoolExecutor(2) as workers:
        claimed = [workers.submit(process_next, queue, client, "worker-test-key") for queue in worker_queues]
        try:
            provider_started.wait()
            for student, _ in active:
                pending = api(apps[1], "GET", location, user=student)
                assert pending.status_code == 202
                assert pending.json["message"] == "Feedback is taking a little longer. You can keep practicing."
                assert pending.headers["Retry-After"] == "2"

            responses = post_together(apps, submissions)
            for duplicate in responses[:2]:
                assert duplicate.status_code == 202
                assert duplicate.headers["Location"] == location
            for rejected in responses[2:]:
                assert rejected.status_code == 503
                assert rejected.json["status"] == "unavailable"
                assert rejected.json["error"]["code"] == "COACHING_QUEUE_FULL"
                assert int(rejected.headers["Retry-After"]) > 0
        finally:
            release_provider.set()
        assert all(job.result(timeout=10) for job in claimed)
        assert process_next(worker_queues[0], client, "worker-test-key") is False

    for student, _ in active:
        completed = api(apps[0], "GET", location, user=student)
        assert completed.status_code == 200
        assert completed.json["status"] == "completed"
        for owner, body in active:
            assert (body["questionText"] in completed.json["text"]) == (owner == student)

    rejected_student, rejected_body = submissions[2]
    assert api(apps[1], "GET", location, user=rejected_student).status_code == 404
    assert post(apps[1], rejected_body, user=rejected_student).status_code == 202


def test_simultaneous_students_get_ai_fallback_and_recover_after_the_pause(make_app, make_queue, monkeypatch):
    queues = [make_queue(circuit_failure_threshold=2, circuit_slow_response_ms=1000) for _ in range(2)]
    apps = [make_app(queue) for queue in queues]
    initial_jobs = [(student, help_request()) for student in SIMULATED_STUDENTS]
    accepted = post_together(apps, initial_jobs)
    assert all(response.status_code == 202 for response in accepted)

    now = 0.0
    monkeypatch.setattr("coaching_worker.monotonic", lambda: now)
    outage = iter([(2.0, 200), (0.25, 503)])

    def anthropic(request):
        nonlocal now
        duration, status = next(outage, (0.25, 200))
        now += duration
        if status == 503:
            return httpx.Response(503)
        return feedback_response("Use a concrete example.")

    provider = Mock(side_effect=anthropic)
    retry_jobs = [(student, help_request()) for student in SIMULATED_STUDENTS]
    fallback = {
        "status": "unavailable",
        "error": {
            "code": "COACHING_PROVIDER_UNAVAILABLE",
            "message": "Coaching feedback is temporarily unavailable.",
        },
    }

    with httpx.Client(transport=httpx.MockTransport(provider)) as client:
        for queue in queues:
            assert process_next(queue, client, "worker-test-key") is True

        for rejected in post_together(apps, retry_jobs):
            assert rejected.status_code == 502
            assert rejected.json == fallback
        for _ in accepted[2:]:
            assert process_next(queues[1], client, "worker-test-key") is True
        assert provider.call_count == 2

        results = [
            api(apps[0], "GET", response.headers["Location"], user=student)
            for (student, _), response in zip(initial_jobs, accepted, strict=True)
        ]
        assert sorted(response.status_code for response in results) == [200] + [502] * (len(initial_jobs) - 1)
        assert all(response.json == fallback for response in results if response.status_code == 502)

        # Simulate expiration of the shared pause before the first recovery request.
        queues[0].redis_client.hset(queues[0].circuit, "blocked_until", 1)
        probe_student, probe_body = retry_jobs[0]
        probe = post(apps[1], probe_body, user=probe_student)
        assert probe.status_code == 202
        assert process_next(queues[1], client, "worker-test-key") is True
        assert provider.call_count == 3

        resumed = post_together(apps, retry_jobs)
        assert resumed[0].status_code == 200
        assert resumed[0].json["text"] == "Use a concrete example."
        for response in resumed[1:]:
            assert response.status_code == 202
            assert process_next(queues[0], client, "worker-test-key") is True
        for (student, _), response in zip(retry_jobs[1:], resumed[1:], strict=True):
            result = api(apps[1], "GET", response.headers["Location"], user=student)
            assert result.status_code == 200
            assert result.json["text"] == "Use a concrete example."
        assert provider.call_count == len(initial_jobs) + 2
