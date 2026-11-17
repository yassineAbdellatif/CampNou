import request from "supertest";
import { createApp } from "../src/app";

const app = createApp(async () => {
  throw new Error("bad token");
});

describe("no database needed", () => {
  it("liveness is ok", async () => {
    expect((await request(app).get("/health/liveness")).status).toBe(200);
  });

  it("rejects reservation without a token (401)", async () => {
    const res = await request(app).post("/events/x/reservations").send({ seatId: "A1" });
    expect(res.status).toBe(401);
  });

  it("rejects a forged token on a protected route (401)", async () => {
    const res = await request(app).delete("/reservations/x").set("Authorization", "Bearer forged");
    expect(res.status).toBe(401);
  });
});
