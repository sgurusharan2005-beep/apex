# APEX API: one image for every cloud (AWS ECS/Fargate/EKS/App Runner, GCP Cloud Run/GKE, any VM).
# Configuration is 100% environment variables (see .env.example).
#
#   docker build -t apex-api backend/
#   docker run --env-file backend/.env -p 4000:4000 apex-api
#   docker run --env-file backend/.env apex-api node scripts/migrate.js     # one-off migration job

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-alpine
ENV NODE_ENV=production PORT=4000
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
COPY db ./db
# Non-root; writable dir only for STORAGE_DRIVER=local (use s3 in the cloud)
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD wget -qO- http://127.0.0.1:${PORT}/health/live || exit 1
# Node handles SIGTERM itself (graceful shutdown in src/server.js)
CMD ["node", "src/server.js"]
