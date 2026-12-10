FROM node:24-slim
WORKDIR /srv

# Dependencies first, so this layer is cached until package.json changes.
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json keys.json ./
COPY src ./src
COPY docs ./docs
COPY public ./public

# Download the re-ranker model at build time, so the running container needs no internet.
RUN npx tsx -e "import('./src/retrieval.ts').then(async (m) => { await new m.Retriever([], { search: async () => [], close: async () => {} }).warmUp(); })"

ENV PORT=8000
EXPOSE 8000
# Index the documents into PostgreSQL, then start the API and MCP server.
CMD ["sh", "-c", "npx tsx src/ingest.ts && npx tsx src/server.ts"]
