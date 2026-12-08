FROM node:24-bookworm-slim
WORKDIR /opt/memorykit
COPY lib/envelope-vault.js lib/memory-types.json lib/owner-account.js lib/consent.js ./lib/
COPY lib/memory-schema.js ./lib/
COPY adapter/vault/node-sqlite.js ./adapter/vault/
COPY schemas/memorykit-2.schema.json ./schemas/
COPY app/memorykit/ ./app/memorykit/
COPY deploy/mobilecloud/service.js ./deploy/mobilecloud/
RUN mkdir -p /var/lib/memorykit && chown node:node /var/lib/memorykit
USER node
ENV PORT=18789 BIND_HOST=0.0.0.0 MEMORYKIT_DATA_DIR=/var/lib/memorykit MEMORYKIT_VERIFIERS_FILE=/run/secrets/memorykit.json
EXPOSE 18789
CMD ["node", "deploy/mobilecloud/service.js"]
