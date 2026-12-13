# AdaptIQ — Clerk Authentication Setup

## Overview

AdaptIQ uses Clerk as its authentication provider. This setup allows team members to use the same Clerk development application while working on separate GitHub branches.

## 1. Get the Clerk application credentials

1. Sign in to the Clerk Dashboard at https://dashboard.clerk.com/.
2. Select the AdaptIQ development application.
3. Navigate to API Keys.
4. Obtain the publishable key and secret key through approved team access.

Never commit the Clerk secret key to GitHub.

## 2. Configure your local environment

From the backend directory, create a local environment file:

```bash
cp .env.example .env
```

Update the local `.env` file with your PostgreSQL connection string and Clerk credentials:

```dotenv
DATABASE_URL=your_postgresql_connection_string
CLERK_PUBLISHABLE_KEY=your_publishable_key
CLERK_SECRET_KEY=your_secret_key
```

The `.env` file must remain excluded from Git.

The browser app also needs the Clerk **publishable** key. The local preview
server (`python -B local_server.py` from the repository root) reads it from
the process environment or the root `.env`. You can also copy
`config.example.js` to `config.js` in the repository root and set:

```js
window.ADAPTIQ_CONFIG = {
  claudeApiKey: "",
  clerkPublishableKey: "pk_test_your_publishable_key",
};
```

`config.js` is git-ignored. The publishable key is intended for browser use;
never put the Clerk secret key in this file. For deployment, provide `config.js`
to the static hosting output without committing it.

In the Clerk Dashboard, enable the account creation and sign-in methods the
team wants students and testers to use. Configure verified email addresses as
unique identifiers so the same verified email cannot create a second account.
Enable password recovery if passwords are enabled. Clerk's sign-in and sign-up
components display field validation, duplicate-identity, verification, and
recovery errors.

In the Clerk Dashboard, open **User & authentication → Email**, enable
**Verify at sign-up**, and choose **Email verification link**. AdaptIQ opens
Clerk's prebuilt sign-up/sign-in UI, which sends the message through Clerk and
handles verification, expired or invalid link errors, and the resend action.
Clerk verification links expire after 10 minutes. Its prebuilt UI applies a
30-second cooldown between resend requests. Sign-in methods whose trusted
provider already asserts a verified email do not need a second verification
email.

### Verify account access

Use the team's Clerk development instance and two approved test identities.

1. Open **Create account** and submit with required fields missing. Confirm Clerk identifies the fields. Complete sign-up and verification for the first test identity.
2. Refresh the interview and navigate to the landing page. Confirm both pages show the active account. Attempt registration with the same verified identity in a separate browser session and confirm it does not provision a second account.
3. In the first account, prepare a practice interview with synthetic resume text, a job description, and coaching areas. Sign out from the Profile menu. Sign in as the second account in the same tab and confirm the job description, resume, selected coaching areas, and review are absent. Check that each account sees only its own saved tracker records.
4. If password sign-in is enabled, use Clerk's password recovery flow with the test identity and confirm sign-in works with the reset password. If passwords are disabled, recovery is handled by the configured identity provider or passwordless sign-in method.

An account change resets the in-progress interview for the current tab. Appearance preferences are shared by that browser. The backend returns `ACCOUNT_LINK_REQUIRED` when a different Clerk account presents a verified email that already belongs to a local account. Clerk's dashboard settings control prevention of duplicate identities at sign-up.

For backend account provisioning, configure a Clerk webhook for `user.created`
and `user.updated` that points to `https://<backend-host>/api/webhooks/clerk`.
Copy the webhook signing secret into `CLERK_WEBHOOK_SIGNING_SECRET` in the
backend environment. An unverified `user.created` event is acknowledged without
provisioning a local account; a later verified `user.updated` event provisions
it. The backend accepts only a verified primary email and rejects an email
already linked to another local account.

### Features that require a verified email

For local Compose testing at `http://localhost:8080`, opt in with
`CLERK_LOCAL_DEV_SIGN_IN=1` in the root `.env` and include the local origin in
`CLERK_AUTHORIZED_PARTIES`. This accepts default Clerk development session
tokens for the local origin and creates a local account only after the Clerk
Backend API confirms a verified primary email. Staging continues to require
the configured audience and webhook provisioning.

All authenticated backend features require a local account provisioned from a
verified Clerk primary email: `/api/auth/me`, logout endpoints, and organization
permission lookups. Protected feature routes must use `@clerk_required`, which
rejects identities that have not completed that provisioning step. Health and
rate-limit demo endpoints are public and do not expose account data.

## 3. Install backend dependencies

From the `backend` directory:

```bash
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

## 4. Start the Flask backend

```bash
python -m flask --app app:create_app run --debug --port 5000
```

The backend health endpoint is available at:

http://127.0.0.1:5000/api/health

## 5. Development responsibilities

- **Account & Sign-In:** Clerk registration, login, logout, and frontend integration.
- **A&P-2:** Clerk token verification, database identity validation, and protected Flask endpoints.
- **A&P-3:** Session refresh and expiration behavior, coordinated with Clerk's session management.


## Security

- Never commit Clerk secret keys or service credentials.
- Use only approved development credentials for local testing.
- Do not expose backend secret keys in frontend JavaScript.
- Use HTTPS for deployed authentication requests.
- Flask debug mode is for local development only.
