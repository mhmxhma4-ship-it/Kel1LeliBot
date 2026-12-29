import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getKeliAccessId } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";
import { metaRpc } from "@/lib/metarpc";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const COOKIE_NAME = "keli_access";
const TIMEFRAMES: Record<string, number> = {
  "1min": 1,
  "5min": 5,
  "15min": 15,
  "1h": 16385,
  "4h": 16388,
};

function hasValidSession(request: NextRequest): boolean {
  const token = request.cookies.get(COOKIE_NAME)?.value;
  const secret = process.env.ACCESS_ADMIN_SECRET;
  if (!token || !secret) return false;
  try {
    const [payload, signature] = token.split(".");
    if (!payload || !signature) return false;
    const expected = createHmac("sha256", secret).update(payload).digest("hex");
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return session.access === true && (!session.expiresAt || Date.parse(session.expiresAt) > Date.now());
  } catch {
    return false;
  }
}

function collectRows(value: any, depth = 0): any[] {
  if (depth > 5 || value == null) return [];
  if (Array.isArray(value)) {
    if (value.some((item) => item && typeof item === "object" &&
      ["name", "symbol", "symbolName"].some((key) => typeof item[key] === "string"))) return value;
    return value.flatMap((item) => collectRows(item, depth + 1));
  }
  if (typeof value !== "object") return [];
  for (const key of ["symbolInfos", "symbolInfosList", "symbols", "items", "results", "data"]) {
    if (value[key] != null) {
      const rows = collectRows(value[key], depth + 1);
      if (rows.length) return rows;
    }
  }
  return [];
}

function symbolName(item: any): string {
  return String(item?.name ?? item?.symbolName ?? item?.symbol ?? item?.Name ?? "").trim();
}

function findGold(rows: any[]): any | null {
  const valid = rows.filter((item) => symbolName(item) && item.exist !== false);
  return valid.find((item) => symbolName(item).toUpperCase() === "XAUUSD") ??
    valid.find((item) => /^XAUUSD(?:[._-].*|[A-Z0-9]*)$/i.test(symbolName(item))) ??
    valid.find((item) => symbolName(item).toUpperCase() === "GOLD") ??
    valid.find((item) => /^GOLD(?:[._-].*|[A-Z0-9]*)$/i.test(symbolName(item))) ?? null;
}

export async function GET(request: NextRequest) {
  if (!hasValidSession(request)) {
    return NextResponse.json({ error: "Duhet nje kod aktiv." }, { status: 401 });
  }

  try {
    const accessId = getKeliAccessId(request.cookies.get(COOKIE_NAME)?.value);
    if (!accessId) return NextResponse.json({ error: "Hyr perseri me kodin tend te aksesit." }, { status: 401 });

    const connection = await getMT5Connection(accessId);
    if (!connection) return NextResponse.json({ error: "Lidh fillimisht llogarine MT5." }, { status: 409 });

    const requestedInterval = request.nextUrl.searchParams.get("interval") || "5min";
    const timeframe = TIMEFRAMES[requestedInterval] ?? TIMEFRAMES["5min"];

    // Use the same MetaRPC symbol discovery as the working live-price endpoint.
    const rows: any[] = [];
    for (const candidate of ["XAUUSD", "XAUUSD.s", "GOLD"]) {
      try {
        const data = await metaRpc("/SymbolParamsMany", { symbolName: candidate }, connection.terminal_id);
        rows.push(...collectRows(data));
        if (findGold(rows)) break;
      } catch {
        // Try the broker's other common gold symbol names.
      }
    }

    let info = findGold(rows);
    if (!info) {
      const inventory = await metaRpc("/SymbolParamsMany", {}, connection.terminal_id);
      rows.push(...collectRows(inventory));
      info = findGold(rows);
    }
    if (!info) throw new Error("MT5 nuk gjeti simbolin XAUUSD/GOLD ne llogarine tende.");

    const symbol = symbolName(info);
    const selected = await metaRpc("/SymbolSelect", { symbol, select: true }, connection.terminal_id);
    if (selected?.success === false) throw new Error(`MT5 nuk arriti te aktivizoje ${symbol}.`);

    const history = await metaRpc("/PriceHistory", {
      symbol,
      timeframe,
      fromTime: 0,
      toTime: 0,
      maxBars: 120,
    }, connection.terminal_id);

    const bars = history?.bars ?? history?.Bars ?? history?.priceBars ?? [];
    if (!Array.isArray(bars)) throw new Error("MetaRPC nuk ktheu histori qirinjsh valide.");

    const candles = bars.map((bar: any) => {
      const timestamp = Number(bar.timeUtc ?? bar.time ?? bar.Time ?? 0);
      const time = timestamp > 0
        ? new Date(timestamp * 1000).toISOString()
        : "";
      return {
        time,
        open: Number(bar.open ?? bar.Open),
        high: Number(bar.high ?? bar.High),
        low: Number(bar.low ?? bar.Low),
        close: Number(bar.close ?? bar.Close),
        volume: Number(bar.tickVolume ?? bar.TickVolume ?? 0),
      };
    }).filter((candle: any) =>
      candle.time &&
      [candle.open, candle.high, candle.low, candle.close].every(Number.isFinite) &&
      candle.open > 0 && candle.high > 0 && candle.low > 0 && candle.close > 0
    );

    if (!candles.length) throw new Error("MetaRPC nuk ktheu qirinj per kete timeframe.");

    return NextResponse.json({
      symbol,
      interval: requestedInterval,
      source: "MetaRPC / MT5",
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
      error: error instanceof Error ? error.message : "Gabim gjate ngarkimit te grafikut nga MT5.",
    }, { status: 502 });
  }
}
