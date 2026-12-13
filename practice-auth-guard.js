/*
 * A&P-7: Authentication interruption handling
 * for the existing interview-practice application.
 */
(() => {
  let interrupted = false;
  let originalUserId = null;
  let progressSnapshot = null;

  const banner = document.createElement("div");
  banner.id = "practice-auth-interruption";
  banner.setAttribute("role", "alert");
  banner.hidden = true;

  Object.assign(banner.style, {
    position: "fixed",
    top: "20px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: "99999",
    background: "#17233b",
    color: "white",
    padding: "20px",
    borderRadius: "12px",
    maxWidth: "420px",
    width: "90%",
    boxShadow: "0 8px 30px rgba(0,0,0,0.25)"
  });

  const message = document.createElement("p");
  message.textContent =
    "Your sign-in needs to be renewed. Your current practice " +
    "page will remain open while you reconnect.";

  const signInButton = document.createElement("button");
  signInButton.textContent = "Sign in again";
  signInButton.type = "button";

  const retryButton = document.createElement("button");
  retryButton.textContent = "Check connection";
  retryButton.type = "button";

  const status = document.createElement("p");
  status.setAttribute("aria-live", "polite");

  banner.append(
    message,
    signInButton,
    retryButton,
    status
  );

  document.body.appendChild(banner);

  // Capture the account associated with a signed-in
  // practice session. Guest practice remains supported.
  if (typeof Bus !== "undefined") {
    Bus.on("session:started", () => {
      originalUserId =
        window.AdaptIQ_Auth?.user?.id ?? null;
    });
  }

  window.addEventListener(
    "adaptiq:sign-in-required",
    () => {
      if (interrupted) return;

      interrupted = true;

      progressSnapshot =
        window.QuestionManager?.getProgress() ?? null;

      if (!originalUserId) {
        originalUserId =
          window.AdaptIQ_Auth?.user?.id ?? null;
      }

      banner.hidden = false;
      status.textContent =
        "Please reconnect to continue using protected features.";

      window.dispatchEvent(
        new CustomEvent("adaptiq:practice-auth-paused")
      );
    }
  );

  signInButton.addEventListener("click", async () => {
    try {
      await window.AdaptIQAuthReady;
      const clerk = window.AdaptIQ_Auth;
      if (clerk?.session) {
        await checkConnection();
        return;
      }
      if (!clerk) throw new Error("Clerk is unavailable");
      await clerk.openSignIn();
    } catch {
      status.textContent =
        "Sign-in could not open. Please try again.";
    }
  });

  async function checkConnection() {
    if (retryButton.disabled) return;
    retryButton.disabled = true;
    signInButton.disabled = true;
    status.textContent = "Checking your session...";

    try {
      const response =
        await window.AdaptIQ_API.authenticatedFetch(
          "/api/auth/me",
          { forceRefresh: true, notifyOnUnauthorized: false }
        );

      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        const code = result.error?.code;
        if (response.status === 401 && window.AdaptIQ_Auth?.session) {
          status.textContent = "AdaptIQ could not verify your active Clerk session. Your practice is still open.";
        } else {
          status.textContent = result.error?.message || "Unable to verify your connection. Try again in a moment.";
        }
        if (code) status.textContent += ` (${code})`;
        return;
      }

      const account = await response.json();

      if (
        !originalUserId ||
        account.clerk_user_id !== originalUserId
      ) {
        status.textContent =
          "This practice belongs to another session. " +
          "Please reconnect with the original account.";
        return;
      }

      // This endpoint verifies authentication only.
      // Organization-scoped operations must separately
      // revalidate permissions before continuing.

      interrupted = false;
      banner.hidden = true;

      // Restore the question index without restarting
      // SessionManager, AudioEngine, or the timer.
      if (progressSnapshot) {
        window.QuestionManager?.restoreProgress(
          progressSnapshot
        );
      }

      window.dispatchEvent(
        new CustomEvent("adaptiq:practice-auth-restored")
      );

      status.textContent = "";
    } catch (error) {
      status.textContent = error.message === "SIGN_IN_REQUIRED"
        ? "Your Clerk session has ended. Select Sign in again to reconnect."
        : "Unable to verify your connection. Your practice page is still available.";
    } finally {
      retryButton.disabled = false;
      signInButton.disabled = false;
    }
  }

  retryButton.addEventListener("click", checkConnection);

  window.AdaptIQ_PracticeAuthGuard = {
    isInterrupted: () => interrupted
  };
})();
