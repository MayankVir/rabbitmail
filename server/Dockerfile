# Build: bundle the server's TypeScript into one JavaScript file. npm packages stay external.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev
COPY tsconfig.json ./
COPY src ./src
RUN npm run bundle

# Run: plain node on the bundle, with runtime dependencies only (no tsx, TypeScript or PGlite).
FROM node:22-slim
WORKDIR /app
# RDS CA bundle, used when RM_DB_CA_FILE points at it.
ADD https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /etc/ssl/rds-global-bundle.pem
ENV NODE_ENV=production PORT=3001
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY db ./db
COPY --from=build /app/dist ./dist
EXPOSE 3001
# node directly (not npm start), so stop signals reach the server.
CMD ["node", "--enable-source-maps", "dist/server.mjs"]
