FROM node:20-alpine AS base

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .
RUN mkdir -p /app/data

FROM base AS memorykit-service
RUN mkdir -p /home/node/.memorykit && chown node:node /home/node/.memorykit && chmod 700 /home/node/.memorykit
USER node
ENV MEMORYKIT_CONTAINER=1
EXPOSE 8794
CMD ["node", "scripts/memorykit-service.js"]

FROM base AS legacy
ENV NODE_ENV=production
ENV BIND_HOST=0.0.0.0
ENV PORT=8787
ENV DATA_DIR=/app/data

EXPOSE 8787

CMD ["node", "server.js"]
