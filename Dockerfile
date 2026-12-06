FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci \
    && npm rebuild sqlite3 --build-from-source
COPY . ./
RUN npm run build:js \
    && npm run build:css \
    && npm prune --omit=dev

ENV NODE_ENV=production
EXPOSE 3000
# node directly, not "npm start" - npm's own process (running as PID 1
# under Docker) doesn't reliably forward SIGTERM to its "node server.js"
# child in time, so the graceful-shutdown/WAL-checkpoint handler in
# server.js never got a chance to run on a container recreate, silently
# losing any DB writes that hadn't been auto-checkpointed yet. Running
# node directly as PID 1 means it receives SIGTERM itself.
CMD ["node", "server.js"]
