import { prisma } from "../db";
import { HttpError, isUuid } from "../errors";

export function listEvents() {
  return prisma.event.findMany({
    orderBy: { startsAt: "asc" },
    include: { stadium: { select: { name: true, city: true } } },
  });
}

// A RESERVED seat whose hold has expired is reported as AVAILABLE.
export async function listSeats(eventId: string) {
  if (!isUuid(eventId) || !(await prisma.event.findUnique({ where: { id: eventId } }))) {
    throw new HttpError(404, "Event not found");
  }
  return prisma.$queryRaw`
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
}

// body: { name, city, sections: [{ name, seats: ["A1", ...] }] }
export async function createStadium(body: any) {
  const { name, city, sections } = body ?? {};
  const valid =
    typeof name === "string" && name && typeof city === "string" && city && Array.isArray(sections) &&
    sections.every((s) => typeof s?.name === "string" && Array.isArray(s.seats) && s.seats.every((l: unknown) => typeof l === "string" && l));
  if (!valid) throw new HttpError(422, "name, city and sections[{name, seats[]}] are required");
  return prisma.stadium.create({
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
}

// Creates the event and opens every seat of the stadium for it.
export async function createEvent(body: any) {
  const { stadiumId, name, startsAt } = body ?? {};
  const date = new Date(startsAt);
  if (!isUuid(stadiumId) || typeof name !== "string" || !name || Number.isNaN(date.getTime())) {
    throw new HttpError(422, "stadiumId, name and startsAt are required");
  }
  if (!(await prisma.stadium.findUnique({ where: { id: stadiumId } }))) {
    throw new HttpError(404, "Stadium not found");
  }
  return prisma.$transaction(async (tx) => {
    const created = await tx.event.create({ data: { stadiumId, name, startsAt: date } });
    await tx.$executeRaw`
      INSERT INTO event_seats (event_id, seat_id)
      SELECT ${created.id}::uuid, s.id FROM seats s
      JOIN sections sec ON sec.id = s.section_id WHERE sec.stadium_id = ${stadiumId}::uuid`;
    return created;
  });
}
