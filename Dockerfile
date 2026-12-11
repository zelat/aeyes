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

COPY --chown=node:node package.json package-lock.json ./
RUN chmod 0644 package.json package-lock.json \
    && npm ci --omit=dev \
    && npm cache clean --force

COPY --chown=node:node --from=build /app/dist ./dist
COPY --chown=node:node server ./server
COPY --chown=node:node src ./src
COPY --chown=node:node docker/healthcheck.mjs ./docker/healthcheck.mjs

# 防止 .dockerignore 误排除种子数据，导致运行时 ERR_MODULE_NOT_FOUND
RUN test -f /app/src/data/seed.ts || (echo "src/data/seed.ts missing from build context" >&2; exit 1)

# 显式修正权限，避免宿主机文件为 600/root 属主时容器内 node 用户无法读取
RUN chmod -R a+rX /app/dist /app/server /app/src /app/docker \
    && mkdir -p /app/data \
    && chown -R node:node /app/data

USER node
EXPOSE 8787 8788 8790

# 默认启动业务 API；MCP 服务通过 compose 覆盖 command 复用同一镜像
CMD ["node", "--import", "tsx", "server/index.ts"]
