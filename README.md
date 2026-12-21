# Financiamento Solstício — PIX Crowdfunding & Settlement API

Backend service for managing crowdfunding donations via **Brazil's instant payment system (PIX)** for *Festival Solstício*. Built with **Node.js**, **Express 5**, and **PostgreSQL**, designed for serverless deployment on Vercel as well as traditional local/containerized execution.

> **Active PSP Migration Notice**
> The initial prototype integrated with Banco do Brasil's PIX v2 API. The codebase is currently undergoing active migration to **Itaú PIX API v2 (OAuth2 + mTLS)** through a provider-agnostic PSP service boundary (the official Itaú API specification and mTLS adapter are the next milestone).

---

## Architecture Overview

```mermaid
sequenceDiagram
    autonumber
    actor Donor as Donor (Frontend)
    participant API as Express API (/api)
    participant DB as PostgreSQL
    participant PSP as PIX PSP (Itaú PIX API v2)

    Donor->>API: POST /api/gerar-pix { valor, cid, doador? }
    API->>API: Validate & sanitize input, generate BACEN-compliant txid
    API->>PSP: OAuth2 client_credentials + PUT /pix/v2/cob/:txid
    PSP-->>API: BRCode (QR payload) + charge metadata
    API->>DB: INSERT cobrancas (status: AGUARDANDO, dados_doador_temp)
    API-->>Donor: 200 OK { brCode, txid, valor, expiracao }

    Donor->>PSP: Pays PIX QR Code
    PSP->>API: POST /api/webhook/pix (HMAC-signed settlement event)
    API->>API: Constant-time signature check + payload extraction
    API->>DB: Idempotency check -> promote donor -> INSERT transacoes -> clear staging
    API-->>PSP: 200 OK

    Donor->>API: GET /api/cobranca/:txid (polling fallback)
    API->>PSP: Query live charge status
    API->>DB: Sync status if changed
    API-->>Donor: 200 OK { status, pagamento, campanhaId }
```

### Project Structure

```text
├── server.js                  # Express bootstrap (dual local HTTP / Vercel serverless handler)
├── vercel.json                # Vercel @vercel/node build & routing config
├── config/
│   └── database.js            # Dual PostgreSQL adapter (@vercel/postgres vs pg.Pool) + withTransaction
├── routes/
│   ├── pixRoutes.js           # HTTP validation, txid generation, and PIX orchestration
│   └── campaignRoutes.js      # Campaigns, progress aggregation, public donor feed & admin routes
├── services/
│   ├── psp/
│   │   ├── pspInterface.js    # Provider-agnostic PSP factory (PIX_PROVIDER=mock|itau|bb)
│   │   ├── mockPspAdapter.js  # In-memory PIX simulator with HMAC webhook generation
│   │   └── itauPspAdapter.js  # Itaú PIX API v2 adapter scaffold (OAuth2 + mTLS)
│   ├── pixService.js          # Legacy BB integration (OAuth2 token cache, charge creation/lookup)
│   ├── webhookService.js      # HMAC signature verification, payload parsing, idempotency (DI-ready)
│   ├── dbService.js           # Transactional settlement (FOR UPDATE + 23505), PII staging & expiration
│   └── campaignService.js     # Campaign CRUD, goal metrics & anonymized public donor feed
├── middleware/
│   ├── security.js            # Helmet CSP/HSTS & per-route rate limiters
│   ├── adminAuth.js           # Fail-closed constant-time Bearer token auth for admin endpoints
│   └── errorHandler.js        # PII-safe request logging & centralized error handling
├── utils/
│   ├── validation.js          # Monetary, txid, campaign ID, WhatsApp & XSS sanitization
│   ├── txid.js                # Cryptographic BACEN-compliant txid generator
│   └── loadEnv.js             # Optional dotenv loader for dependency-free test execution
├── migrations/
│   ├── 001_initial_schema.sql
│   └── 002_idempotency_and_campaigns.sql
├── tests/                     # Native node:test suite + transactional in-memory DB double
├── .github/workflows/ci.yml   # Node 20/22 test matrix + PostgreSQL 16 migration idempotency CI
└── scripts/
    ├── init-db.sql            # Consolidated schema synced with versioned migrations
    ├── migrate.js             # Transactional versioned migration runner
    ├── migration-add-whatsapp.sql
    ├── migration-remove-email.sql
    └── test-db-connection.js
```

---

## Key Architectural Decisions & Trade-offs

1. **Serverless-Ready Hybrid Bootstrap (`server.js`)**
   - Crowdfunding traffic for a festival is highly bursty (social-media spikes followed by idle periods). `server.js` runs a standard `app.listen()` locally when `VERCEL !== '1'` and exports the Express app directly as a Vercel serverless handler in production, enabling `trust proxy` automatically behind reverse proxies.
2. **Dual PostgreSQL Adapter (`config/database.js`)**
   - Production uses `@vercel/postgres`, while local development uses standard `pg.Pool`. A thin wrapper exposes an identical tagged-template `sql\`...\`` interface across both environments, ensuring driver parity and enforcing parameterized queries everywhere to eliminate SQL injection by construction.
3. **Privacy-by-Design Delayed Donor Persistence (`services/dbService.js`)**
   - Generating a PIX QR code does not guarantee payment. Donor PII (`nome`, `whatsapp`) is staged temporarily in `cobrancas.dados_doador_temp` (`JSONB`) upon charge creation and is **only** promoted to the `doadores` table (and linked to `transacoes`) after webhook settlement confirmation—after which the staging column is wiped (`NULL`).
4. **Transactional Idempotent Settlement & Hybrid Push/Pull Confirmation**
   - `POST /api/webhook/pix` runs inside a real SQL transaction (`BEGIN`/`COMMIT`/`ROLLBACK` via `withTransaction`) with row-level locking (`SELECT ... FOR UPDATE`), plus partial `UNIQUE` indexes on `transacoes(cobranca_txid) WHERE status = 'CONFIRMADA'` and `transacoes(end_to_end_id)` (`23505` fallback) to eliminate concurrent webhook race conditions and orphan donor records.
   - `GET /api/cobranca/:txid` provides an active polling fallback for the frontend and reconciles local `cobrancas.status` if it lags behind the PSP.
5. **Provider-Agnostic PSP Adapter Layer (`services/psp/`)**
   - Routes depend only on the PSP interface returned by `getPspAdapter(PIX_PROVIDER)` (`mock`, `itau`, or legacy `bb`), enabling full end-to-end local testing via `mockPspAdapter` while preparing the Itaú PIX API v2 OAuth2/mTLS integration cleanly.
6. **Cryptographic `txid` Traceability (`utils/txid.js`)**
   - BACEN's PIX specification requires an alphanumeric `txid` between 26 and 35 characters. Each `txid` encodes a deterministic domain prefix (`solsticio`), a sanitized 4-char campaign code, and 16 hex chars from `crypto.randomBytes(8)` (29 chars total)—preventing concurrent timestamp collisions while keeping charges traceable per campaign.
7. **Defense-in-Depth Security (`middleware/security.js`, `middleware/adminAuth.js`, `middleware/errorHandler.js`)**
   - Helmet security headers (CSP, HSTS), strict `10kb` JSON/URL-encoded body caps, fail-closed production CORS (`ALLOWED_ORIGINS`), fail-closed constant-time `ADMIN_API_KEY` Bearer auth for admin endpoints, tiered per-endpoint rate limiting, unconditional production HMAC-SHA256 webhook verification using length-guarded `crypto.timingSafeEqual`, and PII-safe logging that never dumps request bodies or production stack traces.

---

## API Endpoints

| Method | Path | Auth / Rate Limit | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/gerar-pix` | 10 req / 15 min per IP | Validates donation (`R$ 0.01`–`R$ 100,000.00`), creates PIX charge, stages donor info, returns `brCode` + `txid`. |
| `GET` | `/api/cobranca/:txid` | 30 req / 1 min per IP | Queries live charge status at the PSP and syncs local state. |
| `POST` | `/api/webhook/pix` | HMAC-SHA256 / 100 req / 1 min | Verifies webhook signature, locks & settles transaction idempotently, promotes donor and clears staging PII. |
| `GET` | `/api/campanhas` | 30 req / 1 min per IP | Lists active campaigns with aggregated confirmed totals and goal completion percentage. |
| `GET` | `/api/campanhas/:cid/progresso` | 30 req / 1 min per IP | Returns detailed campaign progress (`totalArrecadado`, `ticketMedio`, `cobrancasPendentes`, `percentualMeta`). |
| `GET` | `/api/campanhas/:cid/doacoes` | 30 req / 1 min per IP | Anonymized public feed of confirmed donations (never exposes `whatsapp`, `dados_webhook`, or internal IDs). |
| `POST` | `/api/campanhas` | Bearer `ADMIN_API_KEY` | Creates or updates a crowdfunding campaign. |
| `POST` | `/api/admin/expirar-cobrancas` | Bearer `ADMIN_API_KEY` | Marks overdue `AGUARDANDO` charges as `EXPIRADA` and purges staged donor PII. |
| `GET` | `/health` | — | Checks database connectivity (`200 healthy` / `503 unhealthy`). |

### Example: Create Charge (`POST /api/gerar-pix`)

```json
{
  "valor": 50.00,
  "cid": "palco-principal",
  "doador": {
    "nome": "Maria Silva",
    "whatsapp": "5511999999999",
    "anonimo": false
  }
}
```

> If `doador.anonimo` is `false`, both `nome` and `whatsapp` (10–15 digits) are strictly required.

---

## Database Schema

Managed via versioned SQL migrations in [`migrations/`](migrations/) (`npm run migrate`) and consolidated in [`scripts/init-db.sql`](scripts/init-db.sql):

- **`cobrancas`**: Charge ledger keyed by `txid` (`VARCHAR(35)`), tracking `valor`, `status`, `campanha_id`, `brcode`, `expiracao`, `expira_em`, and temporary `dados_doador_temp` (`JSONB`), with an `updated_at` trigger and partial index on pending expirations.
- **`doadores`**: Persisted donors (`nome`, `whatsapp`, `anonimo`) written only post-settlement, with a partial index on `whatsapp WHERE whatsapp IS NOT NULL`.
- **`transacoes`**: Confirmed settlements referencing `cobrancas(txid)` and `doadores(id)`, including `end_to_end_id`, raw PSP payload (`dados_webhook`), and partial `UNIQUE` indexes preventing duplicate confirmed settlements per `txid` or `end_to_end_id`.
- **`campanhas`**: Campaign metadata (`id`, `titulo`, `descricao`, `meta_valor > 0`, `ativa`, `encerramento_em`) powering progress metrics and public transparency feeds.

---

## Local Setup & Documentation

1. Copy the environment template and fill in your PostgreSQL and PSP credentials:
   ```bash
   cp env.template .env
   ```
2. Install dependencies, run migrations, and start the server:
   ```bash
   npm install
   npm run migrate
   npm start
   ```
3. Run the automated test suite (uses Node's native `node:test` runner and a transactional in-memory DB double—no external PostgreSQL needed for unit/race-condition tests):
   ```bash
   npm test
   ```

Detailed guides:
- Local development: [`SETUP_LOCAL.md`](SETUP_LOCAL.md)
- Vercel deployment: [`DEPLOY_VERCEL.md`](DEPLOY_VERCEL.md)
- Security architecture: [`SECURITY.md`](SECURITY.md)

---

## Engineering Roadmap

- [x] **Provider-Agnostic PSP Adapter Layer**: Decoupled `pixRoutes.js` from concrete PSPs via `services/psp/`, adding `mockPspAdapter` and the Itaú adapter scaffold.
- [x] **True SQL Transactions & Database-Level Idempotency**: Added `withTransaction` (`BEGIN`/`COMMIT`/`ROLLBACK`), row locking (`FOR UPDATE`), and partial `UNIQUE` indexes (`23505` handling).
- [x] **Versioned Migrations, Test Suite & CI**: Added `migrations/` + `scripts/migrate.js`, `node:test` suite (including concurrent webhook race-condition tests), and GitHub Actions CI with PostgreSQL 16 idempotency verification.
- [x] **Multi-Campaign Analytics & Anonymized Public Feed**: Campaign CRUD (protected by `ADMIN_API_KEY`), goal progress endpoints, PII-safe donor feed, and expired charge PII sweep endpoint.
- [ ] **Itaú PIX API v2 mTLS Wiring**: Complete OAuth2 + mTLS client certificate integration in `services/psp/itauPspAdapter.js` against the official Itaú API specification.
- [ ] **Append-Only Financial Ledger & PIX Refunds**: Support audit-grade ledger entries and PIX devolution flows (`/pix/{e2eid}/devolucao`).
- [ ] **Automated Reconciliation Worker**: Scheduled cron job polling stale `AGUARDANDO` charges to recover missed webhooks and triggering automatic expiration sweeps.
- [ ] **Distributed State for Serverless Scale**: Move OAuth token caching and rate-limiter stores from instance memory to Redis/Upstash.
