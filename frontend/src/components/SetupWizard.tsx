import { useEffect, useRef, useState, type FormEvent } from "react";

export type PracticePreferences = {
  target_role: string;
  audio_feedback_enabled: boolean;
  video_feedback_enabled: boolean;
  pacing_prompts_enabled: boolean;
  onboarding_completed: boolean;
};

type SetupWizardProps = {
  initialAnswers: PracticePreferences;
  initialStep: number;
  onSave: (step: number, answers: PracticePreferences, skipped: boolean) => Promise<void>;
};

export function SetupWizard({ initialAnswers, initialStep, onSave }: SetupWizardProps) {
  const [answers, setAnswers] = useState(initialAnswers);
  const [step, setStep] = useState(initialStep);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Focus follows the active step.
  useEffect(() => { heading.current?.focus(); }, [step]);

  async function advance(skipped = false) {
    setSaving(true);
    setError("");
    try {
      await onSave(step, answers, skipped);
      setStep(step + 1);
    } catch {
      setError("Your progress could not be saved. Try again after checking your connection.");
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!saving && step < 4) void advance();
  }

  return (
    <section aria-labelledby="setup-heading">
      <p role="status">Step {step} of 4</p>
      <h2 id="setup-heading" ref={heading} tabIndex={-1}>
        {["Choose a target role", "Choose feedback", "Choose pacing prompts", "Setup complete"][step - 1]}
      </h2>
      {step === 4 ? (
        <a href="/app.html">Continue to the interview studio</a>
      ) : (
        <form onSubmit={submit}>
          <fieldset disabled={saving}>
            <legend>{step === 1 ? "Interview role" : "Practice preferences"}</legend>
            {step === 1 && (
              <label>
                Target role
                <input required maxLength={120} value={answers.target_role}
                  onChange={(event) => setAnswers({ ...answers, target_role: event.target.value })} />
              </label>
            )}
            {step === 2 && (
              <>
                <label><input type="checkbox" checked={answers.audio_feedback_enabled}
                  onChange={(event) => setAnswers({ ...answers, audio_feedback_enabled: event.target.checked })} />
                  Audio feedback
                </label>
                <label><input type="checkbox" checked={answers.video_feedback_enabled}
                  onChange={(event) => setAnswers({ ...answers, video_feedback_enabled: event.target.checked })} />
                  Video feedback
                </label>
              </>
            )}
            {step === 3 && (
              <label><input type="checkbox" checked={answers.pacing_prompts_enabled}
                onChange={(event) => setAnswers({ ...answers, pacing_prompts_enabled: event.target.checked })} />
                Pacing prompts
              </label>
            )}
          </fieldset>
          {error && <p role="alert">{error}</p>}
          <div className="setup-actions">
            {step > 1 && <button type="button" disabled={saving} onClick={() => setStep(step - 1)}>Back</button>}
            {step > 1 && <button type="button" disabled={saving} onClick={() => void advance(true)}>Skip step</button>}
            <button type="submit" disabled={saving}>{step === 3 ? "Finish setup" : "Next"}</button>
          </div>
        </form>
      )}
    </section>
  );
}
