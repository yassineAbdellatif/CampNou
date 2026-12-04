# CampNou Pass

**Company:** CampNou Pass. **Founder:** Yassine Abdellatif. **Course:** SOEN 387, Fall 2026, Section F.

Ticket reservation and ticketing backend. **Stack:** TypeScript, Node.js/Express, PostgreSQL, Prisma, Firebase Auth, Docker Compose, OpenAPI/Swagger, Jest/Supertest.

**Features:** event and seat browsing, idempotent seat reservation protected by row-level locking, retry-safe purchase and tickets,
per-user authorization, admin stadium/event creation, email notifications through an outbox + background worker with retry/backoff,
health checks, JSON logs with a correlation id, OpenAPI contract with a conformance test, and a small test web client.

**Layers:** `src/app.ts` (interface: routes only), `src/services/*` (domain rules and transactions), `src/db.ts` + Prisma (data source).

## Run

```bash
docker compose up --build   # api + postgres + worker; migrates and seeds automatically
```

Then open http://localhost:3000/ (test client) or http://localhost:3000/docs (Swagger).
Without Docker: copy `.env.example` to `.env`, then `npm run migrate && npm run seed && npm run dev`.
Authentication uses Firebase ID tokens (set `FIREBASE_PROJECT_ID`; no secrets are stored in the code).

Concurrency/security demo against the running stack: `$env:FIREBASE_API_KEY="<web api key>"; .\scripts\demo.ps1`.

Contract history: v0.2.0 added `eventId` to the reservation response (backward compatible).

Endpoints: `GET /events`, `GET /events/:id/seats`, `POST /events/:id/reservations`,
`DELETE /reservations/:id`, `POST /reservations/:id/purchase`, `GET /users/me/tickets`,
`POST /admin/events`, `POST /admin/stadiums`, `GET /health/liveness|readiness`. Swagger UI at `/docs`, spec at `/openapi.json`,
demo client at `/`.

Reservations and purchases write an outbox row in the same transaction; `src/worker.ts` (the `worker`
compose service, or `npx tsx src/worker.ts`) sends emails with exponential backoff and marks them
`FAILED_PERMANENTLY` after `EMAIL_MAX_ATTEMPTS`. Set `EMAIL_API_URL` for a real provider and
`EMAIL_SIMULATE_FAILURE=1` to demo an outage. Logs are JSON with a `correlationId` (`X-Correlation-Id`).

Tests: `npm test`. Database tests (concurrency, idempotency, ownership, purchase, outbox retry):
`RUN_DB_TESTS=1 npm test` with `DATABASE_URL` pointing at a migrated database (stop the `worker` container first, or it will consume the outbox rows the retry test checks).

