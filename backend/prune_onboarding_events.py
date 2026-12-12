"""Delete onboarding activity older than the documented 90-day window."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import delete

from db.connection import SessionLocal
from db.models import OnboardingEvent


def prune_onboarding_events():
    cutoff = datetime.now(timezone.utc) - timedelta(days=90)
    with SessionLocal.begin() as db:
        result = db.execute(
            delete(OnboardingEvent).where(OnboardingEvent.created_at < cutoff)
        )
        return result.rowcount or 0


if __name__ == "__main__":
    print(f"Deleted {prune_onboarding_events()} expired onboarding events")
