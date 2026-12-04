# CampNou Pass: Final Report

SOEN 387, Fall 2026, Section F. Ticket reservation and ticketing API.

## 1. Summary

CampNou Pass is a backend service for sporting-event tickets. Users authenticate, browse events, view seats,
reserve a seat, purchase the reservation and view their tickets. The central engineering goal is to make
seat reservation safe under concurrent requests (no double-booking), retry-safe (idempotent), and resilient to
an unavailable email service.

Stack: TypeScript, Node.js/Express, PostgreSQL, Prisma, Firebase Authentication, Docker Compose,
OpenAPI/Swagger, Jest/Supertest.

## 2. Architecture

Three containers (`docker compose up --build`):

| Service | Role |
|---|---|
| `db` | PostgreSQL 16, the source of truth (volume `pgdata` survives restarts) |
| `api` | Express REST API. Runs migrations and seeding at startup. Health check on `/health/readiness` |
| `worker` | Background process that sends notification emails from the outbox |

Code layout: `src/app.ts` (routes), `src/services/reservations.ts` and `purchases.ts` (business logic and
transactions), `src/auth.ts`, `src/worker.ts`, `src/logger.ts`, `src/openapi.ts`, `public/index.html` (demo client).

## 3. API contract

Full contract: Swagger UI at `/docs`, JSON at `/openapi.json`.

| Operation | Auth | Notes |
|---|---|---|
| `GET /events` | no | Events with their stadium |
| `GET /events/{id}/seats` | no | Seat status. An expired hold is shown as AVAILABLE |
| `POST /events/{id}/reservations` | yes | Needs `Idempotency-Key`. 201, 401, 404, 409, 422 |
| `DELETE /reservations/{id}` | yes | Owner only (403 otherwise) |
| `POST /reservations/{id}/purchase` | yes | Owner only. 201 new ticket, 200 retry, 409 expired/cancelled |
| `GET /users/me/tickets` | yes | Only the caller's tickets |
| `POST /admin/stadiums`, `POST /admin/events` | admin | Create stadium with sections/seats, create event |
| `GET /health/liveness`, `/health/readiness` | no | Readiness checks the database |

## 4. Database schema

Two Prisma migrations:

1. `init_catalog`: users, stadiums, sections, seats, events, event_seats.
2. `reservations_tickets_outbox`: reservations, tickets, idempotency_keys, outbox_events.

`event_seats` (one physical seat for one event, status AVAILABLE / RESERVED / SOLD) is the contended resource.
Unique constraints back the business rules: one `event_seats` row per (event, seat), one ticket per reservation,
one ticket per event seat, one idempotency record per (user, key).

## 5. Concurrency strategy (contended resource)

`POST /events/{id}/reservations` runs in a single PostgreSQL transaction:

1. Insert the idempotency key (`ON CONFLICT DO NOTHING`).
2. `SELECT ... FROM event_seats ... FOR UPDATE` on the requested seat.
3. Check the state. RESERVED with an unexpired hold, or SOLD, gives 409.
4. Create the reservation, mark the seat RESERVED, write the outbox row and store the response.

Concurrent requests for the same seat serialize on the row lock. The second one waits, then sees the seat is
taken and receives 409. Purchase and cancel also lock the reservation row (`FOR UPDATE`) so a double purchase
or a purchase/cancel race cannot corrupt state.

**Answer to the design question (pessimistic vs optimistic).** We keep pessimistic locking. The lock is held
for one short transaction on a single seat row, so contention is low, locks on different seats never block
each other, and the losing request gets a deterministic 409 without retry loops. Optimistic control would
make many simultaneous requests for a hot seat fail and retry, adding load for no benefit here.

**Hold expiry.** A hold lasts `HOLD_MINUTES` (default 10). Expiry is lazy: an expired hold is treated as
available when read and is released the next time the seat is requested. There is no background cleanup job.

## 6. Idempotency

Reservations require an `Idempotency-Key` header. The key, a hash of the request, and the response are stored
per user. A retry with the same key returns the stored response. The same key with a different request gives
422. The key insert is part of the reservation transaction, so two in-flight retries are serialized.
Purchase is naturally idempotent: a second purchase returns the existing ticket (200). Cancel is also
idempotent.

## 7. Authentication and authorization

Clients send a Firebase ID token as a bearer token. The API verifies its signature, expiry and audience with
the Firebase Admin SDK and creates the user row on first sign-in. Roles (USER or ADMIN) come only from our
database. Every operation on a reservation checks that the verified user owns it; otherwise it returns 403.
Ticket listing is filtered by the caller's id. Admin routes require the ADMIN role.

## 8. External service integration (email)

Reservation and purchase write an `outbox_events` row in the same transaction as the business change. The
worker polls due rows using `FOR UPDATE SKIP LOCKED` (several workers never send the same row twice) and calls
the email service (`EMAIL_API_URL`, with a 5 s timeout). Failure handling is retry with exponential backoff:
the delay doubles after each failed attempt (base `EMAIL_BASE_DELAY_MS`, default 5 s). After
`EMAIL_MAX_ATTEMPTS` (default 5) the row is marked `FAILED_PERMANENTLY` and an alert is logged. An email
failure never cancels or invalidates a reservation or ticket. `EMAIL_SIMULATE_FAILURE=1` forces failures for
demonstration. Without `EMAIL_API_URL` the worker only logs the email.

## 9. Observability

Logs are JSON lines with a timestamp, level, message and `correlationId`. The ID is taken from the
`X-Correlation-Id` request header or generated, is returned in the response header, and is stored on the
outbox row so worker logs can be traced back to the originating request.

## 10. Testing and results

- Jest/Supertest suite: 8 tests, all passing against PostgreSQL. Database tests run with
  `RUN_DB_TESTS=1 npm test` (stop the worker first, see README).
- Covered: 10 concurrent reservations of one seat (exactly one 201, nine 409), idempotent retry, input
  validation (422) and unknown seat (404), non-owner cancel (403), purchase, retry-safe purchase, ticket
  privacy, and email failure leaving the ticket intact with a scheduled retry.
- End-to-end run against the Docker stack with real Firebase accounts: 6 simultaneous reservations gave one 201
  and five 409. The owner purchased (201), another user got 403, a retry returned the same ticket (200), the
  owner saw 1 ticket and the other user saw 0, and the worker logged the emails.

## 11. Demo script

1. `docker compose up --build`, then open `http://localhost:3000/docs`.
2. Sign in as a Firebase user and paste the ID token into Authorize (or use `http://localhost:3000/`).
3. `GET /events`, then `GET /events/{id}/seats`.
4. Use the demo page's race button to send 5 simultaneous reservations for one seat. One succeeds, the rest get 409.
5. Purchase the successful reservation and view it in `GET /users/me/tickets`.
6. Use a second user's token: purchase gives 403 and their ticket list is empty.
7. Repeat a reservation with the same `Idempotency-Key`: the same reservation is returned.
8. Run `EMAIL_SIMULATE_FAILURE=1 docker compose up -d worker`, make a reservation, and show `docker compose logs worker`
   retrying with growing delays while the ticket stays valid.

## 12. Limitations and future work

- Expired holds are released lazily, with no background sweeper.
- Admins can create stadiums and events but cannot edit or delete them or manage single seats.
- No real email provider is configured; the worker logs when `EMAIL_API_URL` is unset.
- No dedicated test for two simultaneous purchases of the same reservation; the row lock is designed to cover it.
- No payment step: purchase directly issues the ticket.

## 13. Use of AI

An AI assistant was used for scaffolding, debugging and drafting tests and documentation. All generated code
was reviewed and run, with the most attention on concurrency, idempotency, authorization, transactions and
email failure handling, which are covered by the automated tests above.
