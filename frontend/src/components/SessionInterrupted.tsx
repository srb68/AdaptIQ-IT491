import { useState } from "react";
import { useAdaptIQAuth } from "../auth/useAdaptIQAuth";

interface SessionInterruptedProps {
  onResume?: () => void;
}

export function SessionInterrupted(_props: SessionInterruptedProps) {
  const { signIn, status } = useAdaptIQAuth();
  const [message, setMessage] = useState<string | null>(
    null
  );

  function handleSignIn() {
    try {
      setMessage(null);
      signIn();
    } catch {
      setMessage(
        "We couldn't open sign-in. Please try again."
      );
    }
  }

  return (
    <section
      role="alert"
      aria-labelledby="session-interrupted-title"
      style={{
        maxWidth: "480px",
        padding: "24px",
        margin: "32px auto",
        border: "1px solid #ccc",
        borderRadius: "12px",
      }}
    >
      <h2 id="session-interrupted-title">
        Sign-in needed
      </h2>

      <p>
        Your session needs to be renewed before
        accessing your saved practice information.
      </p>

      <p>
        You can sign in again and continue when
        your session is restored.
      </p>

      {message && <p role="alert">{message}</p>}

      <button
        type="button"
        onClick={handleSignIn}
        disabled={status === "loading"}
      >
        Sign In Again
      </button>
    </section>
  );
}
