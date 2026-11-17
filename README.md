# CampNou Pass

SOEN 387 project: ticket reservation backend (TypeScript, Express, PostgreSQL, Prisma, Firebase Auth, Docker).

## Run

```bash
docker compose up --build   # api + postgres; migrates and seeds automatically
```

Without Docker: copy `.env.example` to `.env`, then `npm run migrate && npm run seed && npm run dev`.

Endpoints so far: `GET /events`, `GET /events/:id/seats`, `POST /events/:id/reservations`,
`DELETE /reservations/:id`, `POST /admin/events`, `GET /health/liveness|readiness`.

Tests: `npm test`. Database tests (concurrency, idempotency, ownership): `RUN_DB_TESTS=1 npm test`
with `DATABASE_URL` pointing at a migrated database.

## TODO
Purchase + tickets, email outbox worker with retry/backoff, JSON logging with correlationId, OpenAPI/Swagger.
