ROLE_PERMISSIONS = {
    "candidate": [
        "practice:view",
        "practice:create",
        "onboarding:progress:write",
    ],
    "coach": [
        "candidate:review",
        "onboarding:progress:view",
    ],
    "organization_admin": [
        "organization:manage",
        "candidate:review",
        "onboarding:progress:view",
        "onboarding:progress:manage",
    ],
}
