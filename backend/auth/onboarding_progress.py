from datetime import datetime, timezone
from uuid import uuid4

from flask import Blueprint, g, jsonify, request
from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.dialects.postgresql import insert

from auth.clerk_auth import auth_error, clerk_required
from auth.permissions import has_permission, require_permission
from auth.onboarding_progress_policy import (
    COHORT_PATTERN,
    NOTICE_VERSION,
    PROGRESS_STATUS,
    apply_progress_status,
    progress_json,
)
from db.connection import SessionLocal
from db.models import OnboardingProgress, Organization, OrganizationMembership


onboarding_progress_bp = Blueprint("onboarding_progress", __name__)


def _payload_error(message):
    return auth_error("INVALID_PROGRESS_DATA", message, 400)


@onboarding_progress_bp.get("/api/onboarding-progress/organizations")
@clerk_required
def progress_organizations():
    """List only organizations where the user can see test progress."""
    try:
        with SessionLocal() as db:
            organizations = db.scalars(
                select(Organization)
                .join(
                    OrganizationMembership,
                    OrganizationMembership.organization_id == Organization.id,
                )
                .where(OrganizationMembership.user_id == g.user_id)
                .order_by(Organization.name)
            ).all()

            visible = [
                {
                    "organization_id": str(org.id),
                    "name": org.name,
                    "can_manage": has_permission(
                        db, g.user_id, org.id, "onboarding:progress:manage"
                    ),
                }
                for org in organizations
                if has_permission(
                    db, g.user_id, org.id, "onboarding:progress:view"
                )
            ]
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to load organizations", 503)

    response = jsonify({"organizations": visible})
    response.headers["Cache-Control"] = "no-store"
    return response, 200


@onboarding_progress_bp.get("/api/organizations/<uuid:organization_id>/onboarding-progress")
@clerk_required
@require_permission("onboarding:progress:view")
def list_onboarding_progress(organization_id):
    cohort_id = request.args.get("cohort_id", "").strip()
    if cohort_id and not COHORT_PATTERN.fullmatch(cohort_id):
        return _payload_error("Invalid cohort ID")

    try:
        with SessionLocal() as db:
            statement = select(OnboardingProgress).where(
                OnboardingProgress.organization_id == organization_id
            )
            if cohort_id:
                statement = statement.where(OnboardingProgress.cohort_id == cohort_id)
            rows = db.scalars(
                statement.order_by(OnboardingProgress.last_activity_at.desc()).limit(1000)
            ).all()
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to load tester progress", 503)

    response = jsonify({"records": [progress_json(row) for row in rows]})
    response.headers["Cache-Control"] = "no-store"
    return response, 200


@onboarding_progress_bp.post("/api/organizations/<uuid:organization_id>/onboarding-progress/me")
@clerk_required
@require_permission("onboarding:progress:write")
def update_my_onboarding_progress(organization_id):
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return _payload_error("A JSON progress update is required")

    cohort_id = data.get("cohort_id")
    status = data.get("onboarding_status")
    if not isinstance(cohort_id, str) or not COHORT_PATTERN.fullmatch(cohort_id):
        return _payload_error("A valid cohort ID is required")
    if not isinstance(status, str) or status not in PROGRESS_STATUS:
        return _payload_error("Unsupported onboarding status")
    if data.get("notice_acknowledged") is not True:
        return _payload_error("Acknowledge the tester progress notice before tracking")
    if data.get("notice_version") != NOTICE_VERSION:
        return _payload_error("The tester progress notice version is outdated")

    now = datetime.now(timezone.utc)
    try:
        with SessionLocal.begin() as db:
            # Insert-on-conflict makes concurrent retries converge on one row.
            db.execute(
                insert(OnboardingProgress)
                .values(
                    tester_id=uuid4(),
                    organization_id=organization_id,
                    user_id=g.user_id,
                    cohort_id=cohort_id,
                    onboarding_status="verified",
                    notice_version=NOTICE_VERSION,
                    notice_acknowledged_at=now,
                    last_activity_at=now,
                    created_at=now,
                    updated_at=now,
                )
                .on_conflict_do_nothing(
                    index_elements=[
                        OnboardingProgress.organization_id,
                        OnboardingProgress.user_id,
                    ]
                )
            )
            record = db.scalar(
                select(OnboardingProgress)
                .where(
                    OnboardingProgress.organization_id == organization_id,
                    OnboardingProgress.user_id == g.user_id,
                )
                .with_for_update()
            )
            if record is None:
                raise RuntimeError("Progress row could not be resolved")
            if record.cohort_id != cohort_id:
                return auth_error(
                    "COHORT_MISMATCH",
                    "This tester ID is already assigned to another cohort",
                    409,
                )
            if record.notice_version != NOTICE_VERSION:
                record.notice_version = NOTICE_VERSION
                record.notice_acknowledged_at = now
                record.updated_at = now
            try:
                apply_progress_status(record, status, now)
            except ValueError:
                return auth_error(
                    "PROGRESS_ALREADY_COMPLETE",
                    "The walkthrough outcome has already been recorded",
                    409,
                )
            safe_record = progress_json(record)
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to update tester progress", 503)

    response = jsonify({"record": safe_record})
    response.headers["Cache-Control"] = "no-store"
    return response, 200


@onboarding_progress_bp.patch("/api/organizations/<uuid:organization_id>/onboarding-progress/<uuid:tester_id>")
@clerk_required
@require_permission("onboarding:progress:manage")
def correct_onboarding_progress(organization_id, tester_id):
    data = request.get_json(silent=True)
    status = data.get("onboarding_status") if isinstance(data, dict) else None
    if not isinstance(status, str) or status not in PROGRESS_STATUS:
        return _payload_error("Unsupported onboarding status")
    try:
        with SessionLocal.begin() as db:
            record = db.scalar(
                select(OnboardingProgress)
                .where(
                    OnboardingProgress.organization_id == organization_id,
                    OnboardingProgress.tester_id == tester_id,
                )
                .with_for_update()
            )
            if record is None:
                return auth_error("PROGRESS_NOT_FOUND", "Tester record not found", 404)
            record.onboarding_status = status
            record.last_activity_at = datetime.now(timezone.utc)
            record.updated_at = record.last_activity_at
            safe_record = progress_json(record)
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to correct tester progress", 503)

    response = jsonify({"record": safe_record})
    response.headers["Cache-Control"] = "no-store"
    return response, 200


@onboarding_progress_bp.delete("/api/organizations/<uuid:organization_id>/onboarding-progress/<uuid:tester_id>")
@clerk_required
@require_permission("onboarding:progress:manage")
def delete_onboarding_progress(organization_id, tester_id):
    try:
        with SessionLocal.begin() as db:
            result = db.execute(
                delete(OnboardingProgress).where(
                    OnboardingProgress.organization_id == organization_id,
                    OnboardingProgress.tester_id == tester_id,
                )
            )
            if result.rowcount == 0:
                return auth_error("PROGRESS_NOT_FOUND", "Tester record not found", 404)
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to delete tester progress", 503)

    response = jsonify({"deleted": True, "tester_id": str(tester_id)})
    response.headers["Cache-Control"] = "no-store"
    return response, 200


@onboarding_progress_bp.delete("/api/organizations/<uuid:organization_id>/onboarding-progress/cohorts/<cohort_id>")
@clerk_required
@require_permission("onboarding:progress:manage")
def delete_onboarding_cohort_progress(organization_id, cohort_id):
    if not COHORT_PATTERN.fullmatch(cohort_id):
        return _payload_error("Invalid cohort ID")
    try:
        with SessionLocal.begin() as db:
            result = db.execute(
                delete(OnboardingProgress).where(
                    OnboardingProgress.organization_id == organization_id,
                    OnboardingProgress.cohort_id == cohort_id,
                )
            )
            deleted_count = result.rowcount or 0
    except SQLAlchemyError:
        return auth_error("DATABASE_UNAVAILABLE", "Unable to delete cohort progress", 503)

    response = jsonify({"deleted": True, "cohort_id": cohort_id, "count": deleted_count})
    response.headers["Cache-Control"] = "no-store"
    return response, 200
