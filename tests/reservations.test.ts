import { randomUUID } from "node:crypto";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";

// Needs a migrated PostgreSQL: set DATABASE_URL, run `npm run migrate`, then RUN_DB_TESTS=1 npm test.
const describeDb = process.env.RUN_DB_TESTS ? describe : describe.skip;

// Fake verifier: "Bearer test:<uid>" authenticates as <uid>.
const app = createApp(async (token) => {
  if (!token.startsWith("test:")) throw new Error("bad");
  return { uid: token.slice(5) };
});
const as = (uid: string) => ({ Authorization: `Bearer test:${uid}` });

describeDb("seat reservation (PostgreSQL)", () => {
  let eventId: string;
  const run = randomUUID().slice(0, 8);

  beforeAll(async () => {
    const stadium = await prisma.stadium.create({ data: { name: `T-${run}`, city: "Test" } });
    const section = await prisma.section.create({ data: { name: "T", stadiumId: stadium.id } });
    const seats = await Promise.all(
      ["S1", "S2", "S3"].map((label) => prisma.seat.create({ data: { label, sectionId: section.id } })),
    );
    const event = await prisma.event.create({ data: { name: "Test", stadiumId: stadium.id, startsAt: new Date() } });
    await prisma.eventSeat.createMany({ data: seats.map((s) => ({ eventId: event.id, seatId: s.id })) });
    eventId = event.id;
  });

  afterAll(() => prisma.$disconnect());

  const reserve = (uid: string, seatId: string, key = randomUUID()) =>
    request(app).post(`/events/${eventId}/reservations`).set(as(uid)).set("Idempotency-Key", key).send({ seatId });

  it("only one of many concurrent requests gets the seat", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => reserve(`${run}-u${i}`, "S1")));
    const codes = results.map((r) => r.status).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(9);
  });

  it("retrying with the same Idempotency-Key replays the same reservation", async () => {
    const key = randomUUID();
    const [a, b] = await Promise.all([reserve(`${run}-i`, "S2", key), reserve(`${run}-i`, "S2", key)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.reservationId).toBe(b.body.reservationId);
  });

  it("validates input (422) and unknown seat (404)", async () => {
    const noKey = await request(app).post(`/events/${eventId}/reservations`).set(as(run)).send({ seatId: "S3" });
    expect(noKey.status).toBe(422);
    expect((await reserve(run, "ZZZ")).status).toBe(404);
  });

  it("another user cannot cancel it (403); the owner can, and the seat is free again", async () => {
    const owner = `${run}-owner`;
    const res = await reserve(owner, "S3");
    expect(res.status).toBe(201);
    const id = res.body.reservationId;

    expect((await request(app).delete(`/reservations/${id}`).set(as(`${run}-evil`))).status).toBe(403);
    expect((await request(app).delete(`/reservations/${id}`).set(as(owner))).status).toBe(204);
    expect((await reserve(`${run}-next`, "S3")).status).toBe(201);
  });
});
