import { useEffect, useRef, useState, type FormEvent } from "react";

export type SetupAnswers = {
  targetRole: string;
  practicePreferences: string[];
  pacing: "Calm" | "Balanced" | "Challenge";
  feedback: "After each answer" | "At the end";
};

type SetupWizardProps = {
  initialAnswers?: Partial<SetupAnswers>;
  storageKey?: string;
  preferenceEndpoint?: string;
  progressEndpoint?: string;
  requestHeaders?: Record<string, string>;
  onPreferencesChange?: (answers: SetupAnswers) => void | Promise<void>;
  onProgressChange?: (step: number, answers: SetupAnswers) => void | Promise<void>;
  onComplete?: (answers: SetupAnswers) => void | Promise<void>;
  onBack?: () => void;
};

const DEFAULT_ANSWERS: SetupAnswers = {
  targetRole: "",
  practicePreferences: [],
  pacing: "Balanced",
  feedback: "After each answer",
};

const PRACTICE_OPTIONS = [
  "Behavioral",
  "Technical",
  "Situational",
  "Strengths & Growth",
  "Closing",
];

function readStoredAnswers(storageKey: string): Partial<SetupAnswers> {
  try {
    const value = window.localStorage.getItem(storageKey);
    return value ? JSON.parse(value) : {};
  } catch {
    return {};
  }
}

function readStoredProgress(storageKey: string): number {
  try {
    const value = window.localStorage.getItem(`${storageKey}.progress`);
    const progress = value ? JSON.parse(value) : null;
    return progress && !progress.completed
      ? Math.max(1, Math.min(4, Number(progress.step) || 1))
      : 1;
  } catch {
    return 1;
  }
}

export function SetupWizard({
  initialAnswers,
  storageKey = "adaptiq.setup.answers",
  preferenceEndpoint,
  progressEndpoint,
  requestHeaders,
  onPreferencesChange,
  onProgressChange,
  onComplete,
  onBack,
}: SetupWizardProps) {
  const stored = readStoredAnswers(storageKey);
  const [answers, setAnswers] = useState<SetupAnswers>({
    ...DEFAULT_ANSWERS,
    ...stored,
    ...initialAnswers,
  });
  const [step, setStep] = useState(() => readStoredProgress(storageKey));
  const [error, setError] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    window.localStorage.setItem(storageKey, JSON.stringify(answers));
  }, [answers, storageKey]);

  useEffect(() => {
    window.localStorage.setItem(
      `${storageKey}.progress`,
      JSON.stringify({ completed: false, step, answers })
    );
  }, [answers, step, storageKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Move focus to the heading after each step change.
  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  async function postHook(endpoint: string | undefined, payload: unknown) {
    if (!endpoint) return;
    await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...requestHeaders,
      },
      body: JSON.stringify(payload),
    });
  }

  function updateAnswers(patch: Partial<SetupAnswers>) {
    setAnswers((current) => {
      const next = { ...current, ...patch };
      void onPreferencesChange?.(next);
      void postHook(preferenceEndpoint, next);
      return next;
    });
  }

  function goToStep(nextStep: number) {
    setError("");
    setStep(nextStep);
    void onProgressChange?.(nextStep, answers);
    void postHook(progressEndpoint, { step: nextStep, answers });
  }

  function validateCurrentStep() {
    if (step === 1 && !answers.targetRole.trim()) {
      setError("Enter the target role you want to practice.");
      return false;
    }
    return true;
  }

  function handleNext(event: FormEvent) {
    event.preventDefault();
    if (!validateCurrentStep()) return;
    if (step < 4) {
      goToStep(step + 1);
    }
  }

  async function handleComplete() {
    if (!validateCurrentStep()) return;
    window.localStorage.setItem(
      `${storageKey}.progress`,
      JSON.stringify({ completed: true, step: 4, answers })
    );
    await postHook(progressEndpoint, { step: 4, completed: true, answers });
    await onComplete?.(answers);
  }

  function togglePreference(preference: string) {
    const practicePreferences = answers.practicePreferences.includes(preference)
      ? answers.practicePreferences.filter((item) => item !== preference)
      : [...answers.practicePreferences, preference];
    updateAnswers({ practicePreferences });
  }

  return (
    <section className="setup-wizard" aria-labelledby="setup-wizard-heading">
      <style>{`
        .setup-screen-reader { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
        .setup-progress { margin-bottom: 16px; font-weight: 700; }
        .setup-wizard button:focus-visible,
        .setup-wizard input:focus-visible,
        .setup-wizard [tabindex="-1"]:focus-visible { outline: 3px solid #5b8def; outline-offset: 3px; }
      `}</style>
      <div className="setup-progress">
        <span>Step {step} of 4</span>
        <span aria-live="polite" aria-atomic="true" className="setup-screen-reader">
          Step {step} of 4
        </span>
      </div>

      <form onSubmit={handleNext}>
        {step === 1 && (
          <div>
            <h2 id="setup-wizard-heading" ref={headingRef} tabIndex={-1}>
              What role are you preparing for?
            </h2>
            <p>Use a specific role title so your practice stays focused.</p>
            <label htmlFor="setup-target-role">Target role</label>
            <input
              id="setup-target-role"
              value={answers.targetRole}
              aria-describedby={error ? "setup-wizard-error" : undefined}
              aria-invalid={Boolean(error)}
              onChange={(event) => updateAnswers({ targetRole: event.target.value })}
            />
          </div>
        )}

        {step === 2 && (
          <div>
            <h2 id="setup-wizard-heading" ref={headingRef} tabIndex={-1}>
              Choose supported practice
            </h2>
            <p>Select as many or as few options as you need. You can skip this step.</p>
            <fieldset>
              <legend>Practice preferences</legend>
              {PRACTICE_OPTIONS.map((option) => (
                <label key={option}>
                  <input
                    type="checkbox"
                    checked={answers.practicePreferences.includes(option)}
                    onChange={() => togglePreference(option)}
                  />
                  {option}
                </label>
              ))}
            </fieldset>
          </div>
        )}

        {step === 3 && (
          <div>
            <h2 id="setup-wizard-heading" ref={headingRef} tabIndex={-1}>
              Set your pace and feedback
            </h2>
            <fieldset>
              <legend>Pacing</legend>
              {(["Calm", "Balanced", "Challenge"] as const).map((option) => (
                <label key={option}>
                  <input
                    type="radio"
                    name="pacing"
                    checked={answers.pacing === option}
                    onChange={() => updateAnswers({ pacing: option })}
                  />
                  {option}
                </label>
              ))}
            </fieldset>
            <fieldset>
              <legend>Feedback</legend>
              {(["After each answer", "At the end"] as const).map((option) => (
                <label key={option}>
                  <input
                    type="radio"
                    name="feedback"
                    checked={answers.feedback === option}
                    onChange={() => updateAnswers({ feedback: option })}
                  />
                  {option}
                </label>
              ))}
            </fieldset>
          </div>
        )}

        {step === 4 && (
          <div>
            <h2 id="setup-wizard-heading" ref={headingRef} tabIndex={-1}>
              You are ready to practice
            </h2>
            <p>
              Your {answers.pacing.toLowerCase()} practice for{" "}
              {answers.targetRole || "your target role"} is ready.
            </p>
            <button type="button" onClick={() => void handleComplete()}>
              Start practice
            </button>
          </div>
        )}

        {error && (
          <p id="setup-wizard-error" role="alert">
            {error}
          </p>
        )}

        <div className="setup-nav">
          {step > 1 ? (
            <button type="button" onClick={() => goToStep(step - 1)}>
              Back
            </button>
          ) : (
            <button type="button" onClick={onBack}>
              Back
            </button>
          )}
          {step < 4 && (
            <>
              {step === 2 && (
                <button type="button" onClick={() => goToStep(step + 1)}>
                  Skip step
                </button>
              )}
              <button type="submit">Next</button>
            </>
          )}
        </div>
      </form>
    </section>
  );
}
