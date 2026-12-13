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

## Ports

HTTPS Reverse Proxy: Port 445, Public

SSH: Port 22, Public (restricted access)

Nginx Gateway: Port 8080, Private

React Frontend (Nginx): Port 8080, Internal

Flask Backend: Port 5000, Internal

PostgreSQL: Port: 5432, Internal

Clerk: Port 443, Public

## Services

adaptiq-edge: Private

adaptiq-data: Private

adaptiq-blue_default: Private

adaptiq-green_default: Private

## Docker Commands
### Remember to have Docker Desktop Installed and 
### running to be able to use commands

### Start Application
docker compose --env-file backend/.env up --build -d

### Stop Application
docker compose --env-file backend/.env down

### View Container logs
docker compose --env-file backend/.env logs -f

### Check running Containers
docker compose --env-file backend/.env ps

### Restart Containers
docker compose --env-file backend/.env restart

## CI/CD Pipeline Diagram

[![AdaptIQ CI/CD pipeline](diagram/ci-cd-diagram.png)](diagram/ci-cd-diagram.pdf)

Select the diagram to open the full-size PDF.

## Pull Request Checks
GitHub Actions automatically runs checks whenever a pull request targeting the main branch is opened, updated, or reopened.

- Frontend: Runs linting, automated tests, and build verification.
- Backend: Runs linting, database migrations, and automated tests.
- Root Tests: Runs JavaScript and Python tests.
- Docker: Builds frontend and backend images and tests 

## Staging Deployment
When changes are merged into main, GitHub Actions reruns all checks. Once they pass, the staging deployment begins automatically.
1. Docker images are built and tagged with the commit SHA.
2. Images are transferred to the staging server through SSH.
3. Database migrations are applied.
4. The new application version starts in the inactive blue or green environment.
5. Health checks verify that the application is working.
6. Nginx redirects traffic to the new version.

## Database Migrations
Alembic is used to manage PostgreSQL database schema changes. Migration files are stored in the backend/migrations/versions directory.

During deployment, the following commands run automatically:
- python -m alembic upgrade head
- python -m seed_permissions
The first command applies pending database migrations, while the second initializes the required roles and permissions.


## Health Checks
- docker compose --env-file backend/.env ps
This commadnd is used to check the status of docker containers. HEalth checks have been built in, to ensure that docker ontainers are unable to be built and use if it fails health checks

## Log Locations
- All Services - docker compose --env-file backend/.env logs -f
- Frontend - docker compose --env-file backend/.env logs -f frontend
- Backend - docker compose --env-file backend/.env logs -f backend
- Database - docker compose --env-file backend/.env logs -f database
- Staging - Gateway	docker logs -f adaptiq-gateway
- Staging - Database	docker logs -f adaptiq-d

## Troubleshooting
### Restart Docker containers
docker compose --env-file backend/.env restart

### Rebuild and start Docker container:
docker compose --env-file backend/.env up --build -d

### Backup and Recovery Link

For database backup instructions, restoration procedures, deployment rollback steps, and recovery test results, see [Backup and Recovery Instructions](Recovery.md).
