"""Add privacy-limited onboarding activity and resume state."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "b4c8a2e71f60"
down_revision: str | Sequence[str] | None = "d2e920c4af03"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "onboarding_states",
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("tester_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("last_completed_step", sa.String(length=32), nullable=True),
        sa.Column("onboarding_status", sa.String(length=16), server_default="not_started", nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint(
            "onboarding_status IN ('not_started', 'in_progress', 'complete')",
            name="ck_onboarding_states_status",
        ),
        sa.CheckConstraint(
            "last_completed_step IS NULL OR last_completed_step IN ('job_details', 'interview_type', 'customize')",
            name="ck_onboarding_states_last_step",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id"),
        sa.UniqueConstraint("tester_id", name="uq_onboarding_states_tester_id"),
    )
    op.create_table(
        "onboarding_events",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("event_key", sa.String(length=96), nullable=False),
        sa.Column("event_type", sa.String(length=32), nullable=False),
        sa.Column("step_id", sa.String(length=32), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint(
            "event_type IN ('sign_in', 'onboarding_started', 'step_completed', 'step_skipped', 'onboarding_completed')",
            name="ck_onboarding_events_type",
        ),
        sa.CheckConstraint(
            "step_id IS NULL OR step_id IN ('job_details', 'interview_type', 'customize')",
            name="ck_onboarding_events_step",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "event_key", name="uq_onboarding_event_key"),
    )
    op.create_index("ix_onboarding_events_user_id", "onboarding_events", ["user_id"])
    op.create_index("ix_onboarding_events_created_at", "onboarding_events", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_onboarding_events_created_at", table_name="onboarding_events")
    op.drop_index("ix_onboarding_events_user_id", table_name="onboarding_events")
    op.drop_table("onboarding_events")
    op.drop_table("onboarding_states")
