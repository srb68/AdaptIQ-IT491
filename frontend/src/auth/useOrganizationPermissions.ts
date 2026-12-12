import { useEffect, useState } from "react";
import { useAdaptIQAuth } from "./useAdaptIQAuth";

type PermissionStatus =
  | "loading"
  | "ready"
  | "access-denied"
  | "sign-in-required"
  | "error";

interface PermissionState {
  status: PermissionStatus;
  permissions: string[];
}

const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL ??
  "http://localhost:5000";

export function useOrganizationPermissions(
  organizationId: string | null
) {
  const { status: authStatus, getAccessToken } =
    useAdaptIQAuth();

  const [state, setState] = useState<PermissionState>({
    status: "loading",
    permissions: [],
  });

  useEffect(() => {
    if (authStatus !== "signed-in" || !organizationId) {
      setState({
        status: authStatus === "loading"
          ? "loading"
          : "sign-in-required",
        permissions: [],
      });
      return;
    }

    const controller = new AbortController();
    let active = true;

    async function loadPermissions(organizationId: string) {
      setState({
        status: "loading",
        permissions: [],
      });

      try {
        const token = await getAccessToken();

        if (!token) {
          if (active) {
            setState({
              status: "sign-in-required",
              permissions: [],
            });
          }
          return;
        }

        const response = await fetch(
          `${API_BASE_URL}/api/organizations/${encodeURIComponent(
            organizationId
          )}/permissions`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
            signal: controller.signal,
            cache: "no-store",
          }
        );

        if (!active) return;


if (response.status === 401) {
  setState({
    status: "sign-in-required",
    permissions: [],
  });

  window.dispatchEvent(
    new CustomEvent("adaptiq:sign-in-required", {
      detail: {
        reason: "SESSION_INVALID",
      },
    })
  );

  return;
}


        if (response.status === 403) {
          setState({
            status: "access-denied",
            permissions: [],
          });
          return;
        }

        if (!response.ok) {
          throw new Error(
            `Permission request failed: ${response.status}`
          );
        }

        const data: { permissions?: string[] } =
          await response.json();

        if (!active) return;

        setState({
          status: "ready",
          permissions: Array.isArray(data.permissions)
            ? data.permissions
            : [],
        });
      } catch {
        if (!active || controller.signal.aborted) return;

        setState({
          status: "error",
          permissions: [],
        });
      }
    }

    void loadPermissions(organizationId);

    return () => {
      active = false;
      controller.abort();
    };
  }, [authStatus, organizationId, getAccessToken]);

  return state;
}
