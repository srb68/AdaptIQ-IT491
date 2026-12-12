import uuid

from sqlalchemy import select

from auth.permissions import (
    can_access_candidate_record,
    has_permission,
    has_role,
    is_assigned_coach,
    is_organization_member,
)
from db.models import (
    CoachCandidateAssignment,
    Organization,
    OrganizationMembership,
    Permission,
    Role,
    RolePermission,
    User,
    UserRoleAssignment,
)

# Reuse the rollback-based PostgreSQL fixture.


def setup_test_roles(db):
    """Create roles and permissions for isolated tests."""

    role_permissions = {
        "candidate": ["practice:view", "practice:create"],
        "coach": ["candidate:review"],
        "organization_admin": [
            "organization:manage",
            "candidate:review",
        ],
    }

    roles = {}

    for role_name, permission_names in role_permissions.items():
        role = db.scalar(
            select(Role).where(Role.name == role_name)
        )

        if role is None:
            role = Role(name=role_name)
            db.add(role)
            db.flush()

        roles[role_name] = role

        for permission_name in permission_names:
            permission = db.scalar(
                select(Permission).where(
                    Permission.name == permission_name
                )
            )

            if permission is None:
                permission = Permission(name=permission_name)
                db.add(permission)
                db.flush()

            existing = db.scalar(
                select(RolePermission).where(
                    RolePermission.role_id == role.id,
                    RolePermission.permission_id == permission.id,
                )
            )

            if existing is None:
                db.add(
                    RolePermission(
                        role_id=role.id,
                        permission_id=permission.id,
                    )
                )

    db.flush()
    return roles

def create_user(db):
    user = User(
        id=uuid.uuid4(),
        email=f"auth_{uuid.uuid4().hex}@example.com",
        is_active=True,
    )
    db.add(user)
    db.flush()
    return user


def create_membership(db, user, organization):
    membership = OrganizationMembership(
        user_id=user.id,
        organization_id=organization.id,
    )
    db.add(membership)
    db.flush()
    return membership


def assign_role(db, membership, role):
    db.add(
        UserRoleAssignment(
            membership_id=membership.id,
            role_id=role.id,
        )
    )
    db.flush()


def test_authorization_organization_boundaries(db):
    setup_test_roles(db)
    org_a = Organization(name="Test Organization A")
    org_b = Organization(name="Test Organization B")
    db.add_all([org_a, org_b])
    db.flush()

    candidate_a = create_user(db)
    candidate_b = create_user(db)
    coach = create_user(db)
    admin = create_user(db)

    candidate_role = db.scalar(
        select(Role).where(Role.name == "candidate")
    )
    coach_role = db.scalar(
        select(Role).where(Role.name == "coach")
    )
    admin_role = db.scalar(
        select(Role).where(
            Role.name == "organization_admin"
        )
    )

    assert candidate_role is not None
    assert coach_role is not None
    assert admin_role is not None

    candidate_a_membership = create_membership(
        db, candidate_a, org_a
    )
    candidate_b_membership = create_membership(
        db, candidate_b, org_b
    )
    coach_membership = create_membership(
        db, coach, org_a
    )
    admin_membership = create_membership(
        db, admin, org_a
    )

    assign_role(db, candidate_a_membership, candidate_role)
    assign_role(db, candidate_b_membership, candidate_role)
    assign_role(db, coach_membership, coach_role)
    assign_role(db, admin_membership, admin_role)

    # Candidate A has permission in Organization A.
    assert has_permission(
        db, candidate_a.id, org_a.id, "practice:view"
    )

    # Changing organization ID cannot grant access.
    assert not has_permission(
        db, candidate_a.id, org_b.id, "practice:view"
    )

    # Candidate A cannot view Candidate B's records.
    assert not can_access_candidate_record(
        db,
        candidate_a.id,
        candidate_b.id,
        org_b.id,
        "practice:view",
    )

    # Admin belongs only to Organization A.
    assert is_organization_member(
        db, admin.id, org_a.id
    )

    assert not is_organization_member(
        db, admin.id, org_b.id
    )

    # Admin's role cannot cross organization boundaries.
    assert has_role(
        db, admin.id, org_a.id, "organization_admin"
    )

    assert not has_role(
        db, admin.id, org_b.id, "organization_admin"
    )


def test_coach_assignment_boundaries(db):
    setup_test_roles(db)
    org = Organization(name="Test Coaching Organization")
    db.add(org)
    db.flush()

    coach = create_user(db)
    assigned_candidate = create_user(db)
    other_candidate = create_user(db)

    coach_role = db.scalar(
        select(Role).where(Role.name == "coach")
    )
    candidate_role = db.scalar(
        select(Role).where(Role.name == "candidate")
    )

    coach_membership = create_membership(db, coach, org)
    assigned_membership = create_membership(
        db, assigned_candidate, org
    )
    other_membership = create_membership(
        db, other_candidate, org
    )

    assign_role(db, coach_membership, coach_role)
    assign_role(db, assigned_membership, candidate_role)
    assign_role(db, other_membership, candidate_role)

    assignment = CoachCandidateAssignment(
        coach_user_id=coach.id,
        candidate_user_id=assigned_candidate.id,
        organization_id=org.id,
    )
    db.add(assignment)
    db.flush()

    assert is_assigned_coach(
        db, coach.id, assigned_candidate.id, org.id
    )

    assert not is_assigned_coach(
        db, coach.id, other_candidate.id, org.id
    )

    # Assigned candidate: authorized.
    assert can_access_candidate_record(
        db,
        coach.id,
        assigned_candidate.id,
        org.id,
        "candidate:review",
    )

    # Changing candidate ID: denied.
    assert not can_access_candidate_record(
        db,
        coach.id,
        other_candidate.id,
        org.id,
        "candidate:review",
    )


def test_user_with_multiple_roles(db):
    roles = setup_test_roles(db)

    org_a = Organization(name="Multi Role Organization A")
    org_b = Organization(name="Multi Role Organization B")

    db.add_all([org_a, org_b])
    db.flush()

    user = create_user(db)

    membership = create_membership(db, user, org_a)

    # The same user is both a Candidate and Coach.
    assign_role(db, membership, roles["candidate"])
    assign_role(db, membership, roles["coach"])

    # Candidate permissions.
    assert has_permission(
        db, user.id, org_a.id, "practice:view"
    )

    assert has_permission(
        db, user.id, org_a.id, "practice:create"
    )

    # Coach permission.
    assert has_permission(
        db, user.id, org_a.id, "candidate:review"
    )

    # The user is not an organization admin.
    assert not has_permission(
        db, user.id, org_a.id, "organization:manage"
    )

    # Neither role grants access to another organization.
    assert not has_permission(
        db, user.id, org_b.id, "practice:view"
    )

    assert not has_permission(
        db, user.id, org_b.id, "candidate:review"
    )

def test_permission_removed_after_role_revocation(db):
    roles = setup_test_roles(db)

    organization = Organization(
        name="Permission Change Test Organization"
    )
    db.add(organization)
    db.flush()

    user = create_user(db)
    membership = create_membership(
        db, user, organization
    )

    # Initially, the user has the Candidate role.
    assign_role(
        db,
        membership,
        roles["candidate"]
    )

    assert has_permission(
        db,
        user.id,
        organization.id,
        "practice:view"
    )

    # An administrator removes the Candidate role.
    assignment = db.scalar(
        select(UserRoleAssignment).where(
            UserRoleAssignment.membership_id == membership.id,
            UserRoleAssignment.role_id == roles["candidate"].id,
        )
    )

    assert assignment is not None

    db.delete(assignment)
    db.flush()

    # Permission must disappear immediately.
    assert not has_permission(
        db,
        user.id,
        organization.id,
        "practice:view"
    )

    assert not has_permission(
        db,
        user.id,
        organization.id,
        "practice:create"
    )
