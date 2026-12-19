# Stock Radar

Live NSE/BSE + world crypto market terminal (Node.js + PWA + Windows app).

## What is in this repository

- `index.html` — public portal page (GitHub Pages). It opens the live server directly (fixed cloud link first, then the newest published link).
- `app.tar.gz` — full app source archive for cloud deploys.
- `server.js`, `public/`, `data/*.js`, `Dockerfile`, `render.yaml`, `package.json` — the full app source (no secrets; `data/*.json` is created at runtime and is never committed).
- `.github/workflows/` — keep-warm pings for the Render service.

## Run on any cloud host (works with your PC off)

The app is a normal Node.js server. It needs Node 18+ and a writable `data/` folder.

### Render (fixed URL: https://stock-radar-k887.onrender.com)

1. Open dashboard.render.com → your service (or **New → Web Service** from this repo).
2. Build command: `npm install --omit=dev` · Start command: `node server.js`.
3. Free plan sleeps after 15 minutes without visitors (first open then takes ~30–60 s). To keep it always fast use a paid always-on instance, or add a free uptime monitor (for example cron-job.org or UptimeRobot) that calls `https://stock-radar-k887.onrender.com/api/health` every 5–10 minutes.
4. Free plan bandwidth is 5 GB per month per workspace. When it is exceeded the service is suspended until the next monthly reset (or until a card is added / plan upgraded in Billing).

### Any Docker host (Koyeb, Railway, Back4App Containers, Hugging Face Spaces, Fly.io, VPS)

1. Create a free account on the host and choose **Deploy from GitHub** → `vishwajeetpar666-ops/stock-radar-ai-vishweet`.
2. The included `Dockerfile` builds and starts the app (`PORT` env var is respected; default 4173).
3. Add a persistent volume at `/app/data` if the host supports it, so login sessions, broker tokens and settings survive restarts.
4. Set environment variables for the owner identity: `OWNER_EMAIL`, `OWNER_MOBILE` (otherwise the first-run registration screen asks for them).

### Local / PC

```
npm install --omit=dev
node server.js
```

Open http://localhost:4173

## Secrets

Never commit `data/*.json` (owner, auth, broker keys, exchange keys, AI keys, sessions). They are created on the server at runtime with mode 0600 and are excluded by `.dockerignore`.
