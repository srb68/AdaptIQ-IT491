interface AccessDeniedProps {
  message?: string;
  onBack?: () => void;
}

export function AccessDenied({
  message = "You do not have permission to view this page.",
  onBack,
}: AccessDeniedProps) {
  return (
    <main
      aria-labelledby="access-denied-heading"
      style={{
        maxWidth: "480px",
        margin: "80px auto",
        padding: "24px",
        textAlign: "center",
      }}
    >
      <h1 id="access-denied-heading">
        Access Denied
      </h1>

      <p>{message}</p>

      <p>
        If you believe you should have access,
        please contact your organization
        administrator.
      </p>

      {onBack && (
        <button type="button" onClick={onBack}>
          Go Back
        </button>
      )}
    </main>
  );
}
