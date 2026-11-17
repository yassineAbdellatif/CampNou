import { NextFunction, Request, Response } from "express";
import { prisma } from "./db";
import { HttpError } from "./errors";

export type TokenVerifier = (token: string) => Promise<{ uid: string; email?: string }>;

// Verifies the Firebase ID token signature, expiry and audience using the Admin SDK.
// Loaded lazily so tests (which inject a fake verifier) don't need firebase-admin.
export const firebaseVerifier: TokenVerifier = async (token) => {
  const { getApps, initializeApp } = await import("firebase-admin/app");
  const { getAuth } = await import("firebase-admin/auth");
  if (getApps().length === 0) {
    initializeApp({ projectId: process.env.FIREBASE_PROJECT_ID });
  }
  const decoded = await getAuth().verifyIdToken(token);
  return { uid: decoded.uid, email: decoded.email };
};

declare global {
  namespace Express {
    interface Request {
      user?: { id: string; role: "USER" | "ADMIN" };
    }
  }
}

export const requireAuth =
  (verify: TokenVerifier) => async (req: Request, _res: Response, next: NextFunction) => {
    const header = req.header("authorization") ?? "";
    const match = /^Bearer (.+)$/.exec(header);
    if (!match) throw new HttpError(401, "Missing bearer token");

    let identity;
    try {
      identity = await verify(match[1]);
    } catch {
      throw new HttpError(401, "Invalid or expired token");
    }

    // The user row is created on first sign-in; role always comes from OUR database.
    const email = identity.email ?? `${identity.uid}@unknown.local`;
    // Two simultaneous first requests can both try to insert: the loser hits a unique
    // violation (P2002) and simply reads the row the winner created.
    let user;
    try {
      user = await prisma.user.upsert({
        where: { firebaseUid: identity.uid },
        update: {},
        create: { firebaseUid: identity.uid, email },
      });
    } catch (err) {
      if ((err as { code?: string }).code !== "P2002") throw err;
      user = await prisma.user.findUniqueOrThrow({ where: { firebaseUid: identity.uid } });
    }
    req.user = { id: user.id, role: user.role };
    next();
  };

export const requireAdmin = (req: Request, _res: Response, next: NextFunction) => {
  if (req.user?.role !== "ADMIN") throw new HttpError(403, "Admin only");
  next();
};
