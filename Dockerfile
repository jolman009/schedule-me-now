# Vercel builds this into an auto-scaling container function (one per request burst,
# scales to zero when idle). Express serves both the API and the built React app.
# Works on any other container host too: docker build -t schedule-me-now .
FROM node:22-slim
WORKDIR /app
# Prisma's query engine needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Install dependencies first (cached between builds). The Prisma schema must be present
# because `npm ci` runs `prisma generate` (server's postinstall).
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY server/package.json server/
COPY server/prisma/schema.prisma server/prisma/
COPY web/package.json web/
RUN npm ci

COPY . .
# Builds the React app (web/dist) AND compiles the server to server/dist/index.js.
RUN npm run build

ENV NODE_ENV=production
# Vercel sends traffic to port 80 unless PORT is overridden in project settings.
ENV PORT=80
EXPOSE 80
# No database work at startup: migrations run once per deploy in GitHub Actions,
# not on every cold start.
# Start node directly (no npm or TypeScript compiler in the way): faster cold starts.
CMD ["node", "--enable-source-maps", "server/dist/index.js"]
