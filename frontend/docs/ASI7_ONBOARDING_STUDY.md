# A&SI-7 Onboarding Usability Study

## Purpose

Observe consenting sample users completing registration, email verification,
practice setup, and the interview studio walkthrough. Use the findings to
improve onboarding and share only anonymized progress summaries with authorized
supervisors.

## Before each session

- Use a Clerk development instance and a test identity. Do not use a participant's real resume, job details, or personal email in shared notes.
- Explain the session, what will be observed, how notes will be used, and that participation is optional. Ask permission before taking notes or recording. Continue without recording if permission is not given.
- Tell the participant they can stop or skip any task without penalty.
- Use a participant code such as `P01`; do not put names or contact information in the results sheet.
- Ask the participant to think aloud. Do not coach unless they ask for help; record the task and the help given.

## Moderator checklist

Record **Pass**, **Needs help**, **Stopped**, or **Not run** for each task. Capture start/end time and the first point of confusion.

| # | Task | What to observe |
|---|---|---|
| 1 | Create an account with required fields missing, then correct them. | Are errors clear and associated with the relevant field? Can the participant recover without moderator help? |
| 2 | Complete email verification using a fresh test address. | Is the pending state clear? Does the message arrive? Can the participant tell what to do next? |
| 3 | Open an expired or invalid verification link. | Is the error understandable? Can the participant find the resend/restart action and complete verification? |
| 4 | Start practice setup, enter a role, choose question types, and continue. | Can the participant understand each step and its required fields? Record invalid-input recovery. |
| 5 | Skip the interview studio walkthrough. | Is the skip action discoverable? Does it lead to practice without losing setup? |
| 6 | Start setup, leave it part-way through, reload the same tab, return to setup, and resume. | Are prior answers, chosen question types, and current step restored? Is the resume path clear? |
| 7 | Complete setup and the walkthrough. | Can the participant advance, go back, exit, and tell when the walkthrough is complete? |
| 8 | Complete tasks using keyboard only. | Check tab order, visible focus, checkbox operation, error announcement, step changes, and dialog focus/escape behavior. |
| 9 | Repeat core tasks with a screen reader. | Check accessible names for fields and controls, step announcements, validation feedback, and walkthrough dialog labeling. |
| 10 | Ask optional closing questions. | “Which step felt least clear?” “Was any step uncomfortable or too personal?” “What would make this easier?” |

## Measures

For each participant and task, record elapsed time, completion, moderator help,
and where they stop or backtrack. Report completion as completed participants
divided by participants who attempted that task. Report median completion time
for completed attempts. Keep optional clarity and comfort feedback in the
participant's own words only when it contains no identifying information.

### Session record

| Participant code | Date | Task | Outcome | Time | Help/backtracks | Stop point or observation |
|---|---|---|---|---|---|---|
|  |  |  | Not run |  |  |  |

### Summary for authorized supervisors

- Sessions completed: `not run`
- Overall completion rate: `not measured`
- Median total onboarding time: `not measured`
- Most common stop/help points: `not measured`
- Clarity feedback: `not collected`
- Comfort feedback: `not collected`
- Changes made and automated checks repeated: setup invalid-input and
  interrupted-resume simulations pass; full Node and Python suites pass.
- Remaining issues: consented sessions, physical keyboard checks with a real
  browser, a screen-reader session, and live Clerk expired-link verification
  are still required.

## Check status before participant sessions

| Check | Status | Evidence / next step |
|---|---|---|
| Invalid setup input | Automated simulation passed | Empty question-type selection shows an announced validation error. |
| Interrupted setup | Automated same-tab simulation passed | Role, selected question type, and step restore after reloading the flow. |
| Skip walkthrough | Code/test assertion passed | Confirm during the participant session that skip leads to practice. |
| Keyboard navigation | Markup and automated checks passed; manual session not run | Verify tab order and visible focus in a real browser. |
| Screen-reader labels and announcements | Markup and automated checks passed; assistive-technology session not run | Repeat with a screen reader and record its name/version. |
| Expired verification link | Not run | Requires the Clerk frontend publishable key and a verification email in the development instance. |
| Consenting sample users | Not run | Schedule sessions and log participant-coded observations above. |

Share this aggregate summary and de-identified observations only with
supervisors authorized to review the study. Keep raw notes in the team's
approved restricted location; do not add participant contact details,
credentials, email addresses, or personal practice content to this document.

## Implementation review and fixes

The live onboarding flow is in the legacy `app.html` page. The React
`SetupWizard` component is not mounted in the running app, so this study must
exercise the legacy flow.

Code review found and fixed these issues:

- Setup fields relied on placeholders without programmatic labels. Added
  visually hidden labels for role, company, job description, and practice
  notes.
- Question type checkboxes used `display: none`, removing them from keyboard
  navigation. They remain focusable now and show a visible focus outline.
- Step headings were focused without being programmatically focusable. Added
  `tabindex="-1"`, announced step changes, and updated the active progress
  step as users navigate.
- Setup answers and generated questions were lost on reload. The live flow now
  saves a draft in tab-scoped `sessionStorage` and resumes its step and answers
  when the participant returns. The draft clears when practice starts.
- Validation errors now use an assertive live region.

These are code-review findings, not observations from sample users. Repeat the
affected keyboard, screen-reader, invalid-input, and interrupted-setup checks
with real participants before calling the study complete. An expired Clerk
link also needs to be exercised against the configured development instance.
