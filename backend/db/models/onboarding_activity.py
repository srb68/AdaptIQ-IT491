import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from db.database import Base


class OnboardingState(Base):
    __tablename__ = "onboarding_states"
    __table_args__ = (
        CheckConstraint(
            "onboarding_status IN ('not_started', 'in_progress', 'complete')",
            name="ck_onboarding_states_status",
        ),
        CheckConstraint(
            "last_completed_step IS NULL OR last_completed_step IN "
            "('job_details', 'interview_type', 'customize')",
            name="ck_onboarding_states_last_step",
        ),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    tester_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), unique=True, nullable=False, default=uuid.uuid4
    )
    last_completed_step: Mapped[str | None] = mapped_column(String(32))
    onboarding_status: Mapped[str] = mapped_column(
        String(16), nullable=False, server_default="not_started"
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class OnboardingEvent(Base):
    __tablename__ = "onboarding_events"
    __table_args__ = (
        CheckConstraint(
            "event_type IN ('sign_in', 'onboarding_started', 'step_completed', "
            "'step_skipped', 'onboarding_completed')",
            name="ck_onboarding_events_type",
        ),
        CheckConstraint(
            "step_id IS NULL OR step_id IN "
            "('job_details', 'interview_type', 'customize')",
            name="ck_onboarding_events_step",
        ),
        UniqueConstraint("user_id", "event_key", name="uq_onboarding_event_key"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    # Random client event IDs and keyed sign-in fingerprints make retries safe.
    # Raw Clerk session IDs and tokens are never stored.
    event_key: Mapped[str] = mapped_column(String(96), nullable=False)
    event_type: Mapped[str] = mapped_column(String(32), nullable=False)
    step_id: Mapped[str | None] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), index=True
    )
