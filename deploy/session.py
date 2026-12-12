"""Exercise the real session resolver against disposable CI PostgreSQL only."""
import sys
from datetime import datetime, timezone
from unittest.mock import patch

from sqlalchemy import select

from auth.session_sync import resolve_clerk_session
from db.connection import SessionLocal
from db.models import Session, User

details = dict(user_id="sample", status="active", created_at=datetime.now(timezone.utc))
with SessionLocal.begin() as db, patch(
    "auth.session_sync.get_clerk_session_details", return_value=details
):
    if sys.argv[1] == "start":
        db.add(User(email="sample@example.invalid", clerk_user_id="sample"))
        db.flush()
    resolve_clerk_session(db, "sample", "sample-session")
    session = db.scalars(select(Session).filter_by(clerk_session_id="sample-session")).one()
    print(session.id, session.user_id, session.expires_at)
