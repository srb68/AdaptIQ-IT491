import os
import unittest
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker

from app import create_app
from auth.role_permissions import ROLE_PERMISSIONS
from db.database import Base
from db.models import (
    OnboardingProgress,
    Organization,
    OrganizationMembership,
    Permission,
    Role,
    RolePermission,
    User,
    UserRoleAssignment,
)


class OnboardingProgressApiTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://")
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(
            bind=self.engine,
            autoflush=False,
            expire_on_commit=False,
        )
        self.organization_id = uuid4()
        self.users = {}
        self.session_users = {}
        self.session_counter = 0

        with self.sessions.begin() as db:
            organization = Organization(id=self.organization_id, name="Test cohort org")
            db.add(organization)
            roles = {name: Role(name=name) for name in ROLE_PERMISSIONS}
            permissions = {
                name: Permission(name=name)
                for names in ROLE_PERMISSIONS.values()
                for name in names
            }
            db.add_all([*roles.values(), *permissions.values()])
            db.flush()

            for role_name, permission_names in ROLE_PERMISSIONS.items():
                for permission_name in permission_names:
                    db.add(RolePermission(
                        role_id=roles[role_name].id,
                        permission_id=permissions[permission_name].id,
                    ))

            for role_name in ("candidate", "coach", "organization_admin"):
                clerk_id = f"clerk_{role_name}_{uuid4().hex}"
                user = User(
                    clerk_user_id=clerk_id,
                    email=f"{role_name}_{uuid4().hex}@example.test",
                    is_active=True,
                )
                db.add(user)
                db.flush()
                membership = OrganizationMembership(
                    user_id=user.id,
                    organization_id=self.organization_id,
                )
                db.add(membership)
                db.flush()
                db.add(UserRoleAssignment(
                    membership_id=membership.id,
                    role_id=roles[role_name].id,
                ))
                self.users[role_name] = clerk_id

        def authenticate(_request, _options):
            authorization = _request.headers.get("Authorization", "")
            role_name = authorization.removeprefix("Bearer test-")
            clerk_id = self.users[role_name]
            self.session_counter += 1
            session_id = f"session_{self.session_counter}"
            self.session_users[session_id] = clerk_id
            return SimpleNamespace(
                is_signed_in=True,
                payload={
                    "iss": "https://issuer.test",
                    "sub": clerk_id,
                    "sid": session_id,
                },
            )

        def session_details(session_id):
            return {
                "user_id": self.session_users[session_id],
                "status": "active",
                "created_at": datetime.now(UTC),
            }

        self.patches = [
            patch.dict(os.environ, {
                "CLERK_SECRET_KEY": "sk_test_dummy",
                "CLERK_AUTHORIZED_PARTIES": "http://localhost:8000",
                "CLERK_AUDIENCE": "test-audience",
                "CLERK_ISSUER": "https://issuer.test",
            }),
            patch("auth.clerk_auth.authenticate_request", side_effect=authenticate),
            patch("auth.session_sync.get_clerk_session_details", side_effect=session_details),
            patch("auth.clerk_auth.SessionLocal", self.sessions),
            patch("auth.permissions.SessionLocal", self.sessions),
            patch("auth.onboarding_progress.SessionLocal", self.sessions),
            patch("auth.user_practice_preferences.SessionLocal", self.sessions),
        ]
        for patcher in self.patches:
            patcher.start()
            self.addCleanup(patcher.stop)

        self.app = create_app()
        self.app.config["TESTING"] = True
        self.client = self.app.test_client()

    def test_practice_preferences_are_validated_and_owned_by_the_signed_in_user(self):
        path = "/api/user/preferences"
        candidate = {"Authorization": "Bearer test-candidate"}
        coach = {"Authorization": "Bearer test-coach"}

        defaults = self.client.get(path, headers=candidate).get_json()
        assert defaults["target_role"] == ""
        assert defaults["audio_feedback_enabled"] is True
        assert defaults["onboarding_completed"] is False
        assert self.client.patch(
            path, headers=candidate, json={"pacing_prompts_enabled": "false"}
        ).status_code == 400
        response = self.client.patch(path, headers=candidate, json={
            "target_role": " Data Analyst ",
            "audio_feedback_enabled": False,
            "onboarding_completed": True,
        })
        assert response.status_code == 200
        assert response.headers["Cache-Control"] == "no-store"
        assert self.client.get(path, headers=candidate).get_json() == response.get_json()
        assert response.get_json()["target_role"] == "Data Analyst"
        assert response.get_json()["audio_feedback_enabled"] is False
        assert response.get_json()["onboarding_completed"] is True
        assert self.client.get(path, headers=coach).get_json()["target_role"] == ""

    def tearDown(self):
        self.engine.dispose()

    def request_as(self, role, method, path, **kwargs):
        return self.client.open(
            path,
            method=method,
            headers={"Authorization": f"Bearer test-{role}"},
            **kwargs,
        )

    def test_progress_upserts_once_and_supervisors_only_see_approved_fields(self):
        endpoint = (
            f"/api/organizations/{self.organization_id}/onboarding-progress/me"
        )
        updates = (
            ("verified", "verified"),
            ("setup_started", "setup_started"),
            ("setup_started", "setup_started"),
            ("setup_completed", "setup_completed"),
            ("walkthrough_skipped", "walkthrough_skipped"),
            ("verified", "walkthrough_skipped"),
        )
        for status, expected_status in updates:
            response = self.request_as(
                "candidate",
                "POST",
                endpoint,
                json={
                    "cohort_id": "pilot-dec",
                    "onboarding_status": status,
                    "notice_acknowledged": True,
                    "notice_version": "asi8-v1",
                },
            )
            self.assertEqual(response.status_code, 200, response.json)
            self.assertEqual(
                response.json["record"]["onboarding_status"], expected_status
            )

        with self.sessions() as db:
            self.assertEqual(
                db.scalar(select(func.count()).select_from(OnboardingProgress)),
                1,
            )

        records = self.request_as(
            "coach",
            "GET",
            f"/api/organizations/{self.organization_id}/onboarding-progress",
        )
        self.assertEqual(records.status_code, 200)
        self.assertEqual(len(records.json["records"]), 1)
        self.assertEqual(
            set(records.json["records"][0]),
            {"tester_id", "cohort_id", "onboarding_status", "last_activity_at"},
        )
        self.assertNotIn("email", str(records.json))
        self.assertNotIn("user_id", str(records.json))

    def test_participant_consent_supervisor_access_and_cleanup_are_enforced(self):
        endpoint = (
            f"/api/organizations/{self.organization_id}/onboarding-progress/me"
        )
        denied = self.request_as(
            "candidate",
            "POST",
            endpoint,
            json={
                "cohort_id": "pilot-dec",
                "onboarding_status": "verified",
                "notice_acknowledged": False,
                "notice_version": "asi8-v1",
            },
        )
        self.assertEqual(denied.status_code, 400)

        created = self.request_as(
            "candidate",
            "POST",
            endpoint,
            json={
                "cohort_id": "pilot-dec",
                "onboarding_status": "verified",
                "notice_acknowledged": True,
                "notice_version": "asi8-v1",
            },
        )
        tester_id = created.json["record"]["tester_id"]

        candidate_view = self.request_as(
            "candidate",
            "GET",
            f"/api/organizations/{self.organization_id}/onboarding-progress",
        )
        self.assertEqual(candidate_view.status_code, 403)

        coach_delete = self.request_as(
            "coach",
            "DELETE",
            f"/api/organizations/{self.organization_id}/onboarding-progress/{tester_id}",
        )
        self.assertEqual(coach_delete.status_code, 403)

        deleted = self.request_as(
            "organization_admin",
            "DELETE",
            f"/api/organizations/{self.organization_id}/onboarding-progress/cohorts/pilot-dec",
        )
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json["count"], 1)


if __name__ == "__main__":
    unittest.main()
