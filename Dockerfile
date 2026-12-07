# ── 依赖与构建 ────────────────────────────────────────────────
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
COPY . .
RUN npm run build

# ── 运行镜像 ──────────────────────────────────────────────────
FROM node:24-alpine AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    HTTP_PORT=8788 \
    MCP_HTTP_HOST=0.0.0.0 \
    MCP_HTTP_PORT=8790
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY server ./server
COPY src ./src
COPY docker/healthcheck.mjs ./docker/healthcheck.mjs

RUN mkdir -p /app/data && chown -R node:node /app/data

USER node
EXPOSE 8787 8788 8790

# 默认启动业务 API；MCP 服务通过 compose 覆盖 command 复用同一镜像
CMD ["node", "--import", "tsx", "server/index.ts"]
