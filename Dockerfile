FROM node:20-bookworm-slim

# Native modules used by the optional SMS/USB bridge need these at build time.
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4173

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

# Runtime state (login sessions, broker token, auto-pilot state) lives in /app/data.
# On Railway attach a Volume mounted at /app/data (Docker VOLUME is not supported there).

EXPOSE 4173

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4173)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
