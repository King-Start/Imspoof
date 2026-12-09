FROM node:22-slim

WORKDIR /app

# Embedded store default location; mount a Railway volume at /app/data if you
# want pairing sessions to survive redeploys. Configure DATABASE_URL (MySQL)
# instead if you run more than one instance.
RUN mkdir -p /app/data

RUN corepack enable && corepack prepare pnpm@9.12.0 --activate

COPY package.json pnpm-lock.yaml .npmrc ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

ENV NODE_ENV=production
ENV BRIDGE_STORE_PATH=/app/data/bridge-sessions.json
CMD ["pnpm", "start"]
