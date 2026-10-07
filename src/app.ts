import express from "express";
import { prisma } from "./db";

export function createApp() {
  const app = express();
  app.use(express.json());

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

  return app;
}
