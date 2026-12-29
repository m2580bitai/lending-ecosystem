FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY core core
COPY server server
COPY web web
COPY scripts scripts
RUN node scripts/build-seed.js && mkdir -p data/files && chown -R node:node data
USER node
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["node", "server/index.js"]
