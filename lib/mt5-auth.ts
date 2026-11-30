import { createHmac, timingSafeEqual } from "node:crypto";

export type KeliSession = {
  access: true;
  expiresAt: string | null;
  createdAt: number;
  accessId?: string;
};

export function getKeliSession(token?: string): KeliSession | null {
  const secret = process.env.ACCESS_ADMIN_SECRET;
  if (!secret || !token) return null;
  try {
    const separator = token.lastIndexOf(".");
    if (separator <= 0) return null;
    const payload = token.slice(0, separator);
    const signature = token.slice(separator + 1);
    const expected = createHmac("sha256", secret).update(payload).digest("hex");
    const actualBuffer = Buffer.from(signature, "hex");
    const expectedBuffer = Buffer.from(expected, "hex");
    if (actualBuffer.length !== expectedBuffer.length || actualBuffer.length === 0 ||
        !timingSafeEqual(actualBuffer, expectedBuffer)) return null;

    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (data?.access !== true || typeof data.createdAt !== "number" ||
        !Number.isFinite(data.createdAt)) return null;
    if (data.expiresAt !== null &&
        (typeof data.expiresAt !== "string" || !Number.isFinite(Date.parse(data.expiresAt)) ||
         Date.parse(data.expiresAt) <= Date.now())) return null;

    return {
      access: true,
      expiresAt: data.expiresAt ?? null,
      createdAt: data.createdAt,
      ...(typeof data.accessId === "string" ? { accessId: data.accessId } : {}),
    };
  } catch {
    return null;
  }
}

export function getKeliAccessId(token?: string): string | null {
  return getKeliSession(token)?.accessId ?? null;
}

export function hasValidKeliAccess(token?: string): boolean {
  return getKeliSession(token) !== null;
}
