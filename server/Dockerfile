FROM node:22-slim
WORKDIR /app
# RDS CA bundle, used when RM_DB_CA_FILE points at it.
ADD https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /etc/ssl/rds-global-bundle.pem
ENV NODE_ENV=production PORT=3001
# The server imports PGlite at the top level, so dev dependencies are required at runtime.
COPY package.json package-lock.json ./
RUN npm ci --include=dev
COPY tsconfig.json ./
COPY src ./src
COPY db ./db
EXPOSE 3001
CMD ["npm", "start"]
