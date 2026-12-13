import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, String, false, func, true
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from db.database import Base


class UserPracticePreferences(Base):
    __tablename__ = "user_practice_preferences"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    target_role: Mapped[str] = mapped_column(
        String(120), nullable=False, server_default=""
    )
    audio_feedback_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=true()
    )
    video_feedback_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=true()
    )
    pacing_prompts_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=true()
    )
    onboarding_completed: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=false()
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )
