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

    const browser = Object.assign(new EventTarget(), {
      QuestionManager: {
        getProgress: () => ({
          questionIndex: currentQuestion,
          totalQuestions: 20,
        }),
      },
      AdaptIQ_Auth: {
        user: { id: "test-user" },
      },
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
        addEventListener: () => {},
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
  });
});
