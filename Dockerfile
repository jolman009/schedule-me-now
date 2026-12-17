# Two stages, so the image Vercel stores holds only what the running server needs.
#   1. build: install everything, build the web app and bundle the server.
#   2. run:   install only the server's runtime packages, then copy in the built files.
# Build tools, tests, TypeScript, the Prisma CLI and the web app's source and packages
# stay in the build stage and are not part of the stored image.

# ---------- 1. build ----------
FROM node:22-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY server/package.json server/
COPY server/prisma/schema.prisma server/prisma/
COPY web/package.json web/
# Installs every package and runs `prisma generate` (server postinstall).
RUN npm ci
COPY . .
RUN npm run build

# ---------- 2. run ----------
FROM node:22-slim AS run
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY server/package.json server/
COPY web/package.json web/
# Only the server's runtime packages, at the exact versions in the lockfile.
# npm still adds the Prisma CLI and TypeScript (optional extras of @prisma/client) because
# they are in the lockfile; the running server never uses them, so they are removed.
RUN npm ci --omit=dev --omit=peer --ignore-scripts --workspace server \
  && rm -rf node_modules/prisma node_modules/typescript node_modules/effect \
     node_modules/@prisma/config node_modules/@prisma/engines node_modules/@prisma/engines-version \
     node_modules/@prisma/fetch-engine node_modules/@prisma/get-platform node_modules/@prisma/debug \
  && npm cache clean --force
# The database client generated in the build stage (includes the Debian engine).
COPY --from=build /app/node_modules/.prisma node_modules/.prisma
# The bundled server (includes @shift/core) and the built web app it serves.
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/web/dist web/dist

ENV NODE_ENV=production
ENV PORT=80
EXPOSE 80
CMD ["node", "--enable-source-maps", "server/dist/index.js"]
