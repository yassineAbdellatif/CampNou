import { prisma } from "./db";

const SECTIONS = ["A", "B", "C"];
const SEATS_PER_SECTION = 20;

async function main() {
  if (await prisma.stadium.count()) {
    console.log("seed skipped, data already present");
    return;
  }
  const stadium = await prisma.stadium.create({ data: { name: "Camp Nou", city: "Barcelona" } });
  for (const name of SECTIONS) {
    const section = await prisma.section.create({ data: { name, stadiumId: stadium.id } });
    await prisma.seat.createMany({
      data: Array.from({ length: SEATS_PER_SECTION }, (_, i) => ({ sectionId: section.id, label: `${name}${i + 1}` })),
    });
  }
  const seats = await prisma.seat.findMany({ where: { section: { stadiumId: stadium.id } } });
  for (const [name, days] of [["FC Barcelona vs Real Madrid", 14], ["FC Barcelona vs Atletico Madrid", 30]] as const) {
    const event = await prisma.event.create({
      data: { name, stadiumId: stadium.id, startsAt: new Date(Date.now() + days * 86_400_000) },
    });
    await prisma.eventSeat.createMany({ data: seats.map((s) => ({ eventId: event.id, seatId: s.id })) });
  }
  console.log(`seeded ${seats.length} seats`);
}

main().finally(() => prisma.$disconnect());

