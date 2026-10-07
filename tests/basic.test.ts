import request from "supertest";
import { createApp } from "../src/app";

describe("health", () => {
  it("liveness is ok", async () => {
    const res = await request(createApp()).get("/health/liveness");
    expect(res.status).toBe(200);
  });
});
