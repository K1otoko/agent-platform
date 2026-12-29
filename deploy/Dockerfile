FROM node:24.22.3-bookworm-slim

RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ARG NPM_REGISTRY=https://registry.npmjs.org
ENV NPM_CONFIG_REGISTRY=$NPM_REGISTRY
RUN npm install -g pnpm@11.28.5 --registry="$NPM_REGISTRY"

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json prisma.config.ts ./
COPY prisma ./prisma
COPY packages ./packages
COPY apps ./apps
COPY mcp-server ./mcp-server

RUN pnpm install --frozen-lockfile --registry="$NPM_REGISTRY"
RUN pnpm build

EXPOSE 3000 3001 3002
CMD ["node", "apps/orchestrator/dist/server.js"]
