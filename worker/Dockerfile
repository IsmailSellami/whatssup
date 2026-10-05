FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
# No git binary is needed: package.json pins Baileys' libsignal dep to the npm
# package via "overrides", so nothing resolves over git/ssh. --omit=optional
# drops sharp/@img (~20 MB) which the Worker never uses.
RUN npm ci --omit=dev --omit=optional \
  && npm cache clean --force
COPY src ./src

# Deplexo mounts its persistent volume at /data. With SESSION_STORAGE=postgres
# nothing is written there (the Baileys session lives in Postgres); the mount is
# only used by the optional file-session fallback. Both can be overridden by env.
#
# NODE_OPTIONS caps the V8 heap: Deplexo Free gives 128 MB of RAM and Baileys
# alone imports ~48 MB of WAProto/libsignal. Measured on this repo with a live
# socket: peak RSS 87.1 MB uncapped vs 79.7 MB with these flags (minimal stack
# 74.2 MB). Capping turns a slow RSS climb into a fast, clean crash instead of
# a cgroup OOM kill in the middle of sending a message.
ENV WHATSAPP_SESSION_PATH=/data/session \
    HOST=0.0.0.0 \
    PORT=8747 \
    NODE_OPTIONS="--max-old-space-size=80 --max-semi-space-size=2"

VOLUME ["/data"]

EXPOSE 8747

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8747/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
