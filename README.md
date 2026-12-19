# Stock Radar

Live NSE/BSE + world crypto market terminal (Node.js + PWA + Windows app).

**Live cloud URL (works with the PC off):** https://stock-radar-ai-vishweet-production.up.railway.app
(Portal: https://vishwajeetpar666-ops.github.io/stock-radar-ai-vishweet/ — opens the live server directly.)

Owner data (login account, mail OTP config, AI keys, ledger, auto-pilot state) is stored on the Railway volume at `/app/data`.

## What is in this repository

- `index.html` — public portal page (GitHub Pages). It opens the live server directly (fixed cloud link first, then the newest published link).
- `app.tar.gz` — full app source archive for cloud deploys.
- `server.js`, `public/`, `data/*.js`, `Dockerfile`, `railway.json`, `render.yaml`, `package.json` — the full app source (no secrets; `data/*.json` is created at runtime and is never committed).
- `.github/workflows/` — keep-warm pings for the Render service.

## Run on any cloud host (works with your PC off)

The app is a normal Node.js server. It needs Node 18+ and a writable `data/` folder.

### Railway — free plan, no credit card (recommended alternative)

Railway's Free plan costs $0/month and includes **$5 of usage every month, no card required**
(1 project, up to 3 services, 1 vCPU / 0.5 GB RAM per service, 0.5 GB volume).
Egress is $0.05/GB, so 25 GB of traffic costs about $1.25 of the $5 credit.
Services sleep after 5–10 minutes without outbound traffic and wake on the next request.

1. Open `railway.com` → **Continue with GitHub** (one-time login by the owner).
2. **New Project → Deploy from GitHub repo** → choose `vishwajeetpar666-ops/stock-radar-ai-vishweet`.
   Railway detects the `Dockerfile` / `railway.json` automatically (start command `node server.js`, health check `/api/health`).
3. Add a **Volume** mounted at `/app/data` (0.5 GB is enough) so login sessions, broker tokens and settings survive restarts.
4. Add variables: `OWNER_EMAIL`, `OWNER_MOBILE` (your login identity), optional `MAX_ORDER_VALUE_INR`, `CRYPTO_MAX_ORDER_INR`.
5. Deploy → Railway gives a fixed URL like `https://stock-radar-production.up.railway.app`.
   The server publishes `RAILWAY_PUBLIC_DOMAIN` to the link board automatically, so the portal finds it too.
6. To keep it awake 24/7, run the keep-warm workflow against the Railway URL (or a free uptime monitor every 5–10 minutes).

### Hugging Face Spaces — free CPU, no card (backup)

1. Create a free account at `huggingface.co` → **New Space** → SDK **Docker** → CPU Basic (free, 2 vCPU / 16 GB RAM).
2. Upload this repository (or the files from `app.tar.gz`). The `Dockerfile` builds and starts the app.
3. Free Spaces sleep after 48 hours without visitors and have **no persistent disk** — `data/*.json` (login, broker/exchange keys) resets when the Space restarts. Use it as a backup/demo host, not for stored broker keys.

### Render (fixed URL: https://stock-radar-k887.onrender.com)

1. Open dashboard.render.com → your service (or **New → Web Service** from this repo).
2. Build command: `npm install --omit=dev` · Start command: `node server.js`.
3. Free plan sleeps after 15 minutes without visitors (first open then takes ~30–60 s). To keep it always fast use a paid always-on instance, or add a free uptime monitor (for example cron-job.org or UptimeRobot) that calls `https://stock-radar-k887.onrender.com/api/health` every 5–10 minutes.
4. Free plan bandwidth is 5 GB per month per workspace. When it is exceeded the service is suspended until the next monthly reset (or until a card is added / plan upgraded in Billing).

### Any Docker host (Koyeb, Back4App Containers, Fly.io, VPS)

1. Create an account on the host and choose **Deploy from GitHub** → `vishwajeetpar666-ops/stock-radar-ai-vishweet`.
2. The included `Dockerfile` builds and starts the app (`PORT` env var is respected; default 4173).
3. Add a persistent volume at `/app/data` if the host supports it.
4. Set `OWNER_EMAIL`, `OWNER_MOBILE` (otherwise the first-run registration screen asks for them).

### Local / PC

```
npm install --omit=dev
node server.js
```

Open http://localhost:4173

## Secrets

Never commit `data/*.json` (owner, auth, broker keys, exchange keys, AI keys, sessions). They are created on the server at runtime with mode 0600 and are excluded by `.dockerignore`.
