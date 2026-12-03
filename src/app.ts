import path from "node:path";
import express, { NextFunction, Request, Response } from "express";
import { requireAdmin, requireAuth, TokenVerifier } from "./auth";
import { prisma } from "./db";
import { HttpError, isUuid } from "./errors";
import swaggerUi from "swagger-ui-express";
import { correlationMiddleware, logger } from "./logger";
import { openApiSpec } from "./openapi";
import { listTickets, purchaseReservation } from "./services/purchases";
import { cancelReservation, reserveSeat } from "./services/reservations";

// The token verifier is injected so tests can use a fake one instead of Firebase.
export function createApp(verifyToken: TokenVerifier) {
  const app = express();
  const auth = requireAuth(verifyToken);
  app.use(correlationMiddleware);
  app.use(express.json());

  app.use(express.static(path.join(__dirname, "..", "public")));

  app.get("/openapi.json", (_req, res) => {
    res.json(openApiSpec);
  });
  app.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiSpec));

  app.get("/health/liveness", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/health/readiness", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "database unavailable" });
    }
  });

  // Public: list events.
  app.get("/events", async (_req, res) => {
    const events = await prisma.event.findMany({
      orderBy: { startsAt: "asc" },
      include: { stadium: { select: { name: true, city: true } } },
    });
    res.json(events);
  });

  // Public: seats of one event with their availability.
  // A RESERVED seat whose hold has expired is reported as AVAILABLE.
  app.get("/events/:eventId/seats", async (req, res) => {
    const { eventId } = req.params;
    if (!isUuid(eventId) || !(await prisma.event.findUnique({ where: { id: eventId } }))) {
      throw new HttpError(404, "Event not found");
    }
    const seats = await prisma.$queryRaw`
      SELECT s.label AS "seatId", sec.name AS section,
        CASE WHEN es.status = 'RESERVED' AND NOT EXISTS (
               SELECT 1 FROM reservations r
               WHERE r.event_seat_id = es.id AND r.status = 'ACTIVE' AND r.expires_at > now())
             THEN 'AVAILABLE' ELSE es.status::text END AS status
      FROM event_seats es
      JOIN seats s ON s.id = es.seat_id
      JOIN sections sec ON sec.id = s.section_id
      WHERE es.event_id = ${eventId}::uuid
      ORDER BY sec.name, s.label`;
    res.json(seats);
  });

  // The most important endpoint: see services/reservations.ts.
  app.post("/events/:eventId/reservations", auth, async (req, res) => {
    const key = req.header("idempotency-key");
    if (!key || key.length > 128) throw new HttpError(422, "Missing or invalid Idempotency-Key header");
    const seatId = req.body?.seatId;
    if (typeof seatId !== "string" || seatId.trim() === "") throw new HttpError(422, "seatId is required");

    const result = await reserveSeat({
      userId: req.user!.id,
      eventId: req.params.eventId as string,
      seatLabel: seatId.trim(),
      idempotencyKey: key,
    });
    res.status(result.status).json(result.body);
  });

  app.delete("/reservations/:reservationId", auth, async (req, res) => {
    await cancelReservation(req.params.reservationId as string, req.user!.id);
    res.status(204).end();
  });

  app.post("/reservations/:reservationId/purchase", auth, async (req, res) => {
    const result = await purchaseReservation(req.params.reservationId as string, req.user!.id);
    res.status(result.status).json(result.body);
  });

  app.get("/users/me/tickets", auth, async (req, res) => {
    res.json(await listTickets(req.user!.id));
  });

  // Admin only: create a stadium with its sections and seats, e.g.
  // { name, city, sections: [{ name: "A", seats: ["A1", "A2"] }] }
  app.post("/admin/stadiums", auth, requireAdmin, async (req, res) => {
    const { name, city, sections } = req.body ?? {};
    const valid =
      typeof name === "string" && name && typeof city === "string" && city && Array.isArray(sections) &&
      sections.every((s) => typeof s?.name === "string" && Array.isArray(s.seats) && s.seats.every((l: unknown) => typeof l === "string" && l));
    if (!valid) throw new HttpError(422, "name, city and sections[{name, seats[]}] are required");
    const stadium = await prisma.stadium.create({
      data: {
        name,
        city,
        sections: {
          create: sections.map((s: { name: string; seats: string[] }) => ({
            name: s.name,
            seats: { create: s.seats.map((label) => ({ label })) },
          })),
        },
      },
    });
    res.status(201).json(stadium);
  });

  // Admin only: create an event and open every seat of the stadium for it.
  app.post("/admin/events", auth, requireAdmin, async (req, res) => {
    const { stadiumId, name, startsAt } = req.body ?? {};
    const date = new Date(startsAt);
    if (!isUuid(stadiumId) || typeof name !== "string" || !name || Number.isNaN(date.getTime())) {
      throw new HttpError(422, "stadiumId, name and startsAt are required");
    }
    if (!(await prisma.stadium.findUnique({ where: { id: stadiumId } }))) {
      throw new HttpError(404, "Stadium not found");
    }
    const event = await prisma.$transaction(async (tx) => {
      const created = await tx.event.create({ data: { stadiumId, name, startsAt: date } });
      await tx.$executeRaw`
        INSERT INTO event_seats (event_id, seat_id)
        SELECT ${created.id}::uuid, s.id FROM seats s
        JOIN sections sec ON sec.id = s.section_id WHERE sec.stadium_id = ${stadiumId}::uuid`;
      return created;
    });
    res.status(201).json(event);
  });

  app.use((_req, _res, next) => next(new HttpError(404, "Route not found")));

  // Turns thrown HttpErrors into JSON responses; anything else is a 500.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    logger.error("unhandled error", { error: err instanceof Error ? err.stack : String(err) });
    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}
