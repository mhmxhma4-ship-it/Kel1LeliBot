import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { GET as getSignals } from "@/app/api/signals/route";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

function hasValidCronSecret(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization");
  if (!secret || !authorization) return false;

  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(authorization);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Runs the same Biquote-backed strategy analysis as the dashboard, but from
 * Vercel's server scheduler so push transitions are detected while the PWA is closed.
 */
export async function GET(request: NextRequest) {
  if (!hasValidCronSecret(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const accessSecret = process.env.ACCESS_ADMIN_SECRET;
  if (!accessSecret) {
    return NextResponse.json(
      { error: "ACCESS_ADMIN_SECRET is not configured." },
      { status: 503 }
    );
  }

  try {
    // Reuse the protected signal handler without making a network request to our own app.
    const sessionPayload = Buffer.from(
      JSON.stringify({
        access: true,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })
    ).toString("base64url");
    const sessionSignature = createHmac("sha256", accessSecret)
      .update(sessionPayload)
      .digest("hex");

    const internalRequest = new NextRequest(
      "https://internal.kelilelibot/api/signals",
      {
        headers: {
          cookie: `keli_access=${sessionPayload}.${sessionSignature}`,
        },
      }
    );

    const signalResponse = await getSignals(internalRequest);
    const responseBody = await signalResponse.text();

    return new NextResponse(responseBody, {
      status: signalResponse.status,
      headers: {
        "Content-Type":
          signalResponse.headers.get("content-type") ?? "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Background signal monitor failed:", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Background signal monitor failed.",
      },
      { status: 500 }
    );
  }
}
