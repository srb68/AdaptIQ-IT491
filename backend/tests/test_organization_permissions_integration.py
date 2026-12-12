import uuid

from sqlalchemy import select

from auth.permissions import (
    get_user_permissions,
    is_organization_member,
)
from db.models import (
    Organization,
    OrganizationMembership,
    Permission,
    Role,
    RolePermission,
    User,
    UserRoleAssignment,
)


def test_permissions_are_organization_scoped(db):
    org_a = Organization(name="Permission Test A")
    org_b = Organization(name="Permission Test B")

    db.add_all([org_a, org_b])
    db.flush()

    user = User(
        clerk_user_id=f"permission_{uuid.uuid4().hex}",
        email=f"permission_{uuid.uuid4().hex}@example.com",
        is_active=True,
    )
    db.add(user)
    db.flush()

    membership = OrganizationMembership(
        user_id=user.id,
        organization_id=org_a.id,
    )
    db.add(membership)
    db.flush()

    role = db.scalar(
        select(Role).where(Role.name == "candidate")
    )
    assert role is not None

    # Ensure the candidate role has its required
    # permissions within this test transaction.
    for permission_name in [
        "practice:view",
        "practice:create",
    ]:
        permission = db.scalar(
            select(Permission).where(
                Permission.name == permission_name
            )
        )

        if permission is None:
            permission = Permission(name=permission_name)
            db.add(permission)
            db.flush()

        role_permission = db.scalar(
            select(RolePermission).where(
                RolePermission.role_id == role.id,
                RolePermission.permission_id == permission.id,
            )
        )

        if role_permission is None:
            db.add(
                RolePermission(
                    role_id=role.id,
                    permission_id=permission.id,
                )
            )

    db.flush()

    db.add(
        UserRoleAssignment(
            membership_id=membership.id,
            role_id=role.id,
        )
    )
    db.flush()

    assert is_organization_member(
        db, user.id, org_a.id
    )

    assert not is_organization_member(
        db, user.id, org_b.id
    )

    permissions_a = get_user_permissions(
        db, user.id, org_a.id
    )

    permissions_b = get_user_permissions(
        db, user.id, org_b.id
    )

    assert "practice:view" in permissions_a
    assert "practice:create" in permissions_a
    assert permissions_b == []
