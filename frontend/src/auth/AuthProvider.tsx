import {
  createContext,
  useCallback,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { logoutBackend } from "./authApi";
import { useAuth, useClerk } from "@clerk/react";

import type {
  AuthContextValue,
  AuthErrorCode,
  AuthStatus,
} from "./authTypes";

import { createTokenManager } from "./tokenManager";

export const AuthContext =
  createContext<AuthContextValue | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({
  children,
}: AuthProviderProps) {
  const {
    isLoaded,
    isSignedIn,
    userId,
    sessionId,
    getToken,
  } = useAuth();

  const clerk = useClerk();

  const [error, setError] =
    useState<AuthErrorCode | null>(null);

  // Derive auth state from Clerk, which restores
  // the active session when the page reloads.
  const status: AuthStatus = !isLoaded
    ? "loading"
    : isSignedIn
      ? "signed-in"
      : "signed-out";

  const isAuthenticated = status === "signed-in";
  const isLoading = status === "loading";

  // Share one token manager across components.
  // Recreate it when the Clerk session changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The token cache is scoped to the Clerk session.
  const tokenManager = useMemo(
    () => createTokenManager(getToken),
    [getToken, sessionId]
  );

  const getAccessToken = useCallback(
    async (forceRefresh = false) => {
      if (!isLoaded) {
        return null;
      }

      if (!isSignedIn) {
        setError("SIGN_IN_REQUIRED");
        return null;
      }

      try {
        const token =
          await tokenManager.getAccessToken(
            forceRefresh
          );

        if (!token) {
          setError("SESSION_EXPIRED");
          return null;
        }

        setError(null);
        return token;
      } catch {
        setError("NETWORK_ERROR");
        throw new Error(
          "Unable to retrieve authentication token"
        );
      }
    },
    [isLoaded, isSignedIn, tokenManager]
  );

  const signIn = useCallback(() => {
    setError(null);
    clerk.openSignIn();
  }, [clerk]);


const signOut = useCallback(async () => {
    setError(null);

  let backendFailed = false;

  if (isSignedIn) {
    try {
      const token =
        await tokenManager.getAccessToken();

      if (token) {
        await logoutBackend(token);
      } else {
        backendFailed = true;
      }
    } catch {
      backendFailed = true;
    }
  }

  try {
    // Clear the Clerk browser session even if
    // the backend request failed.
    await clerk.signOut();
  } catch {
    setError("NETWORK_ERROR");
    throw new Error("Clerk sign-out failed");
  }

  if (backendFailed) {
    setError("NETWORK_ERROR");
    throw new Error(
      "Signed out of Clerk, but backend revocation could not be confirmed"
    );
  }
}, [clerk, isSignedIn, tokenManager]);


  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      userId: isAuthenticated
        ? userId ?? null
        : null,
      isAuthenticated,
      isLoading,
      error,
      signIn,
      signOut,
      getAccessToken,
    }),
    [
      status,
      userId,
      isAuthenticated,
      isLoading,
      error,
      signIn,
      signOut,
      getAccessToken,
    ]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}
