import type { Request, Response, NextFunction } from "express";
import { verifyCashierToken } from "../lib/jwt";

export function requireCashier(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization ?? "";
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token) {
    return res.status(401).json({ error: "missing_token" });
  }
  try {
    // The outlet this screen signed in for: every cashier route works on that outlet's bills only.
    res.locals.cashierOutlet = verifyCashierToken(token).outlet;
  } catch {
    return res.status(401).json({ error: "invalid_or_expired_token" });
  }
  next();
}
