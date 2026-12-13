import re
from datetime import UTC, datetime

from flask import Blueprint, g, jsonify, request
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError

from auth.clerk_auth import auth_error, clerk_required
from db.connection import SessionLocal
from db.models import UserPracticePreferences

user_practice_preferences_bp = Blueprint("user_practice_preferences", __name__)
MAX_TARGET_ROLE_LENGTH = 120
TARGET_ROLE_CONTROL_CHARACTERS = re.compile(r"[\x00-\x1f\x7f]")
BOOLEAN_PREFERENCES = {
    "audio_feedback_enabled",
    "video_feedback_enabled",
    "pacing_prompts_enabled",
    "onboarding_completed",
}
ALLOWED_FIELDS = BOOLEAN_PREFERENCES | {"target_role"}


def _preferences_json(preferences):
    updated_at = preferences.updated_at
    if updated_at.tzinfo is None:
        updated_at = updated_at.replace(tzinfo=UTC)
    return {
        "target_role": preferences.target_role,
        "audio_feedback_enabled": preferences.audio_feedback_enabled,
        "video_feedback_enabled": preferences.video_feedback_enabled,
        "pacing_prompts_enabled": preferences.pacing_prompts_enabled,
        "onboarding_completed": preferences.onboarding_completed,
        "updated_at": updated_at.astimezone(UTC).isoformat(),
    }


def _invalid(message):
    return auth_error("INVALID_PREFERENCES", message, 400)


def _ensure_preferences(db, user_id):
    db.execute(
        insert(UserPracticePreferences)
        .values(user_id=user_id)
        .on_conflict_do_nothing(
            index_elements=[UserPracticePreferences.user_id]
        )
    )
    return db.scalar(
        select(UserPracticePreferences)
        .where(UserPracticePreferences.user_id == user_id)
        .with_for_update()
    )


@user_practice_preferences_bp.get("/api/user/preferences")
@clerk_required
def get_user_practice_preferences():
    try:
        with SessionLocal.begin() as db:
            preferences = _ensure_preferences(db, g.user_id)
            response_data = _preferences_json(preferences)
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to load preferences", 503)

    response = jsonify(response_data)
    response.headers["Cache-Control"] = "no-store"
    return response, 200


@user_practice_preferences_bp.patch("/api/user/preferences")
@clerk_required
def update_user_practice_preferences():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict) or not payload:
        return _invalid("A non-empty preferences object is required")
    unknown_fields = set(payload) - ALLOWED_FIELDS
    if unknown_fields:
        return _invalid("Unsupported preference field")

    updates = dict(payload)
    if "target_role" in updates:
        role = updates["target_role"]
        if not isinstance(role, str):
            return _invalid("target_role must be a string")
        role = role.strip()
        if len(role) > MAX_TARGET_ROLE_LENGTH:
            return _invalid("target_role must be 120 characters or fewer")
        if TARGET_ROLE_CONTROL_CHARACTERS.search(role):
            return _invalid("target_role contains unsupported control characters")
        updates["target_role"] = role

    for field in BOOLEAN_PREFERENCES.intersection(updates):
        if type(updates[field]) is not bool:
            return _invalid(f"{field} must be true or false")

    try:
        with SessionLocal.begin() as db:
            preferences = _ensure_preferences(db, g.user_id)
            for field, value in updates.items():
                setattr(preferences, field, value)
            preferences.updated_at = datetime.now(UTC)
            response_data = _preferences_json(preferences)
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to save preferences", 503)

    response = jsonify(response_data)
    response.headers["Cache-Control"] = "no-store"
    return response, 200
