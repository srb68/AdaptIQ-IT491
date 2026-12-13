from datetime import datetime, timezone
from types import SimpleNamespace
import unittest
from uuid import uuid4

from auth.onboarding_progress_policy import apply_progress_status, progress_json
from auth.role_permissions import ROLE_PERMISSIONS


def make_record(status="verified"):
    now = datetime(2026, 12, 12, tzinfo=timezone.utc)
    return SimpleNamespace(
        tester_id=uuid4(),
        organization_id=uuid4(),
        user_id=uuid4(),
        email="must-not-be-returned@example.com",
        cohort_id="pilot-dec",
        onboarding_status=status,
        last_activity_at=now,
        updated_at=now,
    )


class OnboardingProgressTests(unittest.TestCase):
    def test_supervisor_projection_contains_only_approved_fields(self):
        record = make_record()

        result = progress_json(record)

        self.assertEqual(set(result), {
            "tester_id",
            "cohort_id",
            "onboarding_status",
            "last_activity_at",
        })
        self.assertNotIn("email", result)
        self.assertNotIn("user_id", result)


    def test_repeated_status_refreshes_activity_without_changing_milestone(self):
        record = make_record("setup_started")
        later = datetime(2026, 12, 12, 1, tzinfo=timezone.utc)

        self.assertFalse(apply_progress_status(record, "setup_started", later))
        self.assertEqual(record.onboarding_status, "setup_started")
        self.assertEqual(record.last_activity_at, later)


    def test_delayed_retry_cannot_move_status_backward(self):
        record = make_record("setup_completed")
        original_time = record.last_activity_at
        later = datetime(2026, 12, 12, 1, tzinfo=timezone.utc)

        self.assertFalse(apply_progress_status(record, "setup_started", later))
        self.assertEqual(record.onboarding_status, "setup_completed")
        self.assertEqual(record.last_activity_at, original_time)


    def test_walkthrough_outcome_is_terminal(self):
        record = make_record("walkthrough_skipped")
        with self.assertRaisesRegex(ValueError, "outcome has already been recorded"):
            apply_progress_status(
                record,
                "walkthrough_completed",
                datetime.now(timezone.utc),
            )


    def test_only_supervisors_can_view_and_admins_can_manage_progress(self):
        self.assertIn("onboarding:progress:view", ROLE_PERMISSIONS["coach"])
        self.assertIn("onboarding:progress:view", ROLE_PERMISSIONS["organization_admin"])
        self.assertIn("onboarding:progress:manage", ROLE_PERMISSIONS["organization_admin"])
        self.assertNotIn("onboarding:progress:view", ROLE_PERMISSIONS["candidate"])
        self.assertNotIn("onboarding:progress:manage", ROLE_PERMISSIONS["coach"])


if __name__ == "__main__":
    unittest.main()
