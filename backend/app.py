from uuid import UUID

from auth.permissions import (
    get_user_permissions,
    is_organization_member,
)
from flask_cors import CORS
from flask import Flask, jsonify, request, g
from auth.clerk_auth import clerk_required, auth_error
from rate_limit import TokenBucketLimiter
from auth.clerk_webhook import clerk_webhook_bp
from coaching import init_coaching
from sqlalchemy.exc import SQLAlchemyError
from db.connection import SessionLocal
from auth.session_revoke import (
    revoke_local_session,
    revoke_all_local_sessions,
)
from auth.clerk_session_revoke import (
    revoke_clerk_session,
    revoke_all_clerk_sessions,
)

def create_app():
    app = Flask(__name__)
    CORS(
        app,
        resources={
            r"/api/*": {
                "origins": ["http://localhost:8000"],
                "methods": ["GET", "POST", "DELETE", "OPTIONS"],
                "allow_headers": ["Authorization", "Content-Type"],
                "expose_headers": ["Location", "Retry-After"],
            }
        },
    )
    app.register_blueprint(clerk_webhook_bp)
    init_coaching(app)
    demo_limiter = TokenBucketLimiter(capacity=5, refill_per_second=0.5)

    @app.get("/api/health")
    def health():
        return {"status": "ok"}

    @app.get("/api/rate-limit-demo")
    def rate_limit_demo():
        retry_after = demo_limiter.consume(request.remote_addr or "unknown")
        headers = {"Cache-Control": "no-store"}
        if retry_after is not None:
            headers["Retry-After"] = str(retry_after)
            return jsonify(error="rate_limit_exceeded"), 429, headers

        return jsonify(status="allowed"), 200, headers


    @app.get("/api/auth/me")
    @clerk_required
    def current_user():
        from flask import g

        return jsonify({
            "authenticated": True,
            "clerk_user_id": g.clerk_user_id,
            "clerk_session_id": g.clerk_session_id,
        })


    @app.post("/api/auth/logout")
    @clerk_required
    def logout():
        # First, revoke the session in PostgreSQL.
        try:
            with SessionLocal.begin() as db:
                revoked = revoke_local_session(
                    db,
                    g.user_id,
                    g.clerk_session_id,
                )

                if not revoked:
                    return auth_error(
                        "SESSION_NOT_FOUND",
                        "Authenticated session not found",
                        409,
                    )

        except SQLAlchemyError:
            return auth_error(
                "DATABASE_UNAVAILABLE",
                "Unable to revoke local session",
                503,
            )

        # PostgreSQL has committed. Now revoke Clerk.
        try:
            revoke_clerk_session(g.clerk_session_id)

        except Exception:
            return auth_error(
                "CLERK_REVOCATION_FAILED",
                "Local session revoked, but Clerk logout could not be confirmed",
                503,
            )

        response = jsonify({
            "message": "Session successfully revoked",
            "logged_out": True,
        })
        response.headers["Cache-Control"] = "no-store"

        return response, 200


    @app.post("/api/auth/logout-all")
    @clerk_required
    def logout_all():
        # Revoke all known local sessions first.
        try:
            with SessionLocal.begin() as db:
                revoked_count = revoke_all_local_sessions(
                    db,
                    g.user_id,
                )

        except SQLAlchemyError:
            return auth_error(
                "DATABASE_UNAVAILABLE",
                "Unable to revoke local sessions",
                503,
            )

        # Local changes have committed.
        # Revoke all active sessions at Clerk.
        try:
            clerk_count = revoke_all_clerk_sessions(
                g.clerk_user_id
            )

        except Exception:
            return auth_error(
                "CLERK_REVOCATION_FAILED",
                "Local sessions were revoked, but Clerk "
                "revocation could not be confirmed",
                503,
            )

        response = jsonify({
            "message": "All sessions successfully revoked",
            "logged_out": True,
            "sign_in_required": True,
            "local_sessions_revoked": revoked_count,
            "clerk_sessions_revoked": clerk_count,
        })

        response.headers["Cache-Control"] = "no-store"

        return response, 200

    @app.get("/api/organizations/<uuid:organization_id>/permissions")
    @clerk_required
    def organization_permissions(organization_id):
        """
        Return permissions for the authenticated user
        within the specified organization.
        """
        try:
            with SessionLocal() as db:
                # Membership must be checked separately
                # from permissions.
                if not is_organization_member(
                    db,
                    g.user_id,
                    organization_id,
                ):
                    return auth_error(
                        "ACCESS_DENIED",
                        "You do not have access to this organization",
                        403,
                    )

                permissions = get_user_permissions(
                    db,
                    g.user_id,
                    organization_id,
                )

        except SQLAlchemyError:
            return auth_error(
                "DATABASE_UNAVAILABLE",
                "Unable to retrieve permissions",
                503,
            )

        response = jsonify({
            "organization_id": str(organization_id),
            "permissions": permissions,
        })

        response.headers["Cache-Control"] = "no-store"

        return response, 200

    return app
