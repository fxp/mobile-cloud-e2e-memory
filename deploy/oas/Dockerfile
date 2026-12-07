# OAS 运行时镜像
#
# 基于 OAS 公共镜像 oas-common 构建，可获得平台的 VNC / SSH 终端 / 文件管理能力。
# 约束（见《OAS 开发者文档-镜像接入指引》）：
#   - 不声明 CMD / ENTRYPOINT / STOPSIGNAL（公共镜像已固定启动链）
#   - 不定义用户，保持 root
#   - 必须是 linux/amd64
# 启动逻辑由 /etc/oas/services/agent-memory/run 承担。

# ---- 阶段 1：取一份 Node 20 运行时（避免在 oas-common 里配 NodeSource 源）----
FROM node:20-bookworm-slim AS node-runtime

# ---- 阶段 2：应用镜像 ----
FROM cis-hub-jinan-1.cmecloud.cn/oas-common/oas-common:0.0.8

COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=node-runtime /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN set -eux; \
    ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm; \
    ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx; \
    node -v; npm -v

WORKDIR /app

# 先装依赖，利用层缓存；mysql2 是唯一运行期依赖（仅 STORE=mysql 时需要）
COPY package.json package-lock.json ./
RUN set -eux; \
    npm ci --omit=dev; \
    npm cache clean --force

COPY . .

# 服务定义 + 数据目录（PVC 会挂到 /mnt/data）
COPY deploy/oas/rootfs/ /
RUN set -eux; \
    chmod 0755 /etc/oas/services/agent-memory/run; \
    mkdir -p /mnt/data

ENV NODE_ENV=production
ENV BIND_HOST=0.0.0.0
ENV PORT=8080
ENV DATA_DIR=/mnt/data

# 必须与 OAS 控制台「服务端口」一致
EXPOSE 8080