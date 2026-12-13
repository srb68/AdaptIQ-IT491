# AdaptIQ — IT 491 Capstone Project

This repository is the shared workspace for the NJIT IT 491 capstone team. The team will test the existing software, fix issues, and build new features with guidance from the original project creators.

## About AdaptIQ

AdaptIQ is an interview practice platform designed to support neurodivergent job seekers. The existing project includes webcam and microphone analysis, live feedback, session scoring, and support profiles for ADHD, anxiety, and ASD.

## Project Goals

- Understand the existing code and features.
- Get the project running locally.
- Test the application and report issues.
- Improve usability and reliability.
- Develop new features with the project mentors.
- Keep setup instructions and documentation updated.

## Getting Access

1. Create a GitHub account.
2. Send your GitHub username to the repository owner.
3. Accept the collaborator invitation.
4. Clone this team's repository using the steps below.

## Getting Started

### Requirements

- Git
- Node.js and npm
- A modern browser
- A webcam and microphone for testing interview features

### Download the Project

On this repository's GitHub page, click **Code** and copy the HTTPS URL.

Replace `PASTE_REPOSITORY_URL_HERE` with the URL you copied:

```bash
git clone PASTE_REPOSITORY_URL_HERE AdaptIQ-IT491
cd AdaptIQ-IT491
```

### Run the Project

Start the local preview server:

```bash
python -B local_server.py
```

Open the local URL shown in your terminal. Allow camera and microphone access when testing features that need them.

The preview server reads `CLERK_PUBLISHABLE_KEY` from the environment or local `.env` file. For static hosting, set `clerkPublishableKey` in `config.js` using `config.example.js` as a template. Use the public Clerk publishable key. Keep the Clerk secret key and database credentials on the backend.

For signed-in AI coaching, start Flask, Redis, and the coaching worker as described in the [coaching API setup](backend/docs/COACHING.md).

Do not commit private API keys or credentials. Values included in browser JavaScript are visible to visitors.

### Verify the practice interview

Run both suites from the repository root.

```powershell
node --test tests/*.test.js
python -B -m unittest discover -s tests -v
```

The suites exercise guest setup, Clerk session state and sign-out with simulated responses, microphone and recognition events, question and session timing, the dashboard JSON, and detection quality on [labeled synthetic samples](analytics-data-contract.md#synthetic-speech-analytics-validation).

Use these browser checks for hardware and services outside the automated suites:

1. Open the homepage in a browser with speech recognition support. Choose **Practice as a Guest**, generate built-in questions, and start the interview without signing in.
2. Allow microphone access. Speak a few sentences and confirm **Words detected** increases. Mute the microphone, speak again, and confirm the count holds. Unmute and check that the count resumes.
3. After a pause of at least three seconds, resume speaking and try saying “Let me start again” at the start of a phrase. End the session and confirm the review shows timestamped feedback if the recognizer supplied usable speech timing.
4. Repeat with only the microphone allowed, then repeat with microphone permission denied. Confirm the first run can recognize words and the denied run displays a permission message.
5. Using a Clerk development instance, click **Sign In** and complete the flow with a test account. Confirm the interview Profile menu recognizes the account. Sign out there, then return to the homepage and confirm it shows a signed-out state.

## Project Structure

| File or Folder | Purpose |
| --- | --- |
| `index.html` | Site entry page |
| `app.html` | Application page |
| `backend/` | Local Flask API and token-bucket limiter |
| `frontend/` | Frontend components and assets |
| `perception/` | Webcam, gaze, and audio processing |
| `integration/` | Integration code |
| `PRD-details/` | Product requirements and design documents |
| `demo/` | Demo assets |
| `tests/` | Existing test files |
| `config.example.js` | Example runtime configuration |
| `projectplan.md` | Existing project plan |

## Contributing

### 1. Get the Latest Code

```bash
git switch main
git pull origin main
```

### 2. Create a Branch

Use your name and a short description of your task:

```bash
git switch -c your-name/task-name
```

### 3. Save and Upload Your Changes

Replace the example file path with the file you changed:

```bash
git add path/to/changed-file
git commit -m "Describe your change"
git push -u origin your-name/task-name
```

### 4. Open a Pull Request

Open a pull request on GitHub from your branch into `main`.

Include:

- What you changed
- Why you changed it
- How you tested it
- Screenshots if the appearance changed

Ask a teammate or mentor to review your work before merging.

## Testing and Reporting Issues

Test page loading, navigation, camera and microphone access, interview sessions, feedback, and session results.

When reporting a problem through GitHub Issues, include:

- A clear title
- Steps to reproduce the problem
- What you expected to happen
- What actually happened
- Your browser and operating system
- Relevant screenshots or error messages

Remove private information before posting screenshots or logs.

## Team Guidelines

- Discuss larger changes before starting.
- Use a separate branch for each task.
- Keep commits focused and clearly named.
- Test changes before submitting a pull request.
- Update documentation when setup or features change.
- Keep original credits and applicable license notices.

## Original Project and Credits

This repository is forked from the [original AdaptIQ repository](https://github.com/rishabmohandoss/AdaptIQ---Rishab-).

AdaptIQ was originally built at the Claude NJIT Hackathon 2026 by:

- Sneh Bhatt
- Mayukha Ajeesh Ramsha Nath
- Rishab Mohandoss
- Aagam Ambavi

The NJIT IT 491 capstone team is continuing development of the existing project.

## Run the container stack

Copy `.env.example` to `.env` and set the local PostgreSQL password. Compose
automatically loads that file. Docker Desktop or Docker Engine with Compose v2
is required.

```sh
docker compose up -d --build --wait
docker compose ps -a
docker compose logs -f
docker compose down
```

Open http://localhost:8080. Flask, PostgreSQL and Redis stay on the Compose
network. The migration service waits for PostgreSQL, applies pending Alembic
revisions and seeds permissions before Flask starts. The PostgreSQL volume
survives a normal shutdown.

For sign-in, set `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`,
`CLERK_ISSUER`, `CLERK_AUDIENCE`, `CLERK_AUTHORIZED_PARTIES` and
`CLERK_WEBHOOK_SIGNING_SECRET` as described in [Clerk setup](CLERK_SETUP.md).
Rebuild the frontend after changing the public key. For live coaching, add
`ANTHROPIC_API_KEY` and run `docker compose --profile coaching up -d --build --wait`.
See [coaching configuration](backend/docs/COACHING.md) for queue settings.

## Architecture and deployment

```mermaid
flowchart LR
    Browser -->|HTTPS 443 in staging| TLS[Host TLS proxy]
    TLS -->|Loopback 8080| Gateway[Staging Nginx gateway]
    Gateway --> Web[Active frontend Nginx]
    Web -->|API 5000| Flask
    Flask -->|5432| PG[(PostgreSQL)]
    Flask -->|6379| Redis[(Redis)]
    Worker -->|6379| Redis
    Worker -->|HTTPS| Provider[Anthropic]
    Browser -->|HTTPS| Clerk
```

Locally, the browser connects directly to the frontend on loopback port 8080.
Staging terminates HTTPS at the host proxy and forwards to the loopback gateway.
Expose HTTPS and restrict SSH to authorized deploy and administrative access.
Keep PostgreSQL, Redis, Flask and the gateway's 8080 port private. The
[staging runbook](deploy/README.md) lists host configuration, GitHub environment
secrets and active-session verification.

[![AdaptIQ CI/CD pipeline](diagram/ci-cd-diagram.png)](diagram/ci-cd-diagram.pdf)

Pull requests targeting main run **Frontend Checks**, **Backend Checks**,
**Root Tests**, and **Docker Build Checks**. The backend checks use a separate
PostgreSQL and Redis instance. The Docker job builds both images and rehearses
the rollout. Repository administrators configure these four job names as
required checks for main. Staging credentials are scoped to the post-check
staging deployment job.

A successful main push deploys SHA-tagged images. The rollout applies Alembic
migrations, seeds permissions, checks the inactive release and switches traffic
only after those checks pass. Use additive schema changes while both versions
need to run. See [migration commands](backend/Database-Migrations.md) and
[backup and recovery](Recovery.md).

Check `/api/health` through the frontend. If it fails locally, use
`docker compose ps -a` and `docker compose logs migrate backend frontend`.
Use `docker compose logs worker redis` to diagnose coaching. On staging,
inspect `docker logs adaptiq-gateway` and the active slot's Compose logs.