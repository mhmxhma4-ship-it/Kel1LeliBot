import { NextRequest, NextResponse } from "next/server";
import { getKeliAccessId, hasValidKeliAccess } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";
import { getMetaRpcSnapshot, metaRpc } from "@/lib/metarpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SYMBOL = "XAUUSD";

function collectSymbolRows(value: any, depth = 0): any[] {
  if (depth > 5 || value == null) return [];
  if (Array.isArray(value)) {
    if (value.some((item) => item && typeof item === "object" &&
      ["name", "symbol", "symbolName"].some((key) => typeof item[key] === "string"))) return value;
    return value.flatMap((item) => collectSymbolRows(item, depth + 1));
  }
  if (typeof value !== "object") return [];
  for (const key of ["symbolInfos", "symbolInfosList", "symbols", "items", "results", "data"]) {
    if (value[key] != null) {
      const found = collectSymbolRows(value[key], depth + 1);
      if (found.length) return found;
    }
  }
  return [];
}

function symbolNameOf(item: any): string {
  return String(item?.name ?? item?.symbolName ?? item?.symbol ?? item?.Name ?? "").trim();
}

function resolveGoldSymbol(rows: any[]): any | null {
  const valid = rows.filter((item) => symbolNameOf(item));
  return valid.find((item) => symbolNameOf(item).toUpperCase() === SYMBOL) ??
    valid.find((item) => /^XAUUSD(?:[._-].*|[A-Z0-9]*)$/i.test(symbolNameOf(item))) ?? null;
}
const BOT_COMMENT = "KELILELIBOT";
const BOT_MAGIC = 7312026;

function fail(message: string, status = 400) {
  return NextResponse.json({ success: false, placed: false, message }, { status });
}

async function claimTrade(signal: string, latestCandleAt: string, accessId: string, reentryKey: string | null): Promise<boolean> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new Error("Auto Trading kerkon SUPABASE_URL dhe SUPABASE_SERVICE_ROLE_KEY per te bllokuar urdhrat e dyfishte.");
  }

  const response = await fetch(
    `${supabaseUrl.replace(/\/$/, "")}/rest/v1/rpc/madarabot_claim_new_signal`,
    {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_symbol: "KELILELIBOT:" + accessId + ":XAUUSD" + (reentryKey ? ":REENTRY:" + reentryKey : ""),
        p_signal: reentryKey ? "REENTRY" : signal,
        p_latest_candle_at: latestCandleAt,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    }
  );

  if (!response.ok) {
    throw new Error("Nuk u verifikua mbrojtja kunder urdhrave te dyfishte ne Supabase.");
  }
  return response.json();
}

function roundToDigits(value: number, digits: number) {
  return Number(value.toFixed(Math.min(8, Math.max(0, digits))));
}

export async function POST(request: NextRequest) {
  if (!hasValidKeliAccess(request.cookies.get("keli_access")?.value)) {
    return fail("Sesioni ka skaduar. Hyr perseri ne KeliLeliBot.", 401);
  }
  const accessId = getKeliAccessId(request.cookies.get("keli_access")?.value);
  if (!accessId) return fail("Dil dhe hyr perseri me kodin tend te aksesit per te lidhur MT5.", 401);

  const body = await request.json().catch(() => null);
  const signal = String(body?.signal ?? "").toUpperCase();
  const latestCandleAt = String(body?.latestCandleAt ?? "");
  const confidence = Number(body?.confidence);
  const atrInput = Number(body?.atr);
  const volume = Number(body?.volume);
  const reentryValue = body?.reentryAfterTicket;
  const reentryAfterTicket = reentryValue == null ? null : Number(reentryValue);
  if (reentryAfterTicket !== null && (!Number.isSafeInteger(reentryAfterTicket) || reentryAfterTicket <= 0)) {
    return fail("Identifikuesi i rihyrjes nuk eshte valid.");
  }

  if (signal !== "BUY" && signal !== "SELL") {
    return fail("Nuk ka sinjal BUY/SELL per ekzekutim.");
  }
  const candleTime = Date.parse(latestCandleAt);
  if (!Number.isFinite(candleTime) || candleTime > Date.now() + 60000 || Date.now() - candleTime > 10 * 60 * 1000) {
    return fail("Sinjali eshte i vjeter ose koha e qiririt nuk eshte valide.");
  }
  if (!Number.isFinite(confidence) || confidence < 50) {
    return fail("Confidence eshte nen pragun minimal 50.");
  }
  if (!Number.isFinite(atrInput) || atrInput <= 0) {
    return fail("Sinjali nuk ka ATR valide per llogaritjen e Stop Loss dhe Take Profit.");
  }
  if (!Number.isFinite(volume) || volume < 0.01 || volume > 100) {
    return fail("Lot Size duhet te jete nga 0.01 deri ne 100.");
  }

  try {
    const connection = await getMT5Connection(accessId);
    if (!connection) return fail("Lidh fillimisht llogarine tende MT5 ne panel.", 409);
    const terminalId = connection.terminal_id;
    const snapshot = await getMetaRpcSnapshot(terminalId);
    if (!snapshot.account.terminalConnected || !snapshot.account.tradeAllowed) {
      return fail("MT5 nuk eshte i lidhur ose tregtimi nuk lejohet ne terminal.", 409);
    }

    const existingBotPosition = snapshot.positions.find((position: any) =>
      /^XAUUSD(?:[._-].*|[A-Z0-9]*)$/i.test(String(position.symbol || "").trim()) &&
      String(position.comment || "").toUpperCase().startsWith(BOT_COMMENT)
    );
    if (existingBotPosition) {
      return NextResponse.json({
        success: true,
        placed: false,
        message: `KeliLeliBot ka tashme nje pozicion XAUUSD te hapur (#${existingBotPosition.ticket}).`,
      });
    }

    // Query the two common broker names directly first. The REST endpoint expects
    // a real symbolName; an explicitly empty string can be treated differently
    // from an omitted filter by some gateway versions.
    const symbolRows: any[] = [];
    for (const candidate of ["XAUUSD", "XAUUSD.s"]) {
      try {
        const response = await metaRpc("/SymbolParamsMany", { symbolName: candidate }, terminalId);
        symbolRows.push(...collectSymbolRows(response));
      } catch {
        // A broker may not expose this exact spelling; try the other spelling.
      }
    }

    // If neither direct query returned a usable row, omit symbolName entirely
    // and inspect the broker's symbol inventory for suffixes such as XAUUSDm.
    if (!resolveGoldSymbol(symbolRows)) {
      try {
        const allSymbolsResponse = await metaRpc("/SymbolParamsMany", {}, terminalId);
        symbolRows.push(...collectSymbolRows(allSymbolsResponse));
      } catch {
        // Preserve the direct-query result so the user gets a clear symbol error.
      }
    }

    const symbolInfo = resolveGoldSymbol(symbolRows);
    if (!symbolInfo || symbolInfo.exist === false) {
      const availableGold = symbolRows
        .map((item: any) => symbolNameOf(item))
        .filter((name: string) => /XAU|GOLD/i.test(name))
        .slice(0, 12);
      return fail(
        availableGold.length
          ? `Brokeri nuk ktheu XAUUSD standard, por gjeti: ${availableGold.join(", ")}. Duhet verifikuar simboli i sakte i arit para tregtimit.`
          : "MetaRPC nuk gjeti XAUUSD ne specifikimet e simbolit. Kontrollo emrin e instrumentit ne Market Watch te brokerit; asnje urdher nuk u dergua.",
        409
      );
    }

    const brokerSymbol = symbolNameOf(symbolInfo);
    const selected = await metaRpc("/SymbolSelect", { symbol: brokerSymbol, select: true }, terminalId);
    if (selected?.success === false) {
      return fail(`MetaRPC nuk arriti te aktivizoje ${brokerSymbol} ne Market Watch.`, 409);
    }

    const minVolume = Number(symbolInfo.volumeMin ?? 0.01);
    const maxVolume = Number(symbolInfo.volumeMax ?? 100);
    const volumeStep = Number(symbolInfo.volumeStep ?? 0.01);
    if (volume < minVolume || volume > maxVolume || volumeStep <= 0 ||
        Math.abs((volume - minVolume) / volumeStep - Math.round((volume - minVolume) / volumeStep)) > 0.000001) {
      return fail(`Loti ${volume} nuk lejohet per XAUUSD. Minimumi: ${minVolume}, maksimumi: ${maxVolume}, hapi: ${volumeStep}.`, 409);
    }

    // SymbolParamsMany is for contract specifications, not a guaranteed live quote.
    // Read the latest broker tick immediately before placing the order.
    const tick = await metaRpc("/SymbolInfoTick", { symbol: brokerSymbol }, terminalId);
    const bid = Number(tick?.bid ?? tick?.Bid);
    const ask = Number(tick?.ask ?? tick?.Ask);
    const tickTime = Number(tick?.time_msc ?? tick?.timeMsc ?? tick?.time ?? tick?.Time ?? 0);
    const tickTimeMs = tickTime > 1e12 ? tickTime : tickTime > 0 ? tickTime * 1000 : 0;
    // MT5 tick timestamps use broker-server time, which can be ahead of UTC.
    // Normalize the broker's whole/quarter-hour offset before checking freshness.
    const rawTickAgeMs = tickTimeMs > 0 ? Date.now() - tickTimeMs : Number.POSITIVE_INFINITY;
    const brokerClockOffsetMs = Number.isFinite(rawTickAgeMs)
      ? Math.round(rawTickAgeMs / (15 * 60 * 1000)) * (15 * 60 * 1000)
      : 0;
    const tickAgeMs = rawTickAgeMs - brokerClockOffsetMs;
    const point = Number(symbolInfo.point);
    const digits = Number(symbolInfo.digits);
    const stopsLevel = Number(symbolInfo.tradeStopsLevel ?? 0);
    if (![bid, ask, point, digits].every(Number.isFinite) || bid <= 0 || ask <= 0 || ask < bid || point <= 0) {
      return fail(
        `MetaRPC nuk ktheu tick te vlefshem per ${brokerSymbol}: Bid=${bid}, Ask=${ask}. Urdhri nuk u dergua.`,
        503
      );
    }
    if (!Number.isFinite(tickAgeMs) || tickAgeMs < -5000 || tickAgeMs > 10000) {
      return fail(
        `Cmimi i MT5 per ${brokerSymbol} eshte i vjeter ose pa timestamp te vlefshem (mosha: ${Number.isFinite(tickAgeMs) ? Math.round(tickAgeMs / 1000) + "s" : "unknown"}). Urdhri u ndal per siguri.`,
        503
      );
    }

    // Recalculate SL/TP from the freshest broker tick, never from cached symbol specs.
    const minDistance = Math.max(0, stopsLevel) * point;
    const riskDistance = Math.max(atrInput * 1.5, minDistance + point);
    const entryPrice = signal === "BUY" ? ask : bid;
    const direction = signal === "BUY" ? 1 : -1;
    const stopLoss = roundToDigits(entryPrice - direction * riskDistance, digits);
    const takeProfit = roundToDigits(entryPrice + direction * riskDistance * 2, digits);

    if (signal === "BUY" && !(stopLoss < bid - minDistance && takeProfit > ask + minDistance)) {
      return fail("BUY u bllokua: SL/TP nuk kalojne distancen minimale te brokerit.", 409);
    }
    if (signal === "SELL" && !(stopLoss > ask + minDistance && takeProfit < bid - minDistance)) {
      return fail("SELL u bllokua: SL/TP nuk kalojne distancen minimale te brokerit.", 409);
    }

    let claimed = await claimTrade(
      signal,
      latestCandleAt,
      accessId,
      reentryAfterTicket ? String(reentryAfterTicket) : null
    );

    // A normal M5 claim can already exist from an earlier attempt/session.
    // If the account is flat (verified above), permit one recovery entry for
    // this candle rather than leaving Auto Trading blocked by the old claim.
    if (!claimed && reentryAfterTicket === null) {
      claimed = await claimTrade(signal, latestCandleAt, accessId, "RECOVERY-" + candleTime);
    }

    if (!claimed) {
      return NextResponse.json({
        success: true,
        placed: false,
        message: reentryAfterTicket
          ? "Kjo rihyrje pas mbylljes eshte procesuar me pare. Nuk hapet urdher i dyte."
          : "Ky qiri e ka perdorur edhe hyrjen normale edhe hyrjen e rikuperimit. Prit qiriun tjeter M5.",
      });
    }

    const result = await metaRpc("/OrderSend", {
      symbol: brokerSymbol,
      operation: signal === "BUY" ? "Tmt5OrderTypeBuy" : "Tmt5OrderTypeSell",
      volume,
      slippage: 20,
      stopLoss,
      takeProfit,
      comment: BOT_COMMENT,
      expertId: BOT_MAGIC,
    }, terminalId);

    const returnedCode = Number(result?.returnedCode);
    if (returnedCode !== 10009 && returnedCode !== 10008) {
      const description = String(result?.returnedCodeDescription || result?.returnedStringCode || "MT5 nuk e pranoi urdhrin.");
      return fail(`OrderSend u refuzua (${returnedCode || "pa kod"}): ${description}`, 502);
    }

    return NextResponse.json({
      success: true,
      placed: true,
      message: `${signal} XAUUSD u hap ne llogarine MT5 me ${volume} lot. Ticket: ${result?.order ?? result?.deal ?? "—"}.`,
      ticket: result?.order ?? null,
      deal: result?.deal ?? null,
      volume: Number(result?.volume ?? volume),
      price: Number(result?.price ?? 0),
      stopLoss,
      takeProfit,
      signal,
      latestCandleAt,
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Gabim gjate dergimit te urdhrit ne MetaRPC.", 503);
  }
}
