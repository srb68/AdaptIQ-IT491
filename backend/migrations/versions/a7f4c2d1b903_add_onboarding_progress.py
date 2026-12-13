"""add pseudonymous onboarding progress

Revision ID: a7f4c2d1b903
Revises: d2e920c4af03
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a7f4c2d1b903"
down_revision: Union[str, Sequence[str], None] = "d2e920c4af03"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "onboarding_progress",
        sa.Column("tester_id", sa.UUID(), nullable=False),
        sa.Column("organization_id", sa.UUID(), nullable=False),
        sa.Column("user_id", sa.UUID(), nullable=False),
        sa.Column("cohort_id", sa.String(length=64), nullable=False),
        sa.Column("onboarding_status", sa.String(length=32), nullable=False),
        sa.Column("notice_version", sa.String(length=32), nullable=False),
        sa.Column("notice_acknowledged_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "last_activity_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("tester_id"),
        sa.CheckConstraint(
            "onboarding_status IN ('verified', 'setup_started', 'setup_completed', "
            "'walkthrough_completed', 'walkthrough_skipped')",
            name="ck_onboarding_progress_status",
        ),
        sa.UniqueConstraint(
            "organization_id", "user_id", name="uq_onboarding_progress_org_user"
        ),
    )
    op.create_index(
        "ix_onboarding_progress_organization_id",
        "onboarding_progress",
        ["organization_id"],
    )
    op.create_index(
        "ix_onboarding_progress_user_id",
        "onboarding_progress",
        ["user_id"],
    )
    op.create_index(
        "ix_onboarding_progress_cohort_id",
        "onboarding_progress",
        ["cohort_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_onboarding_progress_cohort_id", table_name="onboarding_progress")
    op.drop_index("ix_onboarding_progress_user_id", table_name="onboarding_progress")
    op.drop_index("ix_onboarding_progress_organization_id", table_name="onboarding_progress")
    op.drop_table("onboarding_progress")
