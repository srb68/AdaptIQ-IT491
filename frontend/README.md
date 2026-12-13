# Frontend image

From the repository root:

```sh
docker build -f frontend/Dockerfile -t adaptiq-frontend .
docker run --rm -p 127.0.0.1:8080:8080 adaptiq-frontend
```

Open http://localhost:8080 for the landing page and /account-setup for the
React account setup page. Use [Compose](../Docker_Compose.md) to run the API,
database and Redis alongside the frontend. Pass the browser-safe
`VITE_CLERK_PUBLISHABLE_KEY` build argument to enable Clerk.
