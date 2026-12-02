import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { NextFunction, Request, Response } from "express";

const context = new AsyncLocalStorage<{ correlationId: string }>();

export const currentCorrelationId = () => context.getStore()?.correlationId;
export const runWithCorrelationId = <T>(correlationId: string, fn: () => T): T =>
  context.run({ correlationId }, fn);

function write(level: string, message: string, extra?: Record<string, unknown>) {
  if (process.env.NODE_ENV === "test") return;
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    message,
    correlationId: currentCorrelationId(),
    ...extra,
  });
  (level === "error" ? process.stderr : process.stdout).write(line + "\n");
}

export const logger = {
  info: (message: string, extra?: Record<string, unknown>) => write("info", message, extra),
  warn: (message: string, extra?: Record<string, unknown>) => write("warn", message, extra),
  error: (message: string, extra?: Record<string, unknown>) => write("error", message, extra),
};

// Reuses the caller's X-Correlation-Id or creates one, echoes it back and logs each request.
export function correlationMiddleware(req: Request, res: Response, next: NextFunction) {
  const incoming = req.header("x-correlation-id");
  const id = incoming && incoming.length <= 128 ? incoming : randomUUID();
  res.setHeader("X-Correlation-Id", id);
  runWithCorrelationId(id, () => {
    const start = Date.now();
    res.on("finish", () =>
      runWithCorrelationId(id, () =>
        logger.info("request", { method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - start }),
      ),
    );
    next();
  });
}
