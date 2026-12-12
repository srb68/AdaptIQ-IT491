from functools import wraps
from uuid import UUID

from flask import g
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from auth.clerk_auth import auth_error
from db.connection import SessionLocal
from db.models import (
    CoachCandidateAssignment,
    OrganizationMembership,
    Permission,
    Role,
    RolePermission,
    UserRoleAssignment,
)


def has_permission(
    db,
    user_id,
    organization_id,
    permission_name,
):

    """
    Check whether a user has a permission
    within a specific organization.

    Returns False when no permission is granted.
    """

    if (
        not user_id
        or not organization_id
        or not permission_name
    ):
        return False

    statement = (
        select(Permission.id)
        .join(
            RolePermission,
            Permission.id == RolePermission.permission_id,
        )
        .join(
            UserRoleAssignment,
            RolePermission.role_id == UserRoleAssignment.role_id,
        )
        .join(
            OrganizationMembership,
            UserRoleAssignment.membership_id
            == OrganizationMembership.id,
        )
        .where(
            OrganizationMembership.user_id == user_id,
            OrganizationMembership.organization_id
            == organization_id,
            Permission.name == permission_name,
        )
        .limit(1)
    )

    return db.scalar(statement) is not None


def get_user_permissions(
    db,
    user_id,
    organization_id,
):
    """
    Return the user's effective permissions
    within the specified organization.
    """

    if not user_id or not organization_id:
        return []

    statement = (
        select(Permission.name)
        .join(
            RolePermission,
            Permission.id == RolePermission.permission_id,
        )
        .join(
            UserRoleAssignment,
            RolePermission.role_id
            == UserRoleAssignment.role_id,
        )
        .join(
            OrganizationMembership,
            UserRoleAssignment.membership_id
            == OrganizationMembership.id,
        )
        .where(
            OrganizationMembership.user_id == user_id,
            OrganizationMembership.organization_id
            == organization_id,
        )
        .distinct()
        .order_by(Permission.name)
    )

    return list(db.scalars(statement).all())

def require_permission(permission_name):
    """
    Require an authenticated user's permission
    within the organization identified by the route.

    Must be used below @clerk_required.
    """

    def decorator(view):
        @wraps(view)
        def wrapper(*args, **kwargs):
            # The organization must come from the route.
            organization_id = kwargs.get("organization_id")

            if not organization_id:
                return auth_error(
                    "ORGANIZATION_REQUIRED",
                    "Organization context is required",
                    403,
                )

            try:
                organization_id = UUID(
                    str(organization_id)
                )
            except (ValueError, TypeError, AttributeError):
                return auth_error(
                    "INVALID_ORGANIZATION",
                    "Invalid organization identifier",
                    400,
                )

            user_id = getattr(g, "user_id", None)

            if not user_id:
                return auth_error(
                    "UNAUTHORIZED",
                    "Authentication required",
                    401,
                )

            try:
                with SessionLocal() as db:
                    allowed = has_permission(
                        db,
                        user_id,
                        organization_id,
                        permission_name,
                    )

            except SQLAlchemyError:
                return auth_error(
                    "DATABASE_UNAVAILABLE",
                    "Authorization temporarily unavailable",
                    503,
                )

            if not allowed:
                return auth_error(
                    "ACCESS_DENIED",
                    "Permission denied",
                    403,
                )

            return view(*args, **kwargs)

        return wrapper

    return decorator


def is_record_owner(authenticated_user_id, record_owner_id):
    """
    Verify that the authenticated user owns a record.

    record_owner_id must come from a database record,
    not from a client-supplied ownership claim.
    """
    if not authenticated_user_id or not record_owner_id:
        return False

    return authenticated_user_id == record_owner_id


def is_organization_member(db, user_id, organization_id):
    """
    Check whether a user belongs to an organization.

    The organization must be verified through PostgreSQL,
    not trusted from a frontend request.
    """
    if not user_id or not organization_id:
        return False

    statement = (
        select(OrganizationMembership.id)
        .where(
            OrganizationMembership.user_id == user_id,
            OrganizationMembership.organization_id == organization_id,
        )
        .limit(1)
    )

    return db.scalar(statement) is not None


def has_role(db, user_id, organization_id, role_name):
    """
    Check whether a user has a specific role
    in a specific organization.

    Returns False if the role is not assigned.
    """
    if not user_id or not organization_id or not role_name:
        return False

    statement = (
        select(Role.id)
        .join(
            UserRoleAssignment,
            Role.id == UserRoleAssignment.role_id,
        )
        .join(
            OrganizationMembership,
            UserRoleAssignment.membership_id
            == OrganizationMembership.id,
        )
        .where(
            OrganizationMembership.user_id == user_id,
            OrganizationMembership.organization_id
            == organization_id,
            Role.name == role_name,
        )
        .limit(1)
    )

    return db.scalar(statement) is not None


def is_assigned_coach(
    db,
    coach_user_id,
    candidate_user_id,
    organization_id,
):
    """
    Return True only when the coach is explicitly
    assigned to the candidate in this organization.
    """
    if not all((
        coach_user_id,
        candidate_user_id,
        organization_id,
    )):
        return False

    statement = (
        select(CoachCandidateAssignment.id)
        .where(
            CoachCandidateAssignment.coach_user_id
            == coach_user_id,
            CoachCandidateAssignment.candidate_user_id
            == candidate_user_id,
            CoachCandidateAssignment.organization_id
            == organization_id,
        )
        .limit(1)
    )

    return db.scalar(statement) is not None


def can_access_candidate_record(
    db,
    user_id,
    candidate_id,
    organization_id,
    permission_name,
):
    """
    Authorize access to a candidate's record.

    All identifiers for the record owner and
    organization must come from a database lookup.
    """
    if not all((
        user_id,
        candidate_id,
        organization_id,
        permission_name,
    )):
        return False

    # The candidate must belong to this organization.
    if not is_organization_member(
        db, candidate_id, organization_id
    ):
        return False

    # The requesting user must also belong to it.
    if not is_organization_member(
        db, user_id, organization_id
    ):
        return False

    # Deny when the permission has not been granted.
    if not has_permission(
        db, user_id, organization_id, permission_name
    ):
        return False

    # Candidates can access their own records.
    if (
        has_role(db, user_id, organization_id, "candidate")
        and is_record_owner(user_id, candidate_id)
    ):
        return True

    # Coaches need an explicit assignment.
    if has_role(db, user_id, organization_id, "coach") and is_assigned_coach(
        db, user_id, candidate_id, organization_id
    ):
        return True

    # Organization admins are confined to their organization.
    return bool(has_role(db, user_id, organization_id, "organization_admin"))
