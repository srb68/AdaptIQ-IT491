/*
 * AdaptIQ authenticated API client.
 * Uses Clerk-managed session tokens.
 */

(() => {
  const API_BASE_URL = (
    window.ADAPTIQ_CONFIG?.apiBaseUrl || "http://localhost:5000"
  ).replace(/\/$/, "");

  let pendingTokenRequest = null;


  async function getAccessToken(forceRefresh = false, expectedSessionId) {
    await window.AdaptIQAuthReady;

    const session = window.AdaptIQ_Auth?.session;

    if (!session || (expectedSessionId && session.id !== expectedSessionId)) {
      throw new Error("SIGN_IN_REQUIRED");
    }

    // Normal requests use Clerk's built-in token cache.
    if (!forceRefresh) {
      const token = await session.getToken();

      if (!token) {
        throw new Error("SIGN_IN_REQUIRED");
      }

      return token;
    }

    // Share one in-flight forced refresh.
    if (!pendingTokenRequest) {
      const refreshRequest = Promise.resolve().then(
        () => session.getToken({ skipCache: true })
      );

      pendingTokenRequest = refreshRequest;

      // Clear the shared promise when it settles.
      refreshRequest.finally(() => {
        if (pendingTokenRequest === refreshRequest) {
          pendingTokenRequest = null;
        }
      }).catch(() => {});
    }

    const token = await pendingTokenRequest;

    if (!token) {
      throw new Error("SIGN_IN_REQUIRED");
    }

    return token;
  }



  async function authenticatedFetch(path, {
    sameOrigin = false, expectedSessionId, notifyOnUnauthorized = true, forceRefresh = false, ...options
  } = {}) {
    const token = await getAccessToken(forceRefresh, expectedSessionId);
    if (expectedSessionId && window.AdaptIQ_Auth?.session?.id !== expectedSessionId) {
      throw new Error("SIGN_IN_REQUIRED");
    }
    options.signal?.throwIfAborted();

    const response = await fetch(
      sameOrigin ? path : `${API_BASE_URL}${path}`,
      {
        ...options,
        headers: {
          ...options.headers,
          Authorization: `Bearer ${token}`,
        },
      }
    );

    // Check whether the backend requires a new sign-in.
    if (notifyOnUnauthorized && response.status === 401) {
      let data = {};

      try {
        data = await response.clone().json();
      } catch {
        // The response might not contain JSON.
      }

      if (data.sign_in_required === true) {
        window.dispatchEvent(
          new CustomEvent("adaptiq:sign-in-required", {
            detail: {
              code: data.error?.code ?? "UNAUTHORIZED",
            },
          })
        );
      }
    }

    return response;
  }


  window.AdaptIQ_API = {
    authenticatedFetch,
    getAccessToken,
  };
})();
