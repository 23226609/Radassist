# Azure OpenAI & Production Deployment Setup

RadAssist AI uses Azure OpenAI for optional decision-support features while keeping the primary CURV draft independent:

- **Film bounding boxes** (`placeTagBoxes`): places one box per abnormal sentence tag on the film.
- **Worklist diagnosis label** (`summariseDiagnosis`): updates the short diagnosis column after a clinician manually edits a draft.
- **Patient-chart findings** (`summariseChartFindings`): extracts structured findings for the patient chart after a report is endorsed.
- **History reasoning & Second Reader** (`reasonAboutHistory`, `secondOpinion`): independent clinical review from the chart and film (never fed CURV's draft).
- **Plain-language patient summary** (`laySummary`): generates English and formal Traditional Chinese summaries after endorsement.
- **Reasoning agent embeddings** (`embedTexts`): powers `search_similar_cases` over imported MIMIC-CXR cases.

## 1. Quick Provisioning

Run the helper script (requires Azure CLI signed in with `az login`):

```sh
./scripts/setup-azure-openai.sh
```

Or configure an existing Azure OpenAI resource in `backend/.env`:

```env
AZURE_OPENAI_ENDPOINT=https://<your-resource>.openai.azure.com
AZURE_OPENAI_KEY=<your-api-key>
AZURE_OPENAI_DEPLOYMENT=gpt-4o-mini
AZURE_OPENAI_API_VERSION=2024-10-21

# Optional: for Reasoning Agent similar-case retrieval
AZURE_OPENAI_EMBEDDING_DEPLOYMENT=text-embedding-3-small
```

If these variables are left blank, RadAssist AI runs on CURV alone without Azure boxes, Second Reader, or lay summaries.

## 2. Production Deployment Checklist

Before deploying outside a local classroom environment:

1. **Frontend build flags**:
   ```sh
   VITE_DEMO_MODE=false VITE_AUTH_COOKIE_ONLY=true npm run build
   ```
   - `VITE_DEMO_MODE=false` hides the classroom quick-login credentials panel and pre-filled password.
   - `VITE_AUTH_COOKIE_ONLY=true` relies exclusively on the backend's `HttpOnly; SameSite=Lax` cookie instead of storing JWTs in `localStorage`.
2. **Backend environment (`backend/.env`)**:
   - `NODE_ENV=production` (enables `Secure` flag on auth cookies, enables `trust proxy = 1` for reverse proxies, hides 500 stack traces/raw messages, uses `combined` request logs).
   - `TRUST_PROXY`: defaults to `1` in production; set to the proxy hop count (e.g. `2` behind Cloudflare + Nginx) so login rate limiting tracks real client IPs.
   - `SERVE_FRONTEND=true` (optional): lets Express serve the built Vite `dist/` SPA alongside `/api` on one same-origin host (zero CORS configuration needed, `HttpOnly` cookie works out of the box).
   - `JWT_SECRET`: generate a random ≥48-byte hex secret (`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`). The server refuses to start with a short or placeholder secret.
   - `ALLOWED_ORIGINS`: set to your exact HTTPS frontend origin(s), comma-separated.
   - `MIDDLEWARE_SECRET`: set the same random secret on both the backend and `middleware.py` so `/analyze` rejects unauthenticated calls.
   - Rotate seeded demo account passwords (`npm run reset-demo-passwords` in `backend/`) or remove demo accounts entirely.
3. **Reverse proxy**:
   - Serve the Vite `dist/` static files over HTTPS and proxy `/api/*` to the Express backend (`PORT`, default `5002`).
   - Keep `middleware.py` (`:8001`) and `mlx_vlm.server` (`:8080`) bound to localhost/private network only—never expose them publicly.
