from unittest.mock import MagicMock, patch
from uuid import uuid4

from flask import Flask, g, jsonify

from auth.permissions import (
    has_permission,
    has_role,
    is_organization_member,
    is_record_owner,
    require_permission,
)


def test_user_with_permission():
    db = MagicMock()
    db.scalar.return_value = uuid4()

    result = has_permission(
        db,
        uuid4(),
        uuid4(),
        "practice:view",
    )

    assert result is True
    db.scalar.assert_called_once()


def test_user_without_permission():
    db = MagicMock()
    db.scalar.return_value = None

    result = has_permission(
        db,
        uuid4(),
        uuid4(),
        "practice:view",
    )

    assert result is False


def test_missing_organization():
    db = MagicMock()

    result = has_permission(
        db,
        uuid4(),
        None,
        "practice:view",
    )

    assert result is False
    db.scalar.assert_not_called()


def test_missing_user():
    db = MagicMock()

    result = has_permission(
        db,
        None,
        uuid4(),
        "practice:view",
    )

    assert result is False
    db.scalar.assert_not_called()


def test_missing_permission_name():
    db = MagicMock()

    result = has_permission(
        db,
        uuid4(),
        uuid4(),
        "",
    )

    assert result is False
    db.scalar.assert_not_called()


def create_test_app():
    app = Flask(__name__)
    app.config["TESTING"] = True

    @app.get("/organizations/<uuid:organization_id>/reports")
    @require_permission("reports:view")
    def reports(organization_id):
        return jsonify({"message": "Authorized"})

    return app


def test_decorator_allows_permission():
    app = create_test_app()
    user_id = uuid4()
    organization_id = uuid4()

    @app.before_request
    def set_authenticated_user():
        g.user_id = user_id

    with patch(
        "auth.permissions.has_permission",
        return_value=True,
    ) as mock_permission, patch(
        "auth.permissions.SessionLocal"
    ):
        response = app.test_client().get(
            f"/organizations/{organization_id}/reports"
        )

    assert response.status_code == 200
    assert response.json["message"] == "Authorized"

    mock_permission.assert_called_once()
    assert mock_permission.call_args.args[1:] == (
        user_id,
        organization_id,
        "reports:view",
    )


def test_decorator_denies_missing_permission():
    app = create_test_app()

    @app.before_request
    def set_authenticated_user():
        g.user_id = uuid4()

    with patch(
        "auth.permissions.has_permission",
        return_value=False,
    ), patch(
        "auth.permissions.SessionLocal"
    ):
        response = app.test_client().get(
            f"/organizations/{uuid4()}/reports"
        )

    assert response.status_code == 403
    assert response.json["error"]["code"] == "ACCESS_DENIED"


def test_decorator_denies_other_organization():
    app = create_test_app()
    authorized_org = uuid4()
    other_org = uuid4()

    @app.before_request
    def set_authenticated_user():
        g.user_id = uuid4()

    def permission_check(db, user_id, organization_id, permission):
        return organization_id == authorized_org

    with patch(
        "auth.permissions.has_permission",
        side_effect=permission_check,
    ), patch(
        "auth.permissions.SessionLocal"
    ):
        response = app.test_client().get(
            f"/organizations/{other_org}/reports"
        )

    assert response.status_code == 403


def test_decorator_requires_authentication():
    app = create_test_app()

    response = app.test_client().get(
        f"/organizations/{uuid4()}/reports"
    )

    assert response.status_code == 401
    assert response.json["error"]["code"] == "UNAUTHORIZED"

def test_candidate_owns_record():
    user_id = uuid4()

    assert is_record_owner(user_id, user_id) is True


def test_candidate_cannot_access_other_record():
    candidate_id = uuid4()
    other_candidate_id = uuid4()

    assert is_record_owner(
        candidate_id,
        other_candidate_id,
    ) is False


def test_record_ownership_requires_identity():
    assert is_record_owner(None, uuid4()) is False
    assert is_record_owner(uuid4(), None) is False


def test_user_belongs_to_organization():
    db = MagicMock()
    db.scalar.return_value = uuid4()

    result = is_organization_member(
        db,
        uuid4(),
        uuid4(),
    )

    assert result is True


def test_user_not_in_organization():
    db = MagicMock()
    db.scalar.return_value = None

    result = is_organization_member(
        db,
        uuid4(),
        uuid4(),
    )

    assert result is False


def test_membership_requires_user_and_organization():
    db = MagicMock()

    assert is_organization_member(
        db, None, uuid4()
    ) is False

    assert is_organization_member(
        db, uuid4(), None
    ) is False

    db.scalar.assert_not_called()


def test_user_has_role():
    db = MagicMock()
    db.scalar.return_value = uuid4()

    assert has_role(
        db,
        uuid4(),
        uuid4(),
        "coach",
    ) is True


def test_user_does_not_have_role():
    db = MagicMock()
    db.scalar.return_value = None

    assert has_role(
        db,
        uuid4(),
        uuid4(),
        "organization_admin",
    ) is False


def test_role_requires_valid_context():
    db = MagicMock()

    assert has_role(
        db, None, uuid4(), "coach"
    ) is False

    assert has_role(
        db, uuid4(), None, "coach"
    ) is False

    assert has_role(
        db, uuid4(), uuid4(), ""
    ) is False

    db.scalar.assert_not_called()
