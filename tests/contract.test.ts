import { randomUUID } from "node:crypto";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { openApiSpec } from "../src/openapi";

// Conformance check: real responses of the running app are validated against the published OpenAPI schemas.
const ajv = addFormats(new Ajv({ strict: false }));
const schemas = openApiSpec.components.schemas as Record<string, object>;
const validate = (name: string, value: unknown) => {
  const check = ajv.compile({ $ref: `#/components/schemas/${name}`, components: { schemas } });
  const ok = check(value);
  if (!ok) throw new Error(`${name} does not match the contract: ${ajv.errorsText(check.errors)}`);
};

const app = createApp(async (token) => {
  if (!token.startsWith("test:")) throw new Error("bad");
  return { uid: token.slice(5) };
});

describe("contract conformance (no database needed)", () => {
  it("serves a 3.x OpenAPI document", async () => {
    const res = await request(app).get("/openapi.json");
    expect(res.status).toBe(200);
    expect(res.body.openapi).toMatch(/^3\./);
  });

  it("errors follow the documented Error schema and never leak a stack trace", async () => {
    const unauth = await request(app).get("/users/me/tickets");
    expect(unauth.status).toBe(401);
    validate("Error", unauth.body);

    const badJson = await request(app).post("/admin/events").set("Content-Type", "application/json").send("{not json");
    expect(badJson.status).toBe(400);
    validate("Error", badJson.body);
    expect(JSON.stringify(badJson.body)).not.toMatch(/at .*\.(ts|js)/);
  });

  it("rejects a forged token with 401", async () => {
    const res = await request(app).get("/users/me/tickets").set("Authorization", "Bearer forged.token.value");
    expect(res.status).toBe(401);
  });
});

const describeDb = process.env.RUN_DB_TESTS ? describe : describe.skip;

describeDb("contract conformance (PostgreSQL)", () => {
  afterAll(() => prisma.$disconnect());

  it("event, seat, reservation and ticket responses match their schemas", async () => {
    const run = randomUUID().slice(0, 8);
    const stadium = await prisma.stadium.create({ data: { name: `C-${run}`, city: "Test" } });
    const section = await prisma.section.create({ data: { name: "C", stadiumId: stadium.id } });
    const seat = await prisma.seat.create({ data: { label: "C1", sectionId: section.id } });
    const event = await prisma.event.create({ data: { name: "C", stadiumId: stadium.id, startsAt: new Date() } });
    await prisma.eventSeat.create({ data: { eventId: event.id, seatId: seat.id } });
    const as = { Authorization: `Bearer test:${run}` };

    const events = await request(app).get("/events");
    events.body.forEach((e: unknown) => validate("Event", e));

    const seats = await request(app).get(`/events/${event.id}/seats`);
    seats.body.forEach((s: unknown) => validate("Seat", s));

    const reserved = await request(app)
      .post(`/events/${event.id}/reservations`)
      .set(as)
      .set("Idempotency-Key", randomUUID())
      .send({ seatId: "C1" });
    expect(reserved.status).toBe(201);
    validate("Reservation", reserved.body);

    const bought = await request(app).post(`/reservations/${reserved.body.reservationId}/purchase`).set(as);
    validate("Ticket", bought.body);

    const mine = await request(app).get("/users/me/tickets").set(as);
    expect(mine.body).toHaveLength(1);
    validate("Ticket", mine.body[0]);
  });
});
