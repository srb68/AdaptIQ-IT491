from datetime import datetime
import re


NOTICE_VERSION = "asi8-v1"
PROGRESS_STATUS = {
    "verified": 0,
    "setup_started": 1,
    "setup_completed": 2,
    "walkthrough_completed": 3,
    "walkthrough_skipped": 3,
}
COHORT_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


def apply_progress_status(record, status, now: datetime):
    """Apply a monotonic, retry-safe participant milestone update."""
    current_rank = PROGRESS_STATUS[record.onboarding_status]
    requested_rank = PROGRESS_STATUS[status]
    if requested_rank < current_rank:
        return False
    if current_rank == 3 and status != record.onboarding_status:
        raise ValueError("The walkthrough outcome has already been recorded")
    if status == record.onboarding_status:
        record.last_activity_at = now
        record.updated_at = now
        return False
    record.onboarding_status = status
    record.last_activity_at = now
    record.updated_at = now
    return True


def progress_json(record):
    """Expose only the approved, pseudonymous supervisor fields."""
    return {
        "tester_id": str(record.tester_id),
        "cohort_id": record.cohort_id,
        "onboarding_status": record.onboarding_status,
        "last_activity_at": record.last_activity_at.isoformat(),
    }
