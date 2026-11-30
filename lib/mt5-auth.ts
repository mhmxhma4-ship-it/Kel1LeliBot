import { createHmac, timingSafeEqual } from "node:crypto";

export function hasValidKeliAccess(token?: string): boolean {
  const secret = process.env.ACCESS_ADMIN_SECRET;
  if (!secret || !token) return false;
  try {
    const separator = token.lastIndexOf(".");
    if (separator <= 0) return false;
    const payload = token.slice(0, separator);
    const signature = token.slice(separator + 1);
    const expected = createHmac("sha256", secret).update(payload).digest("hex");
    const actualBuffer = Buffer.from(signature, "hex");
    const expectedBuffer = Buffer.from(expected, "hex");
    if (actualBuffer.length !== expectedBuffer.length || actualBuffer.length === 0 || !timingSafeEqual(actualBuffer, expectedBuffer)) return false;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (data?.access !== true || typeof data.createdAt !== "number") return false;
    if (data.expiresAt !== null && (typeof data.expiresAt !== "string" || !Number.isFinite(Date.parse(data.expiresAt)) || Date.parse(data.expiresAt) <= Date.now())) return false;
    return true;
  } catch {
    return false;
  }
}
