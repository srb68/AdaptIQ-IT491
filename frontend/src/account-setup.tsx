import { ClerkProvider } from "@clerk/react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AuthProvider } from "./auth/AuthProvider";
import { useAdaptIQAuth } from "./auth/useAdaptIQAuth";
import { type PracticePreferences, SetupWizard } from "./components/SetupWizard";

const key = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
const apiBase = import.meta.env.VITE_API_BASE_URL ?? "";
const steps = ["job_details", "interview_type", "customize"];

function AccountSetup() {
  const { status, userId, signIn } = useAdaptIQAuth();
  if (status === "loading") return <p role="status">Checking your session...</p>;
  if (status === "signed-out") return <button type="button" onClick={signIn}>Sign in to open setup</button>;
  return <SignedInSetup key={userId} />;
}

function SignedInSetup() {
  const { getAccessToken } = useAdaptIQAuth();
  const [initial, setInitial] = useState<{ answers: PracticePreferences; step: number }>();
  const [failed, setFailed] = useState(false);
  const eventIds = useRef(new Map<string, string>());

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const token = await getAccessToken();
      if (!token) throw new Error("Session required");
      const headers = { Authorization: `Bearer ${token}` };
      const results = await Promise.all([
        fetch(`${apiBase}/api/user/preferences`, { headers, signal: controller.signal }),
        fetch(`${apiBase}/api/onboarding/progress`, { headers, signal: controller.signal }),
      ]);
      if (results.some((response) => !response.ok)) throw new Error("Setup unavailable");
      const [answers, progress] = await Promise.all(results.map((response) => response.json()));
      if (controller.signal.aborted) return;
      const step = progress.onboarding_status === "complete"
        ? 1 : Math.min(3, steps.indexOf(progress.last_completed_step) + 2);
      setInitial({ answers, step });
    }
    void load().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [getAccessToken]);

  async function request(path: string, method: string, body?: object) {
    const token = await getAccessToken();
    if (!token) throw new Error("Session required");
    const response = await fetch(`${apiBase}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new Error("Setup could not be saved");
  }

  function record(event: string, step?: string) {
    const idKey = `${event}:${step ?? ""}`;
    const id = eventIds.current.get(idKey) ?? crypto.randomUUID();
    eventIds.current.set(idKey, id);
    return request("/api/onboarding/events", "POST", {
      event_type: event, event_id: id, ...(step && { step_id: step }),
    });
  }

  async function save(step: number, answers: PracticePreferences, skipped: boolean) {
    const changes = step === 1 ? { target_role: answers.target_role.trim() }
      : step === 2 && !skipped ? {
        audio_feedback_enabled: answers.audio_feedback_enabled,
        video_feedback_enabled: answers.video_feedback_enabled,
      } : step === 3 ? {
        ...(!skipped && { pacing_prompts_enabled: answers.pacing_prompts_enabled }),
        onboarding_completed: true,
      } : null;
    await request("/api/onboarding/sign-in", "POST", {});
    if (step === 1) await record("onboarding_started");
    if (changes) await request("/api/user/preferences", "PATCH", changes);
    await record(skipped ? "step_skipped" : "step_completed", steps[step - 1]);
    if (step === 3) await record("onboarding_completed");
  }

  if (failed) return <p role="alert">Setup could not load. Reload this page to try again.</p>;
  if (!initial) return <p role="status">Loading your preferences...</p>;
  return <SetupWizard initialAnswers={initial.answers} initialStep={initial.step} onSave={save} />;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(
  <main>
    <a href="/">AdaptIQ</a>
    <h1>Practice setup</h1>
    {key ? <ClerkProvider publishableKey={key}><AuthProvider><AccountSetup /></AuthProvider></ClerkProvider>
      : <p>Account setup requires a configured sign-in provider. <a href="/app.html">Practice as a guest</a>.</p>}
  </main>,
);
