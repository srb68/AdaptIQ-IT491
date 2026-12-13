from sqlalchemy import select

from auth.role_permissions import ROLE_PERMISSIONS
from db.connection import SessionLocal
from db.models import Permission, Role, RolePermission

ROLE_PERMISSIONS = {
    "candidate": [
        "practice:view",
        "practice:create",
    ],
    "coach": [
        "candidate:review",
        "onboarding:activity:view",
    ],
    "organization_admin": [
        "organization:manage",
        "candidate:review",
        "onboarding:activity:view",
    ],
}


def seed_permissions():
    with SessionLocal.begin() as db:
        for role_name, permission_names in ROLE_PERMISSIONS.items():
            role = db.scalar(
                select(Role).where(Role.name == role_name)
            )

            if role is None:
                role = Role(name=role_name)
                db.add(role)
                db.flush()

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

    print("Roles and permissions seeded successfully")


if __name__ == "__main__":
    seed_permissions()
