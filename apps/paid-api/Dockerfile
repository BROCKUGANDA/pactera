FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
COPY scripts ./scripts
COPY tsconfig.json docker-entrypoint.sh ./
EXPOSE 4310
ENTRYPOINT ["sh", "docker-entrypoint.sh"]
