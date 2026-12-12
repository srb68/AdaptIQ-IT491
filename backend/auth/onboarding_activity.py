import hashlib
import hmac
import os
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from flask import Blueprint, g, jsonify, request
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError

from auth.clerk_auth import auth_error, clerk_required
from auth.permissions import require_permission
from db.connection import SessionLocal
from db.models import (
    OnboardingEvent,
    OnboardingState,
    OrganizationMembership,
)


onboarding_activity_bp = Blueprint("onboarding_activity", __name__)
STEP_ORDER = ("job_details", "interview_type", "customize")
STEP_RANK = {step: index for index, step in enumerate(STEP_ORDER, start=1)}
EVENT_TYPES = {"onboarding_started", "step_completed", "step_skipped", "onboarding_completed"}
EVENT_RETENTION = timedelta(days=90)


def _state_json(state):
    return {
        "tester_id": str(state.tester_id),
        "last_completed_step": state.last_completed_step,
        "onboarding_status": state.onboarding_status,
        "updated_at": state.updated_at.isoformat() if state.updated_at else None,
    }


def _error(message, status=400):
    return auth_error("INVALID_ONBOARDING_EVENT", message, status)


def _ensure_state(db, user_id):
    db.execute(
        insert(OnboardingState)
        .values(
            user_id=user_id,
            tester_id=uuid4(),
            onboarding_status="not_started",
        )
        .on_conflict_do_nothing(index_elements=[OnboardingState.user_id])
    )
    state = db.scalar(
        select(OnboardingState).where(OnboardingState.user_id == user_id).with_for_update()
    )
    return state


def _insert_event(db, user_id, event_key, event_type, step_id=None):
    result = db.execute(
        insert(OnboardingEvent)
        .values(
            user_id=user_id,
            event_key=event_key,
            event_type=event_type,
            step_id=step_id,
        )
        .on_conflict_do_nothing(
            index_elements=[OnboardingEvent.user_id, OnboardingEvent.event_key]
        )
    )
    return bool(result.rowcount)


def _prune_old_events(db, now):
    db.execute(
        delete(OnboardingEvent).where(
            OnboardingEvent.created_at < now - EVENT_RETENTION
        )
    )


@onboarding_activity_bp.get("/api/onboarding/progress")
@clerk_required
def get_my_onboarding_progress():
    try:
        with SessionLocal.begin() as db:
            state = _ensure_state(db, g.user_id)
            response_data = _state_json(state)
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to load onboarding progress", 503)
    response = jsonify(response_data)
    response.headers["Cache-Control"] = "no-store"
    return response, 200


@onboarding_activity_bp.post("/api/onboarding/sign-in")
@clerk_required
def record_successful_sign_in():
    # HMAC the verified Clerk session identifier for deduplication. The raw
    # session ID and bearer token are never written to the event table.
    secret = os.getenv("CLERK_SECRET_KEY", "").encode("utf-8")
    fingerprint = hmac.new(
        secret,
        g.clerk_session_id.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    now = datetime.now(timezone.utc)
    try:
        with SessionLocal.begin() as db:
            inserted = _insert_event(
                db, g.user_id, f"signin:{fingerprint}", "sign_in"
            )
            _ensure_state(db, g.user_id)
            _prune_old_events(db, now)
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to record sign-in", 503)
    response = jsonify({"recorded": inserted})
    response.headers["Cache-Control"] = "no-store"
    return response, 200


@onboarding_activity_bp.post("/api/onboarding/events")
@clerk_required
def record_onboarding_event():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return _error("An onboarding event is required")
    event_id = payload.get("event_id")
    event_type = payload.get("event_type")
    step_id = payload.get("step_id")
    try:
        event_id = str(UUID(str(event_id)))
    except (ValueError, TypeError, AttributeError):
        return _error("A valid event ID is required")
    if not isinstance(event_type, str) or event_type not in EVENT_TYPES:
        return _error("Unsupported onboarding event")
    if event_type in {"step_completed", "step_skipped"}:
        if not isinstance(step_id, str) or step_id not in STEP_RANK:
            return _error("A valid onboarding step is required")
    elif step_id is not None:
        return _error("This event must not include a step")

    now = datetime.now(timezone.utc)
    try:
        with SessionLocal.begin() as db:
            state = _ensure_state(db, g.user_id)
            if (
                event_type == "onboarding_completed"
                and state.last_completed_step != "customize"
            ):
                return _error("Complete or skip each setup step before finishing", 409)
            inserted = _insert_event(
                db, g.user_id, f"client:{event_id}", event_type, step_id
            )
            if inserted:
                if event_type == "onboarding_started":
                    if state.onboarding_status == "complete":
                        state.last_completed_step = None
                    state.onboarding_status = "in_progress"
                elif event_type in {"step_completed", "step_skipped"}:
                    previous_rank = STEP_RANK.get(state.last_completed_step, 0)
                    if STEP_RANK[step_id] >= previous_rank:
                        state.last_completed_step = step_id
                    state.onboarding_status = "in_progress"
                elif event_type == "onboarding_completed":
                    state.onboarding_status = "complete"
                state.updated_at = now
            _prune_old_events(db, now)
            response_data = _state_json(state)
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to record onboarding progress", 503)

    response = jsonify({"recorded": inserted, "progress": response_data})
    response.headers["Cache-Control"] = "no-store"
    return response, 200


@onboarding_activity_bp.get("/api/organizations/<uuid:organization_id>/onboarding-activity")
@clerk_required
@require_permission("onboarding:activity:view")
def list_organization_onboarding_activity(organization_id):
    cutoff = datetime.now(timezone.utc) - EVENT_RETENTION
    try:
        with SessionLocal() as db:
            rows = db.execute(
                select(
                    OnboardingState.tester_id,
                    OnboardingEvent.event_type,
                    OnboardingEvent.step_id,
                    OnboardingEvent.created_at,
                )
                .join(OnboardingEvent, OnboardingEvent.user_id == OnboardingState.user_id)
                .join(OrganizationMembership, OrganizationMembership.user_id == OnboardingState.user_id)
                .where(
                    OrganizationMembership.organization_id == organization_id,
                    OnboardingEvent.created_at >= cutoff,
                )
                .order_by(OnboardingEvent.created_at.desc())
                .limit(5000)
            ).all()
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to load onboarding activity", 503)

    events = [
        {
            "tester_id": str(row.tester_id),
            "event_type": row.event_type,
            "step_id": row.step_id,
            "created_at": row.created_at.isoformat(),
        }
        for row in rows
    ]
    response = jsonify({"events": events})
    response.headers["Cache-Control"] = "no-store"
    return response, 200
