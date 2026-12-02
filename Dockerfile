FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .
RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=8787
ENV DATA_DIR=/app/data

EXPOSE 8787

CMD ["node", "server.js"]