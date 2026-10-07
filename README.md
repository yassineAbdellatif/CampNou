# CampNou Pass

SOEN 387 project: ticket reservation backend (TypeScript, Express, PostgreSQL, Prisma, Docker).

## Run

```bash
npm install
npm run dev          # needs DATABASE_URL (copy .env.example to .env)
docker compose up --build
```

Health: `GET /health/liveness`, `GET /health/readiness`. Tests: `npm test`.
