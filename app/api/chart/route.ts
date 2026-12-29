import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const TIMEFRAMES: Record<string, string> = {
  "1min": "1m",
  "5min": "5m",
  "15min": "15m",
  "1h": "1h",
  "4h": "4h",
};

export async function GET(request: NextRequest) {
  const requestedInterval = request.nextUrl.searchParams.get("interval") || "5min";
  const interval = TIMEFRAMES[requestedInterval] ?? "5m";

  try {
    const url = new URL("https://biquote.io/api/XAUUSD/ohlc");
    url.searchParams.set("interval", interval);
    url.searchParams.set("limit", "120");

    const response = await fetch(url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      throw new Error(`Biquote API ktheu HTTP ${response.status}.`);
    }

    const payload = await response.json();
    const bars = payload?.bars;

    if (!Array.isArray(bars)) {
      throw new Error("Biquote API nuk ktheu histori qirinjsh valide.");
    }

    const candles = bars
      .map((bar: any) => {
        const timestamp = Date.parse(String(bar.openTime ?? ""));
        return {
          time: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : "",
          open: Number(bar.open),
          high: Number(bar.high),
          low: Number(bar.low),
          close: Number(bar.close),
          volume: Number(bar.tickVolume ?? bar.volume ?? 0),
        };
      })
      .filter((candle: any) =>
        candle.time &&
        [candle.open, candle.high, candle.low, candle.close].every(Number.isFinite) &&
        candle.open > 0 &&
        candle.high > 0 &&
        candle.low > 0 &&
        candle.close > 0 &&
        candle.high >= candle.low
      )
      .sort((a: any, b: any) => Date.parse(a.time) - Date.parse(b.time))
      .filter((candle: any, index: number, all: any[]) =>
        index === 0 || candle.time !== all[index - 1].time
      );

    if (!candles.length) {
      throw new Error("Biquote API nuk ktheu candles per kete timeframe.");
    }

    return NextResponse.json({
      symbol: "XAUUSD",
      interval: requestedInterval,
      source: "Biquote API",
      candles,
      updatedAt: new Date().toISOString(),
    }, {
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        Pragma: "no-cache",
        Expires: "0",
      },
    });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error
        ? error.message
        : "Gabim gjate ngarkimit te grafikut nga Biquote API.",
    }, { status: 502 });
  }
}
