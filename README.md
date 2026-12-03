# CampNou Pass

SOEN 387 project: ticket reservation backend (TypeScript, Express, PostgreSQL, Prisma, Firebase Auth, Docker).

## Run

```bash
docker compose up --build   # api + postgres; migrates and seeds automatically
```

Without Docker: copy `.env.example` to `.env`, then `npm run migrate && npm run seed && npm run dev`.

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

