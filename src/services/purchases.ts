import { prisma } from "../db";
import { HttpError, isUuid } from "../errors";
import { currentCorrelationId } from "../logger";

interface LockedReservation {
  id: string;
  user_id: string;
  event_seat_id: string;
  status: string;
  expires_at: Date;
}

const ticketView = (t: { id: string; reservationId: string; issuedAt: Date; eventSeatId: string }, extra: object) => ({
  ticketId: t.id,
  reservationId: t.reservationId,
  issuedAt: t.issuedAt.toISOString(),
  ...extra,
});

// Turns an ACTIVE, unexpired reservation into a ticket. Retrying an already purchased
// reservation returns the existing ticket (200) instead of creating a second one.
export async function purchaseReservation(reservationId: string, userId: string) {
  if (!isUuid(reservationId)) throw new HttpError(404, "Reservation not found");

  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedReservation[]>`
      SELECT id, user_id, event_seat_id, status::text AS status, expires_at
      FROM reservations WHERE id = ${reservationId}::uuid FOR UPDATE`;
    const r = rows[0];
    if (!r) throw new HttpError(404, "Reservation not found");
    if (r.user_id !== userId) throw new HttpError(403, "Not your reservation");

    if (r.status === "PURCHASED") {
      const ticket = await tx.ticket.findUniqueOrThrow({ where: { reservationId: r.id } });
      return { status: 200, body: ticketView(ticket, {}) };
    }
    if (r.status !== "ACTIVE") throw new HttpError(409, `Reservation is ${r.status}`);
    if (r.expires_at <= new Date()) throw new HttpError(409, "Reservation has expired");

    await tx.reservation.update({ where: { id: r.id }, data: { status: "PURCHASED" } });
    await tx.eventSeat.update({ where: { id: r.event_seat_id }, data: { status: "SOLD" } });
    const ticket = await tx.ticket.create({
      data: { reservationId: r.id, userId, eventSeatId: r.event_seat_id },
    });
    await tx.outboxEvent.create({
      data: {
        type: "TICKET_PURCHASED",
        payload: { userId, ticketId: ticket.id, reservationId: r.id },
        correlationId: currentCorrelationId(),
      },
    });
    return { status: 201, body: ticketView(ticket, {}) };
  });
}

export async function listTickets(userId: string) {
  const tickets = await prisma.ticket.findMany({
    where: { userId },
    orderBy: { issuedAt: "desc" },
    include: { eventSeat: { include: { event: true, seat: { include: { section: true } } } } },
  });
  return tickets.map((t) =>
    ticketView(t, {
      event: { id: t.eventSeat.event.id, name: t.eventSeat.event.name, startsAt: t.eventSeat.event.startsAt },
      seatId: t.eventSeat.seat.label,
      section: t.eventSeat.seat.section.name,
    }),
  );
}
