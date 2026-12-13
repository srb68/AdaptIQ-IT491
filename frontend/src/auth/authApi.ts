const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL ??
  "";

export async function logoutBackend(
  token: string
): Promise<void> {
  const response = await fetch(
    `${API_BASE_URL}/api/auth/logout`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
    }
  );

  // The backend already considers this
  // session unauthenticated.
  if (response.status === 401) {
    return;
  }

  if (!response.ok) {
    throw new Error(
      `Backend logout failed: ${response.status}`
    );
  }
}
