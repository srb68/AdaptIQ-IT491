/*
 * AdaptIQ authenticated API client.
 * Uses Clerk-managed session tokens.
 */

(() => {
  const API_BASE_URL = (
    window.ADAPTIQ_CONFIG?.apiBaseUrl || "http://localhost:5000"
  ).replace(/\/$/, "");

  let pendingTokenRequest = null;


  async function getAccessToken(forceRefresh = false) {
    await window.AdaptIQAuthReady;

    const clerk = window.AdaptIQ_Auth;

    if (!clerk?.session) {
      throw new Error("SIGN_IN_REQUIRED");
    }

    // Normal requests use Clerk's built-in token cache.
    if (!forceRefresh) {
      const token = await clerk.session.getToken();

      if (!token) {
        throw new Error("SIGN_IN_REQUIRED");
      }

      return token;
    }

    // Share one in-flight forced refresh.
    if (!pendingTokenRequest) {
      const refreshRequest = Promise.resolve().then(
        () => clerk.session.getToken({ skipCache: true })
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



  async function authenticatedFetch(path, options = {}) {
    const token = await getAccessToken();

    const response = await fetch(
      `${API_BASE_URL}${path}`,
      {
        ...options,
        headers: {
          ...options.headers,
          Authorization: `Bearer ${token}`,
        },
      }
    );

    // Check whether the backend requires a new sign-in.
    if (response.status === 401) {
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
