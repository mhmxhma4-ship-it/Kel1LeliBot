import { NextRequest, NextResponse } from "next/server";
import { hasValidKeliAccess } from "@/lib/mt5-auth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type BiquoteQuote = {
  price: number;
  bid: number;
  ask: number;
  source: string;
  updatedAt: string;
};

async function fetchBiquoteQuote(): Promise<BiquoteQuote> {
  const response = await fetch("https://biquote.io/api/XAUUSD?allowStale=false", {
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw new Error(`Biquote quote returned HTTP ${response.status}; price is unavailable or stale.`);
  }

  const data = await response.json();
  const price = Number(data?.mid);
  const bid = Number(data?.bid);
  const ask = Number(data?.ask);
  const timestamp = Date.parse(String(data?.timestamp ?? ""));

  if (
    ![price, bid, ask].every((value) => Number.isFinite(value) && value > 0) ||
    !Number.isFinite(timestamp) ||
    Date.now() - timestamp > 300000 ||
    timestamp > Date.now() + 60000 ||
    ask < bid
  ) {
    throw new Error("Biquote returned an invalid or stale XAUUSD quote.");
  }

  return {
    price: Number(price.toFixed(2)),
    bid: Number(bid.toFixed(2)),
    ask: Number(ask.toFixed(2)),
    source: String(data?.source ?? "Biquote"),
    updatedAt: new Date(timestamp).toISOString(),
  };
}

export async function GET(request: NextRequest) {
  if (!hasValidKeliAccess(request.cookies.get("keli_access")?.value)) {
    return NextResponse.json({ error: "Sesioni ka skaduar. Hyr perseri." }, { status: 401 });
  }

  try {
    const quote = await fetchBiquoteQuote();
    return NextResponse.json(
      { ...quote, symbol: "XAUUSD", tickTime: quote.updatedAt },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
          Pragma: "no-cache",
          Expires: "0",
        },
      }
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Gabim gjate marrjes se cmimit nga Biquote." },
      { status: 502 }
    );
  }
}
