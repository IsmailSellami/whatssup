FROM node:22-slim

WORKDIR /app

COPY package.json ./
RUN apt-get update \
  && apt-get install -y --no-install-recommends git \
  && rm -rf /var/lib/apt/lists/* \
  && git config --global url."https://github.com/".insteadOf "ssh://git@github.com/" \
  && git config --global url."https://github.com/".insteadOf "git@github.com:" \
  && npm install --omit=dev \
  && npm cache clean --force
COPY src ./src

# Session must live on a PERSISTENT volume mounted at /app/data.
# WHATSAPP_SESSION_PATH is set here but can be overridden by the host env.
ENV WHATSAPP_SESSION_PATH=/app/data/session \
    PORT=8747

VOLUME ["/app/data"]

EXPOSE 8747

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8747/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
