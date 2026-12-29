import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getKeliAccessId } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";
import { metaRpc } from "@/lib/metarpc";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const COOKIE_NAME = "keli_access";

// Reuse the broker symbol after the first successful lookup on a warm server instance.
let cachedGoldSymbol: string | null = null;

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

    let symbol = cachedGoldSymbol;
    let tick: any = null;

    // Fast path: subsequent polls use only the live tick endpoint.
    if (symbol) {
      try {
        tick = await metaRpc("/SymbolInfoTick", { symbol }, connection.terminal_id);
      } catch {
        cachedGoldSymbol = null;
        symbol = null;
      }
    }

    // First request (or recovered symbol): discover the broker's exact gold symbol.
    if (!symbol || !tick) {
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
      if (!info) throw new Error("MT5 nuk gjeti simbolin XAUUSD/GOLD.");

      symbol = symbolName(info);
      const selected = await metaRpc("/SymbolSelect", { symbol, select: true }, connection.terminal_id);
      if (selected?.success === false) throw new Error(`MT5 nuk arriti te aktivizoje ${symbol}.`);
      cachedGoldSymbol = symbol;
      tick = await metaRpc("/SymbolInfoTick", { symbol }, connection.terminal_id);
    }

    const bid = Number(tick?.bid ?? tick?.Bid);
    const ask = Number(tick?.ask ?? tick?.Ask);
    const tickTime = Number(tick?.time_msc || tick?.timeMsc || tick?.time || tick?.Time || 0);
    const tickTimeMs = tickTime > 1e12 ? tickTime : tickTime > 0 ? tickTime * 1000 : 0;
    const rawAge = tickTimeMs > 0 ? Date.now() - tickTimeMs : Number.POSITIVE_INFINITY;
    const offset = Number.isFinite(rawAge) ? Math.round(rawAge / (15 * 60 * 1000)) * (15 * 60 * 1000) : 0;
    const age = rawAge - offset;

    if (![bid, ask].every(Number.isFinite) || bid <= 0 || ask <= 0 || ask < bid) {
      throw new Error("MT5 nuk ktheu Bid/Ask te vlefshem.");
    }
    if (!Number.isFinite(age) || age < -5000 || age > 10000) {
      throw new Error("Tick-u i MT5 eshte i vjeter ose pa timestamp te vlefshem.");
    }

    return NextResponse.json({
      symbol,
      bid: Number(bid.toFixed(2)),
      ask: Number(ask.toFixed(2)),
      price: Number(bid.toFixed(2)),
      updatedAt: new Date().toISOString(),
      tickTime: tickTimeMs ? new Date(tickTimeMs).toISOString() : null,
    }, { headers: { "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate", Pragma: "no-cache", Expires: "0" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Gabim gjate marrjes se cmimit live." }, { status: 502 });
  }
}
