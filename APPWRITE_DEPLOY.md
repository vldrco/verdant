# Deploying Verdant to Appwrite Cloud

Verdant is pre-configured to deploy manually to **Appwrite Cloud (TablesDB 2.x+)** using:
- **Appwrite TablesDB** (`verdant` database with 10 tables)
- **Appwrite Functions** (`functions/verdant-api`, Bun 1.1 runtime, zero npm dependencies)
- **Appwrite Sites** (static build output in `dist/`)

Local development (`bun run dev`) and automated tests (`bun test`) continue to work on SQLite with zero changes.

---

## Step 1: Create Your Appwrite Project & API Key
1. Open [cloud.appwrite.io](https://cloud.appwrite.io) and click **Create project** (recommended region: **Frankfurt `fra`** for lowest latency in Lisbon).
2. Copy your **Project ID** and **API Endpoint** (for example `https://fra.cloud.appwrite.io/v1`).
3. Go to **Overview > Integrations > API keys > Create API key**:
   - Name: `Verdant Backend`
   - Scopes: under **Database**, enable all TablesDB scopes (`databases.read`, `databases.write`, `tables.read`, `tables.write`, `columns.read`, `columns.write`, `indexes.read`, `indexes.write`, `rows.read`, `rows.write`).
   - Copy the secret API key.

## Step 2: Provision the Appwrite Database (One Command)
Instead of clicking through 10 tables and 80+ columns manually, run the built-in TablesDB setup script from your project folder:

```bash
APPWRITE_ENDPOINT=https://fra.cloud.appwrite.io/v1 \
APPWRITE_PROJECT_ID=YOUR_PROJECT_ID \
APPWRITE_API_KEY=YOUR_API_KEY \
bun run appwrite:setup
```

This creates the `verdant` database, all 10 tables (`users`, `sessions`, `email_verifications`, `trips`, `active_trips`, `points_ledger`, `redemptions`, `challenges`, `user_challenges`, `friendships`), columns, and indexes automatically via the Appwrite TablesDB API.

## Step 3: Deploy the Backend Function (`verdant-api`)
1. Push this repo to GitHub (or zip the `functions/verdant-api/` folder for manual upload).
2. In the Appwrite Console, open **Functions > Create function**:
   - **Name**: `Verdant API`
   - **Runtime**: `Bun 1.1`
   - **Root directory**: `functions/verdant-api`
   - **Entrypoint**: `src/main.ts`
   - **Build command**: `bun install` (optional, zero dependencies)
   - **Execute access**: `Any` (so browsers can call `/api/*` directly without Appwrite login walls)
3. Under **Function Settings > Environment variables**, add:
   - `APPWRITE_API_KEY`: your server API key from Step 1
   - `APPWRITE_DATABASE_ID`: `verdant`
   - `CARTO_BASEMAPS_API_KEY`: your CARTO key (from `.env`)
   - `RESEND_API_KEY` *(optional)*: enables real verification email delivery
   - `VERDANT_SITE_URL` *(add right after Step 4)*: your Appwrite Site URL (e.g. `https://verdant.appwrite.network`)
   - `ALLOWED_ORIGIN` *(add right after Step 4)*: same Appwrite Site URL for strict CORS
4. Copy the Function's public **Domain URL** (e.g. `https://67xxxx.appwrite.network`).

## Step 4: Deploy the Frontend on Appwrite Sites
1. In the Appwrite Console, open **Sites > Create site** and connect your GitHub repo.
2. Configure build settings:
   - **Framework**: `Other` (Static)
   - **Build runtime**: `Bun 1.1`
   - **Build command**: `bun run build:site`
   - **Output directory**: `dist`
   - **Fallback file**: `index.html`
3. Add one Site environment variable:
   - `VERDANT_API_URL`: your Function Domain URL from Step 3 (e.g. `https://67xxxx.appwrite.network`)
4. Deploy (or redeploy) the Site, copy its HTTPS URL, and paste it into `VERDANT_SITE_URL` and `ALLOWED_ORIGIN` on the `verdant-api` Function in Step 3.

> Note: If you ever update the Lisbon GTFS transit graph, run `bun run sync:appwrite` before pushing so `functions/verdant-api/src/transit/` stays in sync.
