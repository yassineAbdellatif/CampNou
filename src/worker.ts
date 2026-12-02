import { prisma } from "./db";
import { logger, runWithCorrelationId } from "./logger";

export const MAX_ATTEMPTS = Number(process.env.EMAIL_MAX_ATTEMPTS ?? 5);
const BASE_DELAY_MS = Number(process.env.EMAIL_BASE_DELAY_MS ?? 5000);

export const backoffMs = (attempt: number) => BASE_DELAY_MS * 2 ** (attempt - 1);

export type EmailSender = (to: string, subject: string, text: string) => Promise<void>;

// Posts to EMAIL_API_URL when set; otherwise only logs. EMAIL_SIMULATE_FAILURE=1 forces failures (demo).
export const httpEmailSender: EmailSender = async (to, subject, text) => {
  if (process.env.EMAIL_SIMULATE_FAILURE === "1") throw new Error("simulated email outage");
  const url = process.env.EMAIL_API_URL;
  if (!url) {
    logger.info("email (no EMAIL_API_URL, not sent)", { to, subject });
    return;
  }
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to, subject, text }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`email service responded ${res.status}`);
};

const subjects: Record<string, string> = {
  RESERVATION_CREATED: "Your CampNou seat is reserved",
  TICKET_PURCHASED: "Your CampNou ticket",
};

// Claims due events with SKIP LOCKED so several workers never send the same one twice.
export async function processOutboxBatch(send: EmailSender = httpEmailSender, limit = 10): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const due = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM outbox_events
      WHERE status = 'PENDING' AND next_attempt_at <= now()
      ORDER BY created_at LIMIT ${limit} FOR UPDATE SKIP LOCKED`;

    for (const { id } of due) {
      const ev = await tx.outboxEvent.findUniqueOrThrow({ where: { id } });
      await runWithCorrelationId(ev.correlationId ?? id, async () => {
        try {
          const payload = ev.payload as { userId: string };
          const user = await tx.user.findUniqueOrThrow({ where: { id: payload.userId } });
          await send(user.email, subjects[ev.type] ?? ev.type, JSON.stringify(ev.payload));
          await tx.outboxEvent.update({ where: { id }, data: { status: "SENT", attempts: ev.attempts + 1 } });
          logger.info("notification sent", { outboxId: id, type: ev.type });
        } catch (err) {
          const attempts = ev.attempts + 1;
          const lastError = err instanceof Error ? err.message : String(err);
          if (attempts >= MAX_ATTEMPTS) {
            await tx.outboxEvent.update({ where: { id }, data: { status: "FAILED_PERMANENTLY", attempts, lastError } });
            logger.error("ALERT: notification failed permanently, manual review needed", { outboxId: id, lastError });
          } else {
            const nextAttemptAt = new Date(Date.now() + backoffMs(attempts));
            await tx.outboxEvent.update({ where: { id }, data: { attempts, lastError, nextAttemptAt } });
            logger.warn("notification failed, will retry", { outboxId: id, attempts, nextAttemptAt });
          }
        }
      });
    }
    return due.length;
  });
}

async function main() {
  logger.info("worker started");
  const interval = Number(process.env.WORKER_POLL_MS ?? 2000);
  let stopping = false;
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => (stopping = true));
  while (!stopping) {
    try {
      if ((await processOutboxBatch()) > 0) continue;
    } catch (err) {
      logger.error("worker loop error", { error: String(err) });
    }
    await new Promise((r) => setTimeout(r, interval));
  }
  await prisma.$disconnect();
}

if (require.main === module) void main();
