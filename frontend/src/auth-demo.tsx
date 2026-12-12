import React from "react";
import ReactDOM from "react-dom/client";
import { ClerkProvider } from "@clerk/react";

import { AuthProvider } from "./auth/AuthProvider";
import { useAdaptIQAuth } from "./auth/useAdaptIQAuth";

const publishableKey =
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;

function AuthDemo() {
  const {
    status,
    userId,
    signIn,
    signOut,
  } = useAdaptIQAuth();

  if (status === "loading") {
    return <p>Checking authentication...</p>;
  }

  return (
    <main>
      <h1>AdaptIQ Authentication Test</h1>

      <p>Authentication status: {status}</p>

      {status === "signed-in" ? (
        <>
          <p>User ID: {userId}</p>
          <button type="button" onClick={() => void signOut()}>
            Sign Out
          </button>
        </>
      ) : (
        <button type="button" onClick={signIn}>
          Sign In
        </button>
      )}
    </main>
  );
}

if (!publishableKey) {
  throw new Error(
    "Missing VITE_CLERK_PUBLISHABLE_KEY"
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing auth demo root element");

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <ClerkProvider publishableKey={publishableKey}>
      <AuthProvider>
        <AuthDemo />
      </AuthProvider>
    </ClerkProvider>
  </React.StrictMode>
);
