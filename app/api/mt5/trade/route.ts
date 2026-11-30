import { NextRequest, NextResponse } from "next/server";
import { getKeliAccessId, hasValidKeliAccess } from "@/lib/mt5-auth";
import { getMT5Connection } from "@/lib/mt5-connections";
import { getMetaRpcSnapshot, metaRpc } from "@/lib/metarpc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SYMBOL = "XAUUSD";
const BOT_COMMENT = "KELILELIBOT";
const BOT_MAGIC = 7312026;

function fail(message: string, status = 400) {
  return NextResponse.json({ success: false, placed: false, message }, { status });
}

async function claimTrade(signal: string, latestCandleAt: string, accessId: string): Promise<boolean> {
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
        p_symbol: "KELILELIBOT:" + accessId + ":XAUUSD",
        p_signal: signal,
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
    if (!String(snapshot.account.tradeMode ?? "").includes("DEMO")) {
      return fail("Siguria aktive: Auto Trading lejohet vetem ne llogari DEMO.", 403);
    }

    const existingBotPosition = snapshot.positions.find((position: any) =>
      position.symbol.toUpperCase() === SYMBOL &&
      position.comment.toUpperCase().startsWith(BOT_COMMENT)
    );
    if (existingBotPosition) {
      return NextResponse.json({
        success: true,
        placed: false,
        message: `KeliLeliBot ka tashme nje pozicion XAUUSD te hapur (#${existingBotPosition.ticket}).`,
      });
    }

    const selected = await metaRpc("/SymbolSelect", { symbol: SYMBOL, select: true }, terminalId);
    if (selected?.success === false) {
      return fail("MetaRPC nuk arriti te aktivizoje XAUUSD ne Market Watch.", 409);
    }
    const symbolResponse = await metaRpc("/SymbolParamsMany", { symbolName: SYMBOL }, terminalId);
    const symbolInfo = Array.isArray(symbolResponse?.symbolInfos)
      ? symbolResponse.symbolInfos.find((item: any) => item.name === SYMBOL)
      : null;

    if (!symbolInfo || symbolInfo.exist === false) {
      return fail("Simboli XAUUSD nuk u gjet ne serverin MetaQuotes-Demo. Nuk u hap asnje pozicion.", 409);
    }

    const minVolume = Number(symbolInfo.volumeMin ?? 0.01);
    const maxVolume = Number(symbolInfo.volumeMax ?? 100);
    const volumeStep = Number(symbolInfo.volumeStep ?? 0.01);
    if (volume < minVolume || volume > maxVolume || volumeStep <= 0 ||
        Math.abs((volume - minVolume) / volumeStep - Math.round((volume - minVolume) / volumeStep)) > 0.000001) {
      return fail(`Loti ${volume} nuk lejohet per XAUUSD. Minimumi: ${minVolume}, maksimumi: ${maxVolume}, hapi: ${volumeStep}.`, 409);
    }

    const bid = Number(symbolInfo.bid);
    const ask = Number(symbolInfo.ask);
    const point = Number(symbolInfo.point);
    const digits = Number(symbolInfo.digits);
    const stopsLevel = Number(symbolInfo.tradeStopsLevel ?? 0);
    if (![bid, ask, point, digits].every(Number.isFinite) || bid <= 0 || ask <= 0 || point <= 0) {
      return fail("MetaRPC nuk ktheu kuotim ose specifikime valide per XAUUSD.", 503);
    }

    // Recalculate SL/TP from the live MT5 quote because the M5 signal close can be behind the current price.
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

    const claimed = await claimTrade(signal, latestCandleAt, accessId);
    if (!claimed) {
      return NextResponse.json({
        success: true,
        placed: false,
        message: "Ky sinjal i qiririt M5 eshte kontrolluar me pare. Nuk hapet urdher i dyte.",
      });
    }

    const result = await metaRpc("/OrderSend", {
      symbol: SYMBOL,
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
      message: `${signal} XAUUSD u hap ne DEMO me ${volume} lot. Ticket: ${result?.order ?? result?.deal ?? "—"}.`,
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
