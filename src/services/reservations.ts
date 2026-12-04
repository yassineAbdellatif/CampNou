import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { HttpError, isUuid } from "../errors";
import { currentCorrelationId } from "../logger";

export const HOLD_MINUTES = Number(process.env.HOLD_MINUTES ?? 10);

export interface StoredResponse {
  status: number;
  body: unknown;
}

type Tx = Prisma.TransactionClient;

/**
 * THE critical operation. Everything happens in ONE transaction:
 *   1. idempotency check  2. lock the event_seat row  3. check state
 *   4. write reservation + idempotency response
 * Two concurrent requests for the same seat serialize on the row lock (FOR UPDATE):
 * the second one waits, then sees RESERVED and gets 409.
 */
export async function reserveSeat(args: {
  userId: string;
  eventId: string;
  seatLabel: string;
  idempotencyKey: string;
}): Promise<StoredResponse> {
  const { userId, eventId, seatLabel, idempotencyKey } = args;
  if (!isUuid(eventId)) throw new HttpError(404, "Event not found");

  const requestHash = createHash("sha256").update(JSON.stringify({ eventId, seatLabel })).digest("hex");

  return prisma.$transaction(async (tx) => {
    // ON CONFLICT DO NOTHING blocks while a concurrent tx holds the same key,
    // so duplicate in-flight retries are serialized as well.
    const inserted = await tx.$executeRaw`
      INSERT INTO idempotency_keys (user_id, key, request_hash)
      VALUES (${userId}::uuid, ${idempotencyKey}, ${requestHash})
      ON CONFLICT DO NOTHING`;

    if (inserted === 0) {
      const existing = await tx.idempotencyKey.findUniqueOrThrow({
        where: { userId_key: { userId, key: idempotencyKey } },
      });
      if (existing.requestHash !== requestHash) {
        throw new HttpError(422, "Idempotency-Key was already used with a different request");
      }
      return { status: existing.responseStatus ?? 201, body: existing.responseBody };
    }

    const event = await tx.event.findUnique({ where: { id: eventId } });
    if (!event) throw new HttpError(404, "Event not found");

    const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
      SELECT es.id, es.status::text AS status
      FROM event_seats es
      JOIN seats s ON s.id = es.seat_id
      WHERE es.event_id = ${eventId}::uuid AND s.label = ${seatLabel}
      FOR UPDATE OF es`;
    if (locked.length === 0) throw new HttpError(404, "Seat not found");
    const eventSeat = locked[0];

    if (eventSeat.status === "RESERVED") {
      // Lazy expiry: an expired hold frees the seat the next time someone asks for it.
      const expired = await tx.reservation.updateMany({
        where: { eventSeatId: eventSeat.id, status: "ACTIVE", expiresAt: { lt: new Date() } },
        data: { status: "EXPIRED" },
      });
      if (expired.count === 0) throw new HttpError(409, "Seat is already reserved or sold");
    } else if (eventSeat.status === "SOLD") {
      throw new HttpError(409, "Seat is already reserved or sold");
    }

    const expiresAt = new Date(Date.now() + HOLD_MINUTES * 60_000);
    const reservation = await tx.reservation.create({
      data: { userId, eventSeatId: eventSeat.id, expiresAt },
    });
    await tx.eventSeat.update({ where: { id: eventSeat.id }, data: { status: "RESERVED" } });

    const body = {
      reservationId: reservation.id,
      eventId, // added in API v0.2.0 (backward compatible: existing clients ignore it)
      userId,
      seatId: seatLabel,
      status: "RESERVED",
      expiresAt: expiresAt.toISOString(),
    };
    await tx.outboxEvent.create({
      data: {
        type: "RESERVATION_CREATED",
        payload: { userId, reservationId: reservation.id, seatId: seatLabel, expiresAt: body.expiresAt },
        correlationId: currentCorrelationId(),
      },
    });
    await tx.idempotencyKey.update({
      where: { userId_key: { userId, key: idempotencyKey } },
      data: { responseStatus: 201, responseBody: body },
    });
    return { status: 201, body };
  });
}

async function lockOwnedReservation(tx: Tx, reservationId: string, userId: string) {
  if (!isUuid(reservationId)) throw new HttpError(404, "Reservation not found");
  const rows = await tx.$queryRaw<{ id: string; user_id: string; event_seat_id: string; status: string; expires_at: Date }[]>`
    SELECT id, user_id, event_seat_id, status::text AS status, expires_at
    FROM reservations WHERE id = ${reservationId}::uuid FOR UPDATE`;
  const r = rows[0];
  if (!r) throw new HttpError(404, "Reservation not found");
  if (r.user_id !== userId) throw new HttpError(403, "Not your reservation");
  return r;
}

export async function cancelReservation(reservationId: string, userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const r = await lockOwnedReservation(tx, reservationId, userId);
    if (r.status === "CANCELLED") return; // DELETE is naturally idempotent
    if (r.status !== "ACTIVE") throw new HttpError(409, `Reservation is ${r.status}`);
    await tx.reservation.update({ where: { id: r.id }, data: { status: "CANCELLED" } });
    await tx.eventSeat.update({ where: { id: r.event_seat_id }, data: { status: "AVAILABLE" } });
  });
}


