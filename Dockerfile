# Single container: Express API + built React app on one port.
FROM node:22-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY . .
# Production uses PostgreSQL.
RUN node server/scripts/use-postgres.mjs && npx -w server prisma generate && npm run build
ENV NODE_ENV=production PORT=4000
EXPOSE 4000
# Create/update tables, then start.
CMD ["sh", "-c", "npx -w server prisma db push --skip-generate && npm start"]
