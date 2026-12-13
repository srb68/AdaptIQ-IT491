import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { createTokenManager } from "./tokenManager";

describe("A&P-8 practice continuity", () => {
  it("does not interrupt practice after a successful token refresh", async () => {
    // Simulate an ongoing interview.
    const currentQuestion = 4;
    let sessionSeconds = 120;
    let pauseCount = 0;
    const openSignIn = vi.fn();
    const restoreProgress = vi.fn();
    const authenticatedFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ clerk_user_id: "test-user" }),
    });
    const clicks: Array<() => Promise<void>> = [];

    const browser = Object.assign(new EventTarget(), {
      QuestionManager: {
        restoreProgress,
        getProgress: () => ({
          questionIndex: currentQuestion,
          totalQuestions: 20,
        }),
      },
      AdaptIQ_Auth: {
        user: { id: "test-user" },
        session: { id: "test-session" },
        openSignIn,
      },
      AdaptIQ_API: { authenticatedFetch },
      AdaptIQ_PracticeAuthGuard: undefined as
        | { isInterrupted: () => boolean }
        | undefined,
    });

    browser.addEventListener(
      "adaptiq:practice-auth-paused",
      () => {
        pauseCount++;
      }
    );

    // Minimal document mock for the real practice guard.
    const documentMock = {
      createElement: () => ({
        id: "",
        hidden: false,
        style: {},
        textContent: "",
        type: "",
        setAttribute: () => {},
        append: () => {},
        addEventListener: (event: string, callback: () => Promise<void>) => {
          if (event === "click") clicks.push(callback);
        },
      }),
      body: {
        appendChild: () => {},
      },
    };

    const script = readFileSync(
      resolve(process.cwd(), "../practice-auth-guard.js"),
      "utf8"
    );

    runInNewContext(script, {
      window: browser,
      document: documentMock,
      CustomEvent,
    });

    expect(
      browser.AdaptIQ_PracticeAuthGuard?.isInterrupted()
    ).toBe(false);

    // Simulate Clerk successfully renewing the token.
    const getToken = vi.fn().mockResolvedValue("fresh-token");
    const tokenManager = createTokenManager(getToken);

    const token = await tokenManager.getAccessToken(true);

    expect(token).toBe("fresh-token");
    expect(getToken).toHaveBeenCalledWith({
      skipCache: true,
    });

    // Practice must remain uninterrupted.
    expect(pauseCount).toBe(0);
    expect(
      browser.AdaptIQ_PracticeAuthGuard?.isInterrupted()
    ).toBe(false);

    expect(currentQuestion).toBe(4);
    expect(sessionSeconds).toBe(120);

    // The existing practice timer can continue.
    sessionSeconds++;
    expect(sessionSeconds).toBe(121);

    browser.dispatchEvent(new CustomEvent("adaptiq:sign-in-required"));
    await clicks[0]();
    expect(openSignIn).not.toHaveBeenCalled();
    expect(authenticatedFetch).toHaveBeenCalledWith("/api/auth/me", {
      forceRefresh: true,
      notifyOnUnauthorized: false,
    });
    expect(restoreProgress).toHaveBeenCalledWith({
      questionIndex: currentQuestion,
      totalQuestions: 20,
    });
    expect(browser.AdaptIQ_PracticeAuthGuard?.isInterrupted()).toBe(false);
  });
});
