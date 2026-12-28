FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY database/schema.prisma database/
RUN npm ci --no-audit --no-fund
COPY database/ database/
COPY infra/release.mjs infra/
COPY tests/database.mjs tests/iam.mjs tests/oidc.mjs tests/remote-setup.mjs tests/
COPY backend/ backend/
COPY frontend/ frontend/
COPY tsconfig.json ./
COPY sdk/ sdk/
COPY examples/ examples/
RUN npm run build

FROM nginx:alpine AS web
COPY infra/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/dist/ /usr/share/nginx/html/

FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
COPY package*.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --omit=dev --ignore-scripts --workspace @authlab/api --no-audit --no-fund

FROM node:24-bookworm-slim AS api
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=dependencies /app/node_modules/ node_modules/
COPY --from=dependencies /app/backend/ backend/
COPY --from=build /app/backend/dist/ backend/dist/
USER node
EXPOSE 8080
CMD ["node", "backend/dist/server.js"]
