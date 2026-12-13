"""Add account-owned practice preferences."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql


revision: str = "c9f2a4d18b76"
down_revision: str | Sequence[str] | None = "d2e920c4af03"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "user_practice_preferences",
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("target_role", sa.String(length=120), server_default="", nullable=False),
        sa.Column("audio_feedback_enabled", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("video_feedback_enabled", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("pacing_prompts_enabled", sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column("onboarding_completed", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id"),
    )


def downgrade() -> None:
    op.drop_table("user_practice_preferences")
