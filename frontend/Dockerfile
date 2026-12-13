ARG NODE_VERSION=24.12.0-alpine
ARG NGINX_VERSION=alpine3.22

#Stage 1: Build React app on Frontend
FROM node:${NODE_VERSION} AS builder
WORKDIR /app
COPY frontend/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY frontend/index.html frontend/auth-demo.html frontend/account-setup.html frontend/vite.config.mjs ./
COPY frontend/src ./src
ARG VITE_API_BASE_URL
ARG VITE_CLERK_PUBLISHABLE_KEY
RUN npm run build
COPY index.html app.html onboarding-dashboard.html auth.js api-client.js onboarding-activity.js metrics-math.js platform.js practice-auth-guard.js resume-worker.js speaking-pace.js telemetry-batches.js tracker.js ui.js ./dist/
COPY integration/brain.js ./dist/integration/
COPY perception/sensors.js ./dist/perception/
RUN node --input-type=module -e 'import { writeFileSync } from "node:fs"; writeFileSync("dist/config.js", "window.ADAPTIQ_CONFIG = " + JSON.stringify({ clerkPublishableKey: process.env.VITE_CLERK_PUBLISHABLE_KEY || "", apiBaseUrl: process.env.VITE_API_BASE_URL || "/", accountSetupUrl: "/account-setup.html" }) + ";\n");'

#Stage 2: Serve React app on Frontend
FROM nginxinc/nginx-unprivileged:${NGINX_VERSION} AS runner
COPY frontend/nginx.conf /etc/nginx/nginx.conf
COPY --from=builder /app/dist /usr/share/nginx/html
USER nginx
EXPOSE 8080
ENTRYPOINT ["nginx", "-c", "/etc/nginx/nginx.conf"]
CMD ["-g", "daemon off;"]
