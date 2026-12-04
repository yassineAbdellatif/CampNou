import path from "node:path";
import express, { NextFunction, Request, Response } from "express";
import { requireAdmin, requireAuth, TokenVerifier } from "./auth";
import { prisma } from "./db";
import { HttpError } from "./errors";
import swaggerUi from "swagger-ui-express";
import { correlationMiddleware, logger } from "./logger";
import { openApiSpec } from "./openapi";
import { listTickets, purchaseReservation } from "./services/purchases";
import { createEvent, createStadium, listEvents, listSeats } from "./services/catalog";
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

  app.get("/events", async (_req, res) => {
    res.json(await listEvents());
  });

  app.get("/events/:eventId/seats", async (req, res) => {
    res.json(await listSeats(req.params.eventId));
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

  app.post("/admin/stadiums", auth, requireAdmin, async (req, res) => {
    res.status(201).json(await createStadium(req.body));
  });

  app.post("/admin/events", auth, requireAdmin, async (req, res) => {
    res.status(201).json(await createEvent(req.body));
  });

  app.use((_req, _res, next) => next(new HttpError(404, "Route not found")));

  // Turns thrown HttpErrors into JSON responses; anything else is a 500.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    // body-parser failures (malformed JSON, oversized body) carry a 4xx status.
    const status = (err as { status?: number }).status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      res.status(status).json({ error: status === 413 ? "Request body too large" : "Malformed request" });
      return;
    }
    logger.error("unhandled error", { error: err instanceof Error ? err.stack : String(err) });
    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}
