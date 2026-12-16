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
│   └── database.js            # Dual PostgreSQL adapter (@vercel/postgres vs pg.Pool)
├── routes/
│   └── pixRoutes.js           # HTTP validation, txid generation, and orchestration
├── services/
│   ├── pixService.js          # PSP integration (OAuth2 token cache, charge creation/lookup)
│   ├── webhookService.js      # HMAC signature verification, payload parsing, idempotency
│   └── dbService.js           # Persistence & delayed donor promotion logic
├── middleware/
│   ├── security.js            # Helmet CSP/HSTS & per-route rate limiters
│   └── errorHandler.js        # PII-safe request logging & centralized error handling
├── utils/
│   └── validation.js          # Monetary, txid, campaign ID, WhatsApp & XSS sanitization
└── scripts/
    ├── init-db.sql            # Core schema, indexes & updated_at trigger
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
4. **Idempotent Webhook Settlement & Hybrid Push/Pull Confirmation**
   - `POST /api/webhook/pix` is the primary settlement path and enforces idempotency checks before inserting into `transacoes`, absorbing duplicate PSP deliveries without duplicating donations.
   - `GET /api/cobranca/:txid` provides an active polling fallback for the frontend and reconciles local `cobrancas.status` if it lags behind the PSP.
5. **Cryptographic `txid` Traceability (`routes/pixRoutes.js`)**
   - BACEN's PIX specification requires an alphanumeric `txid` between 26 and 35 characters. Each `txid` encodes a deterministic domain prefix (`solsticio`), a sanitized 4-char campaign code, and 16 hex chars from `crypto.randomBytes(8)` (29 chars total)—preventing concurrent timestamp collisions while keeping charges traceable per campaign.
6. **Defense-in-Depth Security (`middleware/security.js`, `middleware/errorHandler.js`)**
   - Helmet security headers (CSP, HSTS), strict `10kb` JSON/URL-encoded body caps, fail-closed production CORS (`ALLOWED_ORIGINS`), tiered per-endpoint rate limiting, unconditional production HMAC-SHA256 webhook verification using length-guarded `crypto.timingSafeEqual`, and PII-safe logging that never dumps request bodies or production stack traces.

---

## API Endpoints

| Method | Path | Rate Limit | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/gerar-pix` | 10 req / 15 min per IP | Validates donation (`R$ 0.01`–`R$ 100,000.00`), creates PIX charge, stages donor info, returns `brCode` + `txid`. |
| `GET` | `/api/cobranca/:txid` | 30 req / 1 min per IP | Queries live charge status at the PSP and syncs local state. |
| `POST` | `/api/webhook/pix` | 100 req / 1 min per IP | Verifies webhook signature, enforces idempotency, and persists confirmed donation + donor. |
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

Defined in [`scripts/init-db.sql`](scripts/init-db.sql):

- **`cobrancas`**: Charge ledger keyed by `txid` (`VARCHAR(35)`), tracking `valor`, `status`, `campanha_id`, `brcode`, `expiracao`, and temporary `dados_doador_temp` (`JSONB`), with an `updated_at` trigger.
- **`doadores`**: Persisted donors (`nome`, `whatsapp`, `anonimo`) written only post-settlement, with a partial index on `whatsapp WHERE whatsapp IS NOT NULL`.
- **`transacoes`**: Confirmed settlements referencing `cobrancas(txid)` and `doadores(id)`, storing the raw PSP event in `dados_webhook` (`JSONB`) for auditability.

---

## Local Setup & Documentation

1. Copy the environment template and fill in your PostgreSQL and PSP credentials:
   ```bash
   cp env.template .env
   ```
2. Install dependencies and initialize/verify PostgreSQL:
   ```bash
   npm install
   npm run test-db
   npm start
   ```

Detailed guides:
- Local development: [`SETUP_LOCAL.md`](SETUP_LOCAL.md)
- Vercel deployment: [`DEPLOY_VERCEL.md`](DEPLOY_VERCEL.md)
- Security architecture: [`SECURITY.md`](SECURITY.md)

---

## Engineering Roadmap

- [ ] **Itaú PIX API v2 Adapter**: Replace legacy Banco do Brasil endpoints in `services/pixService.js` with a provider-agnostic PSP interface supporting Itaú OAuth2 + mTLS client certificates.
- [ ] **True SQL Transactions & Database-Level Idempotency**: Add a `UNIQUE` constraint on `transacoes(cobranca_txid)` and execute settlement writes inside explicit `BEGIN`/`COMMIT` transactions to eliminate webhook race conditions.
- [ ] **Append-Only Financial Ledger & PIX Refunds**: Support audit-grade ledger entries and PIX devolution flows (`/pix/{e2eid}/devolucao`).
- [ ] **Automated Reconciliation Worker**: Scheduled job polling stale `AGUARDANDO` charges to recover missed webhooks and purge expired `dados_doador_temp` PII.
- [ ] **Test Suite & CI Pipeline**: Unit tests for validation/signature verification, integration tests against a local PSP mock server, and GitHub Actions CI.
- [ ] **Distributed State for Serverless Scale**: Move OAuth token caching and rate-limiter stores from instance memory to Redis/Upstash.
- [ ] **Multi-Campaign Analytics**: Campaign goal tracking, aggregated progress endpoints, and an anonymized public donor feed.
